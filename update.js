/* RSSuperx — update assistant */

const CURRENT = chrome.runtime.getManifest().version;
const ALLOWED_ZIP_HOSTS = ["api.github.com", "codeload.github.com", "github.com", "objects.githubusercontent.com"];
const MAX_FILES = 400;
const MAX_FILE_BYTES = 8 * 1024 * 1024;

const $ = (id) => document.getElementById(id);
let SETTINGS = {};
let INFO = {};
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
  for (const id of ["btnApply", "btnCheck", "btnDownload", "btnReload"]) {
    $(id).disabled = value;
  }
}

async function send(type, payload) {
  try {
    const response = await chrome.runtime.sendMessage(Object.assign({ type }, payload || {}));
    return response || { ok: false, error: "No response from the background worker." };
  } catch (error) {
    return { ok: false, error: (error && error.message) || String(error) };
  }
}

function normalizeTag(tag) {
  return String(tag || "").trim().replace(/^v/i, "");
}

function compareVersions(a, b) {
  const pa = normalizeTag(a).split("-");
  const pb = normalizeTag(b).split("-");
  const na = (pa[0] || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const nb = (pb[0] || "0").split(".").map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(na.length, nb.length); i++) {
    const d = (na[i] || 0) - (nb[i] || 0);
    if (d !== 0) return d > 0 ? 1 : -1;
  }
  if (pa.length > 1 && pb.length === 1) return -1;
  if (pa.length === 1 && pb.length > 1) return 1;
  if (pa.length > 1 && pb.length > 1) return pa[1] > pb[1] ? 1 : pa[1] < pb[1] ? -1 : 0;
  return 0;
}

function available() {
  return Boolean(INFO.tag) && compareVersions(INFO.tag, CURRENT) > 0;
}

/* -------------------------------------------------------------------- paint */

function paint() {
  $("verCurrent").textContent = "v" + CURRENT;
  $("repo").value = SETTINGS.updateRepo || "";
  $("channel").value = SETTINGS.updateChannel || "prerelease";
  $("hours").value = String(SETTINGS.updateCheckHours ?? 12);

  const row = $("statusRow");
  const text = $("statusText");
  const badge = $("latestBadge");

  if (INFO.error) {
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

  if (!INFO.tag) {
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

  $("verLatest").textContent = "v" + normalizeTag(INFO.tag);
  badge.textContent = INFO.prerelease ? "pre-release" : "stable";
  badge.className = "badge " + (INFO.prerelease ? "pre" : "ok");

  const when = INFO.publishedAt ? new Date(INFO.publishedAt).toLocaleString() : "unknown date";
  const dismissed = SETTINGS.updateDismissed === INFO.tag;

  if (available()) {
    row.className = "status new";
    text.textContent = `Update available — published ${when}.` + (dismissed ? " (hidden from the badge)" : "");
  } else {
    row.className = "status ok";
    text.textContent = `You are up to date — newest release published ${when}.`;
  }

  $("notes").textContent = (INFO.name ? INFO.name + "\n\n" : "") + (INFO.body || "This release has no description.");
  $("btnApply").disabled = busy;
  $("btnDownload").disabled = false;
  $("btnDismiss").disabled = false;
  $("btnDismiss").textContent = dismissed ? "Un-hide this version" : "Hide this version";
}

async function refresh() {
  const { settings } = await chrome.storage.local.get("settings");
  SETTINGS = settings || {};
  const result = await send("GET_UPDATE");
  INFO = (result && result.info) || {};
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

    const method = view.getUint16(p + 10, true);
    const compSize = view.getUint32(p + 20, true);
    const rawSize = view.getUint32(p + 24, true);
    const nameLen = view.getUint16(p + 28, true);
    const extraLen = view.getUint16(p + 30, true);
    const commentLen = view.getUint16(p + 32, true);
    const localOffset = view.getUint32(p + 42, true);
    const name = decoder.decode(new Uint8Array(buffer, p + 46, nameLen));

    entries.push({ name, method, compSize, rawSize, localOffset });
    p += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

function safeRelativePath(name) {
  const cleaned = String(name).replace(/\\/g, "/");
  if (!cleaned || cleaned.endsWith("/")) return null;
  if (cleaned.startsWith("/") || /^[a-z]:/i.test(cleaned)) return null;

  const parts = cleaned.split("/").filter(Boolean);
  if (parts.length < 2) return null;                 /* strip the GitHub root folder */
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

    const nameLen = view.getUint16(off + 26, true);
    const extraLen = view.getUint16(off + 28, true);
    const start = off + 30 + nameLen + extraLen;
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

  if (typeof window.showDirectoryPicker !== "function") {
    log("This browser will not open a folder picker from an extension page.", "warn");
    log("Use Download ZIP, replace the files manually, then press Reload extension.", "step");
    return;
  }
  if (!available()) {
    log("Already on the newest release for this channel.", "warn");
    return;
  }
  if (!zipAllowed(INFO.zipUrl)) {
    log("Refusing to download from an unexpected host: " + INFO.zipUrl, "bad");
    return;
  }

  setBusy(true);
  progress(4);

  try {
    log("Pick your RSSuperx extension folder (the one containing manifest.json).", "step");
    const dir = await window.showDirectoryPicker({ id: "rssuperx-update", mode: "readwrite" });

    if (typeof dir.requestPermission === "function") {
      const state = await dir.requestPermission({ mode: "readwrite" });
      if (state !== "granted") throw new Error("Write permission was not granted.");
    }

    progress(12);
    const oldVersion = await verifyTarget(dir);
    log(`Target verified: RSSuperx v${oldVersion}.`, "ok");

    log(`Downloading ${INFO.tag} …`, "step");
    const response = await fetch(INFO.zipUrl, { cache: "no-store", redirect: "follow" });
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
    log(`Package declares v${incoming.version}.`, "info");

    let written = 0;
    let skipped = 0;
    for (let i = 0; i < files.length; i++) {
      const changed = await writeFile(dir, files[i].path, files[i].data);
      if (changed) { written++; log("wrote " + files[i].path.join("/"), "ok"); }
      else skipped++;
      progress(60 + Math.round(((i + 1) / files.length) * 35));
    }

    log(`${written} file(s) updated, ${skipped} unchanged.`, "ok");
    await chrome.storage.local.set({
      update: Object.assign({}, INFO, { justUpdated: normalizeTag(incoming.version || INFO.tag) })
    });

    progress(100);
    log("Reloading the extension in 3 seconds — this tab will close.", "step");
    for (let n = 3; n > 0; n--) {
      log(`… ${n}`, "info");
      await new Promise((r) => setTimeout(r, 1000));
    }
    await send("RELOAD_EXTENSION");
  } catch (error) {
    const message = (error && error.message) || String(error);
    if (error && error.name === "AbortError") {
      log("Folder selection cancelled — nothing was changed.", "warn");
    } else {
      log(message, "bad");
      log("Fall back to Download ZIP + manual replace + Reload extension.", "step");
    }
    progress(0);
    setBusy(false);
  }
}

async function downloadZip() {
  if (!INFO.tag) return;
  if (!zipAllowed(INFO.zipUrl)) { log("Unexpected download host — blocked.", "bad"); return; }
  log("Starting ZIP download…", "step");
  const link = document.createElement("a");
  link.href = INFO.zipUrl;
  link.download = `rssuperx-${normalizeTag(INFO.tag)}.zip`;
  document.body.append(link);
  link.click();
  link.remove();
  log("Extract it, copy the inner folder's contents over your extension folder, then Reload.", "info");
}

async function reloadExtension() {
  log("Reloading — this tab will close.", "step");
  await send("RELOAD_EXTENSION");
}

async function checkNow() {
  if (busy) return;
  setBusy(true);
  log("Querying GitHub releases…", "step");
  const result = await send("CHECK_UPDATE");
  INFO = (result && result.info) || INFO;
  if (result && result.ok) {
    log(result.unchanged ? "No change since the last check." : `Newest tag: ${INFO.tag || "none"}`, "ok");
    if (available()) log(`v${normalizeTag(INFO.tag)} is newer than v${CURRENT}.`, "ok");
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
  $("btnReload").addEventListener("click", reloadExtension);

  $("btnRelease").addEventListener("click", () => {
    const url = INFO.htmlUrl || `https://github.com/${SETTINGS.updateRepo}/releases`;
    chrome.tabs.create({ url });
  });

  $("btnCopy").addEventListener("click", async () => {
    if (!INFO.zipUrl) return;
    try {
      await navigator.clipboard.writeText(INFO.zipUrl);
      log("ZIP link copied to clipboard.", "ok");
    } catch {
      log("Clipboard unavailable — link: " + INFO.zipUrl, "warn");
    }
  });

  $("btnDismiss").addEventListener("click", async () => {
    const hide = SETTINGS.updateDismissed !== INFO.tag;
    await send("DISMISS_UPDATE", { tag: hide ? INFO.tag : "" });
    await refresh();
    log(hide ? "Badge hidden for " + INFO.tag : "Badge restored for " + INFO.tag, "info");
  });

  $("repo").addEventListener("change", (e) => pushSettings({ updateRepo: e.target.value.trim() }));
  $("channel").addEventListener("change", (e) => pushSettings({ updateChannel: e.target.value }));
  $("hours").addEventListener("change", (e) => pushSettings({ updateCheckHours: Number(e.target.value) }));

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "local") return;
    if (changes.settings) SETTINGS = changes.settings.newValue || {};
    if (changes.update) INFO = changes.update.newValue || {};
    paint();
  });
}

(async function init() {
  bind();
  capability();
  log(`Installed version v${CURRENT}.`, "info");
  await refresh();
  if (!INFO.checkedAt) await checkNow();
})();
