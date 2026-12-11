/* RSSuperx — update assistant */

const CURRENT = chrome.runtime.getManifest().version;
const ALLOWED_ZIP_HOSTS = ["api.github.com", "codeload.github.com", "github.com", "objects.githubusercontent.com"];
const MAX_FILES = 400;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const $ = (id) => document.getElementById(id);
let SETTINGS = {};
let INFO = { releases: [] };
let STATE = "none";
let busy = false;

/* ------------------------------------------------------------------ helpers */

function log(text, kind) {
  const row = document.createElement("div");
  const time = document.createElement("time");
  time.textContent = new Date().toLocaleTimeString();
  const body = document.createElement("span");
  body.className = "t-" + (kind || "info");
  body.textContent = text;
  row.append(time, body);
  $("log").append(row);
  $("log").scrollTop = $("log").scrollHeight;
}

function progress(pct) {
  $("progress").style.width = Math.max(0, Math.min(100, pct)) + "%";
}

function setBusy(value) {
  busy = value;
  for (const id of ["btnApply", "btnCheck", "btnDownload", "btnReload"]) $(id).disabled = value;
  if (!value) paint();
}

async function send(type, payload) {
  try {
    const response = await chrome.runtime.sendMessage(Object.assign({ type }, payload || {}));
    return response || { ok: false, error: "No response from the background worker." };
  } catch (error) {
    return { ok: false, error: (error && error.message) || String(error) };
  }
}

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

function normalizeTag(tag) {
  return String(tag || "").trim().replace(/^v/i, "");
}

function prettyTag(tag) {
  const raw = String(tag || "").trim();
  if (!raw) return "—";
  return /^v/i.test(raw) ? raw : "v" + raw;
}

function parseTag(tag) {
  const raw = normalizeTag(tag).split("+")[0];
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

function installedRef() {
  return INFO.installedTag || CURRENT;
}

function targetRelease() {
  const list = Array.isArray(INFO.releases) ? INFO.releases : [];
  return list.find((r) => r.tag === INFO.selectedTag) || list.find((r) => r.tag === INFO.tag) || null;
}

/* -------------------------------------------------------------------- paint */

function renderReleases() {
  const host = $("releaseList");
  host.textContent = "";

  const list = Array.isArray(INFO.releases) ? INFO.releases : [];
  if (!list.length) {
    host.append(el("div", { class: "rel" }, el("span"),
      el("div", { class: "meta" }, el("div", { class: "sub", text: INFO.error || "No releases on this channel yet." })),
      el("span")));
    return;
  }

  const installed = installedRef();

  for (const release of list) {
    const isTarget = release.tag === (INFO.selectedTag || INFO.tag);
    const isInstalled = compareTags(release.tag, installed) === 0 && Boolean(INFO.installedTag);
    const cmp = compareTags(release.tag, installed);

    const row = el("div", {
      class: "rel" + (isTarget ? " target" : "") + (isInstalled ? " installed" : ""),
      "data-tag": release.tag
    });

    const pick = el("button", {
      class: "pick", "data-act": "target",
      title: isTarget ? "Current target" : "Target this release",
      "aria-label": "Target " + release.tag,
      "aria-pressed": String(isTarget)
    });

    const pills = [
      el("span", { class: "pill " + (release.prerelease ? "pre" : "stable"), text: release.prerelease ? "pre-release" : "stable" })
    ];
    if (isInstalled) pills.push(el("span", { class: "pill here", text: "installed" }));
    else if (cmp > 0) pills.push(el("span", { class: "pill", text: "newer" }));
    else if (cmp < 0) pills.push(el("span", { class: "pill", text: "older" }));

    const when = release.publishedAt ? new Date(release.publishedAt).toLocaleString() : "unknown date";

    const meta = el("div", { class: "meta" },
      el("div", { class: "tag" }, prettyTag(release.tag), pills),
      el("div", { class: "sub", title: release.name, text: when + (release.name && release.name !== release.tag ? " · " + release.name : "") }));

    const mark = el("button", {
      class: "mark", "data-act": "mark",
      title: "Tell RSSuperx this is the build currently running",
      text: isInstalled ? "Unmark" : "Mark installed"
    });

    row.append(pick, meta, mark);
    host.append(row);
  }
}

function renderInstalledSelect() {
  const select = $("installedTag");
  const list = Array.isArray(INFO.releases) ? INFO.releases : [];
  const wanted = INFO.installedTag || "";
  select.textContent = "";
  select.append(el("option", { value: "", text: "Unknown — use manifest version" }));
  for (const release of list) {
    select.append(el("option", { value: release.tag, text: prettyTag(release.tag) + (release.prerelease ? " (pre)" : "") }));
  }
  select.value = list.some((r) => r.tag === wanted) ? wanted : "";
}

function paint() {
  const target = targetRelease();

  $("verCurrent").textContent = INFO.installedTag ? prettyTag(INFO.installedTag) : "v" + CURRENT;
  $("curBadge").textContent = INFO.installedTag ? "stamped" : "manifest";
  $("curBadge").className = "badge " + (INFO.installedTag ? "ok" : "");

  $("repo").value = SETTINGS.updateRepo || "";
  $("channel").value = SETTINGS.updateChannel || "prerelease";
  $("hours").value = String(SETTINGS.updateCheckHours ?? 12);

  renderReleases();
  renderInstalledSelect();

  const row = $("statusRow");
  const text = $("statusText");
  const badge = $("latestBadge");

  if (INFO.error && !target) {
    $("verLatest").textContent = "—";
    badge.textContent = "error";
    badge.className = "badge";
    row.className = "status bad";
    text.textContent = INFO.error;
    $("notes").textContent = "No release notes available.";
    $("btnApply").disabled = true;
    $("btnDownload").disabled = true;
    $("btnDismiss").disabled = true;
    return;
  }

  if (!target) {
    $("verLatest").textContent = "—";
    badge.textContent = "none";
    badge.className = "badge";
    row.className = "status";
    text.textContent = "No releases found on this channel yet.";
    $("notes").textContent = "Publish a release on GitHub, then check again.";
    $("btnApply").disabled = true;
    $("btnDownload").disabled = true;
    $("btnDismiss").disabled = true;
    return;
  }

  $("verLatest").textContent = prettyTag(target.tag);
  badge.textContent = target.prerelease ? "pre-release" : "stable";
  badge.className = "badge " + (target.prerelease ? "pre" : "ok");

  const when = target.publishedAt ? new Date(target.publishedAt).toLocaleString() : "unknown date";
  const dismissed = SETTINGS.updateDismissed === target.tag;

  if (STATE === "newer") {
    row.className = "status new";
    text.textContent = `Update available — published ${when}.` + (dismissed ? " (hidden from the badge)" : "");
  } else if (STATE === "unknown-build") {
    row.className = "status warn";
    text.textContent = `Same base version, pre-release build. Mark the build you installed so comparisons become exact.`;
  } else if (STATE === "current") {
    row.className = "status ok";
    text.textContent = `Target matches the installed build — published ${when}.`;
  } else {
    row.className = "status";
    text.textContent = `Target is older than the installed build — published ${when}. Applying it will roll back.`;
  }

  $("notes").textContent = (target.name ? target.name + "\n\n" : "") + (target.body || "This release has no description.");
  $("btnApply").disabled = busy;
  $("btnDownload").disabled = busy;
  $("btnDismiss").disabled = false;
  $("btnDismiss").textContent = dismissed ? "Un-hide this version" : "Hide this version";
}

async function refresh() {
  const { settings } = await chrome.storage.local.get("settings");
  SETTINGS = settings || {};
  const result = await send("GET_UPDATE");
  INFO = (result && result.info) || { releases: [] };
  STATE = (result && result.state) || "none";
  paint();
}

/* --------------------------------------------------------------- zip reader */

async function inflateRaw(bytes) {
  if (typeof DecompressionStream === "undefined") {
    throw new Error("This Chrome build cannot inflate ZIP data.");
  }
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

function readEntries(buffer) {
  const view = new DataView(buffer);
  const total = buffer.byteLength;

  let eocd = -1;
  const floor = Math.max(0, total - 66000);
  for (let i = total - 22; i >= floor; i--) {
    if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error("Not a ZIP archive (no end-of-directory record).");

  const count = view.getUint16(eocd + 10, true);
  const cdOffset = view.getUint32(eocd + 16, true);
  if (cdOffset === 0xffffffff || count === 0xffff) throw new Error("ZIP64 archives are not supported.");

  const decoder = new TextDecoder("utf-8");
  const entries = [];
  let p = cdOffset;

  for (let i = 0; i < count; i++) {
    if (view.getUint32(p, true) !== 0x02014b50) throw new Error("Corrupt central directory.");
    entries.push({
      method: view.getUint16(p + 10, true),
      compSize: view.getUint32(p + 20, true),
      rawSize: view.getUint32(p + 24, true),
      localOffset: view.getUint32(p + 42, true),
      name: decoder.decode(new Uint8Array(buffer, p + 46, view.getUint16(p + 28, true)))
    });
    p += 46 + view.getUint16(p + 28, true) + view.getUint16(p + 30, true) + view.getUint16(p + 32, true);
  }
  return entries;
}

function safeRelativePath(name) {
  const cleaned = String(name).replace(/\\/g, "/");
  if (!cleaned || cleaned.endsWith("/")) return null;
  if (cleaned.startsWith("/") || /^[a-z]:/i.test(cleaned)) return null;

  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2) return null;
  const relative = parts.slice(1);
  if (relative.some((part) => part === ".." || part === ".")) return null;
  if (relative.some((part) => part.length > 120)) return null;
  return relative;
}

async function extract(buffer) {
  const entries = readEntries(buffer);
  const files = [];

  for (const entry of entries) {
    const path = safeRelativePath(entry.name);
    if (!path) continue;
    if (files.length >= MAX_FILES) throw new Error("Archive contains too many files.");
    if (entry.rawSize > MAX_FILE_BYTES) throw new Error("A file in the archive is unexpectedly large.");

    const view = new DataView(buffer);
    const off = entry.localOffset;
    if (view.getUint32(off, true) !== 0x04034b50) throw new Error("Corrupt local header for " + path.join("/"));

    const start = off + 30 + view.getUint16(off + 26, true) + view.getUint16(off + 28, true);
    const slice = new Uint8Array(buffer, start, entry.compSize);

    let data;
    if (entry.method === 0) data = slice;
    else if (entry.method === 8) data = await inflateRaw(slice);
    else throw new Error("Unsupported compression method " + entry.method + " in " + path.join("/"));

    files.push({ path, data });
  }

  if (!files.length) throw new Error("Archive contained no usable files.");
  if (!files.some((f) => f.path.length === 1 && f.path[0] === "manifest.json")) {
    throw new Error("Archive has no manifest.json at its root — not an extension package.");
  }
  return files;
}

/* ------------------------------------------------------------ folder writer */

async function verifyTarget(dir) {
  let handle;
  try {
    handle = await dir.getFileHandle("manifest.json");
  } catch {
    throw new Error("That folder has no manifest.json — pick the folder you loaded as unpacked.");
  }
  const text = await (await handle.getFile()).text();
  let manifest;
  try { manifest = JSON.parse(text); } catch { throw new Error("The existing manifest.json is not readable JSON."); }
  if (manifest.name !== chrome.runtime.getManifest().name) {
    throw new Error(`That folder holds "${manifest.name}", not RSSuperx. Refusing to overwrite it.`);
  }
  return manifest.version || "unknown";
}

async function writeFile(dir, path, data) {
  let cursor = dir;
  for (let i = 0; i < path.length - 1; i++) {
    cursor = await cursor.getDirectoryHandle(path[i], { create: true });
  }
  const name = path[path.length - 1];

  try {
    const existing = await (await cursor.getFileHandle(name)).getFile();
    if (existing.size === data.byteLength) {
      const bytes = new Uint8Array(await existing.arrayBuffer());
      let same = true;
      for (let i = 0; i < bytes.length; i++) {
        if (bytes[i] !== data[i]) { same = false; break; }
      }
      if (same) return false;
    }
  } catch { /* new file */ }

  const handle = await cursor.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  await writable.write(data);
  await writable.close();
  return true;
}

function zipAllowed(url) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === "https:" && ALLOWED_ZIP_HOSTS.includes(parsed.hostname);
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ actions */

async function applyUpdate() {
  if (busy) return;
  const target = targetRelease();

  if (!target) { log("Pick a release first.", "warn"); return; }
  if (typeof window.showDirectoryPicker !== "function") {
    log("This browser will not open a folder picker from an extension page.", "warn");
    log("Use Download ZIP, replace the files manually, then Reload extension.", "step");
    return;
  }
  if (!zipAllowed(target.zipUrl)) {
    log("Refusing to download from an unexpected host: " + target.zipUrl, "bad");
    return;
  }

  setBusy(true);
  progress(4);

  try {
    log(`Target ${prettyTag(target.tag)}${target.prerelease ? " (pre-release)" : ""}.`, "step");
    log("Pick your RSSuperx extension folder (the one containing manifest.json).", "step");
    const dir = await window.showDirectoryPicker({ id: "rssuperx-update", mode: "readwrite" });

    if (typeof dir.requestPermission === "function") {
      const state = await dir.requestPermission({ mode: "readwrite" });
      if (state !== "granted") throw new Error("Write permission was not granted.");
    }

    progress(12);
    log(`Target verified: RSSuperx v${await verifyTarget(dir)}.`, "ok");

    log("Downloading…", "step");
    const response = await fetch(target.zipUrl, { cache: "no-store", redirect: "follow" });
    if (!response.ok) throw new Error("Download failed: HTTP " + response.status);
    const buffer = await response.arrayBuffer();
    progress(45);
    log(`Downloaded ${(buffer.byteLength / 1024).toFixed(0)} KB.`, "ok");

    log("Extracting…", "step");
    const files = await extract(buffer);
    progress(60);
    log(`${files.length} files ready.`, "ok");

    const manifestFile = files.find((f) => f.path.length === 1 && f.path[0] === "manifest.json");
    const incoming = JSON.parse(new TextDecoder().decode(manifestFile.data));
    if (incoming.name !== chrome.runtime.getManifest().name) {
      throw new Error("The downloaded package is a different extension. Aborting.");
    }
    log(`Package declares manifest v${incoming.version}.`, "info");

    let written = 0, skipped = 0;
    for (let i = 0; i < files.length; i++) {
      const changed = await writeFile(dir, files[i].path, files[i].data);
      if (changed) { written++; log("wrote " + files[i].path.join("/"), "ok"); }
      else skipped++;
      progress(60 + Math.round(((i + 1) / files.length) * 35));
    }
    log(`${written} file(s) updated, ${skipped} unchanged.`, "ok");

    /* Stamp the tag: manifest versions cannot express -beta.N. */
    await chrome.storage.local.set({
      update: Object.assign({}, INFO, {
        installedTag: target.tag,
        selectedTag: target.tag,
        justUpdated: target.tag
      })
    });
    log(`Stamped installed build as ${prettyTag(target.tag)}.`, "ok");

    progress(100);
    log("Reloading in 3 seconds — this tab will close.", "step");
    for (let n = 3; n > 0; n--) {
      log(`… ${n}`, "info");
      await new Promise((r) => setTimeout(r, 1000));
    }
    await send("RELOAD_EXTENSION");
  } catch (error) {
    if (error && error.name === "AbortError") {
      log("Folder selection cancelled — nothing was changed.", "warn");
    } else {
      log((error && error.message) || String(error), "bad");
      log("Fall back to Download ZIP + manual replace + Reload extension.", "step");
    }
    progress(0);
    setBusy(false);
  }
}

async function downloadZip() {
  const target = targetRelease();
  if (!target) return;
  if (!zipAllowed(target.zipUrl)) { log("Unexpected download host — blocked.", "bad"); return; }
  log(`Starting ZIP download for ${prettyTag(target.tag)}…`, "step");
  const link = document.createElement("a");
  link.href = target.zipUrl;
  link.download = `rssuperx-${normalizeTag(target.tag)}.zip`;
  document.body.append(link);
  link.click();
  link.remove();
  log("After replacing files, Reload and then Mark installed on this release.", "info");
}

async function checkNow() {
  if (busy) return;
  setBusy(true);
  log("Querying GitHub releases…", "step");
  const result = await send("CHECK_UPDATE");
  if (result && result.info) INFO = result.info;
  STATE = (result && result.state) || STATE;

  if (result && result.ok) {
    const count = (INFO.releases || []).length;
    const pre = (INFO.releases || []).filter((r) => r.prerelease).length;
    log(result.unchanged ? "No change since the last check." : `${count} release(s), ${pre} pre-release(s).`, "ok");
    if (STATE === "newer") log(`${prettyTag(INFO.tag)} is newer than ${prettyTag(installedRef())}.`, "ok");
    else if (STATE === "unknown-build") log("Installed pre-release build is unstamped — use Mark installed.", "warn");
  } else {
    log((result && result.error) || "Check failed.", "bad");
  }
  paint();
  setBusy(false);
}

async function pushSettings(patch) {
  const result = await send("SET_SETTINGS", { patch });
  if (result && result.settings) SETTINGS = result.settings;
  paint();
}

/* ------------------------------------------------------------------ wiring */

function capability() {
  const parts = [];
  parts.push(typeof window.showDirectoryPicker === "function"
    ? "<b>Automatic apply is available</b> in this browser. You will be asked to pick the extension folder once."
    : "<b>Automatic apply is unavailable</b> here — Chrome blocks the folder picker in this context. Use the manual path.");
  parts.push(typeof DecompressionStream === "undefined"
    ? " ZIP inflation is unsupported on this build."
    : " ZIP inflation runs locally, no third-party code.");
  $("capability").innerHTML = parts.join("");
}

function bind() {
  $("btnCheck").addEventListener("click", checkNow);
  $("btnApply").addEventListener("click", applyUpdate);
  $("btnDownload").addEventListener("click", downloadZip);
  $("btnReload").addEventListener("click", async () => {
    log("Reloading — this tab will close.", "step");
    await send("RELOAD_EXTENSION");
  });

  $("btnRelease").addEventListener("click", () => {
    const target = targetRelease();
    chrome.tabs.create({ url: (target && target.htmlUrl) || `https://github.com/${SETTINGS.updateRepo}/releases` });
  });

  $("btnCopy").addEventListener("click", async () => {
    const target = targetRelease();
    if (!target) return;
    try {
      await navigator.clipboard.writeText(target.zipUrl);
      log("ZIP link copied to clipboard.", "ok");
    } catch {
      log("Clipboard unavailable — link: " + target.zipUrl, "warn");
    }
  });

  $("btnDismiss").addEventListener("click", async () => {
    const target = targetRelease();
    if (!target) return;
    const hide = SETTINGS.updateDismissed !== target.tag;
    await send("DISMISS_UPDATE", { tag: hide ? target.tag : "" });
    await refresh();
    log(hide ? "Badge hidden for " + target.tag : "Badge restored for " + target.tag, "info");
  });

  $("releaseList").addEventListener("click", async (event) => {
    const trigger = event.target.closest("[data-act]");
    if (!trigger) return;
    const tag = trigger.closest(".rel").dataset.tag;
    if (!tag) return;

    if (trigger.dataset.act === "target") {
      const result = await send("SELECT_RELEASE", { tag });
      if (result && result.ok) { INFO = result.info; STATE = result.state; paint(); log("Target set to " + prettyTag(tag), "step"); }
      else log((result && result.error) || "Could not select release.", "bad");
      return;
    }

    const unmark = INFO.installedTag === tag;
    const result = await send("SET_INSTALLED_TAG", { tag: unmark ? "" : tag });
    if (result && result.ok) {
      INFO = result.info;
      STATE = result.state;
      paint();
      log(unmark ? "Installed build cleared — falling back to manifest version." : "Installed build stamped as " + prettyTag(tag), "ok");
    }
  });

  $("installedTag").addEventListener("change", async (e) => {
    const result = await send("SET_INSTALLED_TAG", { tag: e.target.value });
    if (result && result.ok) { INFO = result.info; STATE = result.state; paint(); }
  });

  $("repo").addEventListener("change", (e) => pushSettings({ updateRepo: e.target.value.trim() }));
  $("channel").addEventListener("change", (e) => pushSettings({ updateChannel: e.target.value }));
  $("hours").addEventListener("change", (e) => pushSettings({ updateCheckHours: Number(e.target.value) }));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) SETTINGS = changes.settings.newValue || {};
    if (changes.update) INFO = changes.update.newValue || { releases: [] };
    paint();
  });
}

(async function init() {
  bind();
  capability();
  log(`Manifest version v${CURRENT}.`, "info");
  await refresh();
  if (INFO.installedTag) log(`Installed build stamped as ${prettyTag(INFO.installedTag)}.`, "ok");
  else log("Installed build not stamped — pre-release comparisons use the manifest version.", "warn");
  if (!INFO.checkedAt) await checkNow();
})();
