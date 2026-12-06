# Rubik's Cube Solver — make.fun bounty `rubiks-cube-solver-01-run-20261206`

[![make.fun bounty](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/0xzunid/rubiks-cube-solver-01-run-20261206/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/0xzunid/rubiks-cube-solver-01-run-20261206/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206)

A fast, deterministic 3x3x3 Rubik's Cube solver written fresh in a single
dependency-free file (`main.ts`, plain JavaScript in a `.ts` file — Node 22
runs it as-is). Built for the make.fun bounty
"[Build the best Rubik's Cube solver, 6 December 2026](https://make.fun/competitions/rubiks-cube-solver-01-run-20261206)".

## Method

Herbert Kociemba's two-phase algorithm (published 1992), strengthened:

- **Phase 1** reaches the subgroup H = ⟨U, D, R2, F2, L2, B2⟩ (all corners
  and edges oriented, the four middle-slice edges in the middle layer) by
  iterative deepening to depth 12, pruned by the combined
  slice×twist (495×2187) and slice×flip (495×2048) pattern databases.
- **Phase 2** solves inside H by optimal iterative deepening, using the
  combined URFtoDLF×slice×parity (20160×24×2) and URtoDF×slice×parity
  (20160×24×2) pattern databases as the heuristic.
- Every phase-1 solution gets an optimal phase-2 search; the best total is
  kept while the node budget lasts. The search first looks only for
  solutions of at most 22 moves (bounding every phase-2 attempt), then
  keeps improving. Each phase-2 attempt is capped in nodes, so the budget
  samples many phase-1 states cheaply instead of a few expensively.
- **Three axes:** the whole search runs on three whole-cube orientations
  (the U/D, R/L and F/B axes in turn, via exact 3D facelet rotations) and
  the shortest answer across the three is kept.
- All pattern databases are built at runtime by breadth-first search
  (~1 s); nothing is embedded, so the whole repository is ~27 KB.
- All budgets are node counts, never the wall clock, so two executions
  write the same bytes — fully deterministic. No network, no clock reads.

## Usage

Grading: `node /bot/main.ts` — reads `/input/<id>/cube.txt`, writes
`/output/<id>/solution.txt` (a space-separated move string, half-turn
metric: `U`, `U2`, `U'` each count one).

Locally: `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR` override the
directories. The solver is also importable for tests; the driver only runs
when the file is the executed program.

## Results (kit practice set, 10 cubes)

| | Score | Moves (i001–i010) |
|---|---|---|
| This solver | **666,863** | 21, 20, 20, 20, 19, 19, 21, 19, 20, 18 |
| House baseline (two-phase 1.0.0) | 585,405 | 22, 22, 22, 22, 20, 22, 22, 22, 22, 21 |

Practice-set pars are 14–16; the solver solves every cube, in 11.1 s total
locally (limit 60 s), byte-identical across runs. Margin over the house
baseline: **+81,458**.

## License

MIT — see `LICENSE`.
