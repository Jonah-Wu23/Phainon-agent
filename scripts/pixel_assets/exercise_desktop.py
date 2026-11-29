import argparse
from pathlib import Path

from playwright.sync_api import sync_playwright

from capture_desktop import enter_workshop
from measure_desktop import MEASURE


OUT = Path('desktop/.artifacts/phase4')
TARGET = 'desktop/.artifacts/phase4/workshop-acceptance.txt'

parser = argparse.ArgumentParser()
parser.add_argument('--after-approval', action='store_true', help='已取得真实审批证据时，从委派独立检查开始')
parser.add_argument('--failure-only', action='store_true', help='独立复验冒烟机械与错误详情')
parser.add_argument('--command-only', action='store_true', help='单独检查真实命令态')
args = parser.parse_args()

with sync_playwright() as playwright:
    page = playwright.chromium.connect_over_cdp('http://127.0.0.1:19228').contexts[0].pages[0]
    page.set_default_timeout(180_000)
    enter_workshop(page)
    page.evaluate('''() => {
      const root = document.querySelector('.easel'), seen = new Set();
      const collect = () => {
        const state = root.querySelector('canvas[data-machine]')?.dataset.machine;
        if (state) seen.add(state);
      };
      const observer = new MutationObserver(collect);
      observer.observe(root, {subtree:true, attributes:true, attributeFilter:['data-machine']});
      collect();
      window.workshopCapture = {seen, stop: () => observer.disconnect()};
    }''')
    box = page.locator('textarea[aria-label="输入消息"]')

    def button(name):
        return page.get_by_role('button', name=name, exact=True)

    def send(message):
        box.fill(message)
        page.locator('.letter-send').click()

    if not args.command_only:
        if not (args.after_approval or args.failure_only):
            page.locator('.permission-picker select').select_option('read-only')
            send(f'白厄，请委派机械用原生 write 在 {TARGET} 写入 wheat。只做这件事，等我授权。')
            plate = button('古代机械的授权铜牌')
            plate.click()
            allow = button('允许一次')
            assert allow.evaluate('b=>b===document.activeElement'), '铜牌未聚焦允许一次'
            page.screenshot(path=OUT / 'desktop-approval.png')
            send('白厄，等我看授权笺时，和我说说窗外。')
            page.wait_for_function("document.querySelector('textarea').value === ''")
            assert allow.is_visible(), '插话后未见原审批'
            target = page.locator('.approval-strip code').inner_text().replace('\\', '/')
            assert target == TARGET or target.endswith('/' + TARGET), '审批路径与隔离验收文件不符'
            allow.click()
            page.wait_for_function("window.workshopCapture.seen.has('VERDICT_SPEAKING')")
        page.locator('.permission-picker select').select_option('workspace-write')
        if not args.failure_only:
            send('白厄，请委派机械做独立审查：先用 subagent 派一位子代理读取 desktop/package.json，'
                 '核对 pixi.js 版本。指定 provider=codex-chatgpt、model=gpt-6.2-sol、reasoning_effort=high，description 写「核对像素引擎版本」。'
                 '机械只负责调用 subagent，等待子代理返回后汇报。不运行命令。')
            owl = button('铜枭').first
            owl.wait_for()
            owl.hover()
            hint = page.locator('[role="tooltip"]:visible')
            hint.wait_for()
            assert '核对像素引擎版本' in hint.inner_text(), '铜枭未显示本次原生委派的标题'
            print('铜枭悬停显示任务摘要', flush=True)
            page.screenshot(path=OUT / 'desktop-owl.png')
            page.wait_for_function("window.workshopCapture.seen.has('CELEBRATE')")
            page.wait_for_function("window.workshopCapture.seen.has('VERDICT_SPEAKING')")
        send('白厄，请另行委派一次真实故障检查：机械只用原生 read 读取 wheat-missing.txt。这个文件不存在，'
             '拿到原始错误后停止，不要重试或创建文件。')
        smoke = button('冒烟的古代机械')
        smoke.wait_for()
        smoke.click()
        paper = page.get_by_role('complementary', name='细节纸 · 古代机械工作记录')
        row = paper.locator('.tool-row').filter(has_text='FS_NOT_FOUND').last
        if row.get_attribute('open') is None:
            row.locator('summary').first.click()
        original = row.get_by_role('heading', name='原始错误').locator('xpath=following-sibling::pre[1]')
        assert 'FS_NOT_FOUND' in original.inner_text(), '原始诊断缺少文件不存在错误码'
        assert 'wheat-missing.txt' in row.locator('pre').first.inner_text(), '失败调用参数不是本次验收文件'
        print('冒烟机械打开对应回合，已核对工具原始错误', flush=True)
        page.screenshot(path=OUT / 'desktop-error.png')
        paused = page.evaluate(MEASURE)
        assert paused['frames'] == 0, '细节纸遮挡时工坊仍在绘制'
        print('细节纸遮挡期间画布绘制帧数', paused['frames'], flush=True)
        button('关闭工作记录').click()
    if not args.failure_only:
        send('白厄，请委派机械单独核对本机 Git 的版本，实际执行命令 git --version。只运行这个命令。')
        page.wait_for_function("window.workshopCapture.seen.has('RUNNING_CMD') || document.querySelector('.approval-strip code')")
        approval = page.locator('.approval-strip code')
        if approval.is_visible():
            assert approval.inner_text().strip() == 'git --version', '命令超出验收范围'
            button('允许一次').click()
        page.wait_for_function("window.workshopCapture.seen.has('RUNNING_CMD')")
    seen = page.evaluate('Array.from(window.workshopCapture.seen)')
    page.evaluate('window.workshopCapture.stop()')
    print('两次任务实际渲染的机械状态', seen, flush=True)
