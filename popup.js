/* RSSuperx — popup */

const MAX_SEEN = 600;
const THEMES = ["black", "dim", "light", "terminal"];
const INTERVALS = [1, 5, 15, 30, 60];
const UPDATE_HOURS = [0, 6, 12, 24];
const EDIT_MODES = ["inherit", "on", "off"];
const CURRENT_VERSION = chrome.runtime.getManifest().version;

const DEFAULTS = {
  theme: "black",
  checkIntervalMinutes: 5,
  density: "comfortable",
  openMode: "tab",
  timeSource: "discovered",
  renotifyOnUpdate: true,
  confirmDismiss: true,
  showFeedLabel: true,
  relativeTime: true,
  sort: "newest",
  filterFeed: "all",
  filterKind: "all",
  updateRepo: "gogetasuperx/RSSuperx",
  updateChannel: "prerelease",
  updateCheckHours: 12,
  updateDismissed: ""
};

const ICONS = {
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11.2v5"/><path d="M12 7.7v.7"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
  jump: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7"/><path d="M9.5 7H17v7.5"/></svg>',
  bell: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M18 8.5a6 6 0 1 0-12 0c0 5.5-2 6.5-2 6.5h16s-2-1-2-6.5"/><path d="M10.3 19a2 2 0 0 0 3.4 0"/></svg>',
  bellOff: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M8.9 3.9A6 6 0 0 1 18 8.5c0 2 .25 3.4.6 4.4"/><path d="M6 8.5c0 5.5-2 6.5-2 6.5h13"/><path d="M10.3 19a2 2 0 0 0 3.4 0"/><path d="M3.5 3.5l17 17"/></svg>',
  wave: '<svg viewBox="0 0 120 60" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"><path d="M18 46a26 26 0 0 1 26-26" opacity=".85"/><path d="M18 26a46 46 0 0 1 46 46" opacity=".45"/><circle cx="18" cy="46" r="6" fill="currentColor" stroke="none"/></svg>'
};

const MODE_LABEL = { inherit: "Auto", on: "On", off: "Off" };
const MODE_TITLE = {
  inherit: "Auto — follow the global Re-alert on edits setting",
  on: "On — always alert when this feed edits an item",
  off: "Off — never alert when this feed edits an item"
};

let STATE = { feeds: [], items: [], status: {}, seen: {}, rev: {}, lastCheckAt: 0 };
let SETTINGS = Object.assign({}, DEFAULTS);
let UPDATE = { releases: [] };
let UPDATE_STATE = "none";
let activeTab = "inbox";
let drawerItem = null;
let undoSnapshot = null;
let undoTimer = null;
let renderQueued = false;
let renderDeferred = false;
let filterSignature = "";
let ticker = null;

const $ = (id) => document.getElementById(id);

/* ------------------------------------------------------------------ helpers */

function el(tag, attrs, ...kids) {
  const node = document.createElement(tag);
  for (const key in attrs || {}) {
    const value = attrs[key];
    if (value === null || value === undefined || value === false) continue;
    if (key === "class") node.className = value;
    else if (key === "text") node.textContent = value;
    else node.setAttribute(key, value === true ? "" : String(value));
  }
  for (const kid of kids.flat()) {
    if (kid === null || kid === undefined || kid === false) continue;
    node.append(kid.nodeType ? kid : document.createTextNode(String(kid)));
  }
  return node;
}

function icon(key) {
  const holder = document.createElement("span");
  holder.className = "ico";
  holder.innerHTML = ICONS[key] || "";
  holder.setAttribute("aria-hidden", "true");
  return holder;
}

function report(message) {
  const box = $("fatalError");
  box.hidden = false;
  box.textContent += message + "\n";
  console.error(message);
}

window.addEventListener("error", (e) => report("Error: " + (e.message || e)));
window.addEventListener("unhandledrejection", (e) =>
  report("Promise: " + ((e.reason && e.reason.message) || e.reason))
);

async function send(type, payload) {
  try {
    const response = await chrome.runtime.sendMessage(Object.assign({ type }, payload || {}));
    return response || { ok: false, error: "No response from the background worker." };
  } catch (error) {
    return { ok: false, error: (error && error.message) || String(error) };
  }
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
}

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\./, ""); } catch { return url; }
}

function feedOf(url) {
  return STATE.feeds.find((f) => f.url === url) || null;
}

function feedName(url) {
  const feed = feedOf(url);
  return (feed && feed.name) || hostOf(url);
}

function editModeOf(url) {
  const feed = feedOf(url);
  return feed && EDIT_MODES.includes(feed.editAlerts) ? feed.editAlerts : "inherit";
}

function editsActive(url) {
  const mode = editModeOf(url);
  if (mode === "on") return true;
  if (mode === "off") return false;
  return SETTINGS.renotifyOnUpdate !== false;
}

function prettyTag(tag) {
  const raw = String(tag || "").trim();
  if (!raw) return "—";
  return /^v/i.test(raw) ? raw : "v" + raw;
}

function parseTag(tag) {
  const raw = String(tag || "").trim().replace(/^v/i, "").split("+")[0];
  const dash = raw.indexOf("-");
  const base = dash >= 0 ? raw.slice(0, dash) : raw;
  const pre = dash >= 0 ? raw.slice(dash + 1).split(".").filter(Boolean) : [];
  const nums = base.split(".").map((n) => parseInt(n, 10) || 0);
  while (nums.length < 3) nums.push(0);
  return { nums, pre };
}

function comparePre(a, b) {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i], y = b[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { const d = Number(x) - Number(y); if (d !== 0) return d > 0 ? 1 : -1; continue; }
    if (nx) return -1;
    if (ny) return 1;
    if (x !== y) return x > y ? 1 : -1;
  }
  return 0;
}

function compareTags(a, b) {
  const A = parseTag(a), B = parseTag(b);
  for (let i = 0; i < Math.max(A.nums.length, B.nums.length); i++) {
    const d = (A.nums[i] || 0) - (B.nums[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (!A.pre.length && !B.pre.length) return 0;
  if (!A.pre.length) return 1;
  if (!B.pre.length) return -1;
  return comparePre(A.pre, B.pre);
}

function sameBase(a, b) {
  const A = parseTag(a).nums, B = parseTag(b).nums;
  for (let i = 0; i < Math.max(A.length, B.length); i++) {
    if ((A[i] || 0) !== (B[i] || 0)) return false;
  }
  return true;
}

function installedRef() {
  return UPDATE.installedTag || CURRENT_VERSION;
}

function deriveUpdateState() {
  if (UPDATE.error && !UPDATE.tag) return "error";
  if (!UPDATE.tag) return "none";
  const cmp = compareTags(UPDATE.tag, installedRef());
  if (cmp > 0) return "newer";
  if (!UPDATE.installedTag && UPDATE.prerelease && sameBase(UPDATE.tag, CURRENT_VERSION)) return "unknown-build";
  if (cmp === 0) return "current";
  return "older";
}

function relTime(ts) {
  if (!ts) return "unknown time";
  const diff = Date.now() - ts;
  if (diff < -60000) return "scheduled";
  if (diff < 45000) return "just now";
  const mins = Math.floor(diff / 60000);
  if (mins < 60) return mins + "m ago";
  const hours = Math.floor(mins / 60);
  if (hours < 24) return hours + "h ago";
  const days = Math.floor(hours / 24);
  if (days < 30) return days + "d ago";
  const months = Math.floor(days / 30);
  if (months < 12) return months + "mo ago";
  return Math.floor(days / 365) + "y ago";
}

function itemTime(item) {
  if (SETTINGS.timeSource === "feed") return item.publishedAt || item.addedAt;
  return item.addedAt || item.publishedAt;
}

function timeLabel(ts) {
  if (!ts) return "unknown time";
  return SETTINGS.relativeTime ? relTime(ts) : new Date(ts).toLocaleString();
}

function absolute(ts) {
  return ts ? new Date(ts).toLocaleString() : "not supplied";
}

function timeTooltip(item) {
  const showing = SETTINGS.timeSource === "feed" ? "feed date" : "received time";
  return (
    (item.title || "Untitled item") +
    "\n\nReceived by RSSuperx: " + absolute(item.addedAt) +
    "\nFeed pubDate: " + absolute(item.publishedAt) +
    "\nShowing: " + showing +
    (item.kind === "update" ? "\nEdited after you first saw it." : "") +
    "\n\nClick anywhere to open · middle-click for a background tab"
  );
}

function unreadItems() {
  return STATE.items.filter((i) => !i.read);
}

/* -------------------------------------------------------------- settings ui */

function applySettings() {
  document.body.dataset.theme = THEMES.includes(SETTINGS.theme) ? SETTINGS.theme : "black";
  document.body.dataset.density = SETTINGS.density === "compact" ? "compact" : "comfortable";

  $("themeSelect").value = document.body.dataset.theme;
  $("densitySelect").value = document.body.dataset.density;
  $("intervalSelect").value = String(
    INTERVALS.includes(Number(SETTINGS.checkIntervalMinutes)) ? Number(SETTINGS.checkIntervalMinutes) : 5
  );
  $("timeSourceSelect").value = SETTINGS.timeSource === "feed" ? "feed" : "discovered";
  $("openModeSelect").value = SETTINGS.openMode === "background" ? "background" : "tab";
  $("tglRenotify").checked = SETTINGS.renotifyOnUpdate !== false;
  $("tglConfirm").checked = SETTINGS.confirmDismiss !== false;
  $("tglFeedLabel").checked = SETTINGS.showFeedLabel !== false;
  $("tglRelative").checked = SETTINGS.relativeTime !== false;
  $("sortSelect").value = ["newest", "oldest", "feed", "title"].includes(SETTINGS.sort) ? SETTINGS.sort : "newest";
  $("kindFilter").value = ["all", "new", "edited"].includes(SETTINGS.filterKind) ? SETTINGS.filterKind : "all";

  const repoInput = $("updateRepoInput");
  if (document.activeElement !== repoInput) repoInput.value = SETTINGS.updateRepo || DEFAULTS.updateRepo;
  $("updateChannelSelect").value = SETTINGS.updateChannel === "stable" ? "stable" : "prerelease";
  $("updateHoursSelect").value = String(
    UPDATE_HOURS.includes(Number(SETTINGS.updateCheckHours)) ? Number(SETTINGS.updateCheckHours) : 12
  );
}

async function pushSettings(patch) {
  SETTINGS = Object.assign({}, SETTINGS, patch);
  applySettings();
  queueRender();
  const result = await send("SET_SETTINGS", { patch });
  if (!result.ok) report("Settings: " + result.error);
  else if (result.settings) { SETTINGS = result.settings; applySettings(); }
}

function renderAlertSummary() {
  const globalOn = SETTINGS.renotifyOnUpdate !== false;
  const overrides = STATE.feeds.filter((f) => EDIT_MODES.includes(f.editAlerts) && f.editAlerts !== "inherit");
  const forcedOn = overrides.filter((f) => f.editAlerts === "on").length;
  const forcedOff = overrides.filter((f) => f.editAlerts === "off").length;

  $("renotifyHint").textContent = globalOn
    ? "On by default — edited items come back as new signals"
    : "Off by default — edits are tracked silently, no badge";

  $("overrideHint").textContent = overrides.length
    ? `${forcedOn} forced on · ${forcedOff} muted · ${STATE.feeds.length - overrides.length} on auto`
    : STATE.feeds.length
      ? `All ${STATE.feeds.length} feed${STATE.feeds.length === 1 ? "" : "s"} follow the global setting`
      : "Add a feed to configure it";

  $("btnMuteAllEdits").disabled = STATE.feeds.length === 0;
}

function renderUpdateUi() {
  UPDATE_STATE = deriveUpdateState();

  const banner = $("updateBanner");
  const status = $("updateStatus");
  const hidden = SETTINGS.updateDismissed === UPDATE.tag;
  const channel = SETTINGS.updateChannel === "stable" ? "stable only" : "incl. pre-releases";
  const installedLabel = UPDATE.installedTag ? prettyTag(UPDATE.installedTag) : "v" + CURRENT_VERSION;
  const preCount = (UPDATE.releases || []).filter((r) => r.prerelease).length;

  if (UPDATE_STATE === "error") {
    banner.hidden = true;
    status.textContent = `${installedLabel} · ${UPDATE.error}`;
    return;
  }

  if (UPDATE_STATE === "newer" || UPDATE_STATE === "unknown-build") {
    banner.hidden = hidden;
    $("updateBannerText").textContent = "";
    $("updateBannerText").append(
      UPDATE_STATE === "newer" ? "Update ready " : "Pre-release build ",
      el("b", { text: prettyTag(UPDATE.tag) }),
      UPDATE.prerelease ? " · pre-release" : ""
    );
    status.textContent = UPDATE_STATE === "newer"
      ? `${installedLabel} → ${prettyTag(UPDATE.tag)} · ${channel}`
      : `${installedLabel} · same base as ${prettyTag(UPDATE.tag)} — stamp your build in the assistant`;
    return;
  }

  banner.hidden = true;
  if (!UPDATE.tag) {
    status.textContent = `${installedLabel} · no releases found · ${channel}`;
    return;
  }
  status.textContent = UPDATE_STATE === "older"
    ? `${installedLabel} · target ${prettyTag(UPDATE.tag)} is older · ${channel}`
    : `${installedLabel} · up to date · ${preCount} pre-release(s) seen · checked ${relTime(UPDATE.checkedAt)}`;
}

/* ------------------------------------------------------------------ rendering */

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const active = document.activeElement;
    if (active && active.classList && (active.classList.contains("feed-name-input") || active.id === "updateRepoInput")) {
      renderDeferred = true;
      return;
    }
    render();
  });
}

function flushDeferred() {
  if (!renderDeferred) return;
  renderDeferred = false;
  queueRender();
}

function render() {
  renderFilterOptions();
  renderInbox();
  renderFeeds();
  renderCounts();
  renderAlertSummary();
  renderUpdateUi();
  renderStats();
  renderFooter();
}

function renderCounts() {
  const unread = unreadItems().length;
  const pill = $("brandUnread");
  pill.textContent = unread > 99 ? "99+" : String(unread);
  pill.dataset.zero = unread ? "0" : "1";
  $("tabInboxCount").textContent = String(unread);
  $("tabFeedsCount").textContent = String(STATE.feeds.length);
  $("btnDismissAll").disabled = unread === 0;
}

function renderFilterOptions() {
  const signature = STATE.feeds.map((f) => f.url + "|" + f.name).join("~");
  if (signature === filterSignature) return;
  filterSignature = signature;

  const select = $("feedFilter");
  const previous = SETTINGS.filterFeed || "all";
  select.textContent = "";
  select.append(el("option", { value: "all", text: "All feeds" }));
  for (const feed of STATE.feeds) {
    select.append(el("option", { value: feed.url, text: feed.name || hostOf(feed.url) }));
  }
  select.value = STATE.feeds.some((f) => f.url === previous) ? previous : "all";
  SETTINGS.filterFeed = select.value;
}

function emptyBlock(kind) {
  const wave = el("div");
  wave.innerHTML = ICONS.wave;

  if (kind === "nofeeds") {
    return el("div", { class: "empty" }, wave,
      el("h4", { text: "No signals yet" }),
      el("p", { text: "Add an RSS or Atom feed URL and RSSuperx will watch it for you." }),
      el("button", { class: "btn primary", id: "emptyAdd", text: "Add your first feed" }));
  }
  if (kind === "nomatch") {
    return el("div", { class: "empty" }, wave,
      el("h4", { text: "No matches" }),
      el("p", { text: "Try a different search term, feed or kind filter." }));
  }
  return el("div", { class: "empty" }, wave,
    el("h4", { text: "All clear" }),
    el("p", { text: "Nothing new right now. Fresh items and edits will land here automatically." }));
}

function buildCard(item, index) {
  const isUpdate = item.kind === "update";
  const target = safeUrl(item.link || item.feedUrl);
  const summary = (item.summary || "").trim();
  const source = feedName(item.feedUrl);

  const row = el("li", { class: "item" + (isUpdate ? " is-update" : ""), "data-id": item.id });
  row.style.animationDelay = Math.min(index * 14, 180) + "ms";

  const hit = el("a", {
    class: "hit", href: target || "#", "data-act": "open",
    title: timeTooltip(item), "aria-label": "Open: " + (item.title || "Untitled item")
  });

  const head = el("div", { class: "head" });
  if (isUpdate) head.append(el("span", { class: "kind", text: "edited" }));
  head.append(el("h3", { class: "title", text: item.title || "Untitled item" }));

  const foot = el("div", { class: "foot" });
  if (SETTINGS.showFeedLabel) {
    foot.append(el("span", { class: "src", text: source }), el("span", { class: "sep", text: "·" }));
  }
  foot.append(
    el("span", { class: "when", text: timeLabel(itemTime(item)) }),
    el("span", { class: "jump" }, icon("jump"))
  );

  const body = el("div", { class: "body" }, head);
  if (summary) body.append(el("p", { class: "summary", text: summary }));
  body.append(foot);

  const buttons = [];
  if (isUpdate) {
    buttons.push(el("button", {
      class: "mini mute", "data-act": "mute-edits",
      title: "Stop edit alerts for " + source, "aria-label": "Stop edit alerts for " + source
    }, icon("bellOff")));
  }
  buttons.push(el("button", { class: "mini", "data-act": "info", title: "Full summary & exact timestamps", "aria-label": "Details" }, icon("info")));
  buttons.push(el("button", { class: "mini x", "data-act": "dismiss", title: "Dismiss without opening", "aria-label": "Dismiss" }, icon("close")));

  row.append(hit, body, el("div", { class: "acts" }, buttons));
  return row;
}

function renderInbox() {
  const list = $("itemList");
  const emptyHost = $("inboxEmpty");
  const query = $("searchInput").value.trim().toLowerCase();
  const filter = $("feedFilter").value;

  const allUnread = unreadItems();
  const editedCount = allUnread.filter((i) => i.kind === "update").length;

  const kindSelect = $("kindFilter");
  kindSelect.hidden = editedCount === 0;
  if (editedCount === 0 && SETTINGS.filterKind === "edited") {
    SETTINGS.filterKind = "all";
    kindSelect.value = "all";
    void send("SET_SETTINGS", { patch: { filterKind: "all" } });
  }
  const kind = kindSelect.hidden ? "all" : SETTINGS.filterKind;

  let items = allUnread;
  if (filter !== "all") items = items.filter((i) => i.feedUrl === filter);
  if (kind === "new") items = items.filter((i) => i.kind !== "update");
  if (kind === "edited") items = items.filter((i) => i.kind === "update");
  if (query) {
    items = items.filter((i) =>
      (i.title || "").toLowerCase().includes(query) ||
      feedName(i.feedUrl).toLowerCase().includes(query) ||
      (i.summary || "").toLowerCase().includes(query));
  }

  const sort = $("sortSelect").value;
  items = items.slice().sort((a, b) => {
    if (sort === "oldest") return itemTime(a) - itemTime(b);
    if (sort === "title") return (a.title || "").localeCompare(b.title || "");
    if (sort === "feed") {
      const byFeed = feedName(a.feedUrl).localeCompare(feedName(b.feedUrl));
      return byFeed !== 0 ? byFeed : itemTime(b) - itemTime(a);
    }
    return itemTime(b) - itemTime(a);
  });

  const scroller = list.parentElement;
  const scrollTop = scroller ? scroller.scrollTop : 0;

  list.textContent = "";
  emptyHost.textContent = "";
  emptyHost.hidden = true;

  if (!items.length) {
    emptyHost.hidden = false;
    const filtered = query || filter !== "all" || kind !== "all";
    emptyHost.append(emptyBlock(!STATE.feeds.length ? "nofeeds" : filtered ? "nomatch" : "clear"));
    const addBtn = $("emptyAdd");
    if (addBtn) addBtn.addEventListener("click", () => { switchTab("feeds"); $("feedUrl").focus(); });
    return;
  }

  const fragment = document.createDocumentFragment();
  items.slice(0, 150).forEach((item, index) => fragment.append(buildCard(item, index)));
  list.append(fragment);

  if (scroller) scroller.scrollTop = scrollTop;
}

function buildFeedCard(feed, index, counts) {
  const status = STATE.status[feed.url] || {};
  const dotClass = status.ok === true ? "ok" : status.ok === false ? "bad" : "";
  const tip = (status.message || "Not checked yet") +
    (status.lastChecked ? "\nLast checked: " + new Date(status.lastChecked).toLocaleString() : "");

  const mode = editModeOf(feed.url);
  const active = editsActive(feed.url);
  const newCount = counts.new[feed.url] || 0;
  const editCount = counts.edit[feed.url] || 0;

  const row = el("li", { class: "feed" + (mode === "off" ? " muted-edits" : ""), "data-url": feed.url });
  row.style.animationDelay = Math.min(index * 12, 160) + "ms";

  const top = el("div", { class: "feed-top" },
    el("span", { class: "dot " + dotClass, title: tip }),
    el("div", { class: "stack" },
      el("input", {
        class: "feed-name-input", type: "text", value: feed.name || "",
        placeholder: hostOf(feed.url), "aria-label": "Feed name"
      }),
      el("span", { class: "url", title: feed.url, text: feed.url })));

  const seg = el("div", {
    class: "seg", "data-mode": mode, role: "group",
    "aria-label": "Edit alerts for " + (feed.name || hostOf(feed.url))
  });
  for (const value of EDIT_MODES) {
    seg.append(el("button", {
      class: "seg-btn", "data-act": "edit-mode", "data-mode": value,
      "aria-pressed": String(mode === value), title: MODE_TITLE[value], text: MODE_LABEL[value]
    }));
  }

  const bell = el("span", {
    class: "bell " + (active ? "on" : "off"),
    title: active ? "Edit alerts are active for this feed" : "Edit alerts are silenced for this feed"
  }, icon(active ? "bell" : "bellOff"));

  const bottom = el("div", { class: "feed-bottom" },
    el("span", { class: "tag " + (newCount ? "new" : "zero"), text: newCount + " new" }),
    el("span", {
      class: "tag " + (editCount ? "edit" : "zero") + (active ? "" : " off"),
      title: active ? editCount + " edited items waiting" : "Edit alerts silenced — edits are still tracked",
      text: editCount + " edited"
    }),
    el("div", { class: "feed-tools" }, bell, seg,
      el("button", { class: "btn tiny", "data-act": "remove", text: "Remove" })));

  row.append(top, bottom);
  return row;
}

function renderFeeds() {
  const list = $("feedList");
  const emptyHost = $("feedsEmpty");
  const query = $("feedSearch").value.trim().toLowerCase();

  const counts = { new: {}, edit: {} };
  for (const item of unreadItems()) {
    const bucket = item.kind === "update" ? counts.edit : counts.new;
    bucket[item.feedUrl] = (bucket[item.feedUrl] || 0) + 1;
  }

  let feeds = STATE.feeds.slice();
  if (query) feeds = feeds.filter((f) => (f.name || "").toLowerCase().includes(query) || f.url.toLowerCase().includes(query));

  list.textContent = "";
  emptyHost.textContent = "";
  emptyHost.hidden = true;

  if (!feeds.length) {
    emptyHost.hidden = false;
    emptyHost.append(el("div", { class: "empty" },
      el("h4", { text: STATE.feeds.length ? "No feeds match" : "Your library is empty" }),
      el("p", { text: STATE.feeds.length ? "Clear the filter to see every subscription." : "Paste a feed URL above. Leave the name blank and RSSuperx reads the feed title for you." })));
    return;
  }

  const fragment = document.createDocumentFragment();
  feeds.forEach((feed, index) => fragment.append(buildFeedCard(feed, index, counts)));
  list.append(fragment);
}

function renderStats() {
  $("statFeeds").textContent = String(STATE.feeds.length);
  $("statUnread").textContent = String(unreadItems().length);
  let seen = 0;
  for (const key in STATE.seen) seen += Array.isArray(STATE.seen[key]) ? STATE.seen[key].length : 0;
  $("statSeen").textContent = String(seen);

  chrome.storage.local.getBytesInUse(null).then(
    (bytes) => { $("statStorage").textContent = String(Math.max(1, Math.round(bytes / 1024))); },
    () => { $("statStorage").textContent = "—"; }
  );
}

function renderFooter() {
  const errors = STATE.feeds.filter((f) => (STATE.status[f.url] || {}).ok === false).length;
  const updates = unreadItems().filter((i) => i.kind === "update").length;
  const silenced = STATE.feeds.filter((f) => !editsActive(f.url)).length;
  const dot = $("statusDot");
  dot.className = "dot " + (errors ? "bad" : STATE.feeds.length ? "ok" : "");

  $("statusText").textContent = STATE.feeds.length
    ? `${STATE.feeds.length} feed${STATE.feeds.length === 1 ? "" : "s"} · ${unreadItems().length} new` +
      (updates ? ` · ${updates} edited` : "") +
      (silenced ? ` · ${silenced} muted` : "") +
      (errors ? ` · ${errors} failing` : "")
    : "No feeds subscribed";

  const interval = Number(SETTINGS.checkIntervalMinutes) || 5;
  if (!STATE.feeds.length || !STATE.lastCheckAt) { $("nextCheck").textContent = "idle"; return; }
  const remaining = STATE.lastCheckAt + interval * 60000 - Date.now();
  if (remaining <= 0) { $("nextCheck").textContent = "due now"; return; }
  const m = Math.floor(remaining / 60000);
  const s = Math.floor((remaining % 60000) / 1000);
  $("nextCheck").textContent = `next in ${m}:${String(s).padStart(2, "0")}`;
}

/* -------------------------------------------------------------------- tabs */

function switchTab(name) {
  activeTab = name;
  for (const tab of document.querySelectorAll(".tab")) {
    tab.setAttribute("aria-selected", String(tab.dataset.tab === name));
  }
  for (const panel of document.querySelectorAll(".panel")) {
    panel.classList.toggle("is-active", panel.id === "panel" + name.charAt(0).toUpperCase() + name.slice(1));
  }
}

/* ------------------------------------------------------------------ overlays */

function confirmDialog(title, body, okLabel, danger) {
  return new Promise((resolve) => {
    const layer = $("confirmLayer");
    $("confirmTitle").textContent = title;
    $("confirmBody").textContent = body;
    const ok = $("btnConfirmOk");
    const cancel = $("btnConfirmCancel");
    ok.textContent = okLabel || "Confirm";
    ok.className = "btn " + (danger ? "danger" : "primary");
    layer.hidden = false;
    ok.focus();

    const finish = (value) => {
      layer.hidden = true;
      ok.removeEventListener("click", onOk);
      cancel.removeEventListener("click", onCancel);
      layer.removeEventListener("click", onBackdrop);
      document.removeEventListener("keydown", onKey, true);
      resolve(value);
    };
    const onOk = () => finish(true);
    const onCancel = () => finish(false);
    const onBackdrop = (e) => { if (e.target === layer) finish(false); };
    const onKey = (e) => { if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); finish(false); } };

    ok.addEventListener("click", onOk);
    cancel.addEventListener("click", onCancel);
    layer.addEventListener("click", onBackdrop);
    document.addEventListener("keydown", onKey, true);
  });
}

function showToast(message, snapshot) {
  const toast = $("toast");
  $("toastText").textContent = message;
  undoSnapshot = snapshot || null;
  $("btnUndo").hidden = !snapshot;
  toast.hidden = false;

  const bar = toast.querySelector(".bar");
  bar.style.animation = "none";
  void bar.offsetWidth;
  bar.style.animation = "drain 10s linear forwards";

  clearTimeout(undoTimer);
  undoTimer = setTimeout(hideToast, 10000);
}

function hideToast() {
  clearTimeout(undoTimer);
  $("toast").hidden = true;
  undoSnapshot = null;
}

async function snapshot() {
  const { state } = await chrome.storage.local.get("state");
  return state ? JSON.parse(JSON.stringify(state)) : null;
}

function openDrawer(item) {
  drawerItem = item;
  $("drawerTitle").textContent = item.title || "Untitled item";
  $("drawerMeta").textContent =
    feedName(item.feedUrl) + " · " + hostOf(item.link || item.feedUrl) +
    (item.kind === "update" ? " · edited since you first saw it" : "");

  const dates = $("drawerDates");
  dates.textContent = "";
  dates.append(
    el("div", {}, el("span", { text: "Received by RSSuperx" }), el("b", { text: absolute(item.addedAt) })),
    el("div", {}, el("span", { text: "Feed pubDate" }), el("b", { text: absolute(item.publishedAt) }))
  );

  const mute = $("btnDrawerMute");
  mute.hidden = item.kind !== "update";
  mute.textContent = editsActive(item.feedUrl) ? "Mute edits for this feed" : "Unmute edits for this feed";

  $("drawerSummary").textContent = item.summary || "This feed did not include a summary. Open the item to read it in full.";
  $("drawer").hidden = false;
  $("btnDrawerOpen").focus();
}

function closeDrawer() {
  $("drawer").hidden = true;
  drawerItem = null;
}

/* ------------------------------------------------------------------ actions */

async function openItem(item) {
  const target = safeUrl(item.link || item.feedUrl);
  if (!target) {
    report("Blocked a non-http link from this feed: " + String(item.link || "").slice(0, 120));
    return;
  }
  await send("MARK_READ", { id: item.id });
  try {
    await chrome.tabs.create({ url: target, active: SETTINGS.openMode !== "background" });
  } catch (error) {
    report("Could not open link: " + ((error && error.message) || error));
  }
  await refresh();
}

async function clearInBackground(item) {
  await send("MARK_READ", { id: item.id });
  await refresh();
}

async function dismissItem(item) {
  const before = await snapshot();
  await send("DISMISS_ITEM", { id: item.id });
  await refresh();
  showToast("Item dismissed.", before);
}

async function setEditMode(url, mode) {
  const before = await snapshot();
  const result = await send("SET_FEED_EDIT_ALERTS", { url, mode });
  if (!result.ok) { report("Edit alerts: " + (result.error || "unknown error")); return; }
  await refresh();
  const name = feedName(url);
  const message =
    mode === "off" ? `Edit alerts muted for ${name}.` :
    mode === "on" ? `Edit alerts always on for ${name}.` :
    `${name} follows the global setting.`;
  showToast(message, before);
}

async function muteAllEdits() {
  if (!STATE.feeds.length) return;
  const ok = await confirmDialog(
    "Mute edit alerts everywhere?",
    `All ${STATE.feeds.length} feed${STATE.feeds.length === 1 ? "" : "s"} will be set to Off. New items still arrive normally, and edits keep being tracked silently.`,
    "Mute all", true);
  if (!ok) return;

  const before = await snapshot();
  for (const feed of STATE.feeds) await send("SET_FEED_EDIT_ALERTS", { url: feed.url, mode: "off" });
  await refresh();
  showToast("Edit alerts muted on every feed.", before);
}

async function dismissAll() {
  const count = unreadItems().length;
  if (!count) return;
  if (SETTINGS.confirmDismiss) {
    const ok = await confirmDialog(
      "Dismiss all new items?",
      `${count} item${count === 1 ? "" : "s"} will be marked as read. They stay in your seen history, so they will not come back unless the feed edits them.`,
      "Dismiss all");
    if (!ok) return;
  }
  const before = await snapshot();
  await send("MARK_ALL_READ");
  await refresh();
  showToast(`${count} item${count === 1 ? "" : "s"} dismissed.`, before);
}

async function addFeed() {
  const urlInput = $("feedUrl");
  const nameInput = $("feedName");
  const errorBox = $("feedError");
  const button = $("btnAddFeed");
  const url = urlInput.value.trim();

  errorBox.textContent = "";
  if (!url) { errorBox.textContent = "Paste a feed URL first."; urlInput.focus(); return; }

  button.disabled = true;
  button.textContent = "Adding…";
  const result = await send("ADD_FEED", { url, name: nameInput.value.trim() });
  button.disabled = false;
  button.textContent = "Add";

  if (!result.ok) { errorBox.textContent = result.error || "Could not add this feed."; return; }

  urlInput.value = "";
  nameInput.value = "";
  await refresh();
  showToast(`Subscribed to ${result.name}.`);
}

async function removeFeed(url) {
  const name = feedName(url);
  const ok = await confirmDialog("Remove this feed?", `${name}\n${url}\n\nYou will stop receiving updates from it.`, "Remove", true);
  if (!ok) return;
  const before = await snapshot();
  await send("REMOVE_FEED", { url });
  await refresh();
  showToast(`Removed ${name}.`, before);
}

async function checkNow(button) {
  button.classList.add("spin");
  button.disabled = true;
  const result = await send("CHECK_NOW");
  button.classList.remove("spin");
  button.disabled = false;
  await refresh();

  if (!result.ok) showToast("Check failed: " + (result.error || "unknown error"));
  else if (result.skipped) showToast("A check is already running.");
  else if (!result.checked) showToast("Add a feed first.");
  else {
    const edited = result.updated ? ` · ${result.updated} edited` : "";
    const muted = result.suppressed ? ` · ${result.suppressed} muted` : "";
    showToast(`Checked ${result.checked} feed${result.checked === 1 ? "" : "s"} · ${result.added} new${edited}${muted} · ${result.errors} failing.`);
  }
}

async function checkUpdateNow() {
  const button = $("btnCheckUpdate");
  button.disabled = true;
  button.textContent = "Checking…";
  const result = await send("CHECK_UPDATE");
  button.disabled = false;
  button.textContent = "Check";

  if (result && result.info) UPDATE = result.info;
  renderUpdateUi();

  if (!result || !result.ok) showToast("Update check failed: " + ((result && result.error) || "unknown error"));
  else if (UPDATE_STATE === "newer") showToast(`${prettyTag(UPDATE.tag)} is available.`);
  else if (UPDATE_STATE === "unknown-build") showToast("Same base version — stamp your installed build in the assistant.");
  else showToast("RSSuperx is up to date.");
}

async function openAssistant() {
  await send("OPEN_UPDATE_PAGE");
  window.close();
}

async function exportBackup() {
  try {
    const { state, settings, update } = await chrome.storage.local.get(["state", "settings", "update"]);
    const safe = state || {};
    const feeds = Array.isArray(safe.feeds) ? safe.feeds : [];
    const seen = {};
    const rev = {};

    for (const feed of feeds) {
      const list = safe.seen && Array.isArray(safe.seen[feed.url]) ? safe.seen[feed.url] : [];
      seen[feed.url] = list.slice(-MAX_SEEN);
      rev[feed.url] = (safe.rev && safe.rev[feed.url]) || {};
    }

    const backup = {
      app: "RSSuperx", version: 8, exportedAt: new Date().toISOString(),
      state: { feeds, seen, rev },
      settings: settings || {},
      installedTag: (update && update.installedTag) || ""
    };

    const blob = new Blob([JSON.stringify(backup, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const link = el("a", { href: url, download: `rssuperx-backup-${new Date().toISOString().slice(0, 10)}.json` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
    showToast(`Exported ${feeds.length} feed${feeds.length === 1 ? "" : "s"}.`);
  } catch (error) {
    report("Export failed: " + ((error && error.message) || error));
  }
}

async function importBackup(file) {
  try {
    const parsed = JSON.parse(await file.text());
    const source = parsed && parsed.state ? parsed.state : parsed;
    if (!source || !Array.isArray(source.feeds)) throw new Error("This file does not contain a feed list.");

    const feeds = source.feeds
      .map((f) => (typeof f === "string" ? { url: f, name: "", addedAt: 0, editAlerts: "inherit" } : f))
      .filter((f) => f && typeof f.url === "string" && f.url)
      .map((f) => ({
        url: f.url,
        name: typeof f.name === "string" ? f.name : "",
        addedAt: Number(f.addedAt) || 0,
        editAlerts: EDIT_MODES.includes(f.editAlerts) ? f.editAlerts : "inherit"
      }));

    const ok = await confirmDialog(
      "Replace your library?",
      `${feeds.length} feed${feeds.length === 1 ? "" : "s"} will be imported. Your current feeds and seen history will be replaced. You can undo right after.`,
      "Import", true);
    if (!ok) return;

    const before = await snapshot();
    const seen = {};
    const rev = {};
    for (const feed of feeds) {
      const list = source.seen && Array.isArray(source.seen[feed.url]) ? source.seen[feed.url] : [];
      seen[feed.url] = list.slice(-MAX_SEEN);
      rev[feed.url] = (source.rev && typeof source.rev[feed.url] === "object" && source.rev[feed.url]) || {};
    }

    await chrome.storage.local.set({
      state: { initialized: true, feeds, items: [], seen, rev, status: {}, meta: {}, lastCheckAt: 0 }
    });

    if (parsed.settings && typeof parsed.settings === "object") await pushSettings(parsed.settings);
    if (typeof parsed.installedTag === "string" && parsed.installedTag) {
      await send("SET_INSTALLED_TAG", { tag: parsed.installedTag });
    }

    await send("UPDATE_BADGE");
    await refresh();
    showToast(`Imported ${feeds.length} feed${feeds.length === 1 ? "" : "s"}.`, before);
  } catch (error) {
    report("Import failed: " + ((error && error.message) || error));
  }
}

async function resetEverything() {
  const ok = await confirmDialog(
    "Reset everything?",
    "All feeds, new items, seen history and edit fingerprints will be erased. Your appearance settings stay. You can undo right after.",
    "Reset", true);
  if (!ok) return;
  const before = await snapshot();
  await send("RESET_ALL");
  await refresh();
  showToast("Library reset.", before);
}

async function undo() {
  if (!undoSnapshot) return;
  const payload = undoSnapshot;
  hideToast();
  await send("RESTORE_STATE", { state: payload });
  await refresh();
  showToast("Restored.");
}

/* -------------------------------------------------------------------- data */

function adoptState(raw) {
  const s = raw || {};
  STATE = {
    feeds: Array.isArray(s.feeds) ? s.feeds : [],
    items: Array.isArray(s.items) ? s.items : [],
    status: s.status && typeof s.status === "object" ? s.status : {},
    seen: s.seen && typeof s.seen === "object" ? s.seen : {},
    rev: s.rev && typeof s.rev === "object" ? s.rev : {},
    lastCheckAt: Number(s.lastCheckAt) || 0
  };
}

async function refresh() {
  const { state, settings, update } = await chrome.storage.local.get(["state", "settings", "update"]);
  adoptState(state);
  SETTINGS = Object.assign({}, DEFAULTS, settings || {});
  UPDATE = Object.assign({ releases: [] }, update || {});
  applySettings();
  render();
}

function itemFromEvent(event) {
  const row = event.target.closest(".item");
  if (!row) return null;
  return STATE.items.find((i) => i.id === row.dataset.id) || null;
}

/* ------------------------------------------------------------------ wiring */

function bind() {
  for (const tab of document.querySelectorAll(".tab")) {
    tab.addEventListener("click", () => switchTab(tab.dataset.tab));
  }

  $("btnCheck").addEventListener("click", (e) => checkNow(e.currentTarget));
  $("btnCheck2").addEventListener("click", () => checkNow($("btnCheck")));
  $("btnExport").addEventListener("click", exportBackup);
  $("btnExport2").addEventListener("click", exportBackup);
  $("btnImport").addEventListener("click", () => $("importFile").click());
  $("btnImport2").addEventListener("click", () => $("importFile").click());
  $("importFile").addEventListener("change", async (e) => {
    const file = e.target.files && e.target.files[0];
    e.target.value = "";
    if (file) await importBackup(file);
  });

  $("btnDismissAll").addEventListener("click", dismissAll);
  $("btnMuteAllEdits").addEventListener("click", muteAllEdits);
  $("btnGoFeeds").addEventListener("click", () => switchTab("feeds"));
  $("btnAddFeed").addEventListener("click", addFeed);
  $("feedUrl").addEventListener("keydown", (e) => { if (e.key === "Enter") addFeed(); });
  $("feedName").addEventListener("keydown", (e) => { if (e.key === "Enter") addFeed(); });
  $("btnReset").addEventListener("click", resetEverything);
  $("btnUndo").addEventListener("click", undo);

  $("btnUpdateOpen").addEventListener("click", openAssistant);
  $("btnOpenAssistant").addEventListener("click", openAssistant);
  $("btnCheckUpdate").addEventListener("click", checkUpdateNow);
  $("btnUpdateDismiss").addEventListener("click", async () => {
    await send("DISMISS_UPDATE", { tag: UPDATE.tag || "" });
    await refresh();
    showToast("Hidden until the next release.");
  });

  $("updateRepoInput").addEventListener("change", (e) => pushSettings({ updateRepo: e.target.value.trim() }));
  $("updateRepoInput").addEventListener("blur", flushDeferred);
  $("updateChannelSelect").addEventListener("change", (e) => pushSettings({ updateChannel: e.target.value }));
  $("updateHoursSelect").addEventListener("change", (e) => pushSettings({ updateCheckHours: Number(e.target.value) }));

  $("searchInput").addEventListener("input", queueRender);
  $("feedSearch").addEventListener("input", queueRender);
  $("feedFilter").addEventListener("change", (e) => pushSettings({ filterFeed: e.target.value }));
  $("kindFilter").addEventListener("change", (e) => pushSettings({ filterKind: e.target.value }));
  $("sortSelect").addEventListener("change", (e) => pushSettings({ sort: e.target.value }));

  $("themeSelect").addEventListener("change", (e) => pushSettings({ theme: e.target.value }));
  $("densitySelect").addEventListener("change", (e) => pushSettings({ density: e.target.value }));
  $("intervalSelect").addEventListener("change", (e) => pushSettings({ checkIntervalMinutes: Number(e.target.value) }));
  $("timeSourceSelect").addEventListener("change", (e) => pushSettings({ timeSource: e.target.value }));
  $("openModeSelect").addEventListener("change", (e) => pushSettings({ openMode: e.target.value }));
  $("tglRenotify").addEventListener("change", (e) => pushSettings({ renotifyOnUpdate: e.target.checked }));
  $("tglConfirm").addEventListener("change", (e) => pushSettings({ confirmDismiss: e.target.checked }));
  $("tglFeedLabel").addEventListener("change", (e) => pushSettings({ showFeedLabel: e.target.checked }));
  $("tglRelative").addEventListener("change", (e) => pushSettings({ relativeTime: e.target.checked }));

  $("itemList").addEventListener("click", async (event) => {
    const trigger = event.target.closest("[data-act]");
    if (!trigger) return;
    const item = itemFromEvent(event);
    if (!item) return;
    const action = trigger.dataset.act;

    if (action === "open") {
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) { await clearInBackground(item); return; }
      event.preventDefault();
      await openItem(item);
      return;
    }
    event.preventDefault();
    if (action === "dismiss") await dismissItem(item);
    else if (action === "info") openDrawer(item);
    else if (action === "mute-edits") await setEditMode(item.feedUrl, "off");
  });

  $("itemList").addEventListener("auxclick", async (event) => {
    if (event.button !== 1) return;
    if (!event.target.closest('a[data-act="open"]')) return;
    const item = itemFromEvent(event);
    if (item) await clearInBackground(item);
  });

  $("itemList").addEventListener("keydown", async (event) => {
    if (event.key !== " " && event.key !== "Spacebar") return;
    if (!event.target.closest('a[data-act="open"]')) return;
    event.preventDefault();
    const item = itemFromEvent(event);
    if (item) await openItem(item);
  });

  $("feedList").addEventListener("click", async (event) => {
    const trigger = event.target.closest("[data-act]");
    if (!trigger) return;
    const url = trigger.closest(".feed").dataset.url;
    if (trigger.dataset.act === "remove") { await removeFeed(url); return; }
    if (trigger.dataset.act === "edit-mode") {
      const mode = trigger.dataset.mode;
      if (mode !== editModeOf(url)) await setEditMode(url, mode);
    }
  });

  $("feedList").addEventListener("change", async (event) => {
    if (!event.target.classList.contains("feed-name-input")) return;
    const url = event.target.closest(".feed").dataset.url;
    const name = event.target.value.trim();
    const feed = feedOf(url);
    if (feed) feed.name = name;
    const result = await send("RENAME_FEED", { url, name });
    if (!result.ok) report("Rename: " + result.error);
    filterSignature = "";
    queueRender();
  });

  $("feedList").addEventListener("keydown", (event) => {
    if (event.key === "Enter" && event.target.classList.contains("feed-name-input")) event.target.blur();
  });
  $("feedList").addEventListener("focusout", () => setTimeout(flushDeferred, 0));

  $("btnDrawerClose").addEventListener("click", closeDrawer);
  $("drawer").addEventListener("click", (e) => { if (e.target === $("drawer")) closeDrawer(); });
  $("btnDrawerOpen").addEventListener("click", async () => {
    const item = drawerItem; closeDrawer(); if (item) await openItem(item);
  });
  $("btnDrawerDismiss").addEventListener("click", async () => {
    const item = drawerItem; closeDrawer(); if (item) await dismissItem(item);
  });
  $("btnDrawerMute").addEventListener("click", async () => {
    const item = drawerItem; closeDrawer();
    if (item) await setEditMode(item.feedUrl, editsActive(item.feedUrl) ? "off" : "on");
  });
  $("btnDrawerCopy").addEventListener("click", async () => {
    if (!drawerItem) return;
    try {
      await navigator.clipboard.writeText(drawerItem.link || drawerItem.feedUrl);
      $("btnDrawerCopy").textContent = "Copied";
      setTimeout(() => { $("btnDrawerCopy").textContent = "Copy link"; }, 1400);
    } catch { report("Clipboard is unavailable in this context."); }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      if (!$("drawer").hidden) closeDrawer();
      else if (!$("toast").hidden) hideToast();
      return;
    }
    const active = document.activeElement;
    const typing = active && /^(INPUT|SELECT|TEXTAREA)$/.test(active.tagName);
    if (event.key === "/" && !typing) {
      event.preventDefault();
      switchTab("inbox");
      $("searchInput").focus();
    }
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) { SETTINGS = Object.assign({}, DEFAULTS, changes.settings.newValue || {}); applySettings(); }
    if (changes.state) adoptState(changes.state.newValue);
    if (changes.update) UPDATE = Object.assign({ releases: [] }, changes.update.newValue || {});
    queueRender();
  });

  ticker = setInterval(renderFooter, 1000);
  window.addEventListener("unload", () => clearInterval(ticker));
}

(async function init() {
  try {
    bind();
    await refresh();

    const notice = await send("CONSUME_UPDATE_NOTICE");
    if (notice && notice.version) showToast(`Updated to ${prettyTag(notice.version)}. Running the new build.`);

    if (!UPDATE.checkedAt) void checkUpdateNow();
  } catch (error) {
    report("Init: " + ((error && error.message) || error));
  }
})();
