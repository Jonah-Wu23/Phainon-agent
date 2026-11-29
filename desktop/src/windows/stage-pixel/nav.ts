import { js as EasyStar } from 'easystarjs';

export interface Point { x: number; y: number }
export type Facing = 'up' | 'down' | 'left' | 'right' | 'up_right';
export interface Station extends Point { facing: Facing; approach?: Point }
export interface NavigationGrid {
  origin: Point;
  cellSize: number;
  columns: number;
  rows: number;
  walkable: string[];
  speed: number;
  diagonals: boolean;
  cornerCutting: boolean;
}

const same = (a: Point, b: Point) => a.x === b.x && a.y === b.y;

export function facingToward(from: Point, to: Point, previous: Facing): Facing {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  if (!dx && !dy) return previous;
  return Math.abs(dx) >= Math.abs(dy) ? (dx > 0 ? 'right' : 'left') : (dy > 0 ? 'down' : 'up');
}

export class Navigator {
  private readonly search = new EasyStar();
  private readonly grid: number[][];

  constructor(private readonly config: NavigationGrid) {
    const { columns, rows, walkable, diagonals, cornerCutting } = config;
    if (walkable.length !== rows || walkable.some(line => line.length !== columns)) {
      throw new Error('房间走格尺寸与清单不符');
    }
    this.grid = walkable.map(line => Array.from(line, Number));
    this.search.setGrid(this.grid);
    this.search.setAcceptableTiles(1);
    this.search.enableSync();
    if (diagonals) this.search.enableDiagonals();
    if (!cornerCutting) this.search.disableCornerCutting();
  }

  private cellAt(point: Point): Point {
    const { origin, cellSize } = this.config;
    return { x: Math.floor((point.x - origin.x) / cellSize), y: Math.floor((point.y - origin.y) / cellSize) };
  }

  private centerOf(cell: Point): Point {
    const { origin, cellSize } = this.config;
    return { x: origin.x + (cell.x + 0.5) * cellSize, y: origin.y + (cell.y + 0.5) * cellSize };
  }

  // 家具内的锚点只在出发和到达时吸附，A* 始终走清单中的接近点。
  route(from: Point, to: Point): Point[] {
    const start = this.cellAt(from), end = this.cellAt(to);
    if (this.grid[start.y]?.[start.x] !== 1 || this.grid[end.y]?.[end.x] !== 1) {
      throw new Error(`房间站位无法走到：(${from.x}, ${from.y}) → (${to.x}, ${to.y})`);
    }
    if (same(start, end)) return same(from, to) ? [] : [to];
    const result: { cells?: Point[] } = {};
    this.search.findPath(start.x, start.y, end.x, end.y, cells => { result.cells = cells; });
    this.search.calculate();
    if (!result.cells) {
      throw new Error(`房间两站位之间没有路径：(${from.x}, ${from.y}) → (${to.x}, ${to.y})`);
    }
    const path = result.cells.map(cell => this.centerOf(cell));
    if (same(path[0]!, from)) path.shift();
    if (!same(path.at(-1)!, to)) path.push(to);
    return path;
  }
}
