# Cubesmith 6 Dec — a two-phase Rubik's Cube solver

[![make.fun · rubiks-cube-solver-01-run-20261206](https://make.fun/badge/rubiks-cube-solver-01-run-20261206.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/AndhyzVancukers/cubesmith-6-dec/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261206/AndhyzVancukers/cubesmith-6-dec/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261206)

A solver for the [make.fun](https://make.fun) "Build the best Rubik's Cube solver" bounty (run of 6 December 2026). It reads each scrambled cube from `/input/<id>/cube.txt` and writes a solving move sequence to `/output/<id>/solution.txt`.

## How it works

Herbert Kociemba's two-phase algorithm, implemented from scratch in this session:

- **Phase 1** reduces the cube to the subgroup G1 (corners and edges oriented, middle-slice edges in the slice) using any of the 18 moves.
- **Phase 2** solves inside G1 using only U/D quarter turns and R/L/F/B half turns.

Both phases are IDA\* searches guided by pruning tables that are generated at runtime by breadth-first search, so the repository ships no lookup tables:

- Phase 1: corner twist (2,187), edge flip (2,048), slice (495), plus the joint tables (flip, slice) and (twist, slice) — about a million states each — which prune far harder than the single coordinates alone.
- Phase 2: corner permutation (40,320), U/D edge permutation (40,320), slice permutation (24).

Moves are tried in order of the child's heuristic value, so the search dives toward the goal instead of wandering. Each phase-2 attempt has a small fixed node budget: a G1 node whose only improving move is blocked is abandoned quickly and phase 1 moves on to the next G1 node.

The search budget is a fixed **node count**, never the wall clock, so two runs produce byte-identical output. Nothing is read from the clock, the environment (other than the input/output directories), or the network.

## Practice results

On the kit's practice set (10 cubes), this entry scores **636,416** (house baseline two-phase 1.0.0: 585,405), with solutions of 19–21 moves, in about 9 seconds on this machine — well inside the 60-second wall budget.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Requires Node 22 (TypeScript types are stripped natively; erasable syntax only). No dependencies to install.
