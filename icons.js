/* RSSuperx — Icon Studio */

const PALETTES = {
  signal: { stops: ["#FF9A1F", "#FF3D6E", "#7C3AED"], ink: "#FFF7EE", glow: "#FF3D6E" },
  ember: { stops: ["#FFD166", "#FF8A1F", "#E11D48"], ink: "#2A1002", glow: "#FF8A1F" },
  broadcast: { stops: ["#22D3EE", "#38BDF8", "#A3E635"], ink: "#04202A", glow: "#22D3EE" },
  violet: { stops: ["#6366F1", "#8B5CF6", "#FF3D6E"], ink: "#FFF7EE", glow: "#8B5CF6" },
  terminal: { stops: ["#A3E635", "#3BF07A", "#22D3EE"], ink: "#04170C", glow: "#3BF07A" },
  slate: { stops: ["#283044", "#1A2130", "#0C1018"], ink: "#FF9A1F", glow: "#FF8A1F" }
};

const DEFAULTS = {
  palette: "signal", angle: 115, radius: 30, scale: 100, weight: 13,
  dot: 12, glow: 14, rotate: 0, sheen: 24, arcs: 2,
  tile: true, grain: false, simplify: true
};

let cfg = Object.assign({}, DEFAULTS);
const $ = (id) => document.getElementById(id);

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.max(0, Math.min(r, w / 2, h / 2));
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

function draw(canvas, size) {
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  const s = size / 128;
  const pal = PALETTES[cfg.palette] || PALETTES.signal;
  const tiny = cfg.simplify && size <= 20;

  ctx.clearRect(0, 0, size, size);

  if (cfg.tile) {
    const rad = (cfg.radius / 128) * size;
    roundRect(ctx, 0.5 * s, 0.5 * s, size - s, size - s, rad);

    const a = (cfg.angle * Math.PI) / 180;
    const cx = size / 2;
    const cy = size / 2;
    const half = size / 2;
    const grad = ctx.createLinearGradient(
      cx - Math.cos(a) * half, cy - Math.sin(a) * half,
      cx + Math.cos(a) * half, cy + Math.sin(a) * half
    );
    pal.stops.forEach((color, i) => grad.addColorStop(pal.stops.length === 1 ? 0 : i / (pal.stops.length - 1), color));

    if (cfg.glow > 0 && size >= 32) {
      ctx.save();
      ctx.shadowColor = pal.glow;
      ctx.shadowBlur = (cfg.glow / 128) * size;
      ctx.fillStyle = grad;
      ctx.fill();
      ctx.restore();
    } else {
      ctx.fillStyle = grad;
      ctx.fill();
    }

    const sheen = ctx.createLinearGradient(0, 0, 0, size);
    sheen.addColorStop(0, `rgba(255,255,255,${cfg.sheen / 100})`);
    sheen.addColorStop(0.55, "rgba(255,255,255,0.02)");
    sheen.addColorStop(1, "rgba(0,0,0,0.20)");
    ctx.fillStyle = sheen;
    ctx.fill();

    ctx.lineWidth = Math.max(1, 2 * s);
    ctx.strokeStyle = "rgba(255,255,255,0.30)";
    ctx.stroke();
  }

  ctx.save();
  ctx.translate(size / 2, size / 2);
  ctx.rotate((cfg.rotate * Math.PI) / 180);
  const k = cfg.scale / 100;
  ctx.scale(k, k);
  ctx.translate(-size / 2, -size / 2);

  const cx = 42 * s;
  const cy = 86 * s;
  ctx.strokeStyle = pal.ink;
  ctx.fillStyle = pal.ink;
  ctx.lineCap = "round";
  ctx.lineWidth = Math.max(1.4, cfg.weight * s);

  const count = tiny ? 1 : cfg.arcs;
  const radii = [34, 62, 90].slice(0, count);
  for (const r of radii) {
    if (r * s * k > size * 0.92) continue;
    ctx.beginPath();
    ctx.arc(cx, cy, r * s, -Math.PI / 2, 0);
    ctx.stroke();
  }

  ctx.beginPath();
  ctx.arc(cx, cy, Math.max(1.6, cfg.dot * s), 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  if (cfg.grain && size >= 48) {
    const image = ctx.getImageData(0, 0, size, size);
    const data = image.data;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i + 3] === 0) continue;
      const n = (Math.random() - 0.5) * 16;
      data[i] = Math.max(0, Math.min(255, data[i] + n));
      data[i + 1] = Math.max(0, Math.min(255, data[i + 1] + n));
      data[i + 2] = Math.max(0, Math.min(255, data[i + 2] + n));
    }
    ctx.putImageData(image, 0, 0);
  }
}

function renderAll() {
  draw($("preview"), 512);
  $("preview").style.width = "264px";
  $("preview").style.height = "264px";
  draw($("p16"), 16);
  draw($("p32"), 32);
  draw($("p48"), 48);
  draw($("p128"), 128);
  draw($("mockDark"), 32);
  draw($("mockLight"), 32);

  $("angleOut").textContent = cfg.angle + "°";
  $("radiusOut").textContent = String(cfg.radius);
  $("scaleOut").textContent = cfg.scale + "%";
  $("weightOut").textContent = String(cfg.weight);
  $("dotOut").textContent = String(cfg.dot);
  $("glowOut").textContent = String(cfg.glow);
  $("rotateOut").textContent = cfg.rotate + "°";
  $("sheenOut").textContent = cfg.sheen + "%";
  $("arcCount").textContent = String(cfg.arcs);
}

function syncInputs() {
  $("palette").value = cfg.palette;
  $("angle").value = cfg.angle;
  $("radius").value = cfg.radius;
  $("scale").value = cfg.scale;
  $("weight").value = cfg.weight;
  $("dot").value = cfg.dot;
  $("glow").value = cfg.glow;
  $("rotate").value = cfg.rotate;
  $("sheen").value = cfg.sheen;
  $("tile").checked = cfg.tile;
  $("grain").checked = cfg.grain;
  $("autoSimplify").checked = cfg.simplify;
}

function flash(message) {
  const node = $("flash");
  node.textContent = message;
  node.classList.add("on");
  clearTimeout(flash.timer);
  flash.timer = setTimeout(() => node.classList.remove("on"), 2200);
}

function download(size, filename) {
  return new Promise((resolve) => {
    const canvas = document.createElement("canvas");
    draw(canvas, size);
    canvas.toBlob((blob) => {
      if (!blob) return resolve(false);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = filename || `icon${size}.png`;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      resolve(true);
    }, "image/png");
  });
}

const SNIPPET = `"icons": {
  "16": "icons/icon16.png",
  "32": "icons/icon32.png",
  "48": "icons/icon48.png",
  "128": "icons/icon128.png"
},
"action": {
  "default_title": "RSSuperx — signal inbox",
  "default_popup": "popup.html",
  "default_icon": {
    "16": "icons/icon16.png",
    "32": "icons/icon32.png",
    "48": "icons/icon48.png",
    "128": "icons/icon128.png"
  }
}`;

function bindRange(id, key, cast) {
  $(id).addEventListener("input", (event) => {
    cfg[key] = cast ? cast(event.target.value) : Number(event.target.value);
    renderAll();
  });
}

bindRange("angle", "angle");
bindRange("radius", "radius");
bindRange("scale", "scale");
bindRange("weight", "weight");
bindRange("dot", "dot");
bindRange("glow", "glow");
bindRange("rotate", "rotate");
bindRange("sheen", "sheen");

$("palette").addEventListener("change", (e) => { cfg.palette = e.target.value; renderAll(); });
$("tile").addEventListener("change", (e) => { cfg.tile = e.target.checked; renderAll(); });
$("grain").addEventListener("change", (e) => { cfg.grain = e.target.checked; renderAll(); });
$("autoSimplify").addEventListener("change", (e) => { cfg.simplify = e.target.checked; renderAll(); });

$("arcMinus").addEventListener("click", () => { cfg.arcs = Math.max(1, cfg.arcs - 1); renderAll(); });
$("arcPlus").addEventListener("click", () => { cfg.arcs = Math.min(3, cfg.arcs + 1); renderAll(); });

$("reset").addEventListener("click", () => {
  cfg = Object.assign({}, DEFAULTS);
  syncInputs();
  renderAll();
  flash("Reset to the shipped RSSuperx mark.");
});

$("random").addEventListener("click", () => {
  const keys = Object.keys(PALETTES);
  const pick = (min, max) => Math.round(min + Math.random() * (max - min));
  cfg = Object.assign({}, cfg, {
    palette: keys[Math.floor(Math.random() * keys.length)],
    angle: pick(0, 360),
    radius: pick(8, 60),
    scale: pick(78, 122),
    weight: pick(8, 19),
    dot: pick(8, 18),
    glow: pick(0, 34),
    rotate: pick(-24, 24),
    sheen: pick(6, 48),
    arcs: pick(1, 3)
  });
  syncInputs();
  renderAll();
  flash("Randomized — export it if you like it.");
});

$("download").addEventListener("click", async () => {
  const size = Number($("exportSize").value);
  await download(size);
  flash(`Saved icon${size}.png`);
});

$("downloadAll").addEventListener("click", async () => {
  for (const size of [16, 32, 48, 128]) {
    await download(size);
    await new Promise((r) => setTimeout(r, 350));
  }
  flash("Saved all four PNGs — move them into icons/.");
});

$("copy").addEventListener("click", async () => {
  try {
    await navigator.clipboard.writeText(SNIPPET);
    flash("Manifest snippet copied.");
  } catch {
    const area = document.createElement("textarea");
    area.value = SNIPPET;
    document.body.append(area);
    area.select();
    document.execCommand("copy");
    area.remove();
    flash("Manifest snippet copied.");
  }
});

$("snippet").textContent = SNIPPET;
syncInputs();
renderAll();
