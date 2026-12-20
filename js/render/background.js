/*
 * background.js — procedural equirectangular world backdrops.
 *
 * Each theme is painted once onto a 4096 × 2048 canvas (seeded, so a seed
 * always builds the same world); the renderer then blits the region that
 * matches the camera pose. Palettes drive sky, hills, ground and clutter.
 */
import { WORLD } from "../core/constants.js";
import { clamp, mulberry32, randRange } from "../core/utils.js";

const PALETTES = {
  meadow: {
    skyTop: "#a9c9c6",
    skyBottom: "#ece3c6",
    sun: "rgba(255, 244, 200, 0.55)",
    hillFar: "#7e9a70",
    hillNear: "#5e7d50",
    fieldTop: "#6d8848",
    fieldBottom: "#2f4226",
    grass: ["#68883e", "#7d9b4b", "#536f34", "#8aa45c"],
    flowers: ["#f4efdc", "#f1c84a", "#e69b48", "#cc7fa8", "#c7d66b"],
    haze: "rgba(233, 224, 189, 0.16)"
  },
  dusk: {
    skyTop: "#403858",
    skyBottom: "#e79b6d",
    sun: "rgba(255, 177, 112, 0.75)",
    hillFar: "#54445a",
    hillNear: "#3a3340",
    fieldTop: "#51452f",
    fieldBottom: "#1e231b",
    grass: ["#4e5031", "#665b3a", "#3a3f29", "#766541"],
    flowers: ["#e5c3a6", "#d99e62", "#c77d75", "#b9a7cf", "#d7c26f"],
    haze: "rgba(228, 143, 96, 0.18)"
  },
  night: {
    skyTop: "#030d17",
    skyBottom: "#102a34",
    sun: "rgba(219, 233, 224, 0.7)",
    hillFar: "#0c1c24",
    hillNear: "#081511",
    fieldTop: "#0b1a12",
    fieldBottom: "#030805",
    grass: ["#102317", "#172b1d", "#0b1b12", "#213427"],
    flowers: ["#b9c9b5", "#d3d7bf", "#88a5a2", "#c8b7a0", "#d8dcc3"],
    haze: "rgba(85, 126, 134, 0.13)"
  },
  greenhouse: {
    skyTop: "#d8e1cf",
    skyBottom: "#eef0dc",
    sun: "rgba(255, 255, 230, 0.7)",
    hillFar: "#b8c5ab",
    hillNear: "#9faf92",
    fieldTop: "#8f9f78",
    fieldBottom: "#566346",
    grass: ["#7e9565", "#93a977", "#6b8056", "#a4b78a"],
    flowers: ["#f2e9c2", "#e7c75e", "#d6a45d", "#e6dfc8", "#b8c994"],
    haze: "rgba(244, 247, 227, 0.26)"
  },
  hedge: {
    skyTop: "#8da89f",
    skyBottom: "#d6d7b5",
    sun: "rgba(246, 241, 199, 0.45)",
    hillFar: "#647d5b",
    hillNear: "#3d553b",
    fieldTop: "#3c5531",
    fieldBottom: "#16210f",
    grass: ["#415d30", "#536f3d", "#314828", "#6b824d"],
    flowers: ["#ded9c0", "#e4d383", "#cf9e5e", "#a8b981", "#dbc6a8"],
    haze: "rgba(213, 218, 189, 0.15)"
  },
  lab: {
    skyTop: "#c9cabf",
    skyBottom: "#dedcd1",
    sun: "rgba(255, 255, 245, 0.6)",
    hillFar: "#b8b9ae",
    hillNear: "#a6a79c",
    fieldTop: "#b9b9ae",
    fieldBottom: "#8d8e84",
    grass: ["#a7a89d", "#b8b9ae", "#96978c", "#c2c2b7"],
    flowers: ["#d9d8ce", "#c4c5ba", "#e2e0d4", "#b0b1a6"],
    haze: "rgba(250, 250, 240, 0.2)"
  }
};

/** Placeholder kept for palette blending; currently returns the first colour. */
function lerpColor(a, b, t) {
  void b;
  void t;
  return a;
}

/** Path helper: rounded rectangle (radius clamped to half-size). */
function roundedRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** Sky gradient, sun/moon glow and (for night) stars above the horizon. */
function drawSky(ctx, W, H, horizon, palette, rng, theme) {
  const grad = ctx.createLinearGradient(0, 0, 0, horizon);
  grad.addColorStop(0, palette.skyTop);
  grad.addColorStop(1, palette.skyBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, horizon + 2);

  if (theme === "night") {
    for (let i = 0; i < 260; i++) {
      const x = rng() * W;
      const y = rng() * horizon * 0.75;
      const a = randRange(rng, 0.15, 0.8);
      const r = randRange(rng, 0.6, 1.8);
      ctx.fillStyle = `rgba(214, 231, 228, ${a})`;
      ctx.beginPath();
      ctx.arc(x, y, r, 0, Math.PI * 2);
      ctx.fill();
    }
    const mx = W * 0.7;
    const my = horizon * 0.26;
    const glow = ctx.createRadialGradient(mx, my, 0, mx, my, 210);
    glow.addColorStop(0, "rgba(220, 235, 220, 0.34)");
    glow.addColorStop(0.18, "rgba(203, 225, 214, 0.2)");
    glow.addColorStop(1, "rgba(180, 210, 200, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(mx - 260, my - 260, 520, 520);
    ctx.fillStyle = "rgba(230, 238, 226, 0.85)";
    ctx.beginPath();
    ctx.arc(mx, my, 34, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "rgba(196, 210, 200, 0.22)";
    ctx.beginPath();
    ctx.arc(mx - 9, my - 5, 12, 0, Math.PI * 2);
    ctx.arc(mx + 13, my + 8, 7, 0, Math.PI * 2);
    ctx.fill();
  } else if (theme === "lab" || theme === "greenhouse") {
    const glow = ctx.createRadialGradient(W * 0.52, horizon * 0.5, 0, W * 0.52, horizon * 0.5, W * 0.6);
    glow.addColorStop(0, "rgba(255, 255, 247, 0.55)");
    glow.addColorStop(1, "rgba(255, 255, 255, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, horizon);
  } else {
    const sx = theme === "dusk" ? W * 0.32 : W * 0.73;
    const sy = horizon * (theme === "dusk" ? 0.66 : 0.34);
    const glow = ctx.createRadialGradient(sx, sy, 0, sx, sy, theme === "dusk" ? 460 : 280);
    glow.addColorStop(0, palette.sun);
    glow.addColorStop(1, "rgba(255, 240, 190, 0)");
    ctx.fillStyle = glow;
    ctx.fillRect(sx - 470, sy - 470, 940, 940);
    if (theme === "dusk") {
      ctx.fillStyle = "rgba(255, 194, 141, 0.35)";
      ctx.beginPath();
      ctx.arc(sx, sy, 76, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  // Soft cloud bands.
  if (theme !== "night" && theme !== "lab") {
    ctx.save();
    ctx.globalAlpha = theme === "dusk" ? 0.16 : 0.12;
    for (let i = 0; i < 8; i++) {
      const x = rng() * W;
      const y = randRange(rng, horizon * 0.15, horizon * 0.78);
      const w = randRange(rng, W * 0.06, W * 0.2);
      const h = randRange(rng, 10, 44);
      ctx.fillStyle = theme === "night" ? "#bdd5d0" : "#fff7e2";
      ctx.beginPath();
      ctx.ellipse(x, y, w, h, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  // Atmospheric haze at the horizon.
  const haze = ctx.createLinearGradient(0, horizon - 130, 0, horizon + 60);
  haze.addColorStop(0, "rgba(255,255,255,0)");
  haze.addColorStop(0.8, palette.haze);
  haze.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = haze;
  ctx.fillRect(0, horizon - 140, W, 210);
}

/** Two distant hill ridges meeting at the horizon line. */
function drawHills(ctx, W, horizon, palette, rng) {
  for (let layer = 0; layer < 2; layer++) {
    const yBase = horizon - 50 + layer * 34;
    const amplitude = 45 + layer * 38;
    ctx.beginPath();
    ctx.moveTo(0, yBase);
    for (let x = 0; x <= W; x += 80) {
      const y = yBase - Math.sin(x * (0.0012 + layer * 0.0004) + layer * 2.1) * amplitude - rng() * 18;
      ctx.lineTo(x, y);
    }
    ctx.lineTo(W, horizon + 100);
    ctx.lineTo(0, horizon + 100);
    ctx.closePath();
    ctx.fillStyle = layer === 0 ? palette.hillFar : palette.hillNear;
    ctx.globalAlpha = layer === 0 ? 0.72 : 0.92;
    ctx.fill();
    ctx.globalAlpha = 1;
  }
}

/** Ground gradient with textured grass/structure detail below the horizon. */
function drawGround(ctx, W, H, horizon, palette, rng, theme) {
  const grad = ctx.createLinearGradient(0, horizon, 0, H);
  grad.addColorStop(0, palette.fieldTop);
  grad.addColorStop(0.45, palette.fieldTop);
  grad.addColorStop(1, palette.fieldBottom);
  ctx.fillStyle = grad;
  ctx.fillRect(0, horizon, W, H - horizon);

  if (theme === "lab") {
    drawLabFloor(ctx, W, H, horizon, palette, rng);
    return;
  }
  if (theme === "greenhouse") {
    drawGreenhouseFloor(ctx, W, H, horizon, palette, rng);
  }

  // Mottled undergrowth.
  for (let i = 0; i < 460; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon, H);
    const depth = (y - horizon) / (H - horizon);
    const rw = randRange(rng, 30, 120) * (0.4 + depth);
    const rh = randRange(rng, 8, 26) * (0.5 + depth);
    ctx.fillStyle = rng() > 0.5 ? "rgba(18, 28, 12, 0.12)" : "rgba(210, 220, 160, 0.06)";
    ctx.beginPath();
    ctx.ellipse(x, y, rw, rh, randRange(rng, -0.3, 0.3), 0, Math.PI * 2);
    ctx.fill();
  }

  // Grass blades.
  const count = theme === "hedge" ? 1400 : 2600;
  for (let i = 0; i < count; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon + 10, H + 20);
    const depth = (y - horizon) / (H - horizon);
    const len = randRange(rng, 6, 26) * (0.35 + depth * 1.6);
    const lean = randRange(rng, -0.5, 0.5);
    ctx.strokeStyle = palette.grass[(rng() * palette.grass.length) | 0];
    ctx.globalAlpha = randRange(rng, 0.16, 0.52);
    ctx.lineWidth = randRange(rng, 1, 3.2);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + lean * len * 0.5, y - len * 0.55, x + lean * len, y - len);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  if (theme === "hedge") {
    drawHedgeLeaves(ctx, W, H, horizon, palette, rng);
  } else if (theme !== "greenhouse") {
    drawFlowers(ctx, W, H, horizon, palette, rng, theme);
  }
}

/** Scattered flower/plant speckles that give the detector its clutter. */
function drawFlowers(ctx, W, H, horizon, palette, rng, theme) {
  const flowers = 210;
  for (let i = 0; i < flowers; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon + 18, H - 10);
    const depth = (y - horizon) / (H - horizon);
    const scale = (0.3 + depth * 1.5) * randRange(rng, 0.65, 1.4);
    const color = palette.flowers[(rng() * palette.flowers.length) | 0];
    const stemLen = randRange(rng, 12, 48) * scale;
    const stemX = x + randRange(rng, -12, 12) * scale;
    ctx.strokeStyle = palette.grass[(rng() * palette.grass.length) | 0];
    ctx.globalAlpha = 0.58;
    ctx.lineWidth = Math.max(1, 1.4 * scale);
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + (stemX - x) * 0.4, y - stemLen * 0.55, stemX, y - stemLen);
    ctx.stroke();
    ctx.globalAlpha = 1;

    const petals = 5 + ((rng() * 4) | 0);
    const radius = randRange(rng, 5, 13) * scale;
    ctx.save();
    ctx.translate(stemX, y - stemLen);
    ctx.rotate(randRange(rng, 0, Math.PI * 2));
    ctx.fillStyle = color;
    ctx.globalAlpha = theme === "night" ? 0.55 : 0.82;
    for (let p = 0; p < petals; p++) {
      ctx.beginPath();
      ctx.ellipse(radius * 0.58, 0, radius * 0.58, radius * 0.26, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.rotate((Math.PI * 2) / petals);
    }
    ctx.fillStyle = theme === "night" ? "#d7c48c" : "rgba(233, 185, 67, 0.95)";
    ctx.beginPath();
    ctx.arc(0, 0, radius * 0.24, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  // Lavender-like spikes.
  for (let i = 0; i < 70; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon + 30, H - 20);
    const depth = (y - horizon) / (H - horizon);
    const scale = 0.4 + depth * 1.25;
    const height = randRange(rng, 30, 86) * scale;
    ctx.strokeStyle = palette.grass[(rng() * palette.grass.length) | 0];
    ctx.globalAlpha = 0.5;
    ctx.lineWidth = 1.4 * scale;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + 8 * scale, y - height * 0.5, x + 3 * scale, y - height);
    ctx.stroke();
    ctx.globalAlpha = 0.7;
    for (let b = 0; b < 12; b++) {
      const t = b / 12;
      ctx.fillStyle = theme === "night" ? "#9e9bb5" : "#9a7cc4";
      ctx.beginPath();
      ctx.ellipse(
        x + 3 * scale + Math.sin(t * 7) * 4 * scale,
        y - height * (0.56 + t * 0.44),
        2.4 * scale,
        1.2 * scale,
        0,
        0,
        Math.PI * 2
      );
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }
}

/** Dense leaf texture for the hedge theme backdrop band. */
function drawHedgeLeaves(ctx, W, H, horizon, palette, rng) {
  const leaves = 1100;
  for (let i = 0; i < leaves; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon * 0.7, H);
    const depth = clamp((y - horizon * 0.7) / (H - horizon * 0.7), 0, 1);
    const w = randRange(rng, 12, 46) * (0.35 + depth * 1.6);
    const h = w * randRange(rng, 0.32, 0.55);
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(randRange(rng, -1, 1));
    ctx.fillStyle = palette.grass[(rng() * palette.grass.length) | 0];
    ctx.globalAlpha = randRange(rng, 0.18, 0.65);
    ctx.beginPath();
    ctx.ellipse(0, 0, w, h, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = "rgba(220, 235, 190, 0.18)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(-w, 0);
    ctx.lineTo(w, 0);
    ctx.stroke();
    ctx.restore();
  }
  ctx.globalAlpha = 1;
}

/** Greenhouse rows of potted plants on a structured floor. */
function drawGreenhouseFloor(ctx, W, H, horizon, palette, rng) {
  ctx.save();
  ctx.globalAlpha = 0.3;
  ctx.strokeStyle = "#e8edd9";
  ctx.lineWidth = 2;
  for (let x = -W; x < W * 2; x += 240) {
    ctx.beginPath();
    ctx.moveTo(W / 2, horizon);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let i = 1; i < 8; i++) {
    const y = horizon + (H - horizon) * (i / 8) ** 1.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Pots and stems along the lower band.
  for (let i = 0; i < 26; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon + 30, H);
    const s = 0.4 + ((y - horizon) / (H - horizon)) * 1.3;
    ctx.fillStyle = "rgba(126, 92, 62, 0.55)";
    roundedRect(ctx, x - 20 * s, y - 8 * s, 40 * s, 28 * s, 4 * s);
    ctx.fill();
    ctx.fillStyle = "rgba(38, 52, 30, 0.35)";
    ctx.beginPath();
    ctx.ellipse(x, y - 9 * s, 21 * s, 5 * s, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = palette.grass[(rng() * palette.grass.length) | 0];
    ctx.lineWidth = 2 * s;
    ctx.beginPath();
    ctx.moveTo(x, y - 8 * s);
    ctx.quadraticCurveTo(x - 10 * s, y - 40 * s, x + 8 * s, y - 76 * s);
    ctx.stroke();
    for (let leaf = 0; leaf < 4; leaf++) {
      ctx.fillStyle = palette.grass[(rng() * palette.grass.length) | 0];
      ctx.globalAlpha = 0.5;
      ctx.beginPath();
      ctx.ellipse(
        x + Math.sin(leaf * 2.2) * 16 * s,
        y - (28 + leaf * 12) * s,
        13 * s,
        5 * s,
        leaf * 0.7 - 0.8,
        0,
        Math.PI * 2
      );
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  // Glasshouse structure.
  ctx.strokeStyle = "rgba(230, 238, 222, 0.34)";
  ctx.lineWidth = 5;
  for (let x = 0; x < W; x += W / 5) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let y = horizon * 0.4; y < H; y += 280) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.restore();
}

/** Clean laboratory bench surface for the control scenario. */
function drawLabFloor(ctx, W, H, horizon, palette, rng) {
  const grad = ctx.createLinearGradient(0, horizon, 0, H);
  grad.addColorStop(0, "#aeb0a4");
  grad.addColorStop(1, "#83857a");
  ctx.fillStyle = grad;
  ctx.fillRect(0, horizon, W, H);

  // Wall panel seams.
  ctx.strokeStyle = "rgba(80, 83, 74, 0.16)";
  ctx.lineWidth = 2;
  for (let x = 0; x < W; x += 340) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, horizon);
    ctx.stroke();
  }
  for (let y = 0; y < horizon; y += 260) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }

  // Floor grid with perspective.
  ctx.strokeStyle = "rgba(70, 74, 66, 0.28)";
  ctx.lineWidth = 2;
  for (let x = -W; x < W * 2; x += 200) {
    ctx.beginPath();
    ctx.moveTo(W / 2, horizon);
    ctx.lineTo(x, H);
    ctx.stroke();
  }
  for (let i = 1; i < 10; i++) {
    const t = (i / 10) ** 1.7;
    const y = horizon + (H - horizon) * t;
    ctx.globalAlpha = 0.4 + t * 0.5;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(W, y);
    ctx.stroke();
  }
  ctx.globalAlpha = 1;

  // Bench legs and a soft measuring marker.
  ctx.fillStyle = "rgba(66, 70, 62, 0.3)";
  ctx.fillRect(W * 0.08, H * 0.55, W * 0.16, H * 0.45);
  ctx.fillRect(W * 0.76, H * 0.55, W * 0.16, H * 0.45);
  ctx.fillStyle = "rgba(228, 226, 212, 0.45)";
  ctx.fillRect(W * 0.1, H * 0.53, W * 0.32, H * 0.035);
  ctx.fillStyle = "rgba(40, 43, 37, 0.42)";
  for (let i = 0; i < 18; i++) {
    const x = W * 0.1 + i * (W * 0.32 / 18);
    ctx.fillRect(x, H * 0.53, 2, i % 5 === 0 ? 15 : 7);
  }

  // Out-of-focus foliage, to keep the scene entomological.
  for (let i = 0; i < 90; i++) {
    const x = rng() * W;
    const y = randRange(rng, horizon * 0.3, H);
    ctx.fillStyle = palette.grass[(rng() * palette.grass.length) | 0];
    ctx.globalAlpha = randRange(rng, 0.06, 0.18);
    ctx.beginPath();
    ctx.ellipse(x, y, randRange(rng, 16, 64), randRange(rng, 6, 24), randRange(rng, -0.8, 0.8), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;
}

/** Fine monochrome grain so flat areas still carry sensor-like texture. */
function overlayGrain(ctx, W, H, rng) {
  ctx.save();
  ctx.globalAlpha = 0.055;
  for (let i = 0; i < 26000; i++) {
    const v = rng() > 0.5 ? 255 : 0;
    ctx.fillStyle = `rgb(${v},${v},${v})`;
    ctx.fillRect(rng() * W, rng() * H, 1, 1);
  }
  ctx.restore();
}

/** Soft radial darkening toward the backdrop edges. */
function addVignette(ctx, W, H) {
  const g = ctx.createRadialGradient(W / 2, H / 2, Math.min(W, H) * 0.24, W / 2, H / 2, Math.max(W, H) * 0.72);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(0.75, "rgba(4,8,4,0.08)");
  g.addColorStop(1, "rgba(3,6,3,0.28)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, W, H);
}

/** Paint a complete backdrop for a theme/seed (unknown themes fall back to meadow). */
export function buildWorldCanvas(themeName, seed) {
  const theme = PALETTES[themeName] ? themeName : "meadow";
  const palette = PALETTES[theme];
  const W = WORLD.mapWidth;
  const H = WORLD.mapHeight;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const rng = mulberry32(seed || 1);
  const horizon = Math.round(H * (theme === "lab" ? 0.4 : 0.43));

  drawSky(ctx, W, H, horizon, palette, rng, theme);
  if (theme !== "lab" && theme !== "hedge") drawHills(ctx, W, horizon, palette, rng);
  drawGround(ctx, W, H, horizon, palette, rng, theme);
  overlayGrain(ctx, W, H, rng);
  addVignette(ctx, W, H);

  if (theme === "hedge") {
    ctx.fillStyle = "rgba(10, 17, 8, 0.14)";
    ctx.fillRect(0, 0, W, horizon * 0.8);
  }
  return canvas;
}

/** Blit the backdrop region matching the camera pose and field of view. */
export function drawWorldRegion(ctx, worldCanvas, camera, fovH, width, height) {
  const fovV = fovH * (height / width);
  const azRange = WORLD.azMax - WORLD.azMin;
  const elRange = WORLD.elMax - WORLD.elMin;
  const srcW = (fovH / azRange) * worldCanvas.width;
  const srcH = (fovV / elRange) * worldCanvas.height;
  const srcX = ((camera.pan - fovH / 2 - WORLD.azMin) / azRange) * worldCanvas.width;
  const srcY = ((WORLD.elMax - (camera.tilt + fovV / 2)) / elRange) * worldCanvas.height;
  ctx.drawImage(worldCanvas, srcX, srcY, srcW, srcH, 0, 0, width, height);
}

/** Palette lookup with the meadow theme as fallback. */
export function themePalette(themeName) {
  return PALETTES[themeName] || PALETTES.meadow;
}
