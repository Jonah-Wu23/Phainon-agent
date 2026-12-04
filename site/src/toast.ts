let timer = 0;

export function showToast(message: string) {
  const toast = document.querySelector<HTMLElement>('[data-toast]');
  if (!toast) return;
  window.clearTimeout(timer);
  toast.textContent = message;
  toast.hidden = false;
  timer = window.setTimeout(() => {
    toast.hidden = true;
  }, 3200);
}
