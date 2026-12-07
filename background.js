/* RSSuperx — background service worker
   Toolbar icon is generated at runtime (OffscreenCanvas), so no binary assets are required. */

const ALARM_NAME = "rss-check";

const DEFAULT_INTERVAL = 5;
const ALLOWED_INTERVALS = [1, 5, 15, 30, 60];

const MAX_ITEMS = 300;
const MAX_FETCH_ITEMS = 60;
const MAX_SEEN = 600;
const FETCH_TIMEOUT = 15000;
const CONCURRENCY = 3;
const PERSIST_THROTTLE = 5 * 60 * 1000;

const DEFAULT_SETTINGS = {
  theme: "black",
  checkIntervalMinutes: DEFAULT_INTERVAL,
  density: "comfortable",
  openMode: "tab",
  confirmDismiss: true,
  showFeedLabel: true,
  relativeTime: true,
  sort: "newest",
  filterFeed: "all"
};

const ALLOWED_THEMES = ["black", "dim", "light", "terminal"];

let checking = false;
const iconCache = new Map();

/* ---------------------------------------------------------------- lifecycle */

void updateAction();

chrome.runtime.onInstalled.addListener(async () => {
  await migrateSeenIfNeeded();
  const state = await getState();
  if (!state.initialized) {
    state.initialized = true;
    await saveState(state);
  }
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
    MARK_READ: () => markRead(message.id),
    MARK_ALL_READ: () => markAllRead(),
    DISMISS_ITEM: () => markRead(message.id),
    CLEAR_ITEMS: () => clearItems(),
    CHECK_NOW: () => checkFeeds(),
    UPDATE_BADGE: async () => {
      await updateAction();
      return { ok: true };
    },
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
    return { url: feed, name: "", addedAt: 0 };
  }
  if (feed && typeof feed.url === "string" && feed.url) {
    return {
      url: feed.url,
      name: typeof feed.name === "string" ? feed.name : "",
      addedAt: Number(feed.addedAt) || 0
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
    status: plainObject(s.status),
    meta: plainObject(s.meta),
    lastCheckAt: Number(s.lastCheckAt) || 0,
    lastPersistAt: Number(s.lastPersistAt) || 0
  };
}

async function saveState(state) {
  state.lastPersistAt = Date.now();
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
  if (!["newest", "oldest", "feed", "title"].includes(s.sort)) s.sort = "newest";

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

  if (next.checkIntervalMinutes !== current.checkIntervalMinutes) {
    await syncAlarm();
  }
  return { ok: true, settings: next };
}

async function syncAlarm() {
  const settings = await getSettings();
  chrome.alarms.create(ALARM_NAME, {
    periodInMinutes: settings.checkIntervalMinutes,
    delayInMinutes: settings.checkIntervalMinutes
  });
}

/* --------------------------------------------------------------- migration */

async function migrateSeenIfNeeded() {
  const { state } = await chrome.storage.local.get("state");
  const existing = plainObject(state);

  if (existing.seen && typeof existing.seen === "object" && !Array.isArray(existing.seen)) {
    return;
  }

  const next = await getState();
  next.seen = {};
  next.meta = {};
  next.status = {};

  for (const feed of next.feeds) {
    try {
      const xml = await fetchText(feed.url);
      if (!looksLikeFeed(xml)) {
        next.seen[feed.url] = [];
        setStatus(next, feed.url, false, "Not an RSS/Atom feed");
        continue;
      }
      const ids = parseItems(xml)
        .slice(0, MAX_FETCH_ITEMS)
        .map(identity)
        .filter(Boolean);
      next.seen[feed.url] = ids.slice(0, MAX_SEEN).reverse();
      setStatus(next, feed.url, true, "OK");
    } catch (error) {
      next.seen[feed.url] = [];
      setStatus(next, feed.url, false, describeError(error));
    }
  }

  next.items = [];
  next.initialized = true;
  await saveState(next);
}

/* -------------------------------------------------------------- feed actions */

async function addFeed(inputUrl, inputName) {
  const url = normalizeUrl(inputUrl);
  const requested = cleanName(inputName);

  if (!url) return { ok: false, error: "Enter a valid http or https feed URL." };

  const state = await getState();
  const existing = state.feeds.find((f) => f.url === url);

  if (existing) {
    if (requested && existing.name !== requested) {
      existing.name = requested;
      await saveState(state);
      return { ok: true, name: existing.name, renamed: true };
    }
    return { ok: false, error: "You already subscribe to this feed." };
  }

  let response;
  try {
    response = await fetchRaw(url);
  } catch (error) {
    return { ok: false, error: describeError(error) + " — check the URL or the site's availability." };
  }

  if (!response.ok) {
    return { ok: false, error: `Feed returned HTTP ${response.status}.` };
  }

  const xml = await response.text();

  if (!looksLikeFeed(xml)) {
    return { ok: false, error: "That URL is a web page, not an RSS/Atom feed." };
  }

  const items = parseItems(xml).slice(0, MAX_FETCH_ITEMS);
  const ids = items.map(identity).filter(Boolean);
  const name = requested || parseFeedTitle(xml) || hostnameFromUrl(url) || url;

  state.feeds.push({ url, name, addedAt: Date.now() });
  state.seen[url] = ids.slice(0, MAX_SEEN).reverse();
  state.meta[url] = {
    etag: response.headers.get("etag") || "",
    lastModified: response.headers.get("last-modified") || ""
  };
  setStatus(state, url, true, "OK");

  await saveState(state);
  await updateAction();

  return { ok: true, name };
}

async function removeFeed(inputUrl) {
  const url = normalizeUrl(inputUrl);
  const state = await getState();

  state.feeds = state.feeds.filter((f) => f.url !== url && f.url !== inputUrl);
  state.items = state.items.filter((i) => i.feedUrl !== url && i.feedUrl !== inputUrl);

  delete state.seen[url];
  delete state.status[url];
  delete state.meta[url];
  if (inputUrl && inputUrl !== url) {
    delete state.seen[inputUrl];
    delete state.status[inputUrl];
    delete state.meta[inputUrl];
  }

  await saveState(state);
  await updateAction();
  return { ok: true };
}

async function renameFeed(inputUrl, inputName) {
  const url = normalizeUrl(inputUrl);
  const state = await getState();
  const feed = state.feeds.find((f) => f.url === url || f.url === inputUrl);

  if (!feed) return { ok: false, error: "Feed not found." };

  feed.name = cleanName(inputName);
  await saveState(state);
  return { ok: true, name: feed.name };
}

async function markRead(id) {
  const state = await getState();
  const item = state.items.find((i) => i.id === id);
  if (item && !item.read) {
    item.read = true;
    await saveState(state);
  }
  await updateAction();
  return { ok: true };
}

async function markAllRead() {
  const state = await getState();
  let changed = false;
  for (const item of state.items) {
    if (!item.read) {
      item.read = true;
      changed = true;
    }
  }
  if (changed) await saveState(state);
  await updateAction();
  return { ok: true };
}

async function clearItems() {
  const state = await getState();
  state.items = [];
  await saveState(state);
  await updateAction();
  return { ok: true };
}

async function restoreState(snapshot) {
  if (!snapshot || typeof snapshot !== "object") {
    return { ok: false, error: "Nothing to restore." };
  }
  const state = {
    initialized: true,
    feeds: Array.isArray(snapshot.feeds) ? snapshot.feeds.map(normalizeFeed).filter(Boolean) : [],
    items: Array.isArray(snapshot.items) ? snapshot.items.filter((i) => i && i.id) : [],
    seen: plainObject(snapshot.seen),
    status: plainObject(snapshot.status),
    meta: plainObject(snapshot.meta),
    lastCheckAt: Number(snapshot.lastCheckAt) || 0,
    lastPersistAt: 0
  };
  await saveState(state);
  await updateAction();
  return { ok: true };
}

async function resetAll() {
  await saveState({
    initialized: true,
    feeds: [],
    items: [],
    seen: {},
    status: {},
    meta: {},
    lastCheckAt: 0,
    lastPersistAt: 0
  });
  await updateAction();
  return { ok: true };
}

/* ------------------------------------------------------------- check engine */

async function fetchRaw(url, headers) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);
  try {
    return await fetch(url, {
      cache: "no-store",
      redirect: "follow",
      signal: controller.signal,
      headers: Object.assign(
        { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml, */*" },
        headers || {}
      )
    });
  } finally {
    clearTimeout(timer);
  }
}

async function fetchText(url) {
  const response = await fetchRaw(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.text();
}

async function checkFeeds() {
  if (checking) return { ok: true, skipped: true, added: 0, checked: 0, errors: 0 };
  checking = true;

  try {
    const state = await getState();
    const feeds = state.feeds.slice();

    if (!feeds.length) {
      state.lastCheckAt = Date.now();
      await saveState(state);
      await updateAction();
      return { ok: true, added: 0, checked: 0, errors: 0 };
    }

    let added = 0;
    let errors = 0;
    let dirty = false;

    const queue = feeds.slice();
    const workers = Array.from({ length: Math.min(CONCURRENCY, queue.length) }, async () => {
      while (queue.length) {
        const feed = queue.shift();
        const result = await checkOne(state, feed);
        added += result.added;
        if (result.error) errors += 1;
        if (result.dirty) dirty = true;
      }
    });

    await Promise.all(workers);

    state.items = trimItems(state.items);
    state.lastCheckAt = Date.now();

    if (dirty || Date.now() - state.lastPersistAt > PERSIST_THROTTLE) {
      await saveState(state);
    }

    await updateAction();
    return { ok: true, added, checked: feeds.length, errors };
  } catch (error) {
    console.error("RSSuperx check failed:", error);
    return { ok: false, error: describeError(error) };
  } finally {
    checking = false;
  }
}

async function checkOne(state, feed) {
  const url = feed.url;
  const meta = plainObject(state.meta[url]);
  const headers = {};
  if (meta.etag) headers["If-None-Match"] = meta.etag;
  if (meta.lastModified) headers["If-Modified-Since"] = meta.lastModified;

  try {
    const response = await fetchRaw(url, headers);

    if (response.status === 304) {
      const changed = setStatus(state, url, true, "OK");
      return { added: 0, error: false, dirty: changed };
    }

    if (!response.ok) {
      setStatus(state, url, false, `HTTP ${response.status}`);
      return { added: 0, error: true, dirty: true };
    }

    const xml = await response.text();

    if (!looksLikeFeed(xml)) {
      setStatus(state, url, false, "Not an RSS/Atom feed");
      return { added: 0, error: true, dirty: true };
    }

    const parsed = parseItems(xml).slice(0, MAX_FETCH_ITEMS);
    const seenList = Array.isArray(state.seen[url]) ? state.seen[url] : [];
    const seen = new Set(seenList);
    const fresh = [];
    let added = 0;

    for (const item of parsed) {
      const id = identity(item);
      if (!id) continue;

      const legacy = item.link || item.guid || item.title;
      const known = seen.has(id) || (legacy && seen.has(legacy));

      if (!seen.has(id)) {
        seen.add(id);
        fresh.push(id);
      }
      if (known) continue;

      const fullId = `${url}#${id}`;
      if (state.items.some((i) => i.id === fullId)) continue;

      state.items.unshift({
        id: fullId,
        title: cleanText(item.title).slice(0, 220) || "Untitled item",
        link: item.link || url,
        feedUrl: url,
        summary: cleanText(item.summary).slice(0, 320),
        publishedAt: item.publishedAt || 0,
        addedAt: Date.now(),
        read: false
      });
      added += 1;
    }

    if (fresh.length) state.seen[url] = Array.from(seen).slice(-MAX_SEEN);

    state.meta[url] = {
      etag: response.headers.get("etag") || meta.etag || "",
      lastModified: response.headers.get("last-modified") || meta.lastModified || ""
    };

    const statusChanged = setStatus(state, url, true, "OK");
    return { added, error: false, dirty: added > 0 || fresh.length > 0 || statusChanged };
  } catch (error) {
    setStatus(state, url, false, describeError(error));
    return { added: 0, error: true, dirty: true };
  }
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

function describeError(error) {
  if (error && error.name === "AbortError") return "Timed out";
  const text = (error && error.message) || "";
  if (/HTTP \d+/.test(text)) return text;
  return "Could not fetch feed";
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
      if (chrome.action.setBadgeTextColor) {
        await chrome.action.setBadgeTextColor({ color: "#FFF7EE" });
      }
    }
    await chrome.action.setTitle({
      title: unread > 0 ? `RSSuperx — ${unread} new signal${unread === 1 ? "" : "s"}` : "RSSuperx — all clear"
    });
  } catch (error) {
    /* badge is non-critical */
  }

  try {
    if (typeof OffscreenCanvas === "undefined") return;
    const live = unread > 0;
    if (!iconCache.has(live)) iconCache.set(live, buildIconSet(live));
    await chrome.action.setIcon({ imageData: iconCache.get(live) });
  } catch (error) {
    /* icon rendering is non-critical; Chrome falls back to the default mark */
  }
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

  const radii = size <= 20 ? [34] : [34, 62];
  for (const r of radii) {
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
  if (!match) return "";
  return cleanText(match[1]);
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
    const inner = stripCdata(match[2] || "").trim();
    const value = href || inner;
    if (!value) continue;

    let score = 0;
    if (rel === "alternate") score += 5;
    if (!href) score += 3;
    if (type.includes("html")) score += 2;
    if (["self", "edit", "enclosure", "replies", "hub"].includes(rel)) score -= 8;
    if (/^https?:\/\//i.test(value)) score += 1;

    if (score > bestScore) {
      bestScore = score;
      best = value;
    }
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
  const head = String(xml || "").split(/<item[\s>]|<entry[\s>]/i)[0];
  const match = head.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  return match ? cleanText(match[1]).slice(0, 80) : "";
}
