"""ATLAS end-to-end acceptance suite.

Runs the real application in headless Chromium through the paths an operator
uses: splash, calibration, live detection/tracking/control telemetry, language
switching, scenario switching, operator help, self-tests, snapshot, recording,
focus mode and the project dossier.

Usage:
    python tests/e2e.py
    npm run test:e2e

The script starts `server.js` automatically when nothing is listening on
127.0.0.1:4173. Requires Playwright for Python with Chromium installed:
    pip install playwright
    python -m playwright install chromium
"""

from __future__ import annotations

import os
import re
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
BASE = "http://127.0.0.1:4173"
START_TIMEOUT = 20.0

PASSED = 0


def log(message: str) -> None:
    """Print one progress line immediately (unbuffered, for live CI output)."""
    print(message, flush=True)


def require(condition: bool, message: str) -> None:
    """Record one passing check, or abort the suite with AssertionError."""
    global PASSED
    if not condition:
        raise AssertionError(message)
    PASSED += 1
    log(f"  PASS  {message}")


def server_is_up() -> bool:
    """True when something answers HTTP 200 for /index.html on port 4173."""
    try:
        with urllib.request.urlopen(f"{BASE}/index.html", timeout=0.8) as response:
            return response.status == 200
    except (urllib.error.URLError, TimeoutError, OSError):
        return False


def start_server() -> subprocess.Popen | None:
    """Reuse a running server, or spawn `node server.js` and wait until ready."""
    if server_is_up():
        log("Server already running on http://127.0.0.1:4173")
        return None

    log("Starting server.js ...")
    creationflags = subprocess.CREATE_NO_WINDOW if os.name == "nt" else 0
    process = subprocess.Popen(
        ["node", "server.js"],
        cwd=str(ROOT),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.PIPE,
        creationflags=creationflags,
    )
    deadline = time.time() + START_TIMEOUT
    while time.time() < deadline:
        if process.poll() is not None:
            stderr = process.stderr.read().decode("utf-8", "replace") if process.stderr else ""
            raise RuntimeError(f"server.js exited immediately:\n{stderr}")
        if server_is_up():
            log("Server ready.")
            return process
        time.sleep(0.2)
    process.terminate()
    raise RuntimeError("server.js did not start within 20 s")


def main() -> int:
    """Run the 48 acceptance checks in headless Chromium; 0 = all passed."""
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        log("ERROR: Playwright for Python is not installed.")
        log("       pip install playwright && python -m playwright install chromium")
        return 2

    server = start_server()
    browser = None
    try:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            context = browser.new_context(
                viewport={"width": 1440, "height": 900},
                accept_downloads=True,
                locale="en-CA",
            )
            page = context.new_page()
            console_errors: list[str] = []
            page.on("pageerror", lambda error: console_errors.append(f"pageerror: {error}"))
            page.on("console", lambda msg: console_errors.append(f"console: {msg.text}") if msg.type == "error" else None)

            log("\n[1/10] Splash and calibration")
            page.goto(f"{BASE}/?lang=en", wait_until="load")
            page.wait_for_function("() => window.ATLAS && window.ATLAS.engine", timeout=20_000)
            page.wait_for_function(
                "() => { const b = document.getElementById('splashEnter'); return b && !b.disabled; }",
                timeout=30_000,
            )
            require(page.locator("#splashTitle").inner_text().strip() == "ATLAS", "splash shows the ATLAS wordmark")
            require("enter the station" in page.locator("#splashEnter").inner_text().lower(), "Enter action is available in English")
            page.click("#splashEnter")
            page.wait_for_function("() => window.ATLAS.engine.calibrating === false", timeout=30_000)
            page.wait_for_selector("#splash", state="detached", timeout=5_000)
            require(page.evaluate("() => document.body.classList.contains('is-entered')"), "splash dismisses into the station")

            log("\n[2/10] Live perception, tracking and control")
            page.wait_for_function("() => window.ATLAS.engine.time > 4", timeout=20_000)
            page.wait_for_function(
                "() => /\\d/.test(document.getElementById('headerFps').textContent)",
                timeout=10_000,
            )
            snapshot = page.evaluate("() => window.ATLAS.snapshot()")
            require(snapshot["settings"]["scenarioId"] == "meadow", "meadow is the default scenario")
            require(snapshot["metrics"]["detection"]["total"] >= 5, "detector has scored live frames")
            require(snapshot["metrics"]["tracking"]["gtCount"] >= 5, "tracker has scored live frames")
            require(snapshot["metrics"]["control"]["frames"] > 0, "controller has produced locked samples")
            require(snapshot["detections"] >= 0, "detector output is exposed")
            fps_text = page.locator("#headerFps").inner_text()
            require(bool(re.search(r"\d", fps_text)), f"header reports a frame rate ({fps_text.strip()})")
            require("—" not in page.locator("#metricMota").inner_text(), "MOTA is live")
            require("—" not in page.locator("#metricMap").inner_text(), "mAP is live")
            require("—" not in page.locator("#metricLatency").inner_text(), "latency is live")

            log("\n[3/10] Bilingual interface")
            page.click("[data-locale-button='fr']")
            page.wait_for_function("() => document.documentElement.lang === 'fr'", timeout=5_000)
            page.wait_for_function(
                "() => document.getElementById('scenarioName').textContent.includes('Prairie')",
                timeout=5_000,
            )
            require(page.locator("#playLabel").inner_text().lower().startswith("mettre"), "French transport labels are applied")
            page.wait_for_function(
                "() => document.getElementById('metricMap').textContent.includes(',')",
                timeout=5_000,
            )
            require("0," in page.locator("#metricMap").inner_text() or "1," in page.locator("#metricMap").inner_text(),
                    "French metrics use a decimal comma")
            page.click("[data-locale-button='en']")
            page.wait_for_function("() => document.documentElement.lang === 'en'", timeout=5_000)
            require(page.locator("#playLabel").inner_text().lower().startswith("pause"), "English labels are restored")

            log("\n[4/10] Scenario switch, low light and IR")
            page.click("[data-scenario='night']")
            page.wait_for_function(
                "() => window.ATLAS.engine.settings.scenarioId === 'night' && window.ATLAS.engine.calibrating === false",
                timeout=30_000,
            )
            page.wait_for_timeout(800)
            night = page.evaluate("() => window.ATLAS.snapshot()")
            require(night["settings"]["scenarioId"] == "night", "night scenario is active")
            require(night["settings"]["light"] < 0.2, "night scenario uses low illumination")
            require(night["settings"]["ir"] is True, "night scenario enables IR presentation")
            require(night["lowLight"] is True, "low-light state is reported")
            require("Night" in page.locator("#scenarioName").inner_text(), "scenario brief follows the switch")

            page.click("[data-scenario='meadow']")
            page.wait_for_function(
                "() => window.ATLAS.engine.settings.scenarioId === 'meadow' && window.ATLAS.engine.calibrating === false",
                timeout=30_000,
            )
            page.wait_for_timeout(600)
            require(page.evaluate("() => window.ATLAS.snapshot().settings.ir === false"), "meadow restores daylight presentation")

            log("\n[5/10] Operator help")
            page.click("#helpBtn")
            page.wait_for_selector("#helpDialog[open]", timeout=5_000)
            require(page.locator("#helpPanelGuide").is_visible(), "help opens on the quick-start tab")
            page.click("#helpTabMetrics")
            page.wait_for_timeout(120)
            require(page.locator("#helpPanelMetrics").is_visible(), "help metric tab is selectable")
            require(not page.locator("#helpPanelGuide").is_visible(), "inactive help panels are hidden")
            page.click("[data-close-dialog='helpDialog']")
            page.wait_for_function("() => !document.getElementById('helpDialog').open", timeout=5_000)

            log("\n[6/10] Browser self-tests")
            page.click("#testsBtn")
            page.wait_for_selector("#testsDialog[open]", timeout=5_000)
            page.wait_for_function(
                "() => document.getElementById('testsSummary').textContent.includes('26 passed')",
                timeout=45_000,
            )
            summary = page.locator("#testsSummary").inner_text()
            status = page.locator("#testsStatus").inner_text()
            require("26 passed" in summary and "0 failed" in summary, f"self-test summary is clean ({summary.strip()})")
            require("nominal" in status.lower(), "self-test status is nominal")
            require(page.locator("#testList .test-item").count() == 26, "all 26 browser tests are listed")
            require(page.locator("#testList .is-fail").count() == 0, "no browser test is marked failed")
            page.click("[data-close-dialog='testsDialog']")
            page.wait_for_function("() => !document.getElementById('testsDialog').open", timeout=5_000)

            log("\n[7/10] PNG snapshot")
            with page.expect_download(timeout=15_000) as download_info:
                page.click("#snapshotBtn")
            download = download_info.value
            snapshot_path = download.path()
            require(download.suggested_filename.startswith("atlas-en-"), "snapshot filename carries locale and timestamp")
            require(download.suggested_filename.endswith(".png"), "snapshot is a PNG")
            require(snapshot_path is not None and Path(snapshot_path).stat().st_size > 10_000, "snapshot has real image data")
            with open(snapshot_path, "rb") as handle:
                require(handle.read(8) == b"\x89PNG\r\n\x1a\n", "snapshot has a valid PNG signature")

            log("\n[8/10] WebM recording")
            with page.expect_download(timeout=20_000) as record_info:
                page.click("#recordBtn")
                page.wait_for_function("() => window.ATLAS.engine.recording === true", timeout=5_000)
                page.wait_for_timeout(2_500)
                require(
                    page.evaluate("() => document.getElementById('recordBtn').classList.contains('is-recording')"),
                    "recording button enters the live state",
                )
                page.click("#recordBtn")
            recording = record_info.value
            require(recording.suggested_filename.startswith("atlas-demo-en-"), "recording filename carries locale and timestamp")
            require(recording.suggested_filename.endswith(".webm"), "recording is WebM")
            recording_path = recording.path()
            require(recording_path is not None and Path(recording_path).stat().st_size > 2_000, "recording has video data")
            with open(recording_path, "rb") as handle:
                require(handle.read(4) == b"\x1aE\xdf\xa3", "recording has a valid EBML/WebM signature")
            page.wait_for_function("() => window.ATLAS.engine.recording === false", timeout=5_000)

            log("\n[9/10] Focus mode")
            page.click("#focusToggle")
            page.wait_for_function("() => document.body.classList.contains('focus-mode')", timeout=5_000)
            require(page.locator("#focusToggle").get_attribute("aria-pressed") == "true", "focus mode announces its state")
            page.click("#focusToggle")
            page.wait_for_function("() => !document.body.classList.contains('focus-mode')", timeout=5_000)

            log("\n[10/10] Project dossier")
            with context.expect_page() as dossier_info:
                page.click("#dossierLink")
            dossier = dossier_info.value
            dossier.wait_for_load_state("load")
            dossier.wait_for_timeout(400)
            require("Project dossier" in dossier.title(), "dossier opens in English")
            require(dossier.evaluate("() => document.documentElement.lang") == "en", "dossier inherits the English locale")
            require(dossier.evaluate("() => document.documentElement.scrollWidth <= window.innerWidth"), "dossier has no horizontal overflow")
            dossier.click("[data-locale-button='fr']")
            dossier.wait_for_function("() => document.documentElement.lang === 'fr'", timeout=5_000)
            require("résultats" in dossier.locator(".dossier-nav").inner_text().lower(), "dossier navigation switches to French")
            require("0,916" in dossier.locator(".dossier-table--results").inner_text(), "dossier numbers use French decimals")
            require("dossier de projet" in dossier.locator(".dossier-brand").inner_text().lower(), "dossier wordmark is translated")

            dossier.wait_for_function(
                "() => [...document.querySelectorAll('.dossier-video video')].every(v => v.readyState >= 1 && v.duration > 0)",
                timeout=20_000,
            )
            videos = dossier.evaluate(
                "() => [...document.querySelectorAll('.dossier-video video')].map(v => ({d: v.duration, w: v.videoWidth, h: v.videoHeight, err: v.error && v.error.code}))"
            )
            require(len(videos) == 2, "dossier embeds both language demos")
            require(all(v["err"] is None and 60 <= v["d"] <= 125 for v in videos), "demo videos load and run for 1-2 minutes")
            require(all(v["w"] == 1440 and v["h"] == 900 for v in videos), "demo videos use the full 1440x900 frame")

            require(not console_errors, f"no console or page errors ({len(console_errors)} collected)")

            browser.close()
            browser = None

            log(f"\nE2E PASSED · {PASSED} checks · no console errors")
            return 0
    except AssertionError as error:
        log(f"\nE2E FAILED: {error}")
        return 1
    except Exception as error:  # noqa: BLE001 - top-level diagnostic boundary
        log(f"\nE2E ERROR: {type(error).__name__}: {error}")
        return 2
    finally:
        if browser is not None:
            try:
                browser.close()
            except Exception:  # noqa: BLE001 - the Playwright context may already be stopped
                pass
        if server is not None:
            server.terminate()
            try:
                server.wait(timeout=5)
            except subprocess.TimeoutExpired:
                server.kill()


if __name__ == "__main__":
    sys.exit(main())
