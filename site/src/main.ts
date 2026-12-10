import './theme.css';
import './art.css';
import './sections.css';
import './duality.css';
import './gallery.css';
import './responsive.css';
import './ui.css';
import './polish.css'; import './polish2.css';
import './paper-cut.css';
import './mobile.css';

import { artById } from './artworks';
import { Duality } from './duality';
import { applyArtVars, EaselFrame } from './easel';
import { Film } from './film';
import { Gallery } from './gallery';
import { Near } from './near';
import { Pet } from './pet';
import { Story } from './story';
import { ThemeController } from './theme';
import { showToast } from './toast';
import { hydrateMedia } from './utils';

const theme = new ThemeController();
const coverPaint = document.querySelector<HTMLElement>('[data-easel="cover"]');
if (coverPaint) applyArtVars(coverPaint, artById('kv-sword'));
const finalePaint = document.querySelector<HTMLElement>('.download-block__paint');
if (finalePaint) new EaselFrame(finalePaint, artById('winged-lieutenant'));
const filmPoster = document.querySelector<HTMLElement>('.film-poster');
if (filmPoster) new EaselFrame(filmPoster);
new Story(document.querySelector('#conversation') as HTMLElement);
new Duality(document.querySelector('#duality') as HTMLElement, theme);
new Near(document.querySelector('#near') as HTMLElement, theme);
new Gallery(document.querySelector('#gallery') as HTMLElement, theme);
const petRoot = document.querySelector<HTMLElement>('[data-pet]');
const filmDialog = document.querySelector<HTMLDialogElement>('[data-film-dialog]');
if (filmDialog) new Film(filmDialog);

function afterLoad() {
  document.documentElement.classList.add('fonts-ready', 'textures-ready');
  const deferred = new IntersectionObserver(entries => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      deferred.unobserve(entry.target);
      hydrateMedia(entry.target);
      if (entry.target.id === 'conversation' && petRoot) new Pet(petRoot, entry.target);
    }
  }, { threshold: .001 });
  document.querySelectorAll('[data-deferred-media]').forEach(section => deferred.observe(section));
}
if (document.readyState === 'complete') window.setTimeout(afterLoad, 0);
else window.addEventListener('load', afterLoad, { once: true });

const topbar = document.querySelector<HTMLElement>('[data-topbar]');
const updateTopbar = () => topbar?.classList.toggle('is-scrolled', window.scrollY > 24);
window.addEventListener('scroll', updateTopbar, { passive: true });
updateTopbar();

for (const link of Array.from(document.querySelectorAll<HTMLAnchorElement>('[data-download-link]'))) {
  link.addEventListener('click', async (event) => {
    if (!window.matchMedia('(max-width: 959px)').matches) return;
    event.preventDefault();
    const url = link.href;
    try {
      await navigator.clipboard.writeText(url);
      showToast('下载链接已复制，请在电脑上打开。');
    } catch {
      showToast('复制失败，请打开 GitHub Releases 下载。');
    }
  });
}
