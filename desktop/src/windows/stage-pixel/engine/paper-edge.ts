const BAYER = [[0, 8, 2, 10], [12, 4, 14, 6], [3, 11, 1, 9], [15, 7, 13, 5]] as const;
const COVERAGE = [2, 6, 11, 15] as const;

export function paintPaperEdge(canvas: HTMLCanvasElement, width: number, height: number, pixel: number, narrow: boolean) {
  const span = Math.max(4, Math.round((narrow ? 20 : 32) / pixel));
  const shapes = [narrow
    ? '<rect width="' + width + '" height="' + Math.max(0, height - span) + '"/>'
    : '<rect x="' + span + '" width="' + Math.max(0, width - span) + '" height="' + height + '"/>'];
  for (let along = 0; along < (narrow ? width : height); along++) {
    const row = BAYER[(along + Math.floor(along / 9)) % 4]!;
    for (let across = 0; across < span; across++) {
      if (row[(across + Math.floor(along / 13)) % 4]! >= COVERAGE[Math.floor(4 * across / span)]!) continue;
      const x = narrow ? along : across;
      const y = narrow ? height - across - 1 : along;
      if (y >= 0) shapes.push('<rect x="' + x + '" y="' + y + '" width="1" height="1"/>');
    }
  }
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' + width + ' ' + height +
    '" shape-rendering="crispEdges">' + shapes.join('') + '</svg>';
  canvas.style.maskImage = 'url("data:image/svg+xml,' + encodeURIComponent(svg) + '")';
}
