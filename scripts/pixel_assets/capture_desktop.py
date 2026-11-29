from datetime import datetime
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


OUT = Path('desktop/.artifacts/phase4')
CANVAS = '.pixel-room-canvas canvas'


def set_hour(page, hour):
    page.clock.set_fixed_time(datetime.now().replace(hour=hour, minute=0, second=0, microsecond=0))


def select_timeline(page, timeline, title):
    if page.locator('.easel-shell').get_attribute('data-timeline') != timeline:
        page.locator('.letter-name').click()
        page.locator('.timeline-menu').get_by_role('button', name=title).click()
        expect(page.locator('.easel-shell')).to_have_attribute('data-timeline', timeline)


def enter_workshop(page):
    visit = page.locator('.pixel-visit')
    if not visit.count():
        drawer = page.locator('.session-drawer')
        if not drawer.count():
            page.locator('.letter-project').click()
        drawer.locator('.recent-list button').filter(has_text='正午麦田').first.click()
        visit.wait_for()
    if page.locator('.easel').get_attribute('data-stage') != 'workshop':
        visit.click()
    expect(page.locator('.easel')).to_have_attribute('data-stage', 'workshop')


def capture(page, name, width, height, hour, period, timeline='pre34'):
    page.set_viewport_size({'width': width, 'height': height})
    set_hour(page, hour)
    enter_workshop(page)
    canvas = page.locator(f'{CANVAS}[data-period="{period}"][data-timeline="{timeline}"]')
    expect(canvas).to_be_visible()
    expect(page.locator('.easel-art').first).to_be_hidden()
    expect(page.locator('.easel-brush')).to_have_count(0)
    expect(page.locator('html[data-letter-sweep]')).to_have_count(0)
    actor = page.get_by_role('button', name='白厄', exact=True)
    expect(actor).to_be_visible()
    actor.press('Enter')
    page.locator('textarea[aria-label="输入消息"]').focus()
    expect(canvas).to_have_attribute('data-pose', 'wave')
    page.screenshot(path=OUT / f'{name}.png')
    print(name, page.viewport_size, canvas.bounding_box(), actor.bounding_box(), flush=True)


def capture_desktop(page):
    page.set_viewport_size({'width': 1440, 'height': 900})
    if not page.locator('.pixel-visit').count():
        enter_workshop(page)
    select_timeline(page, 'pre34', '正午麦田')
    capture(page, 'desktop-noon', 1440, 900, 12, 'noon')
    page.get_by_role('button', name='传信石板', exact=True).click()
    expect(page.get_by_role('textbox', name='输入消息')).to_be_focused()
    capture(page, 'desktop-night', 1440, 900, 21, 'night')
    capture(page, 'desktop-extended', 1100, 800, 16, 'afternoon')
    capture(page, 'desktop-narrow', 900, 800, 13, 'noon')
    page.set_viewport_size({'width': 1280, 'height': 800})
    select_timeline(page, 'v36_khaslana', '重逢的黎明')
    expect(page.locator('html[data-letter-sweep]')).to_have_count(0)
    expect(page.locator('.easel-brush')).to_have_count(0)
    expect(page.locator('.easel-shell')).to_have_attribute('data-paper', 'dark')
    capture(page, 'desktop-khaslana', 1280, 800, 12, 'noon', 'v36_khaslana')


if __name__ == '__main__':
    with sync_playwright() as playwright:
        browser = playwright.chromium.connect_over_cdp('http://127.0.0.1:19228')
        page = next(page for context in browser.contexts for page in context.pages
                    if page.evaluate('!!window.__TAURI_INTERNALS__'))
        capture_desktop(page)
