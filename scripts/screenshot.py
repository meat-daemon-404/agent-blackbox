import os
import subprocess
import sys
import time
from pathlib import Path
from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parent.parent
SHOT_DIR = ROOT / "screenshots"
SHOT_DIR.mkdir(parents=True, exist_ok=True)
PORT = 4789

def main():
    env = os.environ.copy()
    proc = subprocess.Popen(
        ["node", "src/cli.js", "serve", "--port", str(PORT)],
        cwd=str(ROOT),
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )
    errors = []
    ext_requests = []
    try:
        time.sleep(1.2)
        with sync_playwright() as p:
            browser = p.chromium.launch()
            page = browser.new_page(viewport={"width": 1440, "height": 900})
            page.on("pageerror", lambda e: errors.append(f"pageerror: {e}"))
            page.on("console", lambda m: errors.append(f"console.{m.type}: {m.text}") if m.type == "error" else None)
            page.on("request", lambda r: ext_requests.append(r.url) if r.url.startswith("http") and f"127.0.0.1:{PORT}" not in r.url else None)

            # 1) Local workbench (Dark Editor)
            page.goto(f"http://127.0.0.1:{PORT}/", wait_until="networkidle")
            # Select auth-refresh-race-debug explicitly and click its patch step (#7)
            page.click('.flight-item[data-id="auth-refresh-race-debug"]')
            page.wait_for_selector('.step-row[data-idx="7"]')
            page.click('.step-row[data-idx="7"]')
            page.wait_for_timeout(250)
            wb_dark = SHOT_DIR / "workbench-dark-1440x900.png"
            page.screenshot(path=str(wb_dark), full_page=False)
            print(f"Screenshot: {wb_dark} | Local workbench (Cursor dark editor) showing patch diff & sparkline")

            # 2) Local workbench Branch Diff tab
            page.click("#tab-diff")
            page.wait_for_timeout(200)
            wb_diff = SHOT_DIR / "workbench-diff-1440x900.png"
            page.screenshot(path=str(wb_diff), full_page=False)
            print(f"Screenshot: {wb_diff} | Side-by-side Branch A vs Forked Branch B comparison diff")

            # 3) Standalone exported .agentcast.html (Dark)
            artifact = ROOT / "artifacts" / "auth-refresh-demo.agentcast.html"
            page.goto(artifact.as_uri(), wait_until="load")
            page.click('.step-row[data-idx="7"]')
            page.wait_for_timeout(200)
            exp_dark = SHOT_DIR / "agentcast-dark-1440x900.png"
            page.screenshot(path=str(exp_dark), full_page=False)
            print(f"Screenshot: {exp_dark} | Standalone redacted .agentcast.html replay (dark)")

            # 4) Standalone exported .agentcast.html (Light editorial from Cursor DESIGN.md)
            page.click("#theme-toggle-btn")
            page.wait_for_timeout(200)
            exp_light = SHOT_DIR / "agentcast-light-1440x900.png"
            page.screenshot(path=str(exp_light), full_page=False)
            print(f"Screenshot: {exp_light} | Standalone redacted .agentcast.html replay (Cursor warm-cream light)")

            browser.close()
    finally:
        proc.terminate()
        try:
            proc.wait(timeout=3)
        except subprocess.TimeoutExpired:
            proc.kill()

    if errors:
        print("ERRORS:", errors, file=sys.stderr)
        sys.exit(1)
    if ext_requests:
        print("EXTERNAL_REQUESTS:", ext_requests, file=sys.stderr)
        sys.exit(1)
    print("PLAYWRIGHT QA PASS: 0 console errors, 0 page errors, 0 external CDN requests")

if __name__ == "__main__":
    main()
