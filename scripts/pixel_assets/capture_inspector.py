import argparse
import functools
import threading
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

from playwright.sync_api import sync_playwright


def main():
    parser = argparse.ArgumentParser(description='在本地浏览器中拍摄素材检查页')
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    root = Path(__file__).resolve().parents[2]
    handler = functools.partial(SimpleHTTPRequestHandler, directory=root)
    with ThreadingHTTPServer(('127.0.0.1', 0), handler) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        try:
            with sync_playwright() as pw:
                browser = pw.chromium.launch(channel='chrome')
                page = browser.new_page(viewport={'width': 1440, 'height': 900})
                page.on('pageerror', lambda error: print(error))
                page.goto(f'http://127.0.0.1:{server.server_port}/scripts/pixel_assets/inspect.html')
                status = page.locator('#status')
                page.wait_for_function("!document.querySelector('#status').textContent.includes('正在载入')")
                print(status.inner_text())
                if '256 × 320' not in status.inner_text():
                    raise RuntimeError(status.inner_text())
                page.get_by_role('button', name='暂停').click()
                args.output.parent.mkdir(parents=True, exist_ok=True)
                page.screenshot(path=str(args.output), full_page=True)
                browser.close()
        finally:
            server.shutdown()


if __name__ == '__main__':
    main()
