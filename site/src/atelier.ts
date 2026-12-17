import './atelier.css';

const root = document.documentElement;
const rooms = document.querySelector<HTMLElement>('#rooms')!;
const sticky = rooms.querySelector<HTMLElement>('.rooms__sticky')!;
const field = rooms.querySelector<HTMLElement>('[data-field]')!;
const jade = rooms.querySelector<HTMLElement>('[data-jade]')!;
const fieldOpen = field.querySelector<HTMLElement>('[data-field-open]')!;
const fieldReturn = field.querySelector<HTMLElement>('[data-field-return]')!;
const collection = field.querySelector<HTMLElement>('[data-collection]')!;
const jadeOpen = jade.querySelector<HTMLElement>('[data-jade-open]')!;
const jadeWork = jade.querySelector<HTMLElement>('[data-jade-work]')!;
const approval = jade.querySelector<HTMLImageElement>('[data-approval-open]')!;
const verdict = jade.querySelector<HTMLImageElement>('[data-approval-result]')!;
const requestLine = jade.querySelector<HTMLElement>('[data-current-request]')!;
const resultLine = jade.querySelector<HTMLElement>('[data-current-result]')!;
const chapters = Array.from(rooms.querySelectorAll<HTMLButtonElement>('[data-chapter]'));
const motion = matchMedia('(prefers-reduced-motion: reduce)');
const compact = matchMedia('(max-width: 390px) and (max-height: 740px)');
const landmarks = [.11, .40, .63, .94];

const clamp = (number: number) => Math.max(0, Math.min(1, number));
const ramp = (progress: number, start: number, end: number) => clamp((progress - start) / (end - start));
const smooth = (t: number) => t * t * (3 - 2 * t);
const percent = (value: number) => (value * 100).toFixed(2) + '%';
let requested = 0;
let currentChapter = -1;

function paint() {
  requested = 0;
  const { top, bottom, height } = rooms.getBoundingClientRect();
  const range = Math.max(1, height - sticky.offsetHeight);
  const progress = clamp(-top / range);
  const enter = smooth(ramp(progress, .20, .37));
  const leave = smooth(ramp(progress, .78, .91));
  const open = enter * (1 - leave);
  const uncovered = motion.matches ? Number(open >= .5) : open;
  const book = smooth(ramp(progress, -.03, .10)) * (1 - smooth(ramp(progress, .17, .25)));
  const night = open >= .52;
  const active = top <= 30 && bottom >= sticky.offsetHeight - 20;
  const working = progress >= .51;
  const stamped = progress >= .675;
  const chapter = progress >= .78 ? 3 : progress >= .51 ? 2 : progress >= .20 ? 1 : 0;
  const returning = progress >= .79;

  const edgeX = .47;
  const edgeY = compact.matches ? .36 : .43;
  const ink = motion.matches ? Number(working) : smooth(ramp(progress, .50, .575));
  sticky.style.setProperty('--clip-left', percent(edgeX * (1 - uncovered)));
  sticky.style.setProperty('--clip-right', percent((1 - edgeX) * (1 - uncovered)));
  sticky.style.setProperty('--clip-top', percent(edgeY * (1 - uncovered)));
  sticky.style.setProperty('--clip-bottom', percent((1 - edgeY) * (1 - uncovered)));
  sticky.style.setProperty('--rod-opacity', String(motion.matches ? 0 : Math.sin(Math.PI * open)));
  sticky.style.setProperty('--ink-x', percent(1.05 * ink));
  sticky.style.setProperty('--ink-y', percent(1.05 * ink));
  sticky.style.setProperty('--ink-opacity', String(ink));
  sticky.style.setProperty('--book-opacity', String(motion.matches ? Number(book >= .5) : book));
  sticky.style.setProperty('--book-shift', (1 - book) * 16 + 'px');
  sticky.dataset.chapterState = String(chapter);
  sticky.dataset.seal = stamped ? 'stamped' : 'pending';

  jade.inert = !night;
  field.inert = night;
  jade.dataset.work = String(working);
  jade.dataset.inkComplete = String(ink >= 1);
  fieldOpen.hidden = returning;
  fieldReturn.hidden = !returning;
  jadeOpen.hidden = working;
  jadeWork.hidden = !working;
  approval.hidden = stamped;
  verdict.hidden = !stamped;
  requestLine.hidden = stamped;
  resultLine.hidden = !stamped;
  collection.setAttribute('aria-hidden', String(book < .5));
  root.dataset.room = active && night ? 'court' : 'field';

  if (chapter !== currentChapter) {
    currentChapter = chapter;
    for (const [index, button] of chapters.entries()) {
      if (index === chapter) button.setAttribute('aria-current', 'step');
      else button.removeAttribute('aria-current');
    }
  }
}

function schedule() {
  if (!requested) requested = requestAnimationFrame(paint);
}

for (const [index, button] of chapters.entries()) {
  button.addEventListener('click', () => {
    const start = rooms.getBoundingClientRect().top + window.scrollY;
    const range = rooms.offsetHeight - sticky.offsetHeight;
    window.scrollTo({ top: start + range * landmarks[index]!, behavior: motion.matches ? 'instant' : 'smooth' });
  });
}

window.addEventListener('scroll', schedule, { passive: true });
window.addEventListener('resize', schedule, { passive: true });
motion.addEventListener('change', schedule);
paint();

const prewarm = new IntersectionObserver(entries => {
  if (!entries.some(entry => entry.isIntersecting)) return;
  prewarm.disconnect();
  for (const image of rooms.querySelectorAll<HTMLImageElement>('img[loading="lazy"]')) {
    image.loading = 'eager';
  }
}, { rootMargin: '800px 0px' });
prewarm.observe(rooms);

const compare = document.querySelector<HTMLElement>('#chess-record')!;
const phases = compare.querySelectorAll<HTMLButtonElement>('[data-record-phase]');
const frames = compare.querySelectorAll<HTMLElement>('[data-record-frame]');
for (const phase of phases) {
  phase.addEventListener('click', () => {
    for (const button of phases) button.setAttribute('aria-pressed', String(button === phase));
    for (const frame of frames) frame.hidden = frame.dataset.recordFrame !== phase.dataset.recordPhase;
  });
}

const portraits = document.querySelectorAll<HTMLButtonElement>('[data-portrait]');
const images = document.querySelectorAll<HTMLImageElement>('[data-portrait-image]');
for (const portrait of portraits) {
  portrait.addEventListener('click', () => {
    const character = portrait.dataset.portrait;
    for (const button of portraits) button.setAttribute('aria-pressed', String(button === portrait));
    for (const image of images) image.hidden = image.dataset.portraitImage !== character;
    portrait.closest<HTMLElement>('.companions')!.dataset.character = character;
  });
}

if (__ROOM_FILM__) {
  const film = document.querySelector<HTMLElement>('[data-room-film]')!;
  film.querySelector('video')!.src = import.meta.env.BASE_URL + 'room.mp4';
  film.hidden = false;
}
