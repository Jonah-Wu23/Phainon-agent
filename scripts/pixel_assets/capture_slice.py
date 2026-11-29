import sys
from pathlib import Path

from playwright.sync_api import sync_playwright


def capture(browser, origin, name, width, height, timeline, hour):
    page = browser.new_page(viewport={'width': width, 'height': height})
    page.on('pageerror', lambda error: print(error))
    page.goto(origin + '/scripts/pixel_assets/inspect.html')
    page.clock.set_fixed_time(f'2026-11-29T{hour}:00:00')
    page.evaluate("""async ({timeline, narrow}) => {
      const { createRenderer } = await import('/desktop/src/windows/stage-pixel/engine/renderer.ts');
      await import('/desktop/src/windows/stage-pixel/stage.css');
      document.body.replaceChildren();
      Object.assign(document.body.style, {margin:'0', padding:'0', background:timeline==='pre34'?'#f4efe3':'#282b3a'});
      const holder = document.createElement('div');
      Object.assign(holder.style, {position:'absolute',right:0,top:0,width:narrow?'100%':'46%',height:narrow?'24vh':'100%'});
      const host=document.createElement('div');host.className='pixel-room-canvas';
      holder.append(host);document.body.append(holder);
      const stage=await createRenderer(host,()=>({timeline,reduced:false,visible:true}),undefined,p=>'/assets/'+p);
      stage.start();
    }""", {'timeline': timeline, 'narrow': width < 960})
    page.wait_for_timeout(1300)
    output = Path('desktop/.artifacts/phase4') / f'slice-{name}.png'
    page.screenshot(path=str(output))
    print(output)
    page.close()


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome')
    capture(browser, sys.argv[1], 'noon', 1440, 900, 'pre34', '12')
    capture(browser, sys.argv[1], 'night', 1440, 900, 'v36_khaslana', '23')
    capture(browser, sys.argv[1], 'narrow', 900, 800, 'pre34', '12')
    browser.close()
