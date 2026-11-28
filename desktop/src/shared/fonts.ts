const desktopFontFamilies = new Set([
  'LXGW WenKai GB',
  'Source Han Sans SC',
  'Source Han Serif SC',
  'Sarasa Mono SC',
]);

export type DesktopFontFailure = { family: string; weight: string };

export function watchDesktopFontErrors(onError: (failure: DesktopFontFailure) => void) {
  const fonts = document.fonts;
  const reported = new WeakSet<FontFace>();
  const report = (face: FontFace) => {
    const family = face.family.replace(/^["']|["']$/g, '');
    if (desktopFontFamilies.has(family) && !reported.has(face)) {
      reported.add(face);
      onError({ family, weight: face.weight });
    }
  };
  const handleError = (event: FontFaceSetLoadEvent) => event.fontfaces.forEach(report);
  fonts.addEventListener('loadingerror', handleError);
  fonts.forEach((face) => {
    if (face.status === 'error') report(face);
  });
  return () => fonts.removeEventListener('loadingerror', handleError);
}
