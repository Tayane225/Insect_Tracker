import { bboxFromAngles } from "./utils.js";

export function verticalFov(fovH, width, height) {
  return fovH * (height / width);
}

export function projectAzEl(az, el, camera, fovH, width, height) {
  const dx = az - camera.pan;
  const dy = el - camera.tilt;
  return {
    x: width / 2 + (dx / fovH) * width,
    y: height / 2 - (dy / verticalFov(fovH, width, height)) * height
  };
}

export function unprojectPixel(x, y, camera, fovH, width, height) {
  const fovV = verticalFov(fovH, width, height);
  return {
    az: camera.pan + ((x - width / 2) / width) * fovH,
    el: camera.tilt - ((y - height / 2) / height) * fovV
  };
}

export function projectBox(az, el, wDeg, hDeg, camera, fovH, width, height) {
  const tl = projectAzEl(az - wDeg / 2, el + hDeg / 2, camera, fovH, width, height);
  const br = projectAzEl(az + wDeg / 2, el - hDeg / 2, camera, fovH, width, height);
  return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y };
}

export function detectionToWorld(cx, cy, w, h, camera, fovH, frameW, frameH) {
  const p = unprojectPixel(cx, cy, camera, fovH, frameW, frameH);
  const fovV = verticalFov(fovH, frameW, frameH);
  return {
    az: p.az,
    el: p.el,
    wDeg: (w / frameW) * fovH,
    hDeg: (h / frameH) * fovV
  };
}

export function gtBox(insect, camera, fovH, width, height) {
  const p = projectAzEl(insect.az, insect.el, camera, fovH, width, height);
  const box = projectBox(insect.az, insect.el, insect.wDeg, insect.hDeg, camera, fovH, width, height);
  return {
    id: insect.id,
    species: insect.species,
    az: insect.az,
    el: insect.el,
    x: p.x,
    y: p.y,
    wDeg: insect.wDeg,
    hDeg: insect.hDeg,
    angularBox: bboxFromAngles(insect.az, insect.el, insect.wDeg, insect.hDeg),
    screenBox: box
  };
}

export function screenCenterError(target, camera, fovH, width, height) {
  const p = projectAzEl(target.az, target.el, camera, fovH, width, height);
  return { x: p.x - width / 2, y: p.y - height / 2, px: p.x, py: p.y };
}

export function inView(az, el, camera, fovH, width, height, marginDeg = 0.5) {
  const fovV = verticalFov(fovH, width, height);
  return (
    Math.abs(az - camera.pan) <= fovH / 2 + marginDeg &&
    Math.abs(el - camera.tilt) <= fovV / 2 + marginDeg
  );
}

export function angularSizePx(sizeDeg, fovH, width) {
  return (sizeDeg / fovH) * width;
}

export function pixelsPerDegree(fovH, width) {
  return width / fovH;
}

export function angleFromPixels(px, fovH, width) {
  return (px / width) * fovH;
}
