/*
 * geometry.js — angular world ↔ image conversions.
 *
 * The world is addressed in degrees (azimuth/elevation around the camera
 * pose); the image is addressed in pixels. These helpers are the only place
 * that converts between the two, so rendering, detection, tracking and
 * metrics always agree on where something appears on screen.
 */
import { bboxFromAngles } from "./utils.js";

/** Vertical field of view in degrees, derived from the image aspect ratio. */
export function verticalFov(fovH, width, height) {
  return fovH * (height / width);
}

/** Project a world direction (az/el) to image pixels for a camera pose. */
export function projectAzEl(az, el, camera, fovH, width, height) {
  const dx = az - camera.pan;
  const dy = el - camera.tilt;
  return {
    x: width / 2 + (dx / fovH) * width,
    y: height / 2 - (dy / verticalFov(fovH, width, height)) * height
  };
}

/** Inverse of projectAzEl: turn an image pixel back into a world direction. */
export function unprojectPixel(x, y, camera, fovH, width, height) {
  const fovV = verticalFov(fovH, width, height);
  return {
    az: camera.pan + ((x - width / 2) / width) * fovH,
    el: camera.tilt - ((y - height / 2) / height) * fovV
  };
}

/** Project an angular box to an axis-aligned image rectangle {x, y, w, h}. */
export function projectBox(az, el, wDeg, hDeg, camera, fovH, width, height) {
  const tl = projectAzEl(az - wDeg / 2, el + hDeg / 2, camera, fovH, width, height);
  const br = projectAzEl(az + wDeg / 2, el - hDeg / 2, camera, fovH, width, height);
  return { x: tl.x, y: tl.y, w: br.x - tl.x, h: br.y - tl.y };
}

/** Convert a detector-centre/size (frame pixels) into world az/el and degrees. */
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

/** Ground-truth record for one insect: centre, angular box and screen box. */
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

/** Signed pixel offset of a target from the image centre (0, 0 = locked). */
export function screenCenterError(target, camera, fovH, width, height) {
  const p = projectAzEl(target.az, target.el, camera, fovH, width, height);
  return { x: p.x - width / 2, y: p.y - height / 2, px: p.x, py: p.y };
}

/** True when a direction lies inside the field of view (plus a margin). */
export function inView(az, el, camera, fovH, width, height, marginDeg = 0.5) {
  const fovV = verticalFov(fovH, width, height);
  return (
    Math.abs(az - camera.pan) <= fovH / 2 + marginDeg &&
    Math.abs(el - camera.tilt) <= fovV / 2 + marginDeg
  );
}

/** Pixels spanned by an angular size at a given field of view. */
export function angularSizePx(sizeDeg, fovH, width) {
  return (sizeDeg / fovH) * width;
}

/** Image scale: how many pixels one degree occupies. */
export function pixelsPerDegree(fovH, width) {
  return width / fovH;
}

/** Angular size (degrees) corresponding to a pixel extent. */
export function angleFromPixels(px, fovH, width) {
  return (px / width) * fovH;
}
