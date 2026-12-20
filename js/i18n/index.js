/*
 * i18n/index.js — locale selection, translation lookup and locale-aware
 * number/date formatting. Detection order: ?lang= URL parameter, then the
 * saved preference, then the browser language, then English.
 */
import { en } from "./en.js";
import { fr } from "./fr.js";

export const DICTIONARIES = { en, fr };
export const SUPPORTED_LOCALES = ["en", "fr"];
export const LOCALE_TAGS = { en: "en-CA", fr: "fr-FR" };

let currentLocale = "en";
const listeners = new Set();
let storageAvailable = true;

/** Resolve the starting locale (URL → storage → browser → English). */
function detectLocale() {
  try {
    const params = new URLSearchParams(window.location.search);
    const fromUrl = params.get("lang");
    if (fromUrl && SUPPORTED_LOCALES.includes(fromUrl.toLowerCase())) return fromUrl.toLowerCase();
  } catch {
    // ignore
  }
  try {
    const saved = window.localStorage.getItem("atlas.insect-tracker.lang");
    if (saved && SUPPORTED_LOCALES.includes(saved)) return saved;
  } catch {
    storageAvailable = false;
  }
  try {
    const nav = (navigator.language || "en").toLowerCase();
    if (nav.startsWith("fr")) return "fr";
  } catch {
    // ignore
  }
  return "en";
}

currentLocale = detectLocale();

export function getLocale() {
  return currentLocale;
}

export function getLocaleTag() {
  return LOCALE_TAGS[currentLocale] || "en-CA";
}

export function isStorageAvailable() {
  return storageAvailable;
}

/** Switch locale, persist it, sync <html>/title and notify listeners. */
export function setLocale(locale, options = {}) {
  const next = SUPPORTED_LOCALES.includes(locale) ? locale : "en";
  const changed = next !== currentLocale;
  currentLocale = next;
  try {
    window.localStorage.setItem("atlas.insect-tracker.lang", next);
  } catch {
    storageAvailable = false;
  }
  try {
    document.documentElement.lang = next;
    document.documentElement.dataset.locale = next;
    document.title = t("app.title");
  } catch {
    // ignore
  }
  if (!options.silent) {
    for (const fn of listeners) {
      try {
        fn(next, changed);
      } catch {
        // do not let a listener break the language switch
      }
    }
  }
  return next;
}

export function onLocaleChange(fn) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function hasKey(key) {
  return Object.prototype.hasOwnProperty.call(DICTIONARIES[currentLocale], key) ||
    Object.prototype.hasOwnProperty.call(DICTIONARIES.en, key);
}

/** Translate a key; falls back to English, then to the key itself. */
export function t(key, params = {}) {
  const dict = DICTIONARIES[currentLocale] || en;
  let value = dict[key];
  if (value === undefined) value = en[key];
  if (value === undefined) return key;
  return interpolate(value, params);
}

export function interpolate(value, params = {}) {
  if (typeof value !== "string") return value;
  return value.replace(/\{(\w+)\}/g, (match, name) => {
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      return String(params[name]);
    }
    return match;
  });
}

/* ---- Locale-aware formatting (French uses a decimal comma, etc.) ---- */

export function formatNumber(value, options = {}) {
  if (!Number.isFinite(value)) return "—";
  try {
    return new Intl.NumberFormat(getLocaleTag(), options).format(value);
  } catch {
    return String(value);
  }
}

export function formatDecimal(value, digits = 1) {
  return formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function formatInteger(value) {
  return formatNumber(Math.round(value), { maximumFractionDigits: 0 });
}

export function formatPercent(value, digits = 0) {
  return `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0%`;
}

export function formatAngle(value, digits = 1) {
  const sign = value > 0 ? "+" : "";
  return `${sign}${formatDecimal(value, digits)}°`;
}

export function formatPx(value, digits = 1) {
  return `${formatDecimal(value, digits)}\u00a0px`;
}

export function formatMs(value, digits = 0) {
  return `${formatNumber(value, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0ms`;
}

export function formatClock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const sec = s % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(h)}:${pad(m)}:${pad(sec)}`;
}

export function formatDuration(seconds) {
  const s = Math.max(0, seconds);
  if (s < 60) return `${formatDecimal(s, 1)}\u00a0s`;
  return formatClock(s);
}

/** Apply translations to every [data-i18n*] element under `root`. */
export function applyTranslations(root = document) {
  const scope = root || document;
  for (const el of scope.querySelectorAll("[data-i18n]")) {
    const key = el.getAttribute("data-i18n");
    el.textContent = t(key);
  }
  for (const el of scope.querySelectorAll("[data-i18n-title]")) {
    el.setAttribute("title", t(el.getAttribute("data-i18n-title")));
  }
  for (const el of scope.querySelectorAll("[data-i18n-aria]")) {
    el.setAttribute("aria-label", t(el.getAttribute("data-i18n-aria")));
  }
  for (const el of scope.querySelectorAll("[data-i18n-placeholder]")) {
    el.setAttribute("placeholder", t(el.getAttribute("data-i18n-placeholder")));
  }
  for (const el of scope.querySelectorAll("[data-i18n-value]")) {
    el.setAttribute("value", t(el.getAttribute("data-i18n-value")));
  }
  for (const el of scope.querySelectorAll("[data-lang-name]")) {
    const lang = el.getAttribute("data-lang-name");
    el.textContent = lang === "fr" ? t("nav.french") : t("nav.english");
  }
  const langButtons = scope.querySelectorAll("[data-locale-button]");
  for (const btn of langButtons) {
    const active = btn.getAttribute("data-locale-button") === currentLocale;
    btn.classList.toggle("is-active", active);
    btn.setAttribute("aria-pressed", active ? "true" : "false");
  }
  return scope;
}

/** Verify both dictionaries expose exactly the same keys (test helper). */
export function checkParity() {
  const enKeys = Object.keys(en).sort();
  const frKeys = Object.keys(fr).sort();
  const missingInFr = enKeys.filter((k) => !(k in fr));
  const extraInFr = frKeys.filter((k) => !(k in en));
  return { ok: missingInFr.length === 0 && extraInFr.length === 0, missingInFr, extraInFr, enKeys, frKeys };
}

export function missingPlaceholders(key) {
  const pattern = /\{(\w+)\}/g;
  const enMatches = new Set([...String(en[key] || "").matchAll(pattern)].map((m) => m[1]));
  const frMatches = new Set([...String(fr[key] || "").matchAll(pattern)].map((m) => m[1]));
  const missing = [];
  for (const name of enMatches) if (!frMatches.has(name)) missing.push(name);
  for (const name of frMatches) if (!enMatches.has(name)) missing.push(name);
  return missing;
}

export function localeLabel(locale = currentLocale) {
  return locale === "fr" ? "Français" : "English";
}

export { storageAvailable };
