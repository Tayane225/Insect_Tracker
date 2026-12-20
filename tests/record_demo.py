"""Record a full-UI ATLAS demo with Chrome DevTools screencast + ffmpeg.

Usage:
    python tests/record_demo.py en
    python tests/record_demo.py fr

Writes:
    media/demo-<lang>.webm     1-2 minute walkthrough
    media/poster-<lang>.png    poster frame captured during the live run

The application itself has no dependencies. This script needs Playwright for
Python and ffmpeg only when the demo assets are regenerated.
"""

from __future__ import annotations

import base64
import os
import pathlib
import shutil
import subprocess
import sys
import time

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parents[1]
LANG = sys.argv[1] if len(sys.argv) > 1 else "en"
if LANG not in {"en", "fr"}:
    raise SystemExit("usage: python tests/record_demo.py en|fr")

OUT = ROOT / "media"
OUT.mkdir(exist_ok=True)
TMP = pathlib.Path(r"C:\Users\TIAN BI\AppData\Local\Temp\opencode") / f"atlas-demo-{LANG}"
RAW = TMP / "raw"
SEQ = TMP / "seq"
FPS = 12
TARGET_SECONDS = 82.0


def find_ffmpeg() -> str:
    """Locate ffmpeg (Windows install path first, then PATH) or abort."""
    for candidate in (r"C:\ffmpeg\bin\ffmpeg.exe", "ffmpeg"):
        if os.path.sep in candidate:
            if pathlib.Path(candidate).exists():
                return candidate
        elif shutil.which(candidate):
            return candidate
    raise SystemExit("ffmpeg not found; install it or set it on PATH")


def main() -> int:
    """Drive the real UI in Chromium, capture frames and encode the demo WebM."""
    if TMP.exists():
        shutil.rmtree(TMP)
    RAW.mkdir(parents=True)
    SEQ.mkdir(parents=True)

    frames: list[tuple[str, float]] = []
    start = time.monotonic()

    def pace(seconds: float) -> None:
        remaining = seconds - (time.monotonic() - start)
        if remaining > 0:
            page.wait_for_timeout(int(remaining * 1000))

    with sync_playwright() as p:
        browser = p.chromium.launch(
            headless=True,
            args=[
                "--disable-background-timer-throttling",
                "--disable-backgrounding-occluded-windows",
                "--disable-renderer-backgrounding",
            ],
        )
        context = browser.new_context(
            viewport={"width": 1440, "height": 900},
            locale="en-CA" if LANG == "en" else "fr-CA",
            reduced_motion="no-preference",
        )
        page = context.new_page()
        page.goto(f"http://127.0.0.1:4173/?lang={LANG}", wait_until="load")
        page.wait_for_function(
            "() => { const b = document.getElementById('splashEnter'); return b && !b.disabled; }",
            timeout=30_000,
        )

        client = context.new_cdp_session(page)
        counter = 0

        def on_frame(params) -> None:
            nonlocal counter
            name = f"f{counter:06d}.jpg"
            try:
                (RAW / name).write_bytes(base64.b64decode(params["data"]))
                frames.append((name, float(params["metadata"]["timestamp"])))
                counter += 1
            finally:
                try:
                    client.send("Page.screencastFrameAck", {"sessionId": params["sessionId"]})
                except Exception:
                    pass

        client.on("Page.screencastFrame", on_frame)
        client.send(
            "Page.startScreencast",
            {
                "format": "jpeg",
                "quality": 82,
                "maxWidth": 1440,
                "maxHeight": 900,
                "everyNthFrame": 1,
            },
        )
        start = time.monotonic()

        # 0-4 s: splash
        pace(4.0)
        page.click("#splashEnter")
        page.wait_for_function("() => window.ATLAS.engine.calibrating === false", timeout=30_000)
        page.wait_for_timeout(900)

        # 4-18 s: live meadow run; capture the poster once the target is locked
        page.wait_for_function(
            "() => { const s = window.ATLAS.snapshot(); return s.metrics && s.metrics.control && s.metrics.control.lockPct > 40; }",
            timeout=20_000,
        )
        page.wait_for_timeout(2_000)
        page.screenshot(path=str(OUT / f"poster-{LANG}.png"))
        pace(18.0)

        # 18-30 s: night / IR
        page.click("[data-scenario='night']")
        page.wait_for_function(
            "() => window.ATLAS.engine.settings.scenarioId === 'night' && window.ATLAS.engine.calibrating === false",
            timeout=30_000,
        )
        pace(30.0)

        # 30-42 s: hedge, five subjects and heavy occlusion
        page.click("[data-scenario='hedge']")
        page.wait_for_function(
            "() => window.ATLAS.engine.settings.scenarioId === 'hedge' && window.ATLAS.engine.calibrating === false",
            timeout=30_000,
        )
        pace(42.0)

        # 42-47 s: back to meadow
        page.click("[data-scenario='meadow']")
        page.wait_for_function(
            "() => window.ATLAS.engine.settings.scenarioId === 'meadow' && window.ATLAS.engine.calibrating === false",
            timeout=30_000,
        )
        pace(47.0)

        # 47-56 s: focus mode
        page.click("#focusToggle")
        pace(56.0)
        page.click("#focusToggle")
        page.wait_for_timeout(400)

        # 56-68 s: telemetry and event log
        page.locator("#analytics").scroll_into_view_if_needed()
        page.wait_for_timeout(500)
        pace(68.0)

        # 68-71 s: back to the top
        page.evaluate("window.scrollTo({ top: 0, behavior: 'instant' })")
        page.wait_for_timeout(400)
        pace(71.0)

        # 71-79 s: operator help
        page.click("#helpBtn")
        page.wait_for_selector("#helpDialog[open]", timeout=5_000)
        page.wait_for_timeout(3_500)
        page.click("#helpTabMetrics")
        page.wait_for_timeout(2_000)
        page.click("[data-close-dialog='helpDialog']")
        page.wait_for_timeout(400)
        pace(TARGET_SECONDS)

        try:
            client.send("Page.stopScreencast")
        except Exception:
            pass
        context.close()
        browser.close()

    if not frames:
        raise SystemExit("no screencast frames captured")

    start_ts = frames[0][1]
    end_ts = frames[-1][1]
    span = end_ts - start_ts
    slot_count = max(1, int(span * FPS) + 1)
    latest = 0
    for slot in range(slot_count):
        target = start_ts + slot / FPS
        while latest + 1 < len(frames) and frames[latest + 1][1] <= target:
            latest += 1
        source = RAW / frames[latest][0]
        destination = SEQ / f"s{slot:05d}.jpg"
        try:
            os.link(source, destination)
        except OSError:
            shutil.copyfile(source, destination)

    ffmpeg = find_ffmpeg()
    target = OUT / f"demo-{LANG}.webm"
    title = "ATLAS English demo" if LANG == "en" else "ATLAS demonstration francaise"
    subprocess.run(
        [
            ffmpeg,
            "-y",
            "-loglevel",
            "error",
            "-framerate",
            str(FPS),
            "-i",
            str(SEQ / "s%05d.jpg"),
            "-c:v",
            "libvpx",
            "-b:v",
            "1.8M",
            "-deadline",
            "realtime",
            "-cpu-used",
            "8",
            "-pix_fmt",
            "yuv420p",
            "-an",
            "-metadata",
            f"title={title}",
            str(target),
        ],
        check=True,
    )

    print(f"frames captured : {len(frames)} ({len(frames) / span:.1f} fps source)")
    print(f"video duration  : {slot_count / FPS:.1f} s")
    print(f"video           : {target} ({target.stat().st_size / 1_048_576:.1f} MiB)")
    print(f"poster          : {OUT / f'poster-{LANG}.png'}")

    shutil.rmtree(TMP, ignore_errors=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
