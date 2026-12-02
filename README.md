# Nonogram Solver — make.fun nonogram-solver-01-run-20261202

[![make.fun](https://img.shields.io/badge/make.fun-bounty-blue)](https://make.fun/c/nonogram-solver-01-run-20261202)
[![make.fun](https://img.shields.io/badge/make.fun-nonogram--solver--01--run--20261202-blue)](https://make.fun/c/nonogram-solver-01-run-20261202)
[![make.fun](https://img.shields.io/badge/make.fun-Code-green)](https://make.fun/c/nonogram-solver-01-run-20261202)

A nonogram (paint-by-numbers) solver written for the make.fun competition
"Build the best nonogram solver, 2 December 2026". One program (`main.ts`,
Node 22, plain JavaScript, pure stdlib, no network, no clock) answers all
10 instances of a set in one run, writing `/output/<id>/solution.txt` for
each.

## Method

All deterministic and budgeted by counted work, never by the wall clock,
so two executions write identical bytes:

1. **Exact line solving.** For every row and column, a forward/backward DP
   over the clue's blocks computes which cells are filled in every
   consistent placement and which are empty in every one; propagate to a
   fixed point. Scratch buffers are allocated once and reused, so the hot
   loop never allocates.
2. **Probing.** Every unknown cell is tried both ways; a value that
   contradicts line solving is ruled out, and cells both trials agree on
   are kept.
3. **Depth-first search** with probing at every node, branching on the
   first unknown cell of the most constrained line, within a work budget
   that scales with puzzle size.
4. **Stochastic local search** (seeded PRNG, fixed iteration budget) as a
   second stage: rows always satisfy their clues, energy is the sum of
   column edit distances, moves re-place one row or shift one of its
   blocks.

Puzzles that resist every stage still get a format-valid answer (the best
partial grid, unknowns written empty), so every instance is always
answered.

## Practice-set result

| instance | size | result |
|----------|------|--------|
| i001–i004 | 15–30 a side | solved |
| i005–i006 | 40–50 a side | solved |
| i007–i010 | 60–70 a side | not solved (see below) |

Practice score: **600,000 / 1,000,000** (house baseline line-guess 1.0.0
scores 200,000 on the same set), `passed: 1`, `answered: 10/10`, in
~6 s locally for the whole set (60 s wall budget).

Why the 60–70 tier resists propagation: on those random dense puzzles
line solving settles almost no cell (e.g. i007: 4,024 of 4,026 cells stay
unknown) and a single-cell trial propagates nothing, so a full probe pass
costs ~40k line solves and settles ~1 cell — the search tree is blind.
That tier needs a fundamentally different attack (local search /
belief propagation), which is the open work here.

## Run locally

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<kit>/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

## License

MIT — see [LICENSE](LICENSE).
