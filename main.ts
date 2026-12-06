// Cubesmith 6 Dec — a two-phase Rubik's Cube solver.
// Written fresh in this session: Herbert Kociemba's two-phase algorithm,
// implemented from the algorithm's description (cubie model, coordinates,
// pruning tables, IDA*), not copied from any existing solver.
//
// How it works:
//   Phase 1 reduces the cube to the subgroup G1 (corners/edges oriented,
//   middle-slice edges in the slice) with any of the 18 moves.
//   Phase 2 solves inside G1 using only U/D quarter turns and R/L/F/B
//   half turns. Both phases are IDA* searches guided by pruning tables
//   that are generated at runtime by breadth-first search, so the repo
//   ships no lookup tables. The search budget is a fixed node count,
//   never the wall clock, so two runs produce byte-identical output.
//
// Usage: MAKEFUN_INPUT_DIR=<dir> MAKEFUN_OUTPUT_DIR=<dir> node main.ts
// (defaults /input and /output, as the grader mounts them).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------------------
// Cube model
// ---------------------------------------------------------------------------
// Faces in Kociemba order: U R F D L B (indices 0..5). A move number is
// face * 3 + power, power 0 = quarter turn clockwise, 1 = half turn,
// 2 = counter-clockwise quarter turn. A move's table says, for each
// destination position `to`, which source position the cubie comes from
// (`cp[to]` / `ep[to]`) and how much its orientation changes (`co[to]` /
// `eo[to]`). These six quarter turns are the definition of the cube's
// moves, as the competition's subject file states them.
export const FACES = 'URFDLB';
export const MOVE_NAMES = [
  "U", "U2", "U'", "R", "R2", "R'", "F", "F2", "F'", "D", "D2", "D'",
  "L", "L2", "L'", "B", "B2", "B'",
];
// Corners URF UFL ULB UBR DFR DLF DBL DRB; edges UR UF UL UB DR DF DL DB
// FR FL BL BR.
const QT = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

// Compose two move tables: apply `a` first, then `b`.
function composeMove(a, b) {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    cp[to] = a.cp[b.cp[to]];
    co[to] = (a.co[b.cp[to]] + b.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    ep[to] = a.ep[b.ep[to]];
    eo[to] = (a.eo[b.ep[to]] + b.eo[to]) % 2;
  }
  return { cp, co, ep, eo };
}

// All 18 moves, built by composing quarter turns.
export const MT = [];
for (let f = 0; f < 6; f++) {
  MT.push(QT[f]);
  MT.push(composeMove(QT[f], QT[f]));
  MT.push(composeMove(MT[f * 3 + 1], QT[f]));
}
export const INV = [];
for (let m = 0; m < 18; m++) {
  const p = m % 3;
  INV.push(m - p + (p === 0 ? 2 : p === 1 ? 1 : 0));
}

// A cubie state: cp/co (8 corners), ep/eo (12 edges).
export function solvedState() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
export function applyMoveInPlace(s, m) {
  const t = MT[m];
  const ncp = new Array(8);
  const nco = new Array(8);
  const nep = new Array(12);
  const neo = new Array(12);
  for (let to = 0; to < 8; to++) {
    ncp[to] = s.cp[t.cp[to]];
    nco[to] = (s.co[t.cp[to]] + t.co[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    nep[to] = s.ep[t.ep[to]];
    neo[to] = (s.eo[t.ep[to]] + t.eo[to]) % 2;
  }
  s.cp = ncp; s.co = nco; s.ep = nep; s.eo = neo;
  return s;
}
export function isSolved(s) {
  for (let i = 0; i < 8; i++) if (s.cp[i] !== i || s.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (s.ep[i] !== i || s.eo[i] !== 0) return false;
  return true;
}

// Facelet positions of each corner / edge (Kociemba order U R F D L B,
// nine facelets per face, row by row). Corner i lists the facelets of
// URF, UFL, ULB, UBR, DFR, DLF, DBL, DRB in that order; edge i lists
// UR, UF, UL, UB, DR, DF, DL, DB, FR, FL, BL, BR.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// Parse a 54-letter facelet string into a cubie state, or null if it
// names no reachable cube.
export function fromFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const st = solvedState();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    st.cp[i] = j;
    st.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    st.ep[i] = j;
    st.eo[i] = o;
  }
  if (toFacelets(st) !== s) return null;
  return st;
}
export function toFacelets(st) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + st.co[i]) % 3]] = CORNER_COLOR[st.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + st.eo[i]) % 2]] = EDGE_COLOR[st.ep[i]][n];
    }
  }
  return out.join('');
}

// ---------------------------------------------------------------------------
// Coordinates
// ---------------------------------------------------------------------------
// Phase 1 tracks three coordinates:
//   twist  corner orientation, 3^7 = 2187 (co[7] follows from the rest)
//   flip   edge orientation,   2^11 = 2048 (eo[11] follows from the rest)
//   slice  which 4 of the 12 edge slots hold a middle-slice edge, C(12,4) = 495
// Phase 2 tracks three more, all inside G1:
//   cperm  corner permutation, 8! = 40320
//   eperm  permutation of the 8 U/D edges, 8! = 40320
//   sperm  permutation of the 4 slice edges, 4! = 24
// A state is in G1 exactly when twist = flip = slice = 0; it is solved
// exactly when all six coordinates are 0.
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const NCR = [];
for (let n = 0; n <= 12; n++) {
  NCR.push([]);
  for (let k = 0; k <= 12; k++) {
    NCR[n][k] = k < 0 || k > n ? 0 : k === 0 || k === n ? 1 : NCR[n - 1][k - 1] + NCR[n - 1][k];
  }
}

export function twistOf(co) {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
export function twistToCo(t, co) {
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    co[i] = t % 3;
    sum += co[i];
    t = (t / 3) | 0;
  }
  co[7] = (3 - (sum % 3)) % 3;
}
export function flipOf(eo) {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
export function flipToEo(f, eo) {
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    eo[i] = f % 2;
    sum += eo[i];
    f = (f / 2) | 0;
  }
  eo[11] = sum % 2;
}
// Rank of the sorted 4 chosen positions: sum of C(p_i, i+1), flipped so
// the solved cube (slice edges in slots 8..11) has coordinate 0.
export function sliceOf(ep) {
  let rank = 0;
  let k = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (ep[pos] >= 8) {
      rank += NCR[pos][k + 1];
      k++;
    }
  }
  return 494 - rank;
}
export function sliceToSet(s, set) {
  // Unrank: pick the 4 positions, largest first.
  s = 494 - s;
  for (let pos = 0; pos < 12; pos++) set[pos] = 0;
  let k = 4;
  for (let pos = 11; pos >= 0 && k > 0; pos--) {
    if (NCR[pos][k] <= s) {
      s -= NCR[pos][k];
      set[pos] = 1;
      k--;
    }
  }
}
function permToIndex(p, n) {
  // Lehmer code of permutation p[0..n-1].
  let idx = 0;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (p[j] < p[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}
function indexToPerm(idx, n, p) {
  const avail = [];
  for (let i = 0; i < n; i++) avail.push(i);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = (idx / f) | 0;
    idx -= q * f;
    p[i] = avail.splice(q, 1)[0];
  }
}
export function cpermOf(cp) { return permToIndex(cp, 8); }
export function epermOf(ep) {
  // The 8 U/D edges (ids 0..7) sit in slots 0..7.
  const p = new Array(8);
  for (let i = 0; i < 8; i++) p[i] = ep[i];
  return permToIndex(p, 8);
}
export function spermOf(ep) {
  // The 4 slice edges (ids 8..11) sit in slots 8..11.
  const p = new Array(4);
  for (let i = 0; i < 4; i++) p[i] = ep[8 + i] - 8;
  return permToIndex(p, 4);
}

// The 10 moves of G1: U U2 U' D D2 D' R2 L2 F2 B2.
export const G1_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];

// Coordinate move tables, built once at startup.
export const TABLES = {};
function buildCoordTables() {
  const co = new Array(8);
  const eo = new Array(12);
  const set = new Array(12);
  const p8 = new Array(8);
  const p4 = new Array(4);

  const twistMove = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    twistToCo(t, co);
    for (let m = 0; m < 18; m++) {
      const mt = MT[m];
      const nc = new Array(8);
      for (let to = 0; to < 8; to++) nc[to] = (co[mt.cp[to]] + mt.co[to]) % 3;
      twistMove[t * 18 + m] = twistOf(nc);
    }
  }
  const flipMove = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    flipToEo(f, eo);
    for (let m = 0; m < 18; m++) {
      const mt = MT[m];
      const ne = new Array(12);
      for (let to = 0; to < 12; to++) ne[to] = (eo[mt.ep[to]] + mt.eo[to]) % 2;
      flipMove[f * 18 + m] = flipOf(ne);
    }
  }
  const sliceMove = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    sliceToSet(s, set);
    for (let m = 0; m < 18; m++) {
      const mt = MT[m];
      const ns = new Array(12);
      for (let to = 0; to < 12; to++) ns[to] = set[mt.ep[to]];
      let rank = 0;
      let k = 0;
      for (let pos = 0; pos < 12; pos++) {
        if (ns[pos]) {
          rank += NCR[pos][k + 1];
          k++;
        }
      }
      sliceMove[s * 18 + m] = 494 - rank;
    }
  }
  const cpMove = new Uint16Array(40320 * 10);
  for (let c = 0; c < 40320; c++) {
    indexToPerm(c, 8, p8);
    for (let gi = 0; gi < 10; gi++) {
      const mt = MT[G1_MOVES[gi]];
      const np = new Array(8);
      for (let to = 0; to < 8; to++) np[to] = p8[mt.cp[to]];
      cpMove[c * 10 + gi] = permToIndex(np, 8);
    }
  }
  const epMove = new Uint16Array(40320 * 10);
  for (let e = 0; e < 40320; e++) {
    indexToPerm(e, 8, p8);
    for (let gi = 0; gi < 10; gi++) {
      const mt = MT[G1_MOVES[gi]];
      const np = new Array(8);
      for (let to = 0; to < 8; to++) np[to] = p8[mt.ep[to]];
      epMove[e * 10 + gi] = permToIndex(np, 8);
    }
  }
  const spMove = new Uint8Array(24 * 10);
  for (let s = 0; s < 24; s++) {
    indexToPerm(s, 4, p4);
    for (let gi = 0; gi < 10; gi++) {
      const mt = MT[G1_MOVES[gi]];
      const np = new Array(4);
      for (let to = 0; to < 4; to++) np[to] = p4[mt.ep[8 + to] - 8];
      spMove[s * 10 + gi] = permToIndex(np, 4);
    }
  }
  TABLES.twistMove = twistMove;
  TABLES.flipMove = flipMove;
  TABLES.sliceMove = sliceMove;
  TABLES.cpMove = cpMove;
  TABLES.epMove = epMove;
  TABLES.spMove = spMove;
}

// Breadth-first distances from 0 over the given move table.
function bfsPrune(size, nMoves, next) {
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let max = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = dist[cur];
    for (let m = 0; m < nMoves; m++) {
      const nxt = next(cur, m);
      if (dist[nxt] < 0) {
        dist[nxt] = d + 1;
        if (d + 1 > max) max = d + 1;
        queue[tail++] = nxt;
      }
    }
  }
  return { dist, max };
}

export function buildPruningTables() {
  buildCoordTables();
  const T = TABLES;
  const twist = bfsPrune(2187, 18, (c, m) => T.twistMove[c * 18 + m]);
  const flip = bfsPrune(2048, 18, (c, m) => T.flipMove[c * 18 + m]);
  const slice = bfsPrune(495, 18, (c, m) => T.sliceMove[c * 18 + m]);
  const cperm = bfsPrune(40320, 10, (c, m) => T.cpMove[c * 10 + m]);
  const eperm = bfsPrune(40320, 10, (c, m) => T.epMove[c * 10 + m]);
  const sperm = bfsPrune(24, 10, (c, m) => T.spMove[c * 10 + m]);
  T.twistPrune = twist.dist;
  T.flipPrune = flip.dist;
  T.slicePrune = slice.dist;
  T.cpPrune = cperm.dist;
  T.epPrune = eperm.dist;
  T.spPrune = sperm.dist;
  T.pruneMax = {
    twist: twist.max, flip: flip.max, slice: slice.max,
    cperm: cperm.max, eperm: eperm.max, sperm: sperm.max,
  };
  // Joint pruning tables: the distance to fix two coordinates at once.
  // The max of the singles is a weak bound (the coordinates are nearly
  // independent); the joint distance is much closer to the true phase-1
  // distance and prunes the search far harder. (flip,slice) and
  // (twist,slice) each cover about a million states.
  const jointFS = bfsJoint(2048, 495, T.flipMove, T.sliceMove);
  const jointTS = bfsJoint(2187, 495, T.twistMove, T.sliceMove);
  T.jointFS = jointFS.dist;
  T.jointTS = jointTS.dist;
  T.jointMax = { jointFS: jointFS.max, jointTS: jointTS.max };
  T.jointSeen = { jointFS: jointFS.seen, jointTS: jointTS.seen };
  return T;
}

// Breadth-first distances over pairs (a, b): state index a * sizeB + b.
function bfsJoint(sizeA, sizeB, moveA, moveB) {
  const size = sizeA * sizeB;
  const dist = new Int8Array(size).fill(-1);
  const queue = new Int32Array(size);
  dist[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let max = 0;
  let seen = 1;
  while (head < tail) {
    const cur = queue[head++];
    const a = (cur / sizeB) | 0;
    const b = cur % sizeB;
    const d = dist[cur];
    for (let m = 0; m < 18; m++) {
      const nxt = moveA[a * 18 + m] * sizeB + moveB[b * 18 + m];
      if (dist[nxt] < 0) {
        dist[nxt] = d + 1;
        if (d + 1 > max) max = d + 1;
        queue[tail++] = nxt;
        seen++;
      }
    }
  }
  return { dist, max, seen };
}

// Phase-1 lower bound: the strongest of the single and joint tables.
// (A joint entry of -1 would mean an unreachable pair; the max ignores
// it, so the bound stays admissible.)
export function h1Of(t, f, s) {
  const T = TABLES;
  let h = T.twistPrune[t];
  if (T.flipPrune[f] > h) h = T.flipPrune[f];
  if (T.slicePrune[s] > h) h = T.slicePrune[s];
  const jfs = T.jointFS[f * 495 + s];
  if (jfs > h) h = jfs;
  const jts = T.jointTS[t * 495 + s];
  if (jts > h) h = jts;
  return h;
}

// ---------------------------------------------------------------------------
// Search: IDA* phase 1 + phase 2, with a fixed node budget (never the clock)
// ---------------------------------------------------------------------------
// Node budget per cube. The grader is slower than this machine and the
// scored set may be harder than practice, so the budget is deliberately
// far below the 60 s wall: a node is a few hundred nanoseconds here.
const CAP_FIRST = 10000000;
const CAP_IMPROVE = 12000000;
const MAX_IMPROVE_ROUNDS = 4;

// Opposite faces commute, so one order of each adjacent opposite-face
// pair suffices: forbid D after U, L after R, B after F (and never the
// same face twice). Forbidding BOTH directions would drop whole solution
// classes (e.g. the inverse of a "U D" scramble), so only one direction
// is skipped. Indexed by previous face; -1 means no restriction.
const FORBIDDEN_AFTER = [3, 4, 5, -1, -1, -1]; // U->D, R->L, F->B

// Per-solve mutable state, so the recursion allocates nothing.
const ctx = {
  nodes: 0,
  cap: 0,
  aborted: false,
  cp: new Array(8),
  ep: new Array(12),
  tmpCp: new Array(8),
  tmpEp: new Array(12),
  // One candidate list per recursion depth: a recursive call must not
  // overwrite its parent's ordering.
  cand1d: Array.from({ length: 16 }, () => new Int32Array(18)),
  cand2d: Array.from({ length: 26 }, () => new Int32Array(10)),
  path: [],
  answer: null,
};

function applyCubie(m) {
  const mt = MT[m];
  const { cp, ep, tmpCp, tmpEp } = ctx;
  for (let i = 0; i < 8; i++) tmpCp[i] = cp[i];
  for (let i = 0; i < 8; i++) cp[i] = tmpCp[mt.cp[i]];
  for (let i = 0; i < 12; i++) tmpEp[i] = ep[i];
  for (let i = 0; i < 12; i++) ep[i] = tmpEp[mt.ep[i]];
}

// Per-call node budget for one phase-2 attempt. A G1 node whose only
// improving move is blocked by the previous face (e.g. it needs R2 right
// after an R) would otherwise burn the whole budget on a plateau; it is
// cheaper to abandon it and let phase 1 find another G1 node.
const P2_CAP = 8000;

// Phase 2: iterative deepening inside G1. A single DFS at a large limit
// wanders: it can burn the whole budget on deep fruitless branches while
// a shorter limit would have found the solution in a few thousand nodes
// (the tight limit prunes the wandering away). So try the limits from
// the lower bound upward and take the first solution: it is also the
// shortest phase-2 solution for this G1 state.
function phase2Search(cp, ud, sp, limit, prevFace) {
  const T = TABLES;
  const localCap = Math.min(ctx.nodes + P2_CAP, ctx.cap);
  let capped = false;
  function dfs(depth, cpC, udC, spC, prev, lim) {
    ctx.nodes++;
    if (ctx.nodes > ctx.cap) {
      ctx.aborted = true;
      return false;
    }
    if (ctx.nodes > localCap) {
      capped = true;
      return false;
    }
    if (cpC === 0 && udC === 0 && spC === 0) return true;
    if (depth === lim) return false;
    const h = Math.max(T.cpPrune[cpC], T.epPrune[udC], T.spPrune[spC]);
    if (depth + h > lim) return false;
    // Try the most promising moves first: order by the child's heuristic
    // (then by move index, so the order is deterministic).
    const cand = ctx.cand2d[depth];
    let n = 0;
    for (let gi = 0; gi < 10; gi++) {
      const m = G1_MOVES[gi];
      const face = (m / 3) | 0;
      if (face === prev || face === FORBIDDEN_AFTER[prev]) continue;
      const nc = T.cpMove[cpC * 10 + gi];
      const nu = T.epMove[udC * 10 + gi];
      const ns = T.spMove[spC * 10 + gi];
      const hc = Math.max(T.cpPrune[nc], T.epPrune[nu], T.spPrune[ns]);
      cand[n++] = hc * 16 + gi;
    }
    cand.subarray(0, n).sort((a, b) => a - b);
    for (let i = 0; i < n; i++) {
      const gi = cand[i] % 16;
      const m = G1_MOVES[gi];
      ctx.path.push(m);
      if (
        dfs(
          depth + 1,
          T.cpMove[cpC * 10 + gi],
          T.epMove[udC * 10 + gi],
          T.spMove[spC * 10 + gi],
          (m / 3) | 0,
          lim,
        )
      ) {
        return true;
      }
      ctx.path.pop();
      if (capped || ctx.aborted) return false;
    }
    return false;
  }
  const h0 = Math.max(T.cpPrune[cp], T.epPrune[ud], T.spPrune[sp]);
  for (let lim = h0; lim <= limit; lim++) {
    if (dfs(0, cp, ud, sp, prevFace, lim)) return true;
    if (capped || ctx.aborted) return false;
  }
  return false;
}

// Phase 1: IDA* to depth d1. At every G1 node, try phase 2 with the
// remaining budget (total limit T minus phase-1 depth).
function phase1Search(d1, totalLimit, t, f, s, prevFace) {
  const T = TABLES;
  function dfs(depth, tC, fC, sC, prev) {
    ctx.nodes++;
    if (ctx.nodes > ctx.cap) {
      ctx.aborted = true;
      return false;
    }
    if (tC === 0 && fC === 0 && sC === 0) {
      // In G1: solve the rest inside it.
      const cpC = cpermOf(ctx.cp);
      const udC = epermOf(ctx.ep);
      const spC = spermOf(ctx.ep);
      const h2 = Math.max(T.cpPrune[cpC], T.epPrune[udC], T.spPrune[spC]);
      if (depth + h2 <= totalLimit) {
        if (phase2Search(cpC, udC, spC, totalLimit - depth, prev)) return true;
      }
      if (ctx.aborted) return false;
      if (depth === d1) return false;
    }
    if (depth === d1) return false;
    const h = h1Of(tC, fC, sC);
    if (depth + h > d1) return false;
    // Try the most promising moves first: order by the child's heuristic
    // (then by move index, so the order is deterministic).
    const cand = ctx.cand1d[depth];
    let n = 0;
    for (let m = 0; m < 18; m++) {
      const face = (m / 3) | 0;
      if (face === prev || face === FORBIDDEN_AFTER[prev]) continue;
      const nt = T.twistMove[tC * 18 + m];
      const nf = T.flipMove[fC * 18 + m];
      const ns = T.sliceMove[sC * 18 + m];
      const hc = h1Of(nt, nf, ns);
      cand[n++] = hc * 32 + m;
    }
    cand.subarray(0, n).sort((a, b) => a - b);
    for (let i = 0; i < n; i++) {
      const m = cand[i] % 32;
      ctx.path.push(m);
      applyCubie(m);
      if (
        dfs(
          depth + 1,
          T.twistMove[tC * 18 + m],
          T.flipMove[fC * 18 + m],
          T.sliceMove[sC * 18 + m],
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      applyCubie(INV[m]);
      ctx.path.pop();
      if (ctx.aborted) return false;
    }
    return false;
  }
  return dfs(0, t, f, s, prevFace);
}

// Search for a solution of at most `totalLimit` moves, within `cap`
// nodes. Iterative deepening on the phase-1 depth: shallow G1 nodes are
// tried (with phase 2) before any deeper phase-1 prefix is explored, so
// a short phase-1 solution is never buried under a deep subtree.
function searchTotal(state, totalLimit, cap) {
  ctx.nodes = 0;
  ctx.cap = cap;
  ctx.aborted = false;
  const t0 = twistOf(state.co);
  const f0 = flipOf(state.eo);
  const s0 = sliceOf(state.ep);
  if (t0 === 0 && f0 === 0 && s0 === 0 && cpermOf(state.cp) === 0 && epermOf(state.ep) === 0 && spermOf(state.ep) === 0) {
    return [];
  }
  const h1 = h1Of(t0, f0, s0);
  const d1Max = Math.min(totalLimit - 9, 12);
  for (let d1 = h1; d1 <= d1Max; d1++) {
    ctx.path = [];
    ctx.cp = state.cp.slice();
    ctx.ep = state.ep.slice();
    if (phase1Search(d1, totalLimit, t0, f0, s0, -1)) {
      return ctx.path.slice();
    }
    if (ctx.aborted) return null;
  }
  return null;
}

export function solveCube(state) {
  let best = searchTotal(state, 22, CAP_FIRST);
  if (best === null) {
    // Safety net: a longer solution still scores.
    best = searchTotal(state, 24, CAP_FIRST * 2);
    if (best === null) return null;
  }
  let rounds = 0;
  while (best.length > 16 && rounds < MAX_IMPROVE_ROUNDS) {
    rounds++;
    const shorter = searchTotal(state, best.length - 1, CAP_IMPROVE);
    if (shorter === null) break;
    best = shorter;
  }
  return best;
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function main() {
  buildPruningTables();
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveCube(cube);
    if (moves === null) throw new Error(`${id}: no solution found`);
    // Verify before writing: replay the moves on the scrambled cube.
    const replay = { cp: cube.cp.slice(), co: cube.co.slice(), ep: cube.ep.slice(), eo: cube.eo.slice() };
    for (const m of moves) applyMoveInPlace(replay, m);
    if (!isSolved(replay)) throw new Error(`${id}: solution does not solve the cube`);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
    process.stderr.write(`${id}: ${moves.length} moves\n`);
  }
}

// Only run main when executed as a script, not when imported by a test.
if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  main();
}
