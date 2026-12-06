// Rubik's Cube solver — make.fun bounty rubiks-cube-solver-01-run-20261206.
// SPDX-License-Identifier: MIT
//
// A strengthened Kociemba two-phase solver, written fresh in one dependency-free
// file (plain JavaScript in a .ts file; Node 22 runs it as-is).
//
// Method
// ------
// Phase 1 drives the cube into the subgroup H = <U, D, R2, F2, L2, B2> (every
// corner and edge oriented, the four middle-slice edges in the middle layer) by
// iterative deepening to depth 12, pruned by two pattern databases built at
// runtime by breadth-first search: slice x twist (495 x 2187) and slice x flip
// (495 x 2048).
//
// Phase 2 solves inside H by optimal iterative deepening, pruned by two more
// runtime-built pattern databases: URFtoDLF x slice x parity (20160 x 24 x 2)
// and URtoDF x slice x parity (20160 x 24 x 2).
//
// Every phase-1 solution gets an optimal phase-2 search; the best total length
// found while the node budget lasts wins. The search is run on three whole-cube
// orientations (the U/D, R/L and F/B axes in turn) and the shortest answer
// across the three is kept.
//
// All budgets are node counts, never the wall clock, so two executions write
// the same bytes: fully deterministic. No network, no clock reads, no
// environment reads apart from the input/output directory overrides the kit's
// starter uses for local runs.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// ---------------------------------------------------------------------------
// Small combinatorics helpers
// ---------------------------------------------------------------------------

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 39916800, 479001600];
const C = (n, k) => (k < 0 || k > n ? 0 : FACT[n] / (FACT[k] * FACT[n - k]));

// Lehmer code: index of a permutation of 0..n-1 given as an array.
function permIndex(a) {
  let idx = 0;
  const n = a.length;
  for (let i = 0; i < n; i++) {
    let smaller = 0;
    for (let j = i + 1; j < n; j++) if (a[j] < a[i]) smaller++;
    idx += smaller * FACT[n - 1 - i];
  }
  return idx;
}

// Inverse Lehmer code: the permutation of 0..n-1 at the given index.
function permUnrank(idx, n) {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const d = (idx / f) | 0;
    idx -= d * f;
    out[i] = pool.splice(d, 1)[0];
  }
  return out;
}

// Combinatorial number system: index of a sorted k-subset of {0..n-1}.
function comboIndex(pos) {
  let idx = 0;
  for (let j = 0; j < pos.length; j++) idx += C(pos[j], j + 1);
  return idx;
}

// Inverse: the sorted k-subset of {0..n-1} at the given index.
function comboUnrank(idx, k, n) {
  const pos = new Array(k);
  for (let j = k - 1; j >= 0; j--) {
    let x = n - 1;
    while (C(x, j + 1) > idx) x--;
    pos[j] = x;
    idx -= C(x, j + 1);
  }
  return pos;
}

// ---------------------------------------------------------------------------
// Cubie model. Faces U, R, F, D, L, B; corners URF UFL ULB UBR DFR DLF DBL DRB;
// edges UR UF UL UB DR DF DL DB FR FL BL BR. A cube is { cp, co, ep, eo }.
// ---------------------------------------------------------------------------

const FACES = 'URFDLB';
// Corner pieces: [U-facelet, R/F/L/B-facelet, F/L/B/R-facelet] as (face, n).
const CORNER_FACELET = [
  [['U', 9], ['R', 1], ['F', 3]], [['U', 7], ['F', 1], ['L', 3]],
  [['U', 1], ['L', 1], ['B', 3]], [['U', 3], ['B', 1], ['R', 3]],
  [['D', 3], ['F', 9], ['R', 7]], [['D', 1], ['L', 9], ['F', 7]],
  [['D', 7], ['B', 9], ['L', 7]], [['D', 9], ['R', 9], ['B', 7]],
];
const EDGE_FACELET = [
  [['U', 6], ['R', 2]], [['U', 8], ['F', 2]], [['U', 4], ['L', 2]], [['U', 2], ['B', 2]],
  [['D', 6], ['R', 8]], [['D', 2], ['F', 8]], [['D', 4], ['L', 8]], [['D', 8], ['B', 8]],
  [['F', 6], ['R', 4]], [['F', 4], ['L', 6]], [['B', 6], ['L', 4]], [['B', 4], ['R', 6]],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const slotOf = (face, n) => 9 * FACES.indexOf(face) + n - 1;

// The six quarter turns, as cubie maps. For a turn T, the cubie that ends up
// in slot `to` came from slot T.cp[to] (corners) / T.ep[to] (edges), gaining
// the orientation delta T.co[to] / T.eo[to] on arrival. These six tables are
// the geometric definition of a quarter turn of each face.
const QUARTER = [
  // U
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // R
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2],
    ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // F
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0],
    ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] },
  // D
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // L
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0],
    ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  // B
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1],
    ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] },
];

function solvedCube() {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCube(c) {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Apply one quarter turn of the given face (0..5) to the cube, in place.
function quarterTurn(c, face) {
  const t = QUARTER[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[t.cp[i]]; co[i] = (c.co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[t.ep[i]]; eo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
  return c;
}

// A move number is face * 3 + power (0 quarter, 1 half, 2 counter-quarter).
function applyMove(c, m) {
  const face = (m / 3) | 0;
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
  return c;
}

function moveName(m) {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}

function isSolved(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Facelet string (Kociemba order U, R, F, D, L, B) of a cubie state.
function toFacelets(c) {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[slotOf(...CORNER_FACELET[i][(n + c.co[i]) % 3])] = CORNER_COLOR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[slotOf(...EDGE_FACELET[i][(n + c.eo[i]) % 2])] = EDGE_COLOR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// The cube a 54-letter facelet string names, or null when it names none.
function parseFacelets(s) {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[slotOf(...CORNER_FACELET[i][ori])] !== 'U' && s[slotOf(...CORNER_FACELET[i][ori])] !== 'D') ori++;
    if (ori === 3) return null;
    const a = s[slotOf(...CORNER_FACELET[i][ori])];
    const b = s[slotOf(...CORNER_FACELET[i][(ori + 1) % 3])];
    const d = s[slotOf(...CORNER_FACELET[i][(ori + 2) % 3])];
    const j = CORNER_COLOR.findIndex((cc) => cc[0] === a && cc[1] === b && cc[2] === d);
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set();
  for (let i = 0; i < 12; i++) {
    const a = s[slotOf(...EDGE_FACELET[i][0])];
    const b = s[slotOf(...EDGE_FACELET[i][1])];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------------------
// Coordinates. Each one is a number that names one aspect of a cubie state;
// every coordinate has an encoder (state -> index) and a decoder (index ->
// a representative state with that coordinate and everything else solved).
// ---------------------------------------------------------------------------

// Twist: the orientations of the first seven corners, base 3. Range 2187.
function twistCoord(c) {
  let t = 0;
  for (let i = 6; i >= 0; i--) t = t * 3 + c.co[i];
  return t;
}
function twistDecode(t) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 7; i++) { c.co[i] = t % 3; sum += c.co[i]; t = (t / 3) | 0; }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}

// Flip: the orientations of the first eleven edges, base 2. Range 2048.
function flipCoord(c) {
  let f = 0;
  for (let i = 10; i >= 0; i--) f = f * 2 + c.eo[i];
  return f;
}
function flipDecode(f) {
  const c = solvedCube();
  let sum = 0;
  for (let i = 0; i < 11; i++) { c.eo[i] = (f >> i) & 1; sum += c.eo[i]; }
  c.eo[11] = sum % 2;
  return c;
}

// Slice: which four of the twelve edge slots hold the middle-slice edges
// (FR, FL, BL, BR = pieces 8..11), as a 4-subset index, counted so the
// solved state (edges in the middle slots 8..11) is 0: the combination
// number of {8,9,10,11} is 494, so the coordinate is 494 minus it.
// Range 495.
function sliceCoord(c) {
  const pos = [];
  for (let p = 0; p < 12; p++) if (c.ep[p] >= 8) pos.push(p);
  return 494 - comboIndex(pos);
}
function sliceDecode(s) {
  const c = solvedCube();
  const pos = comboUnrank(494 - s, 4, 12);
  const rest = [];
  for (let p = 0; p < 12; p++) if (!pos.includes(p)) rest.push(p);
  for (let j = 0; j < 4; j++) c.ep[pos[j]] = 8 + j;
  for (let j = 0; j < 8; j++) c.ep[rest[j]] = j;
  return c;
}

// URFtoDLF: where the six corners URF..DLF sit among the eight corner slots,
// as (6-subset index) * 720 + (their order, Lehmer). Range 20160.
function urfCoord(c) {
  const pos = [], order = [];
  for (let p = 0; p < 8; p++) if (c.cp[p] < 6) { pos.push(p); order.push(c.cp[p]); }
  return comboIndex(pos) * 720 + permIndex(order);
}
function urfDecode(u) {
  const c = solvedCube();
  const pos = comboUnrank((u / 720) | 0, 6, 8);
  const order = permUnrank(u % 720, 6);
  const rest = [];
  for (let p = 0; p < 8; p++) if (!pos.includes(p)) rest.push(p);
  for (let j = 0; j < 6; j++) c.cp[pos[j]] = order[j];
  c.cp[rest[0]] = 6; c.cp[rest[1]] = 7;
  return c;
}

// URtoDF: where the six edges UR..DF sit among the eight U/D edge slots,
// same encoding. Range 20160.
function urtCoord(c) {
  const pos = [], order = [];
  for (let p = 0; p < 8; p++) if (c.ep[p] < 6) { pos.push(p); order.push(c.ep[p]); }
  return comboIndex(pos) * 720 + permIndex(order);
}
function urtDecode(u) {
  const c = solvedCube();
  const pos = comboUnrank((u / 720) | 0, 6, 8);
  const order = permUnrank(u % 720, 6);
  const rest = [];
  for (let p = 0; p < 8; p++) if (!pos.includes(p)) rest.push(p);
  for (let j = 0; j < 6; j++) c.ep[pos[j]] = order[j];
  c.ep[rest[0]] = 6; c.ep[rest[1]] = 7;
  return c;
}

// Slice-in-H: the order of the four middle-slice edges among the four middle
// slots, Lehmer. Range 24.
function s24Coord(c) {
  return permIndex([c.ep[8] - 8, c.ep[9] - 8, c.ep[10] - 8, c.ep[11] - 8]);
}
function s24Decode(s) {
  const c = solvedCube();
  const order = permUnrank(s, 4);
  for (let j = 0; j < 4; j++) c.ep[8 + j] = 8 + order[j];
  return c;
}

// Parity: the parity of the corner permutation (0 even, 1 odd).
function parityCoord(c) {
  let inv = 0;
  for (let i = 0; i < 8; i++) for (let j = i + 1; j < 8; j++) if (c.cp[i] > c.cp[j]) inv++;
  return inv % 2;
}
function parityDecode(p) {
  const c = solvedCube();
  if (p === 1) { c.cp[0] = 1; c.cp[1] = 0; }
  return c;
}

// ---------------------------------------------------------------------------
// Move tables: for each coordinate, where one move sends every value.
// Built once from the decoders above by applying the move to a representative
// cube and re-encoding. The half-turn subgroup moves (phase 2) are the ten
// moves U, U2, U', D, D2, D', R2, F2, L2, B2.
// ---------------------------------------------------------------------------

const HMOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];

let twistMv, flipMv, sliceMv;       // [value * 18 + move]
let urfMv, urtMv, s24Mv, parMv;     // [value * 10 + h-move slot]
let p1a, p1b;                       // phase-1 pruning tables (Int8)
let p2a, p2b;                       // phase-2 pruning tables (Int8)

function buildMoveTable(size, decode, encode, moves) {
  const table = new Int16Array(size * moves.length);
  for (let v = 0; v < size; v++) {
    for (let k = 0; k < moves.length; k++) {
      const c = decode(v);
      applyMove(c, moves[k]);
      table[v * moves.length + k] = encode(c);
    }
  }
  return table;
}

const ALL18 = [];
for (let m = 0; m < 18; m++) ALL18.push(m);

function buildTables() {
  twistMv = buildMoveTable(2187, twistDecode, twistCoord, ALL18);
  flipMv = buildMoveTable(2048, flipDecode, flipCoord, ALL18);
  sliceMv = buildMoveTable(495, sliceDecode, sliceCoord, ALL18);
  urfMv = buildMoveTable(20160, urfDecode, urfCoord, HMOVES);
  urtMv = buildMoveTable(20160, urtDecode, urtCoord, HMOVES);
  s24Mv = buildMoveTable(24, s24Decode, s24Coord, HMOVES);
  parMv = buildMoveTable(2, parityDecode, parityCoord, HMOVES);

  // Phase-1 pruning tables: breadth-first search from the solved pair.
  p1a = new Int8Array(495 * 2187).fill(-1);
  p1b = new Int8Array(495 * 2048).fill(-1);
  bfs2(p1a, 2187, sliceMv, twistMv, ALL18);
  bfs2(p1b, 2048, sliceMv, flipMv, ALL18);

  // Phase-2 pruning tables: BFS inside H from the solved triple.
  p2a = new Int8Array(20160 * 24 * 2).fill(-1);
  p2b = new Int8Array(20160 * 24 * 2).fill(-1);
  bfs3(p2a, urfMv, s24Mv, parMv);
  bfs3(p2b, urtMv, s24Mv, parMv);
}

// BFS over pairs (a, b) with combined index a * nb + b.
function bfs2(table, nb, mvA, mvB, moves) {
  const total = table.length;
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur];
    const a = (cur / nb) | 0;
    const b = cur % nb;
    for (let k = 0; k < moves.length; k++) {
      const na = mvA[a * moves.length + k];
      const nbv = mvB[b * moves.length + k];
      const nxt = na * nb + nbv;
      if (table[nxt] < 0) { table[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
}

// BFS over triples (u, s, p) with combined index (u * 24 + s) * 2 + p.
function bfs3(table, mvU, mvS, mvP) {
  const total = table.length;
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  table[0] = 0;
  queue[tail++] = 0;
  while (head < tail) {
    const cur = queue[head++];
    const d = table[cur];
    const u = (cur / 48) | 0;
    const s = ((cur / 2) | 0) % 24;
    const p = cur % 2;
    for (let k = 0; k < 10; k++) {
      const nu = mvU[u * 10 + k];
      const ns = mvS[s * 10 + k];
      const np = mvP[p * 10 + k];
      const nxt = (nu * 24 + ns) * 2 + np;
      if (table[nxt] < 0) { table[nxt] = d + 1; queue[tail++] = nxt; }
    }
  }
}

// ---------------------------------------------------------------------------
// Search. One solve keeps its state in module-level variables (solves run
// one at a time, in a fixed order). Node counts, never the clock, bound the
// work, so the search is fully deterministic.
// ---------------------------------------------------------------------------

// Move try orders: faces U, D, R, L, F, B for phase 1; the ten H-moves in
// HMOVES order for phase 2.
const ORDER1 = [0, 1, 2, 9, 10, 11, 3, 4, 5, 12, 13, 14, 6, 7, 8, 15, 16, 17];

let curRoot, curBudget, curNodes, curBest, curBestLen, curAborted, curFound2, curD1;
let curAttemptStart, curAttemptCap, curAttemptAborted;
const path1 = new Int8Array(13);
const path2 = new Int8Array(19);

// Phase-1 depth-first search to maxDepth. On reaching H, tries phase 2.
function dfs1(depth, maxDepth, tw, fl, sl, prevFace) {
  if (curNodes >= curBudget) { curAborted = true; return; }
  curNodes++;
  if (depth === maxDepth) {
    if (tw === 0 && fl === 0 && sl === 0) tryPhase2(depth);
    return;
  }
  const rem = maxDepth - depth;
  const hA = p1a[sl * 2187 + tw];
  const hB = p1b[sl * 2048 + fl];
  if ((hA > hB ? hA : hB) > rem) return;
  for (let i = 0; i < 18; i++) {
    const m = ORDER1[i];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    path1[depth] = m;
    dfs1(depth + 1, maxDepth, twistMv[tw * 18 + m], flipMv[fl * 18 + m], sliceMv[sl * 18 + m], f);
    if (curAborted) return;
  }
}

// From a phase-1 solution (path1[0..d1)), run the optimal phase-2 search.
// A single phase-2 attempt is capped in nodes: a state whose search would
// run long is abandoned in favour of the next phase-1 state, so the budget
// samples many states cheaply instead of a few expensively. A state with a
// genuinely short phase-2 solution completes well inside the cap.
const ATTEMPT_CAP = 2000000;
function tryPhase2(d1) {
  const c = cloneCube(curRoot);
  for (let i = 0; i < d1; i++) applyMove(c, path1[i]);
  const u0 = urfCoord(c), e0 = urtCoord(c), s0 = s24Coord(c), p0 = parityCoord(c);
  const hA = p2a[(u0 * 24 + s0) * 2 + p0];
  const hB = p2b[(e0 * 24 + s0) * 2 + p0];
  const h2 = hA > hB ? hA : hB;
  let d2max = curBestLen - d1 - 1;
  if (d2max > 18) d2max = 18;
  if (h2 > d2max) return;
  curD1 = d1;
  curAttemptStart = curNodes;
  curAttemptCap = ATTEMPT_CAP;
  curAttemptAborted = false;
  for (let d2 = h2; d2 <= d2max; d2++) {
    curFound2 = false;
    dfs2(0, d2, u0, e0, s0, p0, -1);
    if (curAborted || curAttemptAborted || curFound2) return;
  }
}

// Phase-2 depth-first search to maxDepth inside H.
function dfs2(depth, maxDepth, u, e, s, p, prevFace) {
  if (curFound2 || curAttemptAborted) return;
  if (curNodes >= curBudget) { curAborted = true; return; }
  if (curNodes - curAttemptStart >= curAttemptCap) { curAttemptAborted = true; return; }
  curNodes++;
  if (depth === maxDepth) {
    if (u === 0 && e === 0 && s === 0 && p === 0) {
      curFound2 = true;
      const total = curD1 + maxDepth;
      if (total < curBestLen) {
        curBestLen = total;
        curBest = [];
        for (let i = 0; i < curD1; i++) curBest.push(path1[i]);
        for (let i = 0; i < maxDepth; i++) curBest.push(path2[i]);
      }
    }
    return;
  }
  const rem = maxDepth - depth;
  // p2a is the corner table (URFtoDLF), p2b the edge table (URtoDF): each
  // takes its own coordinate, the shared slice and parity.
  const hA = p2a[(u * 24 + s) * 2 + p];
  const hB = p2b[(e * 24 + s) * 2 + p];
  if ((hA > hB ? hA : hB) > rem) return;
  for (let k = 0; k < 10; k++) {
    const m = HMOVES[k];
    const f = (m / 3) | 0;
    if (f === prevFace) continue;
    path2[depth] = m;
    dfs2(depth + 1, maxDepth, urfMv[u * 10 + k], urtMv[e * 10 + k], s24Mv[s * 10 + k], parMv[p * 10 + k], f);
    if (curAborted || curAttemptAborted || curFound2) return;
  }
}

// Solve one cube with a node budget; returns an array of move numbers, or
// null when the budget ran out before any solution was found.
//
// The search first looks only for solutions of at most 22 moves (the
// baseline's own cap): that bounds every phase-2 attempt, so a single bad
// phase-1 state cannot eat the whole budget on failed deepening levels
// before any answer exists. Once a solution is found, the bound tightens to
// it and the search keeps improving while the budget lasts. If no solution
// of at most 22 turns up (near-impossible for these scrambles, whose inverse
// is at most 18), a second pass runs unbounded as a safety net.
function solveCube(root, budget) {
  curRoot = root;
  curBudget = budget;
  curNodes = 0;
  curBest = null;
  curBestLen = 23;
  curAborted = false;
  const tw0 = twistCoord(root);
  const fl0 = flipCoord(root);
  const sl0 = sliceCoord(root);
  const hA = p1a[sl0 * 2187 + tw0];
  const hB = p1b[sl0 * 2048 + fl0];
  const lb1 = hA > hB ? hA : hB;
  for (let d1 = lb1; d1 <= 12; d1++) {
    if (d1 >= curBestLen) break;
    if (curNodes >= budget) break;
    curAborted = false;
    dfs1(0, d1, tw0, fl0, sl0, -1);
    if (curAborted) break;
  }
  if (!curBest && curNodes < budget) {
    curBestLen = Infinity;
    for (let d1 = lb1; d1 <= 12; d1++) {
      if (d1 >= curBestLen) break;
      if (curNodes >= budget) break;
      curAborted = false;
      dfs1(0, d1, tw0, fl0, sl0, -1);
      if (curAborted) break;
    }
  }
  return curBest;
}

// ---------------------------------------------------------------------------
// Whole-cube rotations, for the multi-axis search. A rotation is a 3x3 signed
// permutation matrix M on (x, y, z): a sticker at position p moves to M(p).
// Each facelet slot has a 3D position and an outward normal; the rotated
// facelet string takes, at each slot, the sticker of the slot that rotates
// into it. A move on face f of the rotated cube is a move on the face whose
// normal is M^-1 applied to f's normal, same power.
// ---------------------------------------------------------------------------

const AXIS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]]; // U, R, F, D, L, B normals
const CORNER_POS = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
const EDGE_POS = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];

// Rotation matrices (rows): X sends U->F, F->D, D->B, B->U (R, L fixed);
// Z sends U->R, R->D, D->L, L->U (F, B fixed). Identity is the third axis.
const ROTATIONS = [
  [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  [[1, 0, 0], [0, 0, -1], [0, 1, 0]],
  [[0, 1, 0], [-1, 0, 0], [0, 0, 1]],
];

const slotPos = new Array(54);
const slotNormal = new Array(54);
for (let i = 0; i < 6; i++) {
  slotPos[9 * i + 4] = AXIS[i];
  slotNormal[9 * i + 4] = AXIS[i];
}
for (let i = 0; i < 8; i++) {
  for (let n = 0; n < 3; n++) {
    const [face] = CORNER_FACELET[i][n];
    const s = slotOf(...CORNER_FACELET[i][n]);
    slotPos[s] = CORNER_POS[i];
    slotNormal[s] = AXIS[FACES.indexOf(face)];
  }
}
for (let i = 0; i < 12; i++) {
  for (let n = 0; n < 2; n++) {
    const [face] = EDGE_FACELET[i][n];
    const s = slotOf(...EDGE_FACELET[i][n]);
    slotPos[s] = EDGE_POS[i];
    slotNormal[s] = AXIS[FACES.indexOf(face)];
  }
}

function vecKey(v) {
  return (v[0] + 1) * 9 + (v[1] + 1) * 3 + (v[2] + 1);
}
const slotByKey = new Map();
for (let s = 0; s < 54; s++) slotByKey.set(vecKey(slotPos[s]) * 27 + vecKey(slotNormal[s]), s);

function matVec(m, v) {
  return [
    m[0][0] * v[0] + m[0][1] * v[1] + m[0][2] * v[2],
    m[1][0] * v[0] + m[1][1] * v[1] + m[1][2] * v[2],
    m[2][0] * v[0] + m[2][1] * v[1] + m[2][2] * v[2],
  ];
}
// Transpose of a rotation matrix is its inverse.
function matTranspose(m) {
  return [[m[0][0], m[1][0], m[2][0]], [m[0][1], m[1][1], m[2][1]], [m[0][2], m[1][2], m[2][2]]];
}

function rotateFacelets(s, mat) {
  const inv = matTranspose(mat);
  // A rotation moves the sticker at slot j to the slot it rotates into; the
  // facelet string then needs its colours renamed by the same rotation, so
  // each face's centre again names its own face (the Kociemba convention).
  const relabel = new Array(6);
  for (let g = 0; g < 6; g++) {
    const n = matVec(mat, AXIS[g]);
    relabel[g] = AXIS.findIndex((a) => a[0] === n[0] && a[1] === n[1] && a[2] === n[2]);
  }
  const out = new Array(54);
  for (let i = 0; i < 54; i++) {
    const p = matVec(inv, slotPos[i]);
    const n = matVec(inv, slotNormal[i]);
    const from = s[slotByKey.get(vecKey(p) * 27 + vecKey(n))];
    out[i] = FACES[relabel[FACES.indexOf(from)]];
  }
  return out.join('');
}

// Map one move of the rotated cube back to the original cube's faces.
function unrotateMove(m, mat) {
  const inv = matTranspose(mat);
  const n = matVec(inv, AXIS[(m / 3) | 0]);
  const face = AXIS.findIndex((a) => a[0] === n[0] && a[1] === n[1] && a[2] === n[2]);
  return face * 3 + (m % 3);
}

// Solve one cube on all three axes; keep the shortest answer. Budgets are
// node counts per axis: 10M for the U/D axis, 5M each for the other two.
function solveAcrossAxes(facelets) {
  const budgets = [10000000, 5000000, 5000000];
  let best = null;
  for (let a = 0; a < 3; a++) {
    const mat = ROTATIONS[a];
    const str = a === 0 ? facelets : rotateFacelets(facelets, mat);
    const cube = parseFacelets(str);
    if (!cube) continue;
    const seq = solveCube(cube, budgets[a]);
    if (!seq) continue;
    const mapped = a === 0 ? seq : seq.map((m) => unrotateMove(m, mat));
    if (!best || mapped.length < best.length) best = mapped;
  }
  if (!best) {
    // Last resort: one more long pass on the unrotated cube.
    const cube = parseFacelets(facelets);
    if (cube) best = solveCube(cube, 20000000);
  }
  return best;
}

// ---------------------------------------------------------------------------
// Driver: read /input/<id>/cube.txt, write /output/<id>/solution.txt.
// ---------------------------------------------------------------------------

function main() {
  buildTables();
  const inputDir = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const outputDir = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  for (const id of readdirSync(inputDir).sort()) {
    const facelets = readFileSync(join(inputDir, id, 'cube.txt'), 'utf8').trim();
    const moves = solveAcrossAxes(facelets);
    mkdirSync(join(outputDir, id), { recursive: true });
    writeFileSync(join(outputDir, id, 'solution.txt'), moves ? moves.map(moveName).join(' ') + '\n' : '\n');
  }
}

const isMain = process.argv[1] ? fileURLToPath(import.meta.url) === resolve(process.argv[1]) : false;
if (isMain) main();

export {
  solvedCube, cloneCube, applyMove, moveName, isSolved, toFacelets, parseFacelets,
  twistCoord, flipCoord, sliceCoord, urfCoord, urtCoord, s24Coord, parityCoord,
  twistDecode, flipDecode, sliceDecode, urfDecode, urtDecode, s24Decode, parityDecode,
  buildTables, solveCube, solveAcrossAxes, rotateFacelets, unrotateMove,
  permIndex, permUnrank, comboIndex, comboUnrank,
};
