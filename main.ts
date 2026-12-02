// Nonogram solver for make.fun nonogram-solver-01-run-20261202.
// One program answers all 10 instances of a set in one run (node /bot/main.ts,
// Node 22, plain JavaScript in a .ts file, pure stdlib, no network, no clock).
//
// Method (all deterministic, budgeted by counted work, never by the clock,
// so two executions write identical bytes):
//   1. Exact line solving: for every row/column, a forward/backward DP over
//      the clue's blocks computes which cells are filled in every consistent
//      placement and which are empty in every one; propagate to a fixed point.
//   2. Probing: try every unknown cell both ways; a value that contradicts
//      line solving is ruled out, and cells both trials agree on are kept.
//   3. Depth-first search with probing at every node, branching on the first
//      unknown cell of the most constrained line, within a work budget.
//   4. Two-pass budgeting: a global time ledger (counted work charged at
//      pessimistic work-per-second rates) keeps the whole set well inside
//      the 60 s wall; every puzzle gets a first chance before any hard
//      medium puzzle gets a second, larger one.
// Unsolved puzzles still get a format-valid answer (best partial grid,
// unknowns written empty), so every instance is always answered.
//
// Cell states: 0 unknown, 1 filled, 2 empty.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const UNKNOWN = 0;
const FILLED = 1;
const EMPTY = 2;

// ---------------------------------------------------------------------------
// Puzzle parsing
// ---------------------------------------------------------------------------
function readPuzzle(text) {
  const lines = text.trim().split('\n');
  const [width, height] = lines[0].split(' ').map(Number);
  const clue = (l) => (l.trim() === '0' ? [] : l.trim().split(/\s+/).map(Number));
  const rows = lines.slice(1, 1 + height).map(clue);
  const cols = lines.slice(1 + height, 1 + height + width).map(clue);
  return { width, height, rows, cols };
}

function lineClue(cells) {
  const out = [];
  let run = 0;
  for (const c of cells) {
    if (c === FILLED) run++;
    else if (run > 0) { out.push(run); run = 0; }
  }
  if (run > 0) out.push(run);
  return out;
}

function verify(puzzle, grid) {
  const { width: W, height: H, rows, cols } = puzzle;
  const same = (a, b) => a.length === b.length && a.every((v, i) => v === b[i]);
  for (let y = 0; y < H; y++) {
    if (!same(lineClue(grid.subarray(y * W, (y + 1) * W)), rows[y])) return false;
  }
  for (let x = 0; x < W; x++) {
    const col = new Array(H);
    for (let y = 0; y < H; y++) col[y] = grid[y * W + x];
    if (!same(lineClue(col), cols[x])) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Exact line solver. Scratch buffers are allocated once per solver instance
// and reused across every call (the hot loop must not allocate).
// solveLineInto(line, clue, out): out[i] is the state forced by the clue, or
// UNKNOWN when both values are possible. Returns false on contradiction.
// ---------------------------------------------------------------------------
class LineSolver {
  constructor(maxLen) {
    const n = maxLen + 2;
    this.emptyBefore = new Int32Array(n);
    this.filledBefore = new Int32Array(n);
    this.fwd = new Uint8Array((maxLen + 2) * n);
    this.bwd = new Uint8Array((maxLen + 2) * n);
    this.canEmpty = new Uint8Array(maxLen);
    this.fillMark = new Int32Array(n);
  }

  solveLine(line, clue, out) {
    const L = line.length;
    const k = clue.length;
    const { emptyBefore, filledBefore, fwd, bwd, canEmpty, fillMark } = this;
    for (let i = 0; i < L; i++) {
      emptyBefore[i + 1] = emptyBefore[i] + (line[i] === EMPTY ? 1 : 0);
      filledBefore[i + 1] = filledBefore[i] + (line[i] === FILLED ? 1 : 0);
    }
    // Prefix sums are inlined below (no closures in the hot loops).
    const W1 = L + 1;
    // Reused buffers keep stale values: the DP's boundary cells (no blocks
    // fit in zero cells; no blocks left fit past the line's end) must be
    // zeroed explicitly every call.
    for (let j = 1; j <= k; j++) fwd[j * W1] = 0;
    for (let i = 0; i <= L; i++) fwd[i] = filledBefore[i] === 0 ? 1 : 0;
    for (let j = 1; j <= k; j++) {
      const len = clue[j - 1];
      const base = j * W1;
      const prev = (j - 1) * W1;
      for (let i = 1; i <= L; i++) {
        let ok = fwd[base + i - 1] === 1 && line[i - 1] !== FILLED;
        const s = i - len;
        if (!ok && s >= 0 && emptyBefore[i] - emptyBefore[s] === 0) {
          if (j === 1) ok = fwd[s] === 1;
          else ok = s >= 1 && line[s - 1] !== FILLED && fwd[prev + s - 1] === 1;
        }
        fwd[base + i] = ok ? 1 : 0;
      }
    }
    if (fwd[k * W1 + L] !== 1) return false;
    const W2 = L + 2;
    for (let j = 0; j < k; j++) bwd[j * W2 + L] = 0;
    for (let i = 0; i <= L; i++) bwd[k * W2 + i] = filledBefore[L] - filledBefore[i] === 0 ? 1 : 0;
    for (let j = k - 1; j >= 0; j--) {
      const len = clue[j];
      const base = j * W2;
      const next = (j + 1) * W2;
      for (let i = L - 1; i >= 0; i--) {
        let ok = line[i] !== FILLED && bwd[base + i + 1] === 1;
        const e = i + len;
        if (!ok && e <= L && emptyBefore[e] - emptyBefore[i] === 0) {
          if (j === k - 1) ok = bwd[k * W2 + e] === 1;
          else ok = e < L && line[e] !== FILLED && bwd[next + e + 1] === 1;
        }
        bwd[base + i] = ok ? 1 : 0;
      }
    }
    canEmpty.fill(0, 0, L);
    for (let c = 0; c < L; c++) {
      if (line[c] === FILLED) continue;
      for (let j = 0; j <= k; j++) {
        if (fwd[j * W1 + c] === 1 && bwd[j * W2 + c + 1] === 1) { canEmpty[c] = 1; break; }
      }
    }
    fillMark.fill(0, 0, L + 1);
    for (let j = 0; j < k; j++) {
      const len = clue[j];
      const fbase = j * W1;
      const bbase = (j + 1) * W2;
      for (let s = 0; s + len <= L; s++) {
        if (emptyBefore[s + len] - emptyBefore[s] !== 0) continue;
        const left = j === 0 ? fwd[s] === 1 : s >= 1 && line[s - 1] !== FILLED && fwd[fbase + s - 1] === 1;
        if (!left) continue;
        const e = s + len;
        const right = j === k - 1 ? bwd[k * W2 + e] === 1 : e < L && line[e] !== FILLED && bwd[bbase + e + 1] === 1;
        if (!right) continue;
        fillMark[s]++;
        fillMark[e]--;
      }
    }
    let run = 0;
    for (let c = 0; c < L; c++) {
      run += fillMark[c];
      const f = run > 0;
      const e = canEmpty[c] === 1;
      if (!f && !e) return false;
      out[c] = f && e ? UNKNOWN : f ? FILLED : EMPTY;
    }
    return true;
  }
}

// ---------------------------------------------------------------------------
// Propagation to a fixed point, with dirty row/column queues.
// Returns { status: 'solved' | 'stuck' | 'contradiction', work } where work
// counts line solves. Stops at budget with status 'stuck'.
// ---------------------------------------------------------------------------
class Propagator {
  constructor(puzzle) {
    const { width: W, height: H } = puzzle;
    this.puzzle = puzzle;
    this.ls = new LineSolver(Math.max(W, H));
    this.rowBuf = new Int8Array(W);
    this.rowOut = new Int8Array(W);
    this.colBuf = new Int8Array(H);
    this.colOut = new Int8Array(H);
    this.rowDirty = new Uint8Array(H);
    this.colDirty = new Uint8Array(W);
    this.trialDr = new Uint8Array(H);
    this.trialDc = new Uint8Array(W);
  }

  lineSolve(grid, budget, dirtyRows, dirtyCols) {
    const { width: W, height: H, rows, cols } = this.puzzle;
    const { ls, rowBuf, rowOut, colBuf, colOut, rowDirty, colDirty } = this;
    if (dirtyRows) rowDirty.set(dirtyRows); else rowDirty.fill(1);
    if (dirtyCols) colDirty.set(dirtyCols); else colDirty.fill(1);
    let work = 0;
    for (let more = true; more;) {
      more = false;
      for (let y = 0; y < H; y++) {
        if (!rowDirty[y]) continue;
        rowDirty[y] = 0;
        // Rows are contiguous in the grid: solve the view directly, no copy.
        const row = grid.subarray(y * W, (y + 1) * W);
        let unknown = 0;
        for (let x = 0; x < W; x++) if (row[x] === UNKNOWN) unknown++;
        if (unknown === 0) continue;
        if (++work > budget) return { status: 'stuck', work };
        if (!ls.solveLine(row, rows[y], rowOut)) return { status: 'contradiction', work };
        for (let x = 0; x < W; x++) {
          if (rowOut[x] !== row[x]) { grid[y * W + x] = rowOut[x]; colDirty[x] = 1; more = true; }
        }
      }
      for (let x = 0; x < W; x++) {
        if (!colDirty[x]) continue;
        colDirty[x] = 0;
        let unknown = 0;
        for (let y = 0; y < H; y++) { colBuf[y] = grid[y * W + x]; if (colBuf[y] === UNKNOWN) unknown++; }
        if (unknown === 0) continue;
        if (++work > budget) return { status: 'stuck', work };
        if (!ls.solveLine(colBuf, cols[x], colOut)) return { status: 'contradiction', work };
        for (let y = 0; y < H; y++) {
          if (colOut[y] !== colBuf[y]) { grid[y * W + x] = colOut[y]; rowDirty[y] = 1; more = true; }
        }
      }
    }
    for (let i = 0; i < grid.length; i++) if (grid[i] === UNKNOWN) return { status: 'stuck', work };
    return { status: verify(this.puzzle, grid) ? 'solved' : 'contradiction', work };
  }

  // One trial: set cell to value on a copy, propagate from its row/col only.
  trial(grid, cell, value, budget) {
    const { width: W, height: H } = this.puzzle;
    const g = grid.slice();
    g[cell] = value;
    const dr = this.trialDr;
    const dc = this.trialDc;
    dr.fill(0);
    dc.fill(0);
    dr[(cell / W) | 0] = 1;
    dc[cell % W] = 1;
    const r = this.lineSolve(g, budget, dr, dc);
    return { grid: g, status: r.status, work: r.work };
  }

  // Full probing: every unknown cell tried both ways until a pass moves
  // nothing. A value that contradicts is ruled out; cells both trials agree
  // on are kept. Work-budgeted.
  probe(grid, budget) {
    let work = 0;
    let r = this.lineSolve(grid, budget);
    work += r.work;
    if (r.status !== 'stuck' || work > budget) return { status: r.status, work };
    for (let moved = true; moved;) {
      moved = false;
      for (let cell = 0; cell < grid.length; cell++) {
        if (grid[cell] !== UNKNOWN) continue;
        const a = this.trial(grid, cell, FILLED, budget - work);
        work += a.work;
        if (a.status === 'solved') { grid.set(a.grid); return { status: 'solved', work }; }
        const b = this.trial(grid, cell, EMPTY, budget - work);
        work += b.work;
        if (work > budget) return { status: 'stuck', work };
        if (a.status === 'contradiction' && b.status === 'contradiction') return { status: 'contradiction', work };
        let changed = false;
        if (a.status === 'contradiction') { grid.set(b.grid); changed = true; }
        else if (b.status === 'contradiction') { grid.set(a.grid); changed = true; }
        else {
          for (let i = 0; i < grid.length; i++) {
            if (grid[i] === UNKNOWN && a.grid[i] !== UNKNOWN && a.grid[i] === b.grid[i]) {
              grid[i] = a.grid[i]; changed = true;
            }
          }
          if (changed) {
            r = this.lineSolve(grid, budget - work);
            work += r.work;
            if (r.status !== 'stuck') return { status: r.status, work };
          }
        }
        if (changed) moved = true;
      }
    }
    return { status: 'stuck', work };
  }
}

// The unknown cell to branch on: first unknown cell of the line (row or
// column) with the fewest unknown cells. Deterministic.
function branchCell(puzzle, grid) {
  const { width: W, height: H } = puzzle;
  let best = -1;
  let bestCount = Infinity;
  for (let y = 0; y < H; y++) {
    let n = 0; let first = -1;
    for (let x = 0; x < W; x++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  for (let x = 0; x < W; x++) {
    let n = 0; let first = -1;
    for (let y = 0; y < H; y++) if (grid[y * W + x] === UNKNOWN) { n++; if (first < 0) first = y * W + x; }
    if (n > 0 && n < bestCount) { bestCount = n; best = first; }
  }
  return best;
}

// ---------------------------------------------------------------------------
// Depth-first search with probing at every node, within a work budget.
// Returns { solution, work, complete }.
// ---------------------------------------------------------------------------
function search(prop, puzzle, budget, probing) {
  let work = 0;
  let out = false;
  let solution = null;
  const settle = (grid) => {
    const r = probing ? prop.probe(grid, budget - work) : prop.lineSolve(grid, budget - work);
    work += r.work;
    if (work > budget) out = true;
    return r.status;
  };
  const visit = (grid) => {
    if (out || solution) return;
    const status = settle(grid);
    if (out || status === 'contradiction') return;
    if (status === 'solved') { solution = grid; return; }
    const cell = branchCell(puzzle, grid);
    if (cell < 0) return;
    for (const v of [FILLED, EMPTY]) {
      const g = grid.slice();
      g[cell] = v;
      visit(g);
      if (out || solution) return;
    }
  };
  visit(new Int8Array(puzzle.width * puzzle.height));
  return { solution, work, complete: !out };
}

// ---------------------------------------------------------------------------
// Solve one puzzle: DFS with probing at every node, within a work budget.
// Returns { grid, solved, work }.
// ---------------------------------------------------------------------------
function solvePuzzle(puzzle, budget) {
  const prop = new Propagator(puzzle);
  const r = search(prop, puzzle, budget, true);
  if (r.solution) return { grid: r.solution, solved: true, work: r.work };
  // Fallback: best-effort partial grid (format-valid, earns 0 but answered).
  const g = new Int8Array(puzzle.width * puzzle.height);
  prop.lineSolve(g, 100000);
  return { grid: g, solved: false, work: r.work };
}

function gridText(puzzle, grid) {
  const out = [];
  for (let y = 0; y < puzzle.height; y++) {
    let row = '';
    for (let x = 0; x < puzzle.width; x++) row += grid[y * puzzle.width + x] === FILLED ? '#' : '.';
    out.push(row);
  }
  return out.join('\n') + '\n';
}

// ---------------------------------------------------------------------------
// Main: read every instance under /input (or MAKEFUN_INPUT_DIR), solve, write
// /output/<id>/solution.txt (or MAKEFUN_OUTPUT_DIR).
//
// Budgeting is by counted work, never by the wall clock (two executions must
// write identical bytes), but work is charged against a global time ledger
// with deliberately pessimistic work-per-second rates, so the whole set
// stays well inside the 60 s wall even on a slower sandbox. The wall is a
// cliff: a timeout earns nothing on any instance, so a very hard puzzle is
// allowed to fail rather than eat the set.
//
// Two passes, puzzles in increasing size order (cheap ones banked first):
//   pass 1: every puzzle gets a modest budget (small 150k, medium 200k,
//           big 3k work) — enough for practice-like puzzles with headroom.
//   pass 2: an unsolved medium puzzle gets one fresh run with a larger
//           total budget, but only when the ledger can actually pay for a
//           run bigger than the one it already had.
// ---------------------------------------------------------------------------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const TIME_BUDGET_SEC = 25;
const rateFor = (cells) => (cells <= 800 ? 50000 : cells <= 2600 ? 25000 : 8000);
const tierBudget = (cells) => (cells <= 800 ? 150000 : cells <= 2600 ? 200000 : 3000);
const MAX_MEDIUM_WORK = 1600000;

const ids = readdirSync(I).sort();
const jobs = ids.map((id) => ({
  id,
  puzzle: readPuzzle(readFileSync(join(I, id, 'puzzle.txt'), 'utf8')),
  cells: 0,
  spent: 0,
  solved: false,
  grid: null,
}));
for (const j of jobs) j.cells = j.puzzle.width * j.puzzle.height;
jobs.sort((a, b) => a.cells - b.cells);

let timeLeft = TIME_BUDGET_SEC;
const runJob = (job, budget) => {
  const rate = rateFor(job.cells);
  const effective = Math.max(1000, Math.min(budget, Math.floor(timeLeft * rate)));
  const { grid, solved, work } = solvePuzzle(job.puzzle, effective);
  job.spent += work;
  timeLeft -= work / rate;
  if (timeLeft < 0) timeLeft = 0;
  if (solved) { job.solved = true; job.grid = grid; }
  else if (!job.grid) job.grid = grid;
  return solved;
};

for (const job of jobs) runJob(job, tierBudget(job.cells));
for (const job of jobs) {
  if (job.solved || job.cells > 2600 || job.cells <= 800) continue;
  const rate = rateFor(job.cells);
  const affordable = Math.floor(timeLeft * rate);
  if (affordable <= job.spent + 1000) continue;
  runJob(job, Math.min(MAX_MEDIUM_WORK, affordable));
}
for (const { id, puzzle, grid } of jobs) {
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), gridText(puzzle, grid));
}
