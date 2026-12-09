/* RSSuperx — popup */

const MAX_SEEN = 600;
const THEMES = ["black", "dim", "light", "terminal"];
const INTERVALS = [1, 5, 15, 30, 60];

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
  filterFeed: "all"
};

const ICONS = {
  info: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><path d="M12 11.2v5"/><path d="M12 7.7v.7"/></svg>',
  close: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"><path d="M6.5 6.5l11 11M17.5 6.5l-11 11"/></svg>',
  jump: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M7 17L17 7"/><path d="M9.5 7H17v7.5"/></svg>',
  wave: '<svg viewBox="0 0 120 60" fill="none" stroke="currentColor" stroke-width="4" stroke-linecap="round"><path d="M18 46a26 26 0 0 1 26-26" opacity=".85"/><path d="M18 26a46 46 0 0 1 46 46" opacity=".45"/><circle cx="18" cy="46" r="6" fill="currentColor" stroke="none"/></svg>'
};

let STATE = { feeds: [], items: [], status: {}, seen: {}, rev: {}, lastCheckAt: 0 };
let SETTINGS = Object.assign({}, DEFAULTS);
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

/* Literal, developer-authored markup only — never feed data. */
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
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function feedName(url) {
  const feed = STATE.feeds.find((f) => f.url === url);
  return (feed && feed.name) || hostOf(url);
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
}

async function pushSettings(patch) {
  SETTINGS = Object.assign({}, SETTINGS, patch);
  applySettings();
  queueRender();
  const result = await send("SET_SETTINGS", { patch });
  if (!result.ok) report("Settings: " + result.error);
}

/* ------------------------------------------------------------------ rendering */

function queueRender() {
  if (renderQueued) return;
  renderQueued = true;
  requestAnimationFrame(() => {
    renderQueued = false;
    const active = document.activeElement;
    if (active && active.classList && active.classList.contains("feed-name-input")) {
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
    return el(
      "div",
      { class: "empty" },
      wave,
      el("h4", { text: "No signals yet" }),
      el("p", { text: "Add an RSS or Atom feed URL and RSSuperx will watch it for you." }),
      el("button", { class: "btn primary", id: "emptyAdd", text: "Add your first feed" })
    );
  }
  if (kind === "nomatch") {
    return el("div", { class: "empty" }, wave, el("h4", { text: "No matches" }), el("p", { text: "Try a different search term or feed filter." }));
  }
  return el("div", { class: "empty" }, wave, el("h4", { text: "All clear" }), el("p", { text: "Nothing new right now. Fresh items and edits will land here automatically." }));
}

function buildCard(item, index) {
  const isUpdate = item.kind === "update";
  const target = safeUrl(item.link || item.feedUrl);
  const summary = (item.summary || "").trim();

  const row = el("li", { class: "item" + (isUpdate ? " is-update" : ""), "data-id": item.id });
  row.style.animationDelay = Math.min(index * 14, 180) + "ms";

  /* Whole-card hit surface: a real anchor, so middle-click, ctrl-click
     and right-click → copy link all behave natively. */
  const hit = el("a", {
    class: "hit",
    href: target || "#",
    "data-act": "open",
    title: timeTooltip(item),
    "aria-label": "Open: " + (item.title || "Untitled item")
  });

  const head = el("div", { class: "head" });
  if (isUpdate) head.append(el("span", { class: "kind", text: "edited" }));
  head.append(el("h3", { class: "title", text: item.title || "Untitled item" }));

  const foot = el("div", { class: "foot" });
  if (SETTINGS.showFeedLabel) {
    foot.append(el("span", { class: "src", text: feedName(item.feedUrl) }), el("span", { class: "sep", text: "·" }));
  }
  foot.append(
    el("span", { class: "when", text: timeLabel(itemTime(item)) }),
    el("span", { class: "jump" }, icon("jump"))
  );

  const body = el("div", { class: "body" }, head);
  if (summary) body.append(el("p", { class: "summary", text: summary }));
  body.append(foot);

  const acts = el(
    "div",
    { class: "acts" },
    el("button", { class: "mini", "data-act": "info", title: "Full summary & exact timestamps", "aria-label": "Details" }, icon("info")),
    el("button", { class: "mini x", "data-act": "dismiss", title: "Dismiss without opening", "aria-label": "Dismiss" }, icon("close"))
  );

  row.append(hit, body, acts);
  return row;
}

function renderInbox() {
  const list = $("itemList");
  const emptyHost = $("inboxEmpty");
  const query = $("searchInput").value.trim().toLowerCase();
  const filter = $("feedFilter").value;

  let items = unreadItems();
  if (filter !== "all") items = items.filter((i) => i.feedUrl === filter);
  if (query) {
    items = items.filter(
      (i) =>
        (i.title || "").toLowerCase().includes(query) ||
        feedName(i.feedUrl).toLowerCase().includes(query) ||
        (i.summary || "").toLowerCase().includes(query)
    );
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

  const scrollTop = list.parentElement ? list.parentElement.scrollTop : 0;

  list.textContent = "";
  emptyHost.textContent = "";
  emptyHost.hidden = true;

  if (!items.length) {
    emptyHost.hidden = false;
    emptyHost.append(emptyBlock(!STATE.feeds.length ? "nofeeds" : query || filter !== "all" ? "nomatch" : "clear"));
    const addBtn = $("emptyAdd");
    if (addBtn) {
      addBtn.addEventListener("click", () => {
        switchTab("feeds");
        $("feedUrl").focus();
      });
    }
    return;
  }

  const fragment = document.createDocumentFragment();
  items.slice(0, 150).forEach((item, index) => fragment.append(buildCard(item, index)));
  list.append(fragment);

  if (list.parentElement) list.parentElement.scrollTop = scrollTop;
}

function renderFeeds() {
  const list = $("feedList");
  const emptyHost = $("feedsEmpty");
  const query = $("feedSearch").value.trim().toLowerCase();

  const counts = {};
  for (const item of unreadItems()) counts[item.feedUrl] = (counts[item.feedUrl] || 0) + 1;

  let feeds = STATE.feeds.slice();
  if (query) {
    feeds = feeds.filter((f) => (f.name || "").toLowerCase().includes(query) || f.url.toLowerCase().includes(query));
  }

  list.textContent = "";
  emptyHost.textContent = "";
  emptyHost.hidden = true;

  if (!feeds.length) {
    emptyHost.hidden = false;
    emptyHost.append(
      el(
        "div",
        { class: "empty" },
        el("h4", { text: STATE.feeds.length ? "No feeds match" : "Your library is empty" }),
        el("p", { text: STATE.feeds.length ? "Clear the filter to see every subscription." : "Paste a feed URL above. Leave the name blank and RSSuperx reads the feed title for you." })
      )
    );
    return;
  }

  feeds.forEach((feed, index) => {
    const status = STATE.status[feed.url] || {};
    const dotClass = status.ok === true ? "ok" : status.ok === false ? "bad" : "";
    const tip =
      (status.message || "Not checked yet") +
      (status.lastChecked ? "\nLast checked: " + new Date(status.lastChecked).toLocaleString() : "");

    const count = counts[feed.url] || 0;
    const row = el("li", { class: "feed", "data-url": feed.url });
    row.style.animationDelay = Math.min(index * 12, 160) + "ms";

    row.append(
      el("span", { class: "dot " + dotClass, title: tip }),
      el(
        "div",
        { class: "stack" },
        el("input", {
          class: "feed-name-input",
          type: "text",
          value: feed.name || "",
          placeholder: hostOf(feed.url),
          "aria-label": "Feed name"
        }),
        el("span", { class: "url", title: feed.url, text: feed.url })
      ),
      el("span", { class: "count" + (count ? "" : " zero"), title: count + " new", text: String(count) }),
      el("button", { class: "btn tiny", "data-act": "remove", text: "Remove" })
    );
    list.append(row);
  });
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
  const dot = $("statusDot");
  dot.className = "dot " + (errors ? "bad" : STATE.feeds.length ? "ok" : "");

  $("statusText").textContent = STATE.feeds.length
    ? `${STATE.feeds.length} feed${STATE.feeds.length === 1 ? "" : "s"} · ${unreadItems().length} new` +
      (updates ? ` · ${updates} edited` : "") +
      (errors ? ` · ${errors} failing` : "")
    : "No feeds subscribed";

  const interval = Number(SETTINGS.checkIntervalMinutes) || 5;
  if (!STATE.feeds.length || !STATE.lastCheckAt) {
    $("nextCheck").textContent = "idle";
    return;
  }
  const remaining = STATE.lastCheckAt + interval * 60000 - Date.now();
  if (remaining <= 0) {
    $("nextCheck").textContent = "due now";
  } else {
    const m = Math.floor(remaining / 60000);
    const s = Math.floor((remaining % 60000) / 1000);
    $("nextCheck").textContent = `next in ${m}:${String(s).padStart(2, "0")}`;
  }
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
    const onKey = (e) => {
      if (e.key === "Escape") { e.stopPropagation(); e.preventDefault(); finish(false); }
    };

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

async function dismissAll() {
  const count = unreadItems().length;
  if (!count) return;
  if (SETTINGS.confirmDismiss) {
    const ok = await confirmDialog(
      "Dismiss all new items?",
      `${count} item${count === 1 ? "" : "s"} will be marked as read. They stay in your seen history, so they will not come back unless the feed edits them.`,
      "Dismiss all"
    );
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
  if (!url) {
    errorBox.textContent = "Paste a feed URL first.";
    urlInput.focus();
    return;
  }

  button.disabled = true;
  button.textContent = "Adding…";
  const result = await send("ADD_FEED", { url, name: nameInput.value.trim() });
  button.disabled = false;
  button.textContent = "Add";

  if (!result.ok) {
    errorBox.textContent = result.error || "Could not add this feed.";
    return;
  }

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
    showToast(`Checked ${result.checked} feed${result.checked === 1 ? "" : "s"} · ${result.added} new${edited} · ${result.errors} failing.`);
  }
}

async function exportBackup() {
  try {
    const { state, settings } = await chrome.storage.local.get(["state", "settings"]);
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
      app: "RSSuperx",
      version: 5,
      exportedAt: new Date().toISOString(),
      state: { feeds, seen, rev },
      settings: settings || {}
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
      .map((f) => (typeof f === "string" ? { url: f, name: "", addedAt: 0 } : f))
      .filter((f) => f && typeof f.url === "string" && f.url);

    const ok = await confirmDialog(
      "Replace your library?",
      `${feeds.length} feed${feeds.length === 1 ? "" : "s"} will be imported. Your current feeds and seen history will be replaced. You can undo right after.`,
      "Import",
      true
    );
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

    if (parsed.settings && typeof parsed.settings === "object") {
      await pushSettings(parsed.settings);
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
    "Reset",
    true
  );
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
  const { state, settings } = await chrome.storage.local.get(["state", "settings"]);
  adoptState(state);
  SETTINGS = Object.assign({}, DEFAULTS, settings || {});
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
  $("btnAddFeed").addEventListener("click", addFeed);
  $("feedUrl").addEventListener("keydown", (e) => { if (e.key === "Enter") addFeed(); });
  $("feedName").addEventListener("keydown", (e) => { if (e.key === "Enter") addFeed(); });
  $("btnReset").addEventListener("click", resetEverything);
  $("btnUndo").addEventListener("click", undo);

  $("searchInput").addEventListener("input", queueRender);
  $("feedSearch").addEventListener("input", queueRender);
  $("feedFilter").addEventListener("change", (e) => pushSettings({ filterFeed: e.target.value }));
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
      /* Modifier-click: let the anchor open natively, still clear the card. */
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
        await clearInBackground(item);
        return;
      }
      event.preventDefault();
      await openItem(item);
      return;
    }

    event.preventDefault();
    if (action === "dismiss") await dismissItem(item);
    else if (action === "info") openDrawer(item);
  });

  $("itemList").addEventListener("auxclick", async (event) => {
    if (event.button !== 1) return;
    if (!event.target.closest('a[data-act="open"]')) return;
    const item = itemFromEvent(event);
    if (item) await clearInBackground(item);
  });

  $("itemList").addEventListener("keydown", async (event) => {
    if (event.key !== " " && event.key !== "Spacebar") return;
    const hit = event.target.closest('a[data-act="open"]');
    if (!hit) return;
    event.preventDefault();
    const item = itemFromEvent(event);
    if (item) await openItem(item);
  });

  $("feedList").addEventListener("click", async (event) => {
    const trigger = event.target.closest("[data-act]");
    if (!trigger || trigger.dataset.act !== "remove") return;
    await removeFeed(trigger.closest(".feed").dataset.url);
  });

  $("feedList").addEventListener("change", async (event) => {
    if (!event.target.classList.contains("feed-name-input")) return;
    const url = event.target.closest(".feed").dataset.url;
    const name = event.target.value.trim();
    const feed = STATE.feeds.find((f) => f.url === url);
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
    const item = drawerItem;
    closeDrawer();
    if (item) await openItem(item);
  });
  $("btnDrawerDismiss").addEventListener("click", async () => {
    const item = drawerItem;
    closeDrawer();
    if (item) await dismissItem(item);
  });
  $("btnDrawerCopy").addEventListener("click", async () => {
    if (!drawerItem) return;
    try {
      await navigator.clipboard.writeText(drawerItem.link || drawerItem.feedUrl);
      $("btnDrawerCopy").textContent = "Copied";
      setTimeout(() => { $("btnDrawerCopy").textContent = "Copy link"; }, 1400);
    } catch {
      report("Clipboard is unavailable in this context.");
    }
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
    if (changes.settings) {
      SETTINGS = Object.assign({}, DEFAULTS, changes.settings.newValue || {});
      applySettings();
    }
    if (changes.state) adoptState(changes.state.newValue);
    queueRender();
  });

  ticker = setInterval(renderFooter, 1000);
  window.addEventListener("unload", () => clearInterval(ticker));
}

(async function init() {
  try {
    bind();
    await refresh();
  } catch (error) {
    report("Init: " + ((error && error.message) || error));
  }
})();
