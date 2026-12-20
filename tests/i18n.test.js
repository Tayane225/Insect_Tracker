/*
 * i18n.test.js — dictionary parity and formatting tests.
 *
 * Guarantees that en.js and fr.js expose the same keys with the same
 * {placeholders}, and that locale-aware formatting behaves as documented.
 */
import { test, describe } from "node:test";
import assert from "node:assert/strict";

import { en } from "../js/i18n/en.js";
import { fr } from "../js/i18n/fr.js";
import {
  DICTIONARIES,
  SUPPORTED_LOCALES,
  checkParity,
  formatAngle,
  formatClock,
  formatDecimal,
  formatDuration,
  formatInteger,
  formatMs,
  formatNumber,
  formatPercent,
  getLocale,
  getLocaleTag,
  hasKey,
  interpolate,
  localeLabel,
  missingPlaceholders,
  setLocale,
  t
} from "../js/i18n/index.js";

describe("dictionary parity", () => {
  test("English and French expose the same keys", () => {
    const parity = checkParity();
    assert.equal(parity.ok, true, `missing in fr: ${parity.missingInFr.join(", ")}; extra: ${parity.extraInFr.join(", ")}`);
    assert.equal(parity.enKeys.length, parity.frKeys.length);
    assert.ok(parity.enKeys.length > 550, `only ${parity.enKeys.length} keys`);
  });

  test("every value is a non-empty string", () => {
    for (const locale of SUPPORTED_LOCALES) {
      const dict = DICTIONARIES[locale];
      for (const [key, value] of Object.entries(dict)) {
        assert.equal(typeof value, "string", `${locale}.${key} must be a string`);
        assert.ok(value.trim().length > 0, `${locale}.${key} is empty`);
        assert.equal(value, value.trim(), `${locale}.${key} has surrounding whitespace`);
      }
    }
  });

  test("placeholders match between languages", () => {
    const broken = [];
    for (const key of Object.keys(en)) {
      const missing = missingPlaceholders(key);
      if (missing.length) broken.push(`${key}: ${missing.join(",")}`);
    }
    assert.deepEqual(broken, []);
  });

  test("French is genuinely translated for key navigation strings", () => {
    const samples = ["app.description", "app.enter", "nav.dossier", "nav.help", "panel.scene", "button.start"];
    for (const key of samples) {
      if (!(key in en)) continue;
      assert.notEqual(fr[key], en[key], `${key} is identical in both languages`);
    }
  });

  test("no translation still contains TODO or untranslated markers", () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const [key, value] of Object.entries(DICTIONARIES[locale])) {
        assert.ok(!/TODO|FIXME|lorem ipsum|coming soon/i.test(value), `${locale}.${key} placeholder text`);
      }
    }
  });
});

describe("translation helpers", () => {
  test("locale switch changes lookup and tag", () => {
    const original = getLocale();
    try {
      setLocale("fr");
      assert.equal(getLocale(), "fr");
      assert.equal(getLocaleTag(), "fr-FR");
      assert.equal(t("nav.dossier"), fr["nav.dossier"]);
      assert.equal(localeLabel(), "Français");
      setLocale("en");
      assert.equal(getLocale(), "en");
      assert.equal(getLocaleTag(), "en-CA");
      assert.equal(t("nav.dossier"), en["nav.dossier"]);
      assert.equal(localeLabel(), "English");
    } finally {
      setLocale(original);
    }
  });

  test("unknown keys fall back to the key itself", () => {
    assert.equal(t("does.not.exist"), "does.not.exist");
    assert.equal(hasKey("app.title"), true);
    assert.equal(hasKey("does.not.exist"), false);
  });

  test("interpolation fills known placeholders and preserves unknown ones", () => {
    assert.equal(interpolate("Hello {name}, {count} left", { name: "Ada", count: 3 }), "Hello Ada, 3 left");
    assert.equal(interpolate("{a} and {b}", { a: 1 }), "1 and {b}");
    assert.equal(interpolate("no placeholders", { a: 1 }), "no placeholders");
    assert.equal(interpolate(42, { a: 1 }), 42);
  });

  test("unsupported locales fall back to English", () => {
    const original = getLocale();
    try {
      setLocale("de");
      assert.equal(getLocale(), "en");
    } finally {
      setLocale(original);
    }
  });
});

describe("number and time formatting", () => {
  test("integers and decimals use the active locale", () => {
    const original = getLocale();
    try {
      setLocale("en");
      assert.equal(formatInteger(1234), "1,234");
      assert.equal(formatDecimal(12.34, 1), "12.3");
      assert.equal(formatNumber(NaN), "—");
      assert.ok(formatPercent(42).includes("42"));
      assert.ok(formatPercent(42).includes("%"));
      assert.ok(formatAngle(3.5).startsWith("+3.5"));
      assert.ok(formatAngle(-3.5).startsWith("-3.5"));
      assert.ok(formatMs(18).includes("18"));
    } finally {
      setLocale(original);
    }
  });

  test("clock and duration formatting", () => {
    const original = getLocale();
    try {
      setLocale("en");
      assert.equal(formatClock(0), "00:00:00");
      assert.equal(formatClock(3661), "01:01:01");
      assert.equal(formatClock(-5), "00:00:00");
      assert.ok(formatDuration(12.34).includes("12.3"));
      assert.equal(formatDuration(75), "00:01:15");
    } finally {
      setLocale(original);
    }
  });
});
