/* RSSuperx — background service worker */

const ALARM_NAME = "rss-check";

const DEFAULT_INTERVAL = 5;
const ALLOWED_INTERVALS = [1, 5, 15, 30, 60];

const MAX_ITEMS = 300;
const MAX_FETCH_ITEMS = 60;
const MAX_SEEN = 600;
const FETCH_TIMEOUT = 15000;
const CONCURRENCY = 3;

const EDIT_MODES = ["inherit", "on", "off"];

const DEFAULT_SETTINGS = {
  theme: "black",
  checkIntervalMinutes: DEFAULT_INTERVAL,
  density: "comfortable",
  openMode: "tab",
  timeSource: "discovered",
  renotifyOnUpdate: true,
  confirmDismiss: true,
  showFeedLabel: true,
  relativeTime: true,
  sort: "newest",
  filterFeed: "all",
  filterKind: "all"
};

const ALLOWED_THEMES = ["black", "dim", "light", "terminal"];

let checking = false;
const iconCache = new Map();

/* All state writes go through one queue so a check can never clobber a click. */
let lock = Promise.resolve();

function serialize(task) {
  const run = lock.then(task, task);
  lock = run.then(() => {}, () => {});
  return run;
}

async function mutate(fn) {
  return serialize(async () => {
    const state = await getState();
    const dirty = await fn(state);
    if (dirty !== false) await saveState(state);
    return state;
  });
}

/* ---------------------------------------------------------------- lifecycle */

void updateAction();

chrome.runtime.onInstalled.addListener(async () => {
  await migrateSeenIfNeeded();
  await mutate((state) => { state.initialized = true; });
  await syncAlarm();
  await updateAction();
});

chrome.runtime.onStartup.addListener(async () => {
  await syncAlarm();
  await updateAction();
  await checkFeeds();
});

chrome.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === ALARM_NAME) await checkFeeds();
});

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || !message.type) return;

  const routes = {
    ADD_FEED: () => addFeed(message.url, message.name),
    REMOVE_FEED: () => removeFeed(message.url),
    RENAME_FEED: () => renameFeed(message.url, message.name),
    SET_FEED_EDIT_ALERTS: () => setFeedEditAlerts(message.url, message.mode),
    MARK_READ: () => markRead(message.id),
    MARK_ALL_READ: () => markAllRead(),
    DISMISS_ITEM: () => markRead(message.id),
    CLEAR_ITEMS: () => clearItems(),
    CHECK_NOW: () => checkFeeds(),
    UPDATE_BADGE: async () => { await updateAction(); return { ok: true }; },
    SET_SETTINGS: () => setSettings(message.patch),
    SET_CHECK_INTERVAL: () => setSettings({ checkIntervalMinutes: message.minutes }),
    RESTORE_STATE: () => restoreState(message.state),
    RESET_ALL: () => resetAll()
  };

  const handler = routes[message.type];
  if (!handler) return;

  Promise.resolve()
    .then(handler)
    .then((result) => sendResponse(result || { ok: true }))
    .catch((error) => {
      console.error("RSSuperx route failed:", message.type, error);
      sendResponse({ ok: false, error: (error && error.message) || String(error) });
    });

  return true;
});

/* ------------------------------------------------------------------ storage */

function plainObject(value) {
  return value && typeof value === "object" && !Array.isArray(value) ? value : {};
}

function normalizeFeed(feed) {
  if (typeof feed === "string" && feed) {
    return { url: feed, name: "", addedAt: 0, editAlerts: "inherit" };
  }
  if (feed && typeof feed.url === "string" && feed.url) {
    return {
      url: feed.url,
      name: typeof feed.name === "string" ? feed.name : "",
      addedAt: Number(feed.addedAt) || 0,
      editAlerts: EDIT_MODES.includes(feed.editAlerts) ? feed.editAlerts : "inherit"
    };
  }
  return null;
}

async function getState() {
  const { state } = await chrome.storage.local.get("state");
  const s = plainObject(state);

  return {
    initialized: Boolean(s.initialized),
    feeds: Array.isArray(s.feeds) ? s.feeds.map(normalizeFeed).filter(Boolean) : [],
    items: Array.isArray(s.items) ? s.items.filter((i) => i && i.id && i.feedUrl) : [],
    seen: plainObject(s.seen),
    rev: plainObject(s.rev),
    status: plainObject(s.status),
    meta: plainObject(s.meta),
    lastCheckAt: Number(s.lastCheckAt) || 0
  };
}

async function saveState(state) {
  await chrome.storage.local.set({ state });
}

async function getSettings() {
  const { settings } = await chrome.storage.local.get("settings");
  return sanitizeSettings(Object.assign({}, DEFAULT_SETTINGS, plainObject(settings)));
}

function sanitizeSettings(raw) {
  const s = Object.assign({}, DEFAULT_SETTINGS, plainObject(raw));

  if (!ALLOWED_THEMES.includes(s.theme)) s.theme = DEFAULT_SETTINGS.theme;

  const minutes = Number(s.checkIntervalMinutes);
  s.checkIntervalMinutes = ALLOWED_INTERVALS.includes(minutes) ? minutes : DEFAULT_INTERVAL;

  if (!["comfortable", "compact"].includes(s.density)) s.density = "comfortable";
  if (!["tab", "background"].includes(s.openMode)) s.openMode = "tab";
  if (!["discovered", "feed"].includes(s.timeSource)) s.timeSource = "discovered";
  if (!["newest", "oldest", "feed", "title"].includes(s.sort)) s.sort = "newest";
  if (!["all", "new", "edited"].includes(s.filterKind)) s.filterKind = "all";

  s.renotifyOnUpdate = s.renotifyOnUpdate !== false;
  s.confirmDismiss = s.confirmDismiss !== false;
  s.showFeedLabel = s.showFeedLabel !== false;
  s.relativeTime = s.relativeTime !== false;

  if (typeof s.filterFeed !== "string") s.filterFeed = "all";

  return s;
}

async function setSettings(patch) {
  const current = await getSettings();
  const next = sanitizeSettings(Object.assign({}, current, plainObject(patch)));
  await chrome.storage.local.set({ settings: next });
  if (next.checkIntervalMinutes !== current.checkIntervalMinutes) await syncAlarm();
  return { ok: true, settings: next };
}

async function syncAlarm() {
  const settings = await getSettings();
  chrome.alarms.create(ALARM_NAME, {
    periodInMinutes: settings.checkIntervalMinutes,
    delayInMinutes: settings.checkIntervalMinutes
  });
}

/* Global default, overridden per feed. */
function resolveEditAlerts(feed, settings) {
  const mode = feed && feed.editAlerts;
  if (mode === "on") return true;
  if (mode === "off") return false;
  return settings.renotifyOnUpdate !== false;
}

/* --------------------------------------------------------------- migration */

async function migrateSeenIfNeeded() {
  const { state } = await chrome.storage.local.get("state");
  const existing = plainObject(state);
  if (existing.seen && typeof existing.seen === "object" && !Array.isArray(existing.seen)) return;

  await mutate((next) => {
    next.seen = {};
    next.rev = {};
    next.meta = {};
    next.status = {};
    next.items = [];
    next.initialized = true;
    return true;
  });

  const feeds = (await getState()).feeds;
  for (const feed of feeds) {
    let result;
    try {
      result = await fetchFeed(feed.url, {});
    } catch (error) {
      result = { ok: false, message: "Could not fetch feed" };
    }
    await mutate((state) => {
      if (!result.ok || !looksLikeFeed(result.text)) {
        state.seen[feed.url] = [];
        state.rev[feed.url] = {};
        setStatus(state, feed.url, false, result.message || "Not an RSS/Atom feed");
        return true;
      }
      seedSeen(state, feed.url, parseItems(result.text).slice(0, MAX_FETCH_ITEMS));
      setStatus(state, feed.url, true, "OK");
      return true;
    });
  }
}

function seedSeen(state, url, items) {
  const ids = items.map(identity).filter(Boolean);
  state.seen[url] = ids.slice(0, MAX_SEEN).reverse();
  state.rev[url] = {};
  for (const item of items) {
    const id = identity(item);
    if (id) state.rev[url][id] = revision(item);
  }
}

/* -------------------------------------------------------------- feed actions */

async function addFeed(inputUrl, inputName) {
  const url = normalizeUrl(inputUrl);
  const requested = cleanName(inputName);

  if (!url) return { ok: false, error: "Enter a valid http or https feed URL." };

  const existingState = await getState();
  const existing = existingState.feeds.find((f) => f.url === url);

  if (existing) {
    if (requested && existing.name !== requested) {
      await mutate((state) => {
        const feed = state.feeds.find((f) => f.url === url);
        if (feed) feed.name = requested;
      });
      return { ok: true, name: requested, renamed: true };
    }
    return { ok: false, error: "You already subscribe to this feed." };
  }

  const result = await fetchFeed(url, {});

  if (!result.ok) {
    return { ok: false, error: (result.message || "Could not fetch feed") + " — check the URL or the site's availability." };
  }
  if (!looksLikeFeed(result.text)) {
    return { ok: false, error: "That URL is a web page, not an RSS/Atom feed." };
  }

  const items = parseItems(result.text).slice(0, MAX_FETCH_ITEMS);
  const name = requested || parseFeedTitle(result.text) || hostnameFromUrl(url) || url;

  await mutate((state) => {
    state.feeds.push({ url, name, addedAt: Date.now(), editAlerts: "inherit" });
    seedSeen(state, url, items);
    state.meta[url] = { etag: result.etag || "", lastModified: result.lastModified || "" };
    setStatus(state, url, true, "OK");
  });

  await updateAction();
  return { ok: true, name };
}

async function removeFeed(inputUrl) {
  const url = normalizeUrl(inputUrl);
  await mutate((state) => {
    state.feeds = state.feeds.filter((f) => f.url !== url && f.url !== inputUrl);
    state.items = state.items.filter((i) => i.feedUrl !== url && i.feedUrl !== inputUrl);
    for (const key of [url, inputUrl]) {
      if (!key) continue;
      delete state.seen[key];
      delete state.rev[key];
      delete state.status[key];
      delete state.meta[key];
    }
  });
  await updateAction();
  return { ok: true };
}

async function renameFeed(inputUrl, inputName) {
  const url = normalizeUrl(inputUrl);
  const name = cleanName(inputName);
  let found = false;

  await mutate((state) => {
    const feed = state.feeds.find((f) => f.url === url || f.url === inputUrl);
    if (!feed) return false;
    feed.name = name;
    found = true;
  });

  return found ? { ok: true, name } : { ok: false, error: "Feed not found." };
}

async function setFeedEditAlerts(inputUrl, mode) {
  const url = normalizeUrl(inputUrl);
  const value = EDIT_MODES.includes(mode) ? mode : "inherit";
  let found = false;

  await mutate((state) => {
    const feed = state.feeds.find((f) => f.url === url || f.url === inputUrl);
    if (!feed) return false;
    feed.editAlerts = value;
    found = true;
  });

  return found ? { ok: true, mode: value } : { ok: false, error: "Feed not found." };
}

async function markRead(id) {
  await mutate((state) => {
    const item = state.items.find((i) => i.id === id);
    if (!item || item.read) return false;
    item.read = true;
  });
  await updateAction();
  return { ok: true };
}

async function markAllRead() {
  await mutate((state) => {
    let changed = false;
    for (const item of state.items) {
      if (!item.read) { item.read = true; changed = true; }
    }
    return changed;
  });
  await updateAction();
  return { ok: true };
}

async function clearItems() {
  await mutate((state) => { state.items = []; });
  await updateAction();
  return { ok: true };
}

async function restoreState(snapshot) {
  if (!snapshot || typeof snapshot !== "object") return { ok: false, error: "Nothing to restore." };

  await mutate((state) => {
    state.initialized = true;
    state.feeds = Array.isArray(snapshot.feeds) ? snapshot.feeds.map(normalizeFeed).filter(Boolean) : [];
    state.items = Array.isArray(snapshot.items) ? snapshot.items.filter((i) => i && i.id) : [];
    state.seen = plainObject(snapshot.seen);
    state.rev = plainObject(snapshot.rev);
    state.status = plainObject(snapshot.status);
    state.meta = plainObject(snapshot.meta);
    state.lastCheckAt = Number(snapshot.lastCheckAt) || 0;
    state.items = trimItems(state.items);
  });

  await updateAction();
  return { ok: true };
}

async function resetAll() {
  await mutate((state) => {
    state.initialized = true;
    state.feeds = [];
    state.items = [];
    state.seen = {};
    state.rev = {};
    state.status = {};
    state.meta = {};
    state.lastCheckAt = 0;
  });
  await updateAction();
  return { ok: true };
}

/* ------------------------------------------------------------- check engine */

async function fetchFeed(url, meta) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  const clean = plainObject(meta);

  try {
    const headers = { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" };
    if (clean.etag) headers["If-None-Match"] = clean.etag;
    if (clean.lastModified) headers["If-Modified-Since"] = clean.lastModified;

    const response = await fetch(url, { cache: "no-store", redirect: "follow", signal: controller.signal, headers });

    if (response.status === 304) {
      return { url, ok: true, status: 304, text: "", etag: "", lastModified: "" };
    }
    if (!response.ok) {
      return { url, ok: false, status: response.status, message: `HTTP ${response.status}` };
    }

    const text = await response.text();
    return {
      url, ok: true, status: response.status, text,
      etag: response.headers.get("etag") || "",
      lastModified: response.headers.get("last-modified") || ""
    };
  } catch (error) {
    return {
      url, ok: false, status: 0,
      message: error && error.name === "AbortError" ? "Timed out" : "Could not fetch feed"
    };
  } finally {
    clearTimeout(timer);
  }
}

async function checkFeeds() {
  if (checking) return { ok: true, skipped: true, added: 0, updated: 0, suppressed: 0, checked: 0, errors: 0 };
  checking = true;

  try {
    const snapshot = await getState();
    const feeds = snapshot.feeds.slice();

    if (!feeds.length) {
      await mutate((state) => { state.lastCheckAt = Date.now(); });
      await updateAction();
      return { ok: true, added: 0, updated: 0, suppressed: 0, checked: 0, errors: 0 };
    }

    const settings = await getSettings();
    const queue = feeds.map((f) => ({ url: f.url, meta: snapshot.meta[f.url] }));
    const results = [];

    const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const job = queue.shift();
        results.push(await fetchFeed(job.url, job.meta));
      }
    });
    await Promise.all(workers);

    let added = 0;
    let updated = 0;
    let suppressed = 0;
    let errors = 0;

    await mutate((state) => {
      for (const result of results) {
        const url = result.url;

        if (result.status === 304) { setStatus(state, url, true, "OK"); continue; }

        if (!result.ok) {
          setStatus(state, url, false, result.message || "Could not fetch feed");
          errors += 1;
          continue;
        }
        if (!looksLikeFeed(result.text)) {
          setStatus(state, url, false, "Not an RSS/Atom feed");
          errors += 1;
          continue;
        }

        const feed = state.feeds.find((f) => f.url === url);
        const renotify = resolveEditAlerts(feed, settings);
        const parsed = parseItems(result.text).slice(0, MAX_FETCH_ITEMS);
        const outcome = applyItems(state, url, parsed, renotify);

        added += outcome.added;
        updated += outcome.updated;
        suppressed += outcome.suppressed;

        const previous = plainObject(state.meta[url]);
        state.meta[url] = {
          etag: result.etag || previous.etag || "",
          lastModified: result.lastModified || previous.lastModified || ""
        };
        setStatus(state, url, true, "OK");
      }

      state.items = trimItems(state.items);
      state.lastCheckAt = Date.now();
    });

    await updateAction();
    return { ok: true, added, updated, suppressed, checked: feeds.length, errors };
  } catch (error) {
    console.error("RSSuperx check failed:", error);
    return { ok: false, error: (error && error.message) || String(error) };
  } finally {
    checking = false;
  }
}

function applyItems(state, url, parsed, renotify) {
  if (!Array.isArray(state.seen[url])) state.seen[url] = [];
  if (!state.rev[url] || typeof state.rev[url] !== "object") state.rev[url] = {};

  const seen = new Set(state.seen[url]);
  const rev = state.rev[url];
  let added = 0;
  let updated = 0;
  let suppressed = 0;
  let seenChanged = false;

  for (const item of parsed) {
    const id = identity(item);
    if (!id) continue;

    const hash = revision(item);
    const legacy = item.link || item.guid || item.title;
    const known = seen.has(id) || (legacy && seen.has(legacy));
    const baseId = `${url}#${id}`;
    const previous = rev[id];

    if (!seen.has(id)) { seen.add(id); seenChanged = true; }

    if (!known) {
      rev[id] = hash;
      if (pushItem(state, baseId, baseId, url, item, "new")) added += 1;
      continue;
    }

    /* Already seen but never fingerprinted: adopt silently, no alert storm. */
    if (previous === undefined) { rev[id] = hash; continue; }
    if (previous === hash) continue;

    rev[id] = hash;
    if (!renotify) { suppressed += 1; continue; }

    state.items = state.items.filter((i) => !((i.baseId || i.id) === baseId && !i.read));
    if (pushItem(state, `${baseId}@${hash}`, baseId, url, item, "update")) updated += 1;
  }

  if (seenChanged) state.seen[url] = Array.from(seen).slice(-MAX_SEEN);

  const keep = new Set(Array.from(seen).slice(-MAX_SEEN));
  for (const key of Object.keys(rev)) {
    if (!keep.has(key)) delete rev[key];
  }

  return { added, updated, suppressed };
}

function pushItem(state, fullId, baseId, url, item, kind) {
  if (state.items.some((i) => i.id === fullId)) return false;

  state.items.unshift({
    id: fullId,
    baseId,
    kind,
    title: cleanText(item.title).slice(0, 220) || "Untitled item",
    link: item.link || url,
    feedUrl: url,
    summary: cleanText(item.summary).slice(0, 320),
    publishedAt: item.publishedAt || 0,
    addedAt: Date.now(),
    read: false
  });
  return true;
}

function trimItems(items) {
  const unread = items.filter((i) => !i.read);
  const read = items.filter((i) => i.read);
  return unread.concat(read).slice(0, MAX_ITEMS);
}

function setStatus(state, url, ok, message) {
  if (!state.status || typeof state.status !== "object") state.status = {};
  const current = plainObject(state.status[url]);
  const changed = current.ok !== ok || current.message !== message;

  state.status[url] = {
    ok,
    message,
    lastChecked: Date.now(),
    lastSuccess: ok ? Date.now() : Number(current.lastSuccess) || 0
  };
  return changed;
}

/* ------------------------------------------------------------ badge + icon */

async function updateAction() {
  let unread = 0;
  try {
    const state = await getState();
    unread = state.items.filter((i) => !i.read).length;
  } catch (error) {
    unread = 0;
  }

  const text = unread > 0 ? (unread > 99 ? "99+" : String(unread)) : "";

  try {
    await chrome.action.setBadgeText({ text });
    if (text) {
      await chrome.action.setBadgeBackgroundColor({ color: "#FF3D6E" });
      if (chrome.action.setBadgeTextColor) await chrome.action.setBadgeTextColor({ color: "#FFF7EE" });
    }
    await chrome.action.setTitle({
      title: unread > 0 ? `RSSuperx — ${unread} new signal${unread === 1 ? "" : "s"}` : "RSSuperx — all clear"
    });
  } catch (error) { /* badge is non-critical */ }

  try {
    if (typeof OffscreenCanvas === "undefined") return;
    const live = unread > 0;
    if (!iconCache.has(live)) iconCache.set(live, buildIconSet(live));
    await chrome.action.setIcon({ imageData: iconCache.get(live) });
  } catch (error) { /* Chrome falls back to the default mark */ }
}

function buildIconSet(live) {
  const set = {};
  for (const size of [16, 32, 48, 128]) set[size] = drawIcon(size, live);
  return set;
}

function roundRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.arcTo(x + w, y, x + w, y + radius, radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.arcTo(x + w, y + h, x + w - radius, y + h, radius);
  ctx.lineTo(x + radius, y + h);
  ctx.arcTo(x, y + h, x, y + h - radius, radius);
  ctx.lineTo(x, y + radius);
  ctx.arcTo(x, y, x + radius, y, radius);
  ctx.closePath();
}

function drawIcon(size, live) {
  const canvas = new OffscreenCanvas(size, size);
  const ctx = canvas.getContext("2d");
  const s = size / 128;

  ctx.clearRect(0, 0, size, size);
  roundRectPath(ctx, 0.5 * s, 0.5 * s, size - s, size - s, 30 * s);

  const tile = ctx.createLinearGradient(0, 0, size, size);
  if (live) {
    tile.addColorStop(0, "#FF9A1F");
    tile.addColorStop(0.52, "#FF3D6E");
    tile.addColorStop(1, "#7C3AED");
  } else {
    tile.addColorStop(0, "#283044");
    tile.addColorStop(1, "#0C1018");
  }
  ctx.fillStyle = tile;
  ctx.fill();

  const sheen = ctx.createLinearGradient(0, 0, 0, size);
  sheen.addColorStop(0, "rgba(255,255,255,0.24)");
  sheen.addColorStop(0.55, "rgba(255,255,255,0.02)");
  sheen.addColorStop(1, "rgba(0,0,0,0.20)");
  ctx.fillStyle = sheen;
  ctx.fill();

  ctx.lineWidth = Math.max(1, 2 * s);
  ctx.strokeStyle = live ? "rgba(255,255,255,0.30)" : "rgba(255,154,31,0.48)";
  ctx.stroke();

  const cx = 42 * s;
  const cy = 86 * s;
  const ink = live ? "#FFF7EE" : "#FF9A1F";

  ctx.strokeStyle = ink;
  ctx.fillStyle = ink;
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(1.6, 13 * s);

  for (const r of (size <= 20 ? [34] : [34, 62])) {
    ctx.beginPath();
    ctx.arc(cx, cy, r * s, -Math.PI / 2, 0);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1.8, 12 * s), 0, Math.PI * 2);
  ctx.fill();

  return ctx.getImageData(0, 0, size, size);
}

/* ------------------------------------------------------------------ parsing */

function normalizeUrl(input) {
  let text = String(input || "").trim();
  if (!text) return "";
  if (!/^https?:\/\//i.test(text)) text = "https://" + text;
  try {
    const url = new URL(text);
    if (url.protocol !== "http:" && url.protocol !== "https:") return "";
    return url.href;
  } catch {
    return "";
  }
}

function normalizeLink(raw) {
  const text = String(raw || "").trim();
  if (!text) return "";
  try {
    const url = new URL(text);
    url.hash = "";
    const drop = [];
    url.searchParams.forEach((_, key) => {
      if (/^(utm_|fbclid$|gclid$|mc_cid$|mc_eid$|ref_src$|ref_url$|igshid$)/i.test(key)) drop.push(key);
    });
    drop.forEach((key) => url.searchParams.delete(key));
    return url.href;
  } catch {
    return text;
  }
}

function hostnameFromUrl(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function cleanName(value) {
  return String(value || "").replace(/\s+/g, " ").trim().slice(0, 80);
}

function identity(item) {
  if (item.link) return normalizeLink(item.link);
  if (item.guid) return String(item.guid).trim().slice(0, 300);
  if (item.title) return String(item.title).trim().slice(0, 200);
  return "";
}

function revision(item) {
  const basis = [
    item.title || "",
    item.link || "",
    item.guid || "",
    item.summary || "",
    String(item.publishedAt || 0)
  ].join("\u0001");

  let h1 = 0x811c9dc5;
  let h2 = 5381;

  for (let i = 0; i < basis.length; i++) {
    const c = basis.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193) >>> 0;
    h2 = (((h2 << 5) + h2) + c) >>> 0;
  }

  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}

function looksLikeFeed(xml) {
  const text = String(xml || "");
  const head = text.slice(0, 4000).toLowerCase();
  if (/<rss[\s>]|<feed[\s>]|<rdf:rdf[\s>]/.test(head)) return true;
  return /<item[\s>]|<entry[\s>]/.test(text.slice(0, 20000).toLowerCase());
}

function stripCdata(value) {
  return String(value || "").replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
}

function safeChar(code) {
  if (!Number.isFinite(code) || code <= 0 || code > 0x10ffff) return "";
  try {
    return String.fromCodePoint(code);
  } catch {
    return "";
  }
}

function decodeEntities(text) {
  return String(text || "")
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => safeChar(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => safeChar(Number(dec)))
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&");
}

function cleanText(value) {
  let text = stripCdata(value);
  text = text.replace(/<[^>]*>/g, " ");
  text = decodeEntities(text);
  text = text.replace(/<[^>]*>/g, " ");
  return text.replace(/\s+/g, " ").trim();
}

function tagValue(block, tag) {
  const escaped = tag.replace(/[:/\\]/g, "\\$&");
  const match = block.match(new RegExp(`<${escaped}(?:\\s[^>]*)?>([\\s\\S]*?)</${escaped}>`, "i"));
  return match ? cleanText(match[1]) : "";
}

function extractLink(block) {
  const links = block.matchAll(/<link\b([^>]*?)(?:\/>|>([\s\S]*?)<\/link>)/gi);
  let best = "";
  let bestScore = -Infinity;

  for (const match of links) {
    const attrs = match[1] || "";
    const href = (attrs.match(/href\s*=\s*["']([^"']+)["']/i) || [])[1] || "";
    const rel = ((attrs.match(/rel\s*=\s*["']([^"']+)["']/i) || [])[1] || "alternate").toLowerCase();
    const type = ((attrs.match(/type\s*=\s*["']([^"']+)["']/i) || [])[1] || "").toLowerCase();
    const value = href || stripCdata(match[2] || "").trim();
    if (!value) continue;

    let score = 0;
    if (rel === "alternate") score += 5;
    if (!href) score += 3;
    if (type.includes("html")) score += 2;
    if (["self", "edit", "enclosure", "replies", "hub"].includes(rel)) score -= 8;
    if (/^https?:\/\//i.test(value)) score += 1;

    if (score > bestScore) { bestScore = score; best = value; }
  }
  return decodeEntities(best).trim();
}

function parseItems(xml) {
  const text = String(xml || "");
  let blocks = text.match(/<item[\s>][\s\S]*?<\/item>/gi);
  if (!blocks || !blocks.length) blocks = text.match(/<entry[\s>][\s\S]*?<\/entry>/gi);
  if (!blocks) return [];

  return blocks.map((block) => {
    const dateRaw =
      tagValue(block, "pubDate") ||
      tagValue(block, "published") ||
      tagValue(block, "updated") ||
      tagValue(block, "dc:date");
    const parsedDate = dateRaw ? Date.parse(dateRaw) : NaN;

    return {
      title: tagValue(block, "title"),
      link: extractLink(block),
      guid: tagValue(block, "guid") || tagValue(block, "id"),
      summary:
        tagValue(block, "description") ||
        tagValue(block, "summary") ||
        tagValue(block, "content:encoded") ||
        tagValue(block, "content"),
      publishedAt: Number.isFinite(parsedDate) ? parsedDate : 0
    };
  });
}

function parseFeedTitle(xml) {
  const head = String(xml || "")
    .split(/<item[\s>]|<entry[\s>]/i)[0]
    .replace(/<image[\s>][\s\S]*?<\/image>/gi, "");
  const match = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? cleanText(match[1]).slice(0, 80) : "";
}
