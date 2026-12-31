import { fetchShows } from './anime.js';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import {
  addStudioEnvironment,
  createCaseWoodMaterial,
  createContactShadowMaterial,
  createFloorMaterial,
  createPagesMaterial,
  createWallMaterial,
  styleRenderer,
} from './scene-look.js';
import seed from './collection.json';
import seedCovers from './covers.json';
import seedMalRatings from './mal-ratings.json';
import { fetchAniList, parseMalExport, mergeImport } from './list-import.js';
import { normalizeOrderMode, isOrderableLayout, averageRating, sortSeries } from './sort.js';
import { fetchMalRating } from './mal-ratings.js';
import {
  IDENTITY_Q,
  TURNS,
  FLAT_Q,
  COVER_OUT_Q,
  tupleFromQuat,
  quatFromTuple,
  migratePose,
  coercePose,
  poseFromEuler,
  poseToEuler,
  rotateWorldAxis,
  quarterTurn,
  quatEqual,
  isCardinal,
  snapPoseDetent,
  extent,
  spineBadgeRoll,
} from './pose.js';
import { makeFigureOBB, makeOBB, obbFrontLimitZ, obbIntersects } from './obb.js';
import { createShelfPhysics } from './shelf-physics.js';
import {
  INCH,
  DEFAULT_BOOK_D,
  BOOK_SIZE_LIMITS,
  defaultBookInches,
  cleanBookSize,
  resolveBookDims,
  formatBookSize,
} from './book-size.js';
import {
  createRotateGizmo,
  hitTestScreen,
  ringAngleFromPointer,
  trackballDelta,
} from './rotate-gizmo.js';
import { inject } from '@vercel/analytics';

// Initialize Vercel Web Analytics
inject();

// ---------------------------------------------------------------------------
// Collection state (persisted in localStorage, seeded from the spreadsheet)
// ---------------------------------------------------------------------------

const anime = new URLSearchParams(location.search).get('mode') === 'anime';
const shelfKey = (suffix) => (anime ? 'anime' : 'manga') + '-shelf-' + suffix;
const STORAGE_KEY = shelfKey('v1');
const MAX_COUNT = 999;
const MAX_UNDO = 50;

let nextId = 1;
const newId = () => `s${Date.now().toString(36)}-${nextId++}`;

function normalize(items) {
  if (!Array.isArray(items)) throw new Error('Expected a list of series');
  return items
    .map((item) => {
      const title = String(item.title ?? '').trim().replace(/\s+/g, ' ');
      const entry = {
        id: typeof item.id === 'string' ? item.id : newId(),
        title,
        author: String(item.author ?? '').trim().replace(/\s+/g, ' '),
        count: Math.min(MAX_COUNT, Math.max(1, Math.round(Number(item.count)) || 1)),
      };
      if (anime) {
        if (!Array.isArray(item.seasons) || !item.seasons.length ||
            item.seasons.some(season => !Number.isInteger(season?.number) || typeof season.match !== 'string')) throw new Error('Expected an anime shelf export.');
        entry.seasons = item.seasons;
        entry.count = item.seasons.length;
      } else if (title) {
        const bookSize = cleanBookSize(item.bookSize, defaultBookInches(defaultLookOf({ title })));
        if (bookSize) entry.bookSize = bookSize;
      }
      return entry;
    })
    .filter((item) => item.title)
    .sort((a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base' }));
}

function load() {
  try {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved) return normalize(JSON.parse(saved));
  } catch (err) {
    console.warn('Saved collection was unreadable, starting from the spreadsheet', err);
  }
  return normalize(anime ? [] : seed);
}

const FREE_KEY = shelfKey('free-v1');

function loadFree() {
  try {
    const saved = JSON.parse(localStorage.getItem(FREE_KEY));
    if (saved && saved.books && typeof saved.books === 'object') {
      const books = {};
      for (const [key, p] of Object.entries(saved.books)) {
        if (p && [p.shelf, p.x, p.y, p.z].every(Number.isFinite)) {
          books[key] = { shelf: Math.floor(p.shelf), x: p.x, y: p.y, z: p.z, q: migratePose(p) };
        }
      }
      return { cases: Math.max(1, Math.floor(Number(saved.cases)) || 1), books };
    }
  } catch (err) {
    console.warn('Saved book positions were unreadable, starting over', err);
  }
  return { cases: 1, books: {} };
}

let series = load();
let free = loadFree();
let selectedId = null;
const undoStack = []; // { series, free, dims, figures } before each change

function snapshot() {
  undoStack.push({ series, free, dims, figures });
  if (undoStack.length > MAX_UNDO) undoStack.shift();
}

function commit(next) {
  snapshot();
  apply(normalize(next));
}

function save() {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(series));
  localStorage.setItem(FREE_KEY, JSON.stringify(free));
  localStorage.setItem(DIMS_KEY, JSON.stringify(dims));
  localStorage.setItem(FIGURES_KEY, JSON.stringify(figures));
}

function apply(next, nextFree = free, nextDims = dims, nextFigures = figures) {
  series = next;
  free = nextFree;
  figures = nextFigures;
  if (nextDims !== dims) {
    dims = nextDims;
    deriveCase();
  }
  if (!series.some((s) => s.id === selectedId)) selectedId = null;
  save();
  renderList();
  renderDims();
  syncScene();
  renderFigures();
  if (orderBy === 'mal') ensureMalRatings();
}

function changeCount(id, delta) {
  const current = series.find((s) => s.id === id);
  if (anime || !current || current.count + delta < 1 || current.count + delta > MAX_COUNT) return;
  commit(
    series.map((s) =>
      s.id === id ? { ...s, count: Math.min(MAX_COUNT, Math.max(1, s.count + delta)) } : s,
    ),
  );
}

function setSeriesBookSize(id, updater) {
  const current = series.find((s) => s.id === id);
  if (!current) return;
  const fallback = defaultBookInches(defaultLookOf(current));
  const prev = current.bookSize ?? { enabled: false, ...fallback };
  const nextSize = cleanBookSize(updater(prev, fallback), fallback);
  if (!nextSize) return;
  const nextSeries = series.map((s) => (s.id === id ? { ...s, bookSize: nextSize } : s));
  snapshot();
  lookById = new Map(nextSeries.map((s) => [s.id, lookOf(s)]));
  apply(nextSeries, layoutMode === 'free' ? refitFree(SHELVES) : free);
}

// ---------------------------------------------------------------------------
// Shelf layout. Units: 1 = 10 cm.
// ---------------------------------------------------------------------------

// Bookcase. The default is the Room Essentials 5 Shelf Bookcase from Target, black:
// 71.18 in high x 24.49 in wide x 11.57 in deep, 23.2 in between the side panels,
// bottom shelf 0.8 in off the floor. Height, width, depth and the number of shelves can be
// changed in the app, and each shelf board between the top and bottom ones can be moved.
const SIDE = ((24.49 - 23.2) / 2) * INCH; // side panel thickness
const BOARD = 0.16;
const BASE = 0.8 * INCH;
const BOOK_D = anime ? 1.35 : DEFAULT_BOOK_D;
const SERIES_GAP = 0.05;
const MAX_BOOK_H = 1.92;
const MAX_RISER = 0.6;
const STACK_W = MAX_BOOK_H + 0.03; // a flat book lies with its height along the shelf
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const DIMS_KEY = shelfKey('case-v1');
const DEFAULT_DIMS = { height: 71.18, width: 24.49, depth: 11.57, shelves: 5 }; // inches
const DIM_LIMITS = { height: [12, 120], width: [8, 72], depth: [6, 24], shelves: [1, 20] };
// With even spacing, every shelf has to be tall enough for the tallest book to stand on.
const maxShelves = (height) =>
  Math.max(1, Math.floor((height * INCH - BOARD - BASE) / (MAX_BOOK_H + BOARD + 0.05)));
const MIN_ROW = 0.5; // the least clear height a moved board may leave above or below itself
const LIP = 0.04; // gap kept under the board above

// The underside of every board, floor upwards: the fixed bottom board, the movable ones (their
// positions in inches from the floor, or evenly spaced when `boards` is null), the fixed top.
function boardBottoms(height, shelves, boards) {
  const top = height * INCH - BOARD;
  const ys = [BASE];
  for (let k = 1; k < shelves; k++) ys.push(boards ? boards[k - 1] * INCH : BASE + (k * (top - BASE)) / shelves);
  ys.push(top);
  return ys;
}
// Clear height of each row, bottom row first.
const rowClears = (ys) => ys.slice(1).map((y, k) => y - ys[k] - BOARD - LIP);
// Boards may sit anywhere as long as no row is squeezed shut and one row still takes any book.
function validBoards(height, shelves, boards) {
  if (!Array.isArray(boards) || boards.length !== shelves - 1 || !boards.every(Number.isFinite)) return false;
  const clears = rowClears(boardBottoms(height, shelves, boards));
  return clears.every((clear) => clear >= MIN_ROW - 0.01) && clears.some((clear) => clear >= MAX_BOOK_H);
}

function cleanDims(raw) {
  const read = (name) => {
    const value = Number(raw?.[name]);
    return Number.isFinite(value) ? clamp(value, ...DIM_LIMITS[name]) : DEFAULT_DIMS[name];
  };
  const inches = (name) => Math.round(read(name) * 100) / 100;
  const height = inches('height');
  const shelves = clamp(Math.round(read('shelves')), 1, maxShelves(height));
  const boards = validBoards(height, shelves, raw?.boards)
    ? raw.boards.map((y) => Math.round(y * 100) / 100)
    : null;
  return { height, width: inches('width'), depth: inches('depth'), shelves, boards };
}

function loadDims() {
  try {
    return cleanDims(JSON.parse(localStorage.getItem(DIMS_KEY)));
  } catch {
    return cleanDims(null);
  }
}

let dims = loadDims();
// Everything below follows from `dims`; deriveCase() recomputes it after a change.
let SHELVES, CASE_W, SHELF_W, CASE_H, CASE_D;
let BOARD_Y; // underside of each board, floor upwards
let ROW_FLOOR; // top of the board each row stands on; row 0 is the top shelf
let ROW_CLEAR; // usable height of each row
let BOOK_Z; // spines sit just behind the front edge
let BACK_Z; // the second row, behind the first
let TWO_DEEP; // whether the case is deep enough for that second row
let INSPECT_Z; // where a book is held to show its cover

// The front-to-back range for the centre of something `depth` deep: back panel to front edge.
const zRange = (depth) => [-CASE_D / 2 + 0.05 + depth / 2, CASE_D / 2 - 0.15 - depth / 2];
const frontZFor = (depth) => {
  const [back, front] = zRange(depth);
  return back > front ? 0 : front;
};

function deriveCase() {
  SHELVES = dims.shelves;
  CASE_W = dims.width * INCH;
  SHELF_W = CASE_W - 2 * SIDE;
  CASE_H = dims.height * INCH;
  CASE_D = dims.depth * INCH;
  BOARD_Y = boardBottoms(dims.height, SHELVES, dims.boards);
  const clears = rowClears(BOARD_Y);
  ROW_FLOOR = [];
  ROW_CLEAR = [];
  for (let row = 0; row < SHELVES; row++) {
    ROW_FLOOR.push(BOARD_Y[SHELVES - 1 - row] + BOARD);
    ROW_CLEAR.push(clears[SHELVES - 1 - row]);
  }
  BOOK_Z = zRange(BOOK_D)[1];
  BACK_Z = BOOK_Z - BOOK_D - 0.04;
  TWO_DEEP = BACK_Z >= zRange(BOOK_D)[0] - 1e-9;
  INSPECT_Z = CASE_D / 2 + 1.35;
}
deriveCase();

// A shelf index names a surface that books stand on. Interior shelves count rows through every
// bookcase: case * SHELVES + row. The top of bookcase c is -(c + 1). A surface is
// { case, row, top, floorY, clear, width, walls }: the bookcase it belongs to, how high a book may
// stand there, how far x runs from the surface's left edge, and whether side panels stand at its
// ends. The top spans the whole case and has no panels, and the room wall acts as its back.
const TOP_CLEAR = 6; // 60 cm of air above a bookcase
function surface(shelf) {
  if (shelf < 0) {
    return { case: -shelf - 1, row: -1, top: true, floorY: CASE_H, clear: TOP_CLEAR, width: CASE_W, walls: false };
  }
  const row = shelf % SHELVES;
  return { case: Math.floor(shelf / SHELVES), row, top: false, floorY: ROW_FLOOR[row], clear: ROW_CLEAR[row], width: SHELF_W, walls: true };
}
const shelfOf = (bookcase, row) => (row < 0 ? -(bookcase + 1) : bookcase * SHELVES + row); // row -1 is the top
// Where a shelf index goes when the bookcase changes from `oldShelves` rows to the current count,
// or null when that row is gone. A top keeps its index.
function remapShelf(shelf, oldShelves) {
  if (shelf < 0) return shelf;
  const row = shelf % oldShelves;
  return row < SHELVES ? shelfOf(Math.floor(shelf / oldShelves), row) : null;
}
const clearOf = (shelf) => surface(shelf).clear;
// A riser is as tall as the headroom allows, and left out where a raised book would not fit.
function riserFor(clear) {
  const headroom = Math.min(MAX_RISER, clear - MAX_BOOK_H);
  return headroom >= 0.2 ? headroom : 0;
}

// Figures stand on a shelf board, in front of the books: a book may sit behind a figure but
// never in front of one. Sizes are typical for each kind, as height and base width.
const FIGURES_KEY = shelfKey('figures-v1');
const FIGURE_SIZES = {
  chibi: { label: 'Chibi (Nendoroid)', h: 1.0, w: 0.7, chibi: true },
  '1/12': { label: '1/12 (figma)', h: 1.45, w: 0.8 },
  prize: { label: 'Prize / Pop Up Parade', h: 1.8, w: 1.0 },
  '1/8': { label: '1/8 scale', h: 2.1, w: 1.1 },
  '1/7': { label: '1/7 scale', h: 2.4, w: 1.3 },
  '1/6': { label: '1/6 scale', h: 2.8, w: 1.5 },
  '1/4': { label: '1/4 scale', h: 4.2, w: 2.2 },
};

function loadFigures() {
  try {
    const saved = JSON.parse(localStorage.getItem(FIGURES_KEY));
    if (!Array.isArray(saved)) return [];
    return saved
      .filter((f) => f && FIGURE_SIZES[f.size] && [f.shelf, f.x, f.z].every(Number.isFinite))
      .map((f) => ({
        id: String(f.id), name: String(f.name ?? '').slice(0, 80), size: f.size,
        shelf: Math.floor(f.shelf), x: f.x, z: f.z,
      }));
  } catch {
    return [];
  }
}

// Each figure is { id, name, size, shelf, x, z }, with x and z measured like a book's.
let figures = loadFigures();

// Where a figure of this size may stand at x, z on a shelf or a bookcase top: under the board
// above, within the surface, clear of the other figures. Returns { x, z } or null.
function figureFits(list, id, sizeKey, shelf, x, z) {
  const { w, h } = FIGURE_SIZES[sizeKey];
  const [back, front] = zRange(w);
  const surf = surface(shelf);
  if (w > surf.width || back > front + 1e-9 || h > surf.clear) return null;
  x = clamp(x, w / 2, surf.width - w / 2);
  z = clamp(z, back, Math.max(back, front));
  for (const other of list) {
    if (other.id === id || other.shelf !== shelf) continue;
    const reach = (FIGURE_SIZES[other.size].w + w) / 2 - 1e-4;
    if (Math.abs(other.x - x) < reach && Math.abs(figureZ(other) - z) < reach) return null;
  }
  return { x, z };
}

// Figures stand at the front edge in the packed layouts, and where they were put in free float.
let figuresAtFront = true;
function figureZ(f) {
  const [back, front] = zRange(FIGURE_SIZES[f.size].w);
  return figuresAtFront ? front : clamp(f.z, back, Math.max(back, front));
}

// A figure as an obstacle for the books around it.
function figureBody(f) {
  const { w, h } = FIGURE_SIZES[f.size];
  return { key: `fig:${f.id}`, fig: true, shelf: f.shelf, x: f.x, y: h / 2, z: figureZ(f), w, h, d: w };
}

// The stretches of a shelf that figures stand in front of, for the packed layouts. `deep` marks
// a figure that reaches into the second row as well.
function figureSpans(shelf) {
  return figures
    .filter((f) => f.shelf === shelf)
    .map((f) => {
      const { w } = FIGURE_SIZES[f.size];
      return { x0: f.x - w / 2, x1: f.x + w / 2, deep: zRange(w)[1] - w / 2 < BACK_Z + BOOK_D / 2 + 0.02 };
    });
}
const inSpan = (spans, x0, x1) => spans.find((span) => x0 < span.x1 - 1e-6 && x1 > span.x0 + 1e-6);

function hash(text) {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

// Every series gets a stable colour and book size derived from its title.
function defaultLookOf(s) {
  const h = hash(s.title.toLowerCase());
  return {
    hue: h % 360,
    sat: 45 + ((h >>> 9) % 30),
    light: 30 + ((h >>> 14) % 26),
    thickness: 0.14 + ((h >>> 19) % 6) * 0.01,
    height: 1.72 + ((h >>> 23) % 5) * 0.05,
  };
}

function lookOf(s) {
  const base = defaultLookOf(s);
  if (anime) return { ...base, thickness: 0.14, height: 1.9, depth: BOOK_D };
  return { ...base, ...resolveBookDims(s.bookSize, base) };
}

const cssColor = (look) => `hsl(${look.hue} ${look.sat}% ${look.light}%)`;
const caseX = (index, cases) => (index - (cases - 1) / 2) * CASE_W;

// Efficient layout, per shelf:
//   1. a front row of upright books on the shelf board,
//   2. a second row behind it, standing on a riser so its spines show over the front row,
//   3. flat stacks lying on top of the back row, filling the headroom up to the next board, unless
//      the Stack books flat on top setting is off.
// Stacks are kept off the front row so the raised back row stays visible.
//
// Dense layout: the same two rows, but with no riser and with flat stacks on top of both rows.
// It holds the most books, and the back row is hidden behind the front one.
// A case too shallow for two rows gets the front row only, and a riser is used only where a
// raised book still fits under the board above. A shelf too short for the next book is skipped.
const LAYOUT_KEY = shelfKey('layout-v1');

function packEfficientShelf(queue, start, shelf, out, risers, { dense, stacks: flat }) {
  let i = start;
  const clear = clearOf(shelf);
  const spans = figureSpans(shelf); // books keep out of the front row where a figure stands
  const deepSpans = spans.filter((span) => span.deep);
  const row = (floor, zOf, pullable, blocked) => {
    const placed = [];
    let x = 0;
    while (i < queue.length) {
      const { thickness, height, depth } = queue[i].look;
      if (x + thickness > SHELF_W || floor + height > clear) break;
      const figure = inSpan(blocked, x, x + thickness);
      if (figure) {
        x = figure.x1;
        continue;
      }
      const book = queue[i++];
      placed.push({ ...book, shelf, x: x + thickness / 2, y: floor + height / 2, z: zOf(depth), q: IDENTITY_Q, pullable });
      x += thickness;
    }
    out.push(...placed);
    return placed;
  };
  const stacks = (under, floor, zOf, blocked) => {
    const count = Math.floor(SHELF_W / STACK_W);
    const margin = (SHELF_W - count * STACK_W) / 2;
    for (let n = 0; n < count && i < queue.length; n++) {
      const x = margin + STACK_W * (n + 0.5);
      if (inSpan(blocked, x - STACK_W / 2, x + STACK_W / 2)) continue;
      // Every book that reaches under the stack, including ones that only poke in at the edges.
      const below = under.filter((book) => Math.abs(book.x - x) < STACK_W / 2 + book.look.thickness / 2);
      // A stack needs books under its whole length to rest on.
      if (!below.length || below.at(-1).x < x + STACK_W / 2 - 0.3) continue;
      let y = floor + Math.max(...below.map((book) => book.look.height));
      while (i < queue.length && queue[i].look.height <= STACK_W && y + queue[i].look.thickness <= clear) {
        const book = queue[i++];
        out.push({ ...book, shelf, x, y: y + book.look.thickness / 2, z: zOf(book.look.depth), q: FLAT_Q, pullable: true });
        y += book.look.thickness;
      }
    }
  };

  const frontZ = (depth) => frontZFor(depth);
  const backZ = () => BACK_Z;
  const front = row(0, frontZ, true, spans);
  if (i >= queue.length) return i;
  if (!TWO_DEEP) {
    if (dense) stacks(front, 0, frontZ, spans);
    return i;
  }
  const backFloor = dense ? 0 : riserFor(clear);
  const back = row(backFloor, backZ, false, deepSpans);
  if (backFloor > 0 && back.length) risers.push({ shelf, height: backFloor });
  if (flat) stacks(back, backFloor, backZ, deepSpans);
  if (dense) stacks(front, 0, frontZ, spans);
  return i;
}

const SNAP = 0.1;
const TOUCH = 0.12;
const MAGNET = 0.3;
const TIP = 2.5;
const DEPTH_STEP = 0.05;
const DEPTH_KEY_STEP = 0.15;
const seriesIdOf = (key) => key.slice(0, key.lastIndexOf(':'));
let lookById = new Map(); // series id -> look, refreshed on every sync

const physics = createShelfPhysics({
  surface,
  zRange,
  getCaseDepth: () => CASE_D,
  getBookDepth: () => BOOK_D,
  getLook: (id) => lookById.get(id),
  getFigures: () => figures,
  figureBody,
  seriesIdOf,
  clamp,
  SNAP,
  MAGNET,
  TOUCH,
  TIP,
  DEPTH_STEP,
});

function seedFree(mode) {
  const books = {};
  const packed = computeLayout(series, mode);
  for (const { key, shelf, x, y, z, q } of packed.slots) books[key] = { shelf, x, y, z, q };
  // Risers are not part of free float, so books that stood on one drop to the board.
  if (packed.risers.length) for (let shelf = 0; shelf < packed.cases * SHELVES; shelf++) physics.settle(books, shelf);
  return { cases: 1, books };
}

function firstGap(books, width, height, from = 0, depth = BOOK_D) {
  const z = frontZFor(depth);
  const gapOn = (shelf) => {
    const surf = surface(shelf);
    if (width > surf.width) return surf.top ? { shelf, x: surf.width / 2 } : null;
    if (!surf.top && height > surf.clear) return null;
    const row = physics
      .bodiesIn(books, shelf)
      .filter((body) => body.fig || Math.abs(body.z - z) < (body.d + depth) / 2 - 1e-4)
      .sort((a, b) => a.x - a.w / 2 - (b.x - b.w / 2));
    let x = 0;
    for (const body of row) {
      if (body.x - body.w / 2 - x >= width - 1e-6) break;
      x = Math.max(x, body.x + body.w / 2);
    }
    return x + width <= surf.width + 1e-6 ? { shelf, x: x + width / 2 } : null;
  };
  if (width > SHELF_W || !ROW_CLEAR.some((c) => height <= c)) {
    for (let c = 0; ; c++) {
      const found = gapOn(shelfOf(c, -1));
      if (found) return found;
    }
  }
  for (let shelf = Math.max(0, from); ; shelf++) {
    const found = gapOn(shelf);
    if (found) return found;
  }
}

function enforceFigures(books) {
  let out = books;
  const touched = new Set();
  for (const f of figures) {
    const figOBB = makeFigureOBB(figureBody(f));
    for (const body of physics.bodiesIn(out, f.shelf)) {
      if (body.fig) continue;
      const limit = obbFrontLimitZ(body, figOBB);
      if (body.z <= limit + 1e-6) continue;
      if (out === books) out = { ...books };
      touched.add(f.shelf);
      const shifted = { ...body, z: limit };
      const blocked =
        limit < zRange(body.d)[0] - 1e-9 ||
        physics.bodiesIn(out, f.shelf, body.key).some((other) => obbIntersects(shifted, other));
      if (blocked) delete out[body.key];
      else out[body.key] = { shelf: f.shelf, x: body.x, y: body.y, z: limit, q: body.q };
    }
  }
  return { books: out, touched };
}

function reconcileFree(seedMode) {
  const wanted = [];
  for (const s of series) for (let vol = 1; vol <= s.count; vol++) wanted.push({ s, vol, key: `${s.id}:${vol}` });
  const live = new Set(wanted.map((book) => book.key));
  let base = free;
  if (!Object.keys(free.books).some((key) => live.has(key))) {
    if (!wanted.length && !Object.keys(free.books).length) return free;
    base = seedFree(seedMode);
  }
  const keys = Object.keys(base.books);
  const kept = keys.filter((key) => live.has(key));
  const enforced = enforceFigures(base.books);
  const missing = wanted.filter((book) => !enforced.books[book.key]);
  if (base === free && enforced.books === free.books && kept.length === keys.length && !missing.length) return free;

  const books = {};
  for (const key of kept) if (enforced.books[key]) books[key] = enforced.books[key];
  const emptied = keys.filter((key) => !live.has(key)).map((key) => base.books[key].shelf);
  const touched = new Set([...emptied, ...enforced.touched]);
  for (const { s, vol, key } of missing) {
    const look = lookById.get(s.id);
    const { w, h, d } = extent(look, IDENTITY_Q);
    const prev = books[`${s.id}:${vol - 1}`];
    let place = null;
    if (prev && quatEqual(prev.q, IDENTITY_Q) && !surface(prev.shelf).top) {
      const x = prev.x + look.thickness / 2 + w / 2;
      const spot =
        x + w / 2 <= surface(prev.shelf).width &&
        physics.dropSpot(prev.shelf, physics.bodiesIn(books, prev.shelf), look, x, prev.z, IDENTITY_Q);
      if (spot && Math.abs(spot.x - x) < 1e-6 && Math.abs(spot.y - h / 2) < 1e-6) place = { shelf: prev.shelf, ...spot };
    }
    if (!place) {
      const gap = firstGap(books, w, h, 0, d);
      place = { shelf: gap.shelf, x: gap.x, y: h / 2, z: frontZFor(look.depth), q: IDENTITY_Q };
    }
    books[key] = place;
    touched.add(place.shelf);
  }
  for (const shelf of touched) physics.stabilize(books, shelf);
  return { cases: base.cases, books };
}

function refitFree(oldShelves) {
  const bottom = ([key, p]) => p.y - extent(lookById.get(seriesIdOf(key)), p.q).h / 2;
  const entries = Object.entries(free.books).filter(([key]) => lookById.has(seriesIdOf(key)));
  entries.sort((a, b) => a[1].shelf - b[1].shelf || bottom(a) - bottom(b));
  const books = {};
  const byShelf = new Map();
  for (const [key, p] of entries) {
    const shelf = remapShelf(p.shelf, oldShelves);
    if (shelf === null) continue;
    if (!byShelf.has(shelf)) {
      byShelf.set(shelf, figures.filter((f) => f.shelf === shelf).map((f) => makeFigureOBB(figureBody(f))));
    }
    const look = lookById.get(seriesIdOf(key));
    const spot = physics.dropSpot(shelf, byShelf.get(shelf), look, p.x, p.z, p.q);
    if (!spot || Math.abs(spot.x - p.x) > 1e-6 || Math.abs(spot.z - p.z) > 1e-6 || spot.y > p.y + 1e-6) continue;
    books[key] = { shelf, ...spot };
    byShelf
      .get(shelf)
      .push(makeOBB(key, shelf, spot.x, spot.y, spot.z, spot.q, [look.thickness / 2, look.height / 2, look.depth / 2]));
  }
  for (const shelf of byShelf.keys()) physics.stabilize(books, shelf);
  return { cases: free.cases, books };
}

// The first place a figure of this size can stand. It looks from the shelf the books end on,
// through one more bookcase, then back from the start, and prefers a spot with no books in it.
function findFigureSpot(list, sizeKey) {
  const { w } = FIGURE_SIZES[sizeKey];
  const last = Math.max(0, ...layout.slots.map((slot) => slot.shelf), ...list.map((f) => f.shelf));
  const end = shelfOf(surface(last).case + 2, 0);
  const order = [];
  for (let shelf = last; shelf < end; shelf++) order.push(shelf);
  for (let shelf = 0; shelf < last; shelf++) order.push(shelf);
  const crowded = (shelf, x) =>
    layout.slots.some((slot) => slot.shelf === shelf && Math.abs(slot.x - x) < (extent(slot.look, slot.q).w + w) / 2);
  for (const needEmpty of [true, false]) {
    for (const shelf of order) {
      for (let x = w / 2; x <= surface(shelf).width - w / 2 + 1e-9; x += 0.1) {
        const spot = figureFits(list, null, sizeKey, shelf, x, Infinity);
        if (spot && !(needEmpty && crowded(shelf, x))) return { shelf, ...spot };
      }
    }
  }
  return null; // no shelf is tall, wide or deep enough
}

// After the bookcase changes size, keep each figure that still fits and find the others a new
// spot. Returns the new list and how many could not be placed anywhere.
function refitFigures(oldShelves) {
  const kept = [];
  let lost = 0;
  for (const f of figures) {
    const shelf = remapShelf(f.shelf, oldShelves);
    const spot = shelf !== null ? figureFits(kept, f.id, f.size, shelf, f.x, f.z) : null;
    const place = spot ? { shelf, ...spot } : findFigureSpot(kept, f.size);
    if (place) kept.push({ ...f, ...place });
    else lost++;
  }
  return { figures: kept, lost };
}

function computeLayout(list, mode = 'standard') {
  figuresAtFront = mode !== 'free';
  try {
    const arranged = mode === 'free' ? list : orderedSeries(list, mode);
    return layoutFor(arranged, mode);
  } finally {
    figuresAtFront = layoutMode !== 'free';
  }
}

function layoutFor(list, mode) {
  let slots = [];
  const risers = []; // { shelf, height } for each shelf that carries a riser
  let shelf = 0;
  let minCases = 1;
  let topCase = 0;
  let topX = 0;
  const placeOnTop = (book) => {
    const { look } = book;
    if (topX > 0 && topX + look.thickness > CASE_W) {
      topCase++;
      topX = 0;
    }
    const topShelf = shelfOf(topCase, -1);
    const x = look.thickness > CASE_W ? CASE_W / 2 : topX + look.thickness / 2;
    slots.push({
      ...book,
      shelf: topShelf,
      x,
      y: look.height / 2,
      z: frontZFor(look.depth),
      q: IDENTITY_Q,
      ...extent(look, IDENTITY_Q),
      pullable: true,
    });
    topX = look.thickness > CASE_W ? CASE_W : topX + look.thickness;
    minCases = Math.max(minCases, topCase + 1);
  };
  if (mode === 'free') {
    minCases = free.cases;
    const byShelf = new Map();
    for (const s of list) {
      const look = lookOf(s);
      for (let vol = 1; vol <= s.count; vol++) {
        const key = `${s.id}:${vol}`;
        const p = free.books[key];
        if (!p) continue;
        const slot = { key, series: s, vol, look, ...p, ...extent(look, p.q), pullable: true };
        slots.push(slot);
        const surf = surface(p.shelf);
        if (surf.top) minCases = Math.max(minCases, surf.case + 1);
        else shelf = Math.max(shelf, p.shelf);
        if (!byShelf.has(p.shelf)) byShelf.set(p.shelf, []);
        byShelf.get(p.shelf).push(slot);
      }
    }
    // A book with another one, or a figure, in front of it cannot be pulled forward on hover.
    for (const [index, group] of byShelf) {
      const inFront = [...group, ...figures.filter((f) => f.shelf === index).map(figureBody)];
      for (const a of group) {
        a.pullable = !inFront.some(
          (b) => b.z > a.z + 0.2 && Math.abs(b.x - a.x) < (a.w + b.w) / 2 && Math.abs(b.y - a.y) < (a.h + b.h) / 2,
        );
      }
    }
  } else if (mode !== 'standard') {
    const queue = [];
    for (const s of list) {
      const look = lookOf(s);
      for (let vol = 1; vol <= s.count; vol++) queue.push({ key: `${s.id}:${vol}`, series: s, vol, look });
    }
    let i = 0;
    let stalled = 0;
    while (i < queue.length) {
      const { look } = queue[i];
      if (look.thickness > SHELF_W || !ROW_CLEAR.some((c) => look.height <= c)) {
        placeOnTop(queue[i++]);
        continue;
      }
      const nextI = packEfficientShelf(queue, i, shelf++, slots, risers, {
        dense: mode === 'dense',
        stacks: mode === 'dense' || efficientStacks,
      });
      if (nextI > i) {
        i = nextI;
        stalled = 0;
      } else {
        stalled++;
        if (stalled >= SHELVES) {
          placeOnTop(queue[i++]);
          shelf -= stalled;
          stalled = 0;
        }
      }
    }
    const interior = slots.filter((s) => s.shelf >= 0);
    shelf = interior.length ? Math.max(...interior.map((s) => s.shelf)) : 0;
  } else {
    let x = 0;
    let spans = figureSpans(0);
    for (const s of list) {
      const look = lookOf(s);
      const oversized = look.thickness > SHELF_W || !ROW_CLEAR.some((c) => look.height <= c);
      for (let vol = 1; vol <= s.count; vol++) {
        if (oversized) {
          placeOnTop({ key: `${s.id}:${vol}`, series: s, vol, look });
          continue;
        }
        let behind = false; // standing behind a figure
        for (;;) {
          if (x + look.thickness > SHELF_W || look.height > clearOf(shelf)) {
            shelf++; // full, or too short for this book
            x = 0;
            spans = figureSpans(shelf);
            continue;
          }
          const figure = inSpan(spans, x, x + look.thickness);
          behind = Boolean(figure) && TWO_DEEP && !figure.deep;
          if (!figure || behind) break;
          x = figure.x1; // no room behind this figure, so carry on past it
        }
        slots.push({
          key: `${s.id}:${vol}`, series: s, vol, look, shelf,
          x: x + look.thickness / 2, y: look.height / 2, z: behind ? BACK_Z : frontZFor(look.depth), q: IDENTITY_Q, pullable: !behind,
        });
        x += look.thickness;
      }
      if (!oversized) x += SERIES_GAP;
    }
  }
  for (const f of figures) {
    const surf = surface(f.shelf);
    if (surf.top) minCases = Math.max(minCases, surf.case + 1);
    else shelf = Math.max(shelf, f.shelf);
  }
  const cases = Math.max(minCases, surface(shelf).case + 1);
  // Where a surface is: its bookcase's centre, the left end of its x range, and the height of its floor.
  const origin = (index) => {
    const surf = surface(index);
    const x = caseX(surf.case, cases);
    return { x, left: x - surf.width / 2, y: surf.floorY };
  };
  for (const slot of slots) {
    const o = origin(slot.shelf);
    slot.position = new THREE.Vector3(o.left + slot.x, o.y + slot.y, slot.z);
  }
  return {
    slots,
    cases,
    figures: figures.map((f) => {
      const o = origin(f.shelf);
      return { fig: f, position: new THREE.Vector3(o.left + f.x, o.y, figureZ(f)) };
    }),
    risers: risers.map((riser) => {
      const o = origin(riser.shelf);
      return { height: riser.height, position: new THREE.Vector3(o.x, o.y + riser.height / 2, BACK_Z) };
    }),
  };
}

// ---------------------------------------------------------------------------
// Scene
// ---------------------------------------------------------------------------

const canvas = document.getElementById('scene');
const panel = document.getElementById('panel');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: 'high-performance' });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
styleRenderer(renderer);

const scene = new THREE.Scene();
const ROOM_COLOR = 0xd9d3c9;
scene.background = new THREE.Color(ROOM_COLOR);
scene.fog = new THREE.Fog(ROOM_COLOR, 60, 140);
addStudioEnvironment(renderer, scene);

const camera = new THREE.PerspectiveCamera(40, 1, 0.1, 300);
const controls = new OrbitControls(camera, canvas);
controls.enableDamping = true;
controls.maxPolarAngle = Math.PI / 2 - 0.02;
controls.minDistance = 2;
controls.maxDistance = 90;

scene.add(new THREE.HemisphereLight(0xfff7ea, 0xbba98f, 0.46));
const sun = new THREE.DirectionalLight(0xfff1dc, 1.82);
sun.position.set(10, 24, 18);
sun.castShadow = true;
sun.shadow.mapSize.set(4096, 4096);
sun.shadow.bias = -0.00035;
sun.shadow.normalBias = 0.018;
sun.shadow.radius = 2.5;
scene.add(sun, sun.target);
const fill = new THREE.DirectionalLight(0xd9e6ff, 0.26);
fill.position.set(-18, 12, 24);
scene.add(fill);

const unitBox = new THREE.BoxGeometry(1, 1, 1);
const floor = new THREE.Mesh(new THREE.PlaneGeometry(400, 400), createFloorMaterial(renderer));
floor.rotation.x = -Math.PI / 2;
floor.receiveShadow = true;
const wall = new THREE.Mesh(new THREE.PlaneGeometry(400, 80), createWallMaterial(renderer));
wall.position.set(0, 40, -CASE_D / 2 - 0.05);
wall.receiveShadow = true;
const baseboard = new THREE.Mesh(
  unitBox,
  new THREE.MeshStandardMaterial({ color: 0xe9e3d9, roughness: 0.58, envMapIntensity: 0.4 }),
);
baseboard.receiveShadow = true;
baseboard.castShadow = true;
const contactShadow = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), createContactShadowMaterial());
contactShadow.rotation.x = -Math.PI / 2;
contactShadow.renderOrder = 1;
scene.add(floor, wall, baseboard, contactShadow);

const woodMaterial = createCaseWoodMaterial(renderer);
const pagesMaterial = createPagesMaterial(renderer, anime);

const caseGroup = new THREE.Group();
const bookGroup = new THREE.Group();
scene.add(caseGroup, bookGroup);

let boardGeometries = [];
function addBoard(width, height, depth, x, y, z) {
  const radius = Math.min(0.032, width / 2, height / 2, depth / 2);
  const geometry = new RoundedBoxGeometry(width, height, depth, 2, radius);
  boardGeometries.push(geometry);
  const board = new THREE.Mesh(geometry, woodMaterial);
  board.position.set(x, y, z);
  board.castShadow = true;
  board.receiveShadow = true;
  caseGroup.add(board);
  return board;
}

let caseStamp = '';
let movableBoards = []; // the boards between the top and bottom ones, tagged with userData.board
function buildCases(cases) {
  const stamp = JSON.stringify([cases, dims]);
  if (stamp === caseStamp) return;
  caseStamp = stamp;
  caseGroup.clear();
  for (const geometry of boardGeometries) geometry.dispose();
  boardGeometries = [];
  movableBoards = [];
  const wallZ = -CASE_D / 2 - 0.05;
  wall.position.z = wallZ;
  baseboard.scale.set(400, 0.58, 0.14);
  baseboard.position.set(0, 0.29, wallZ + 0.07);
  for (let i = 0; i < cases; i++) {
    const x = caseX(i, cases);
    addBoard(CASE_W, CASE_H, 0.04, x, CASE_H / 2, -CASE_D / 2 + 0.02); // thin back panel
    addBoard(SIDE, CASE_H, CASE_D, x - CASE_W / 2 + SIDE / 2, CASE_H / 2, 0);
    addBoard(SIDE, CASE_H, CASE_D, x + CASE_W / 2 - SIDE / 2, CASE_H / 2, 0);
    addBoard(SHELF_W, BASE, 0.16, x, BASE / 2, CASE_D / 2 - 0.2); // kick plate
    for (let k = 0; k <= SHELVES; k++) {
      const board = addBoard(SHELF_W, BOARD, CASE_D, x, BOARD_Y[k] + BOARD / 2, 0);
      if (k > 0 && k < SHELVES) {
        board.userData.board = k;
        movableBoards.push(board);
      }
    }
  }
  const rowWidth = cases * CASE_W;
  contactShadow.scale.set(rowWidth + 3.2, 3.2, 1);
  contactShadow.position.set(0, 0.015, CASE_D / 2 + 1.42);
  // Keep the whole row of bookcases inside the shadow map.
  const half = rowWidth / 2 + 2;
  sun.position.set(half * 0.3, CASE_H + 14, 16);
  sun.target.position.set(0, CASE_H / 2, 0);
  const reach = CASE_H / 2 + 7;
  Object.assign(sun.shadow.camera, { left: -half, right: half, top: reach, bottom: -reach, near: 1, far: CASE_H + 72 });
  sun.shadow.camera.updateProjectionMatrix();
}

// Cover art. src/covers.json is generated by scripts/fetch-covers.mjs; series added in the app
// are looked up on AniList once and remembered in localStorage.
const COVER_CACHE_KEY = shelfKey('covers-v1');
const titleKey = (title) => title.trim().toLowerCase().replace(/\s+/g, ' ');
let lookedUp = {};
try {
  lookedUp = JSON.parse(localStorage.getItem(COVER_CACHE_KEY)) || {};
} catch {
  lookedUp = {};
}

function coverOf(s) {
  if (anime) return s.seasons[0];
  const k = titleKey(s.title);
  return seedCovers[k] || lookedUp[k] || null;
}

const ORDER_KEY = shelfKey('order-v1');
const MAL_CACHE_KEY = shelfKey('mal-v1');
let orderBy = normalizeOrderMode(localStorage.getItem(ORDER_KEY));
let malCache = {};
try {
  malCache = JSON.parse(localStorage.getItem(MAL_CACHE_KEY)) || {};
} catch {
  malCache = {};
}
const malQueued = new Set();
const malQueue = [];
let malPending = 0;
let malQueueRunning = false;

function malScoreOf(s) {
  const k = titleKey(s.title);
  const entry = seedMalRatings[k] ?? malCache[k];
  return entry && Number.isFinite(entry.score) ? entry.score : null;
}

function orderedSeries(list = series, mode = layoutMode) {
  return anime || isOrderableLayout(mode) ? sortSeries(list, orderBy, malScoreOf) : list;
}

async function drainMalQueue() {
  malQueueRunning = true;
  renderLayoutNote();
  try {
    while (malQueue.length) {
      const item = malQueue.shift();
      try {
        const result = await fetchMalRating({ title: item.title, malId: item.malId });
        malCache[item.key] = result ? { malId: result.malId, score: result.score } : false;
        try {
          localStorage.setItem(MAL_CACHE_KEY, JSON.stringify(malCache));
        } catch {}
        if (orderBy === 'mal' && result && Number.isFinite(result.score)) {
          renderList();
          if (layoutMode === 'standard') syncScene();
        }
      } finally {
        malQueued.delete(item.key);
        malPending = Math.max(0, malPending - 1);
        renderLayoutNote();
      }
      if (malQueue.length) await new Promise((resolve) => setTimeout(resolve, 350));
    }
  } finally {
    malQueueRunning = false;
    renderLayoutNote();
  }
}

function ensureMalRatings() {
  let added = false;
  for (const s of series) {
    const k = titleKey(s.title);
    if (k in seedMalRatings || k in malCache || malQueued.has(k)) continue;
    malQueued.add(k);
    malQueue.push({ key: k, title: s.title, malId: coverOf(s)?.idMal ?? null });
    malPending++;
    added = true;
  }
  if (added && !malQueueRunning) drainMalQueue();
  else if (added) renderLayoutNote();
}

async function lookupCover(title) {
  const k = titleKey(title);
  if (seedCovers[k] || k in lookedUp) return;
  try {
    const res = await fetch('https://graphql.anilist.co', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        query:
          'query($s:String){Page(perPage:1){media(search:$s,type:MANGA,format_in:[MANGA,ONE_SHOT],sort:SEARCH_MATCH){id title{romaji english} coverImage{extraLarge large color}}}}',
        variables: { s: title },
      }),
    });
    if (!res.ok) return;
    const media = (await res.json()).data?.Page?.media?.[0];
    lookedUp[k] = media
      ? {
          id: media.id,
          match: media.title.english || media.title.romaji,
          cover: media.coverImage.large,
          coverLarge: media.coverImage.extraLarge,
          color: media.coverImage.color,
        }
      : false;
    localStorage.setItem(COVER_CACHE_KEY, JSON.stringify(lookedUp));
    if (media) {
      renderList();
      syncScene();
    }
  } catch (err) {
    console.warn(`No cover found for ${title}`, err);
  }
}

const images = new Map(); // url -> Promise<HTMLImageElement>
function loadImage(url) {
  let promise = images.get(url);
  if (!promise) {
    promise = new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Could not load ${url}`));
      img.src = url;
    });
    images.set(url, promise);
  }
  return promise;
}

function imageTexture(img) {
  if (anime) {
    const sleeve = document.createElement('canvas');
    sleeve.width = img.width;
    sleeve.height = img.height;
    const ctx = sleeve.getContext('2d');
    ctx.fillStyle = '#15161a';
    ctx.fillRect(0, 0, img.width, img.height);
    ctx.scale(img.width, img.height);
    ctx.drawImage(img, 0.018, 0.019, 0.964, 0.962);
    ctx.fillStyle = '#ffffff33';
    ctx.fillRect(0.025, 0.019, 0.009, 0.962);
    ctx.fillStyle = '#0004';
    ctx.fillRect(0.034, 0.019, 0.01, 0.962);
    img = sleeve;
  }
  const texture = new THREE.Texture(img);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
  texture.needsUpdate = true;
  return texture;
}

// Spines are drawn, not scanned: nobody publishes spine images. Each one uses the cover's main
// colour, a crop of the cover art at the top, and the title.
function drawSpine(canvas, s, color, img) {
  const ctx = canvas.getContext('2d');
  const scale = canvas.width / 64;
  const H = canvas.height / scale;
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, 64, H);
  const { r, g, b } = new THREE.Color(color);
  const bright = 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.25;
  const ink = bright ? 'rgba(22,17,13,0.94)' : 'rgba(255,250,242,0.96)';

  const roundness = ctx.createLinearGradient(0, 0, 64, 0);
  roundness.addColorStop(0, 'rgba(0,0,0,0.32)');
  roundness.addColorStop(0.13, 'rgba(255,255,255,0.2)');
  roundness.addColorStop(0.32, 'rgba(255,255,255,0.05)');
  roundness.addColorStop(0.72, 'rgba(0,0,0,0.03)');
  roundness.addColorStop(1, 'rgba(0,0,0,0.3)');
  ctx.fillStyle = roundness;
  ctx.fillRect(0, 0, 64, H);

  let textTop = 42;
  if (img) {
    const art = 108;
    const sh = img.height * 0.5;
    const sw = Math.min(img.width, sh * (64 / art) * 0.76); // spine pixels are not square
    ctx.drawImage(img, (img.width - sw) / 2, img.height * 0.1, sw, sh, 0, 0, 64, art);
    const shade = ctx.createLinearGradient(0, 0, 0, art);
    shade.addColorStop(0, 'rgba(255,255,255,0.08)');
    shade.addColorStop(0.7, 'rgba(0,0,0,0)');
    shade.addColorStop(1, 'rgba(0,0,0,0.22)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, 64, art);
    textTop = art + 14;
  }
  ctx.fillStyle = ink;
  if (!img) {
    ctx.fillRect(0, 22, 64, 5);
    ctx.fillRect(0, 32, 40, 2);
  }
  ctx.fillRect(0, H - 25, 64, 4);
  if (anime) {
    ctx.fillStyle = '#121318';
    ctx.fillRect(0, 0, 64, 7);
    ctx.fillRect(0, H - 36, 64, 36);
    ctx.fillStyle = '#fff';
    ctx.font = 'italic 900 22px Arial';
    ctx.fillText('DVD', 8, H - 10);
    ctx.fillStyle = ink;
  }
  ctx.translate(32, textTop);
  ctx.rotate(Math.PI / 2);
  ctx.textBaseline = 'middle';
  const room = H - textTop - 98; // leave the foot of the spine for the volume badge
  let size = 32;
  do {
    ctx.font = `700 ${size}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
    size -= 2;
  } while (ctx.measureText(s.title).width > room && size > 12);
  ctx.fillText(s.title, 0, 2, room);
}

const seriesMaterials = new Map();

const materialKey = slot => anime ? slot.key : slot.series.id;

function drawRatings(entry) {
  const back = entry.materials[1];
  if (back.map) return;
  const season = entry.cover;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 720;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#141519';
  ctx.fillRect(0, 0, 512, 720);
  ctx.fillStyle = '#26262c';
  ctx.fillRect(16, 16, 480, 688);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffbb74';
  ctx.font = 'bold 28px Arial';
  ctx.fillText('SEASON ' + season.number, 256, 82);
  ctx.fillStyle = '#fffaf0';
  ctx.font = 'bold 38px Arial';
  ctx.fillText(season.match, 256, 144, 436);
  function rating(label, score, y) {
    ctx.fillStyle = '#49494f';
    ctx.fillRect(54, y, 404, 2);
    ctx.fillStyle = '#ffbb74';
    ctx.font = 'bold 34px Arial';
    ctx.fillText(label, 256, y + 72);
    ctx.fillStyle = '#fffaf0';
    ctx.font = 'bold 64px Arial';
    ctx.fillText(Number.isFinite(score) ? score + ' / 10' : 'Unrated', 256, y + 164);
  }
  rating('Your rating', season.userRating, 196);
  rating('Community rating', season.communityRating, 432);
  back.map = new THREE.CanvasTexture(canvas);
  back.map.colorSpace = THREE.SRGBColorSpace;
  back.color.set(0xffffff);
  back.needsUpdate = true;
  entry.textures.push(back.map);
}

function materialsFor(slot) {
  const { series: s, look, vol } = slot;
  const id = materialKey(slot);
  const cover = anime ? s.seasons[vol - 1] : coverOf(s);
  const coverUrl = cover ? cover.cover : null;
  const cached = seriesMaterials.get(id);
  if (cached && cached.title === s.title && cached.coverUrl === coverUrl &&
      (!anime || cached.cover === cover)) return cached.materials;
  if (cached) disposeMaterials(id);

  const color = (cover && cover.color) || cssColor(look);
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 1024;
  drawSpine(canvas, s, color, null);
  const spineTexture = new THREE.CanvasTexture(canvas);
  spineTexture.colorSpace = THREE.SRGBColorSpace;
  spineTexture.anisotropy = renderer.capabilities.getMaxAnisotropy();

  const front = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color), roughness: 0.4, metalness: 0, envMapIntensity: 0.72,
  });
  const back = new THREE.MeshStandardMaterial({
    color: new THREE.Color(color), roughness: 0.44, metalness: 0, envMapIntensity: 0.65,
  });
  const spine = new THREE.MeshStandardMaterial({
    map: spineTexture, roughness: 0.42, metalness: 0, envMapIntensity: 0.7,
  });
  // BoxGeometry face order: +x (front cover), -x (back cover), +y, -y, +z (spine, faces the room), -z
  const materials = [front, back, pagesMaterial, pagesMaterial, spine, pagesMaterial];
  const entry = { title: s.title, coverUrl, cover, materials, textures: [spineTexture], large: false };
  seriesMaterials.set(id, entry);

  if (coverUrl) {
    loadImage(coverUrl)
      .then((img) => {
        if (seriesMaterials.get(id) !== entry) return; // replaced or removed while loading
        if (!front.map) {
          front.map = imageTexture(img);
          front.color.set(0xffffff);
          front.needsUpdate = true;
          entry.textures.push(front.map);
        }
        drawSpine(canvas, s, color, img);
        spineTexture.needsUpdate = true;
      })
      .catch((err) => console.warn(err.message));
  }
  return materials;
}

// The shelf uses small covers; a book you pull out gets the full-size one.
function useLargeCover(id) {
  const entry = seriesMaterials.get(id);
  if (!entry || entry.large || !entry.cover || !entry.cover.coverLarge) return;
  entry.large = true;
  loadImage(entry.cover.coverLarge)
    .then((img) => {
      if (seriesMaterials.get(id) !== entry) return;
      const front = entry.materials[0];
      const old = front.map;
      front.map = imageTexture(img);
      front.color.set(0xffffff);
      front.needsUpdate = true;
      entry.textures.push(front.map);
      if (old) {
        entry.textures.splice(entry.textures.indexOf(old), 1);
        old.dispose();
      }
    })
    .catch((err) => console.warn(err.message));
}

function disposeMaterials(id) {
  const cached = seriesMaterials.get(id);
  if (!cached) return;
  cached.textures.forEach((texture) => texture.dispose());
  for (const index of [0, 1, 4]) cached.materials[index].dispose();
  seriesMaterials.delete(id);
}

// Volume numbers. Cover art is one image per series, so each spine carries a small numbered badge
// to tell the volumes apart. One texture per number, shared by every series.
const badgeGeometry = new THREE.PlaneGeometry(1, 1);
const badgeMaterials = new Map(); // volume number -> material
function badgeMaterial(vol) {
  let material = badgeMaterials.get(vol);
  if (!material) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 256;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = 'rgba(15,17,22,0.84)';
    ctx.beginPath();
    ctx.roundRect(18, 18, 220, 220, 64);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255,255,255,0.22)';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(18, 18, 220, 220, 64);
    ctx.stroke();
    ctx.fillStyle = '#fffaf0';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const text = anime ? `S${vol}` : String(vol);
    ctx.font = `700 ${text.length > 2 ? 108 : text.length > 1 ? 140 : 166}px -apple-system, "Helvetica Neue", Arial, sans-serif`;
    ctx.fillText(text, 128, 136);
    const texture = new THREE.CanvasTexture(canvas);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = renderer.capabilities.getMaxAnisotropy();
    material = new THREE.MeshBasicMaterial({ map: texture, transparent: true });
    badgeMaterials.set(vol, material);
  }
  return material;
}

// Figures are drawn as simple stand-ins: a round base, a body in the figure's colours and a head.
const figureGroup = new THREE.Group();
scene.add(figureGroup);
const figureMeshes = new Map(); // figure id -> group, with its origin at the foot of the base
const skinMaterial = new THREE.MeshStandardMaterial({ color: 0xf3d2b8, roughness: 0.7 });
const baseMaterial = new THREE.MeshStandardMaterial({ color: 0x141416, roughness: 0.4 });
const figureColors = (f) => {
  const h = hash(`${f.name}|${f.id}`);
  return { hair: `hsl(${h % 360}, 60%, 52%)`, outfit: `hsl(${(h >>> 9) % 360}, 50%, 42%)` };
};

function buildFigure(f) {
  const { w, h, chibi } = FIGURE_SIZES[f.size];
  const group = new THREE.Group();
  const colors = figureColors(f);
  const hair = new THREE.MeshStandardMaterial({ color: new THREE.Color(colors.hair), roughness: 0.6 });
  const outfit = new THREE.MeshStandardMaterial({ color: new THREE.Color(colors.outfit), roughness: 0.7 });
  const part = (geometry, material, y, x = 0) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, 0);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  const stand = 0.06;
  part(new THREE.CylinderGeometry(w / 2, w / 2, stand, 40), baseMaterial, stand / 2);
  const tall = h - stand;
  // A chibi is nearly half head; a scale figure is about seven heads tall.
  const head = chibi ? tall * 0.26 : tall * 0.075;
  const legs = chibi ? tall * 0.18 : tall * 0.44;
  const body = tall - 2 * head - legs;
  const hip = chibi ? head * 0.55 : tall * 0.085;
  for (const side of [-1, 1]) {
    part(new THREE.CylinderGeometry(hip * 0.4, hip * 0.3, legs, 12), skinMaterial, stand + legs / 2, side * hip * 0.45);
  }
  part(new THREE.CylinderGeometry(hip * 0.55, hip * 1.25, body, 20), outfit, stand + legs + body / 2);
  part(new THREE.SphereGeometry(head, 24, 16), skinMaterial, h - head);
  // Hair: a cap over the top and back of the head.
  const cap = new THREE.SphereGeometry(head * 1.08, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.55);
  part(cap, hair, h - head);
  const back = new THREE.Mesh(new THREE.SphereGeometry(head * 1.06, 24, 16, Math.PI, Math.PI), hair);
  back.position.set(0, h - head, 0);
  back.castShadow = true;
  group.add(back);
  group.userData.figure = f;
  group.userData.look = `${f.size}|${f.name}`;
  return group;
}

function syncFigures() {
  const live = new Set();
  for (const { fig, position } of layout.figures) {
    live.add(fig.id);
    let group = figureMeshes.get(fig.id);
    if (group && group.userData.look !== `${fig.size}|${fig.name}`) {
      figureGroup.remove(group);
      group = null;
    }
    if (!group) {
      group = buildFigure(fig);
      group.position.copy(position);
      if (!firstSync) group.position.z += 2.5; // new figures slide in from the front
      figureMeshes.set(fig.id, group);
      figureGroup.add(group);
    }
    group.userData.figure = fig;
    group.userData.position = position;
  }
  for (const [id, group] of figureMeshes) {
    if (live.has(id)) continue;
    figureGroup.remove(group);
    figureMeshes.delete(id);
  }
}

const books = new Map(); // "seriesId:volume" -> mesh
let layout = { slots: [], cases: 1, risers: [] };
const LAYOUT_MODES = ['standard', 'efficient', 'dense', 'free'];
const STACKS_KEY = shelfKey('stacks-v1');
let efficientStacks = localStorage.getItem(STACKS_KEY) !== 'off'; // only the Efficient layout reads it
let seedFrom = 'standard'; // the packed layout free float starts from
let layoutMode = LAYOUT_MODES.includes(localStorage.getItem(LAYOUT_KEY)) ? localStorage.getItem(LAYOUT_KEY) : 'standard';
const riserGroup = new THREE.Group();
scene.add(riserGroup);
const riserMaterial = new THREE.MeshStandardMaterial({
  color: 0xdcecff, roughness: 0.15, transparent: true, opacity: 0.55, // clear acrylic
});
let firstSync = true;
const gizmo = createRotateGizmo(scene);
let inspectedKey = null;
const inspectQuat = new THREE.Quaternion();
let inspectTargetQuat = null;
const inspectSpin = { axis: new THREE.Vector3(0, 1, 0), omega: 0 };
let poseSession = null;
let heldSpin = null;

// The badge is a child of the scaled book, so undo that scale to keep it square, as wide as the
// spine, sitting just above the foot of the spine.
function layBadge(mesh, look, q) {
  const { thickness, height } = look;
  const badge = mesh.children[0];
  const across = 0.92;
  const along = (thickness * 0.92) / height;
  const roll = spineBadgeRoll(q);
  const sideways = Math.abs(Math.sin(roll)) > 0.5;
  badge.rotation.z = -roll;
  badge.scale.set(sideways ? along : across, sideways ? across : along, 1);
  badge.position.set(0, -0.5 + (0.13 + thickness / 2) / height, 0.5 + 0.004 / look.depth);
}

function syncScene() {
  lookById = new Map(series.map((s) => [s.id, lookOf(s)]));
  figuresAtFront = layoutMode !== 'free';
  if (layoutMode === 'free') {
    const next = reconcileFree(seedFrom);
    if (next !== free) {
      free = next;
      save();
    }
  }
  figuresAtFront = layoutMode !== 'free';
  layout = computeLayout(series, layoutMode);
  buildCases(layout.cases);
  riserGroup.clear();
  for (const { position, height } of layout.risers) {
    const riser = new THREE.Mesh(unitBox, riserMaterial);
    riser.scale.set(SHELF_W, height, BOOK_D + 0.06);
    riser.position.copy(position);
    riserGroup.add(riser);
  }
  syncFigures();

  const live = new Set();
  for (const slot of layout.slots) {
    live.add(slot.key);
    let mesh = books.get(slot.key);
    if (!mesh) {
      mesh = new THREE.Mesh(unitBox, materialsFor(slot));
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      mesh.position.copy(slot.position);
      quatFromTuple(slot.q, mesh.quaternion);
      if (!firstSync) mesh.position.add(new THREE.Vector3(0, 0.3, 2.5));
      mesh.add(new THREE.Mesh(badgeGeometry, badgeMaterial(slot.vol)));
      books.set(slot.key, mesh);
      bookGroup.add(mesh);
    }
    if (anime) mesh.children[0].material = badgeMaterial(slot.series.seasons[slot.vol - 1].number);
    layBadge(mesh, slot.look, slot.q);
    mesh.material = materialsFor(slot);
    mesh.scale.set(slot.look.thickness, slot.look.height, slot.look.depth);
    mesh.userData.slot = slot; // keep the rest of userData: the fall and turn state live there
  }
  for (const [key, mesh] of books) {
    if (live.has(key)) continue;
    if (hovered === mesh) {
      hovered = null;
      tooltip.hidden = true;
    }
    bookGroup.remove(mesh);
    books.delete(key);
  }
  if (inspectedKey && !live.has(inspectedKey)) {
    inspectedKey = null;
    inspectTargetQuat = null;
    inspectSpin.omega = 0;
  }
  if (poseSession) {
    if (layoutMode !== 'free' || !live.has(poseSession.key)) {
      closePoseSession(false);
    } else {
      poseSession.mesh = books.get(poseSession.key);
      if (!poseSession.preview) {
        const slot = poseSession.mesh.userData.slot;
        gizmo.sync(slot.position, gizmoRadiusFor(slot), { activeAxis: null, blocked: false });
      }
    }
  }
  const ids = new Set(layout.slots.map(materialKey));
  for (const id of [...seriesMaterials.keys()]) if (!ids.has(id)) disposeMaterials(id);
  firstSync = false;
  renderLayoutNote();
}

// ---------------------------------------------------------------------------
// Camera
// ---------------------------------------------------------------------------

let cameraGoal = null; // { position, target } while flying somewhere
let overviewShown = false; // the last camera move framed every bookcase
controls.addEventListener('start', () => {
  cameraGoal = null;
  overviewShown = false;
});

// The part of the window the panel leaves uncovered: the right of it when it is a side panel, the
// top when it is a bottom sheet. Whichever leaves more room is the one the panel is not covering.
function freeRect() {
  const W = window.innerWidth;
  const H = window.innerHeight;
  const { right, top } = panel.getBoundingClientRect();
  const beside = { x: right, y: 0, w: W - right, h: H };
  const above = { x: 0, y: 0, w: W, h: top };
  const rect = beside.w * beside.h >= above.w * above.h ? beside : above;
  return { ...rect, w: Math.max(1, rect.w), h: Math.max(1, rect.h) };
}

// The field of view spans the whole window, so fitting into a smaller rect needs more distance.
function distanceToFit(width, height) {
  const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
  const { w, h } = freeRect();
  const H = window.innerHeight;
  return (Math.max((height * H) / h, (width * H) / w) / 2 / tan) * 1.12;
}

function flyTo(center, width, height, minDistance = 10) {
  const distance = Math.max(minDistance, distanceToFit(width, height));
  overviewShown = false;
  cameraGoal = {
    target: center.clone(),
    position: center.clone().add(new THREE.Vector3(0, distance * 0.06, distance)),
  };
}

function overviewHeight() {
  const tall = [
    ...layout.slots.filter((slot) => slot.shelf < 0).map((slot) => slot.y + slot.h / 2),
    ...figures.filter((f) => f.shelf < 0).map((f) => FIGURE_SIZES[f.size].h),
  ];
  return CASE_H + (tall.length ? Math.max(...tall) + 0.4 : 0); // keep what stands on top in view
}

// A tall phone screen needs to stand further back to fit every bookcase, so the zoom limit and
// the fog move back with it.
function updateReach(height) {
  const reach = distanceToFit(layout.cases * CASE_W, height);
  controls.maxDistance = Math.max(90, reach * 1.05);
  scene.fog.near = Math.max(60, reach + 12);
  scene.fog.far = Math.max(140, reach + 92);
}

function overview(instant) {
  const height = overviewHeight();
  updateReach(height);
  flyTo(new THREE.Vector3(0, height / 2, 0), layout.cases * CASE_W, height);
  overviewShown = true;
  if (instant) {
    camera.position.copy(cameraGoal.position);
    controls.target.copy(cameraGoal.target);
    cameraGoal = null;
  }
}

function focusSeries(id) {
  const box = new THREE.Box3();
  for (const slot of layout.slots) if (slot.series.id === id) box.expandByPoint(slot.position);
  if (box.isEmpty()) return;
  const size = box.getSize(new THREE.Vector3());
  flyTo(box.getCenter(new THREE.Vector3()), size.x + 3, size.y + CASE_H / SHELVES);
}

function focusFigure(id) {
  const placed = layout.figures.find((item) => item.fig.id === id);
  if (!placed) return;
  const { h } = FIGURE_SIZES[placed.fig.size];
  flyTo(placed.position.clone().add(new THREE.Vector3(0, h / 2, 0)), 4, h + CASE_H / SHELVES);
}

function positionAngleHud() {
  const h = window.innerHeight;
  const rect = freeRect();
  const baseBottom = h - (rect.y + rect.h) + 12;
  const extra = actionsEl.hidden ? 0 : actionsEl.offsetHeight + 8;
  angleHudEl.style.left = `${rect.x + rect.w / 2}px`;
  angleHudEl.style.bottom = `max(${baseBottom + extra}px, calc(${12 + extra}px + env(safe-area-inset-bottom)))`;
}

function resize() {
  const w = window.innerWidth;
  const h = window.innerHeight;
  renderer.setSize(w, h, false);
  camera.aspect = w / h;
  // Shift the view so the scene is centred in the area the panel leaves uncovered.
  const rect = freeRect();
  camera.setViewOffset(w, h, w / 2 - (rect.x + rect.w / 2), h / 2 - (rect.y + rect.h / 2), w, h);
  camera.updateProjectionMatrix();
  updateReach(overviewHeight());
  actionsEl.style.left = `${rect.x + rect.w / 2}px`;
  actionsEl.style.bottom = `max(${h - (rect.y + rect.h) + 12}px, calc(12px + env(safe-area-inset-bottom)))`;
  actionsEl.style.maxWidth = `${rect.w - 24}px`;
  positionAngleHud();
}
window.addEventListener('resize', resize);
new ResizeObserver(resize).observe(panel);

// ---------------------------------------------------------------------------
// Picking: hover pulls a book out, click selects its series
// ---------------------------------------------------------------------------

// Fingers and pens get the touch controls, only a mouse gets hover and the keyboard hints.
const isTouchLike = (event) => event.pointerType !== 'mouse';

// The kind of pointer used last, so help text and controls match the hand on the device.
let lastPointer = matchMedia('(pointer: coarse)').matches ? 'touch' : 'mouse';
document.documentElement.dataset.input = lastPointer;
window.addEventListener(
  'pointerdown',
  (event) => {
    const kind = isTouchLike(event) ? 'touch' : 'mouse';
    if (kind === lastPointer) return;
    lastPointer = kind;
    document.documentElement.dataset.input = kind;
    if (poseSession) {
      const slot = poseSession.mesh.userData.slot;
      gizmo.show(slot.position, gizmoRadiusFor(slot), { touch: kind === 'touch' });
    }
    renderLayoutNote();
  },
  true,
);

const raycaster = new THREE.Raycaster();
const pointer = new THREE.Vector2();
const tooltip = document.getElementById('tooltip');
let hovered = null;
let downAt = null;

// The book under the pointer, unless a figure or a shelf board is in front of it.
function pick(event) {
  const object = pickAny(event);
  return object && object.userData.slot ? object : null;
}

function showTooltip(event) {
  if (!hovered || poseSession || inspectedKey) {
    tooltip.hidden = true;
    canvas.style.cursor = hovered ? 'pointer' : '';
    return;
  }
  const { series: s, vol } = hovered.userData.slot;
  tooltip.replaceChildren(anime ? s.seasons[vol - 1].match : `${s.title} · vol. ${vol} of ${s.count}`);
  if (s.author) {
    const small = document.createElement('small');
    small.textContent = s.author;
    tooltip.append(small);
  }
  tooltip.hidden = false;
  tooltip.style.left = `${Math.min(event.clientX + 14, window.innerWidth - 330)}px`;
  tooltip.style.top = `${event.clientY + 14}px`;
  canvas.style.cursor = 'pointer';
}

let drag = null;
let inspectDrag = null;
let gizmoDrag = null;
let scrubDrag = null;
let shiftHeld = false;
const dragPlane = new THREE.Plane(new THREE.Vector3(0, 0, 1), 0);

function planeHit(event, z) {
  pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  dragPlane.constant = -z;
  return raycaster.ray.intersectPlane(dragPlane, new THREE.Vector3());
}

// Shelf boards: drag one up or down, in any layout. Every bookcase shares the same spacing.
let shelfDrag = null; // { k, grabY, base, y, moved, far, pointerId, event }; far is a screen distance, moved a height change

// The book, figure or movable board under the pointer, whichever is in front.
function pickAny(event) {
  pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
  raycaster.setFromCamera(pointer, camera);
  const first = raycaster.intersectObjects([...bookGroup.children, ...movableBoards], false)[0];
  const part = raycaster.intersectObjects(figureGroup.children, true)[0];
  if (part && (!first || part.distance < first.distance)) {
    let group = part.object;
    while (group.parent !== figureGroup) group = group.parent;
    return group;
  }
  return first?.object ?? null;
}

// Which shelf a point on the drag plane is over, and where that shelf's board starts. A `fixed`
// shelf is used as given, whatever the point is over.
function shelfAt(hit, fixed) {
  const { cases } = layout;
  let shelf = fixed;
  if (shelf === undefined) {
    const column = clamp(Math.round((hit.x - caseX(0, cases)) / CASE_W), 0, cases - 1);
    let level = 0; // the highest board the pointer is above
    for (let k = 1; k < SHELVES; k++) if (hit.y >= BOARD_Y[k]) level = k;
    shelf = shelfOf(column, hit.y >= CASE_H ? -1 : SHELVES - 1 - level); // above the case is its top
  }
  const column = shelf < 0 ? -shelf - 1 : Math.floor(shelf / SHELVES);
  const surf = surface(shelf);
  return { shelf, floorY: surf.floorY, left: caseX(column, cases) - surf.width / 2 };
}

function surfaceOrigin(shelf) {
  const surf = surface(shelf);
  const x = caseX(surf.case, layout.cases);
  return { x, left: x - surf.width / 2, y: surf.floorY };
}

function worldPosForSpot(shelf, x, y, z) {
  const o = surfaceOrigin(shelf);
  return new THREE.Vector3(o.left + x, o.y + y, z);
}

const gizmoRadiusFor = (slot) => Math.max(slot.look.height, slot.look.depth) * 0.72;

// Move what is being dragged (a record with wantZ and anchor) front to back.
function nudgeDepth(d, dz) {
  d.wantZ += dz;
  if (d.anchor) d.anchor.z += dz;
}

// Holding Shift turns vertical pointer motion into depth: moving up by about one shelf row of
// screen height covers the whole depth. Returns the shelf the drag is pinned to meanwhile.
function shiftDepth(d, hit, range) {
  if (!shiftHeld) {
    d.anchor = null;
    return undefined;
  }
  const { clientX, clientY } = d.event;
  if (!d.anchor) {
    const below = planeHit({ clientX, clientY: clientY + 100 }, d.planeZ);
    const perPixel = below ? Math.abs(below.y - hit.y) / 100 : 0;
    const k = (perPixel * (range[1] - range[0])) / (CASE_H / SHELVES);
    d.anchor = { y: clientY, z: d.wantZ, shelf: shelfAt(hit).shelf, k };
  }
  d.wantZ = d.anchor.z + (clientY - d.anchor.y) * d.anchor.k; // back is lower z
  return d.anchor.shelf;
}

// Figures: drag one to another spot or shelf, in any layout. In free float it moves front to back
// like a book; in the packed layouts it stands at the front edge.
let figDrag = null; // { group, fig, event, offsetX, wantZ, planeZ, anchor, moved, spot, pointerId }

function updateFigDrag() {
  const { fig } = figDrag;
  const hit = planeHit(figDrag.event, figDrag.planeZ);
  if (!hit) return false;
  const isFree = layoutMode === 'free';
  const range = zRange(FIGURE_SIZES[fig.size].w);
  const fixed = isFree ? shiftDepth(figDrag, hit, range) : undefined;
  const { shelf, floorY, left } = shelfAt(hit, fixed);
  const x = hit.x - figDrag.offsetX - left;
  const fits = (z) => figureFits(figures, fig.id, fig.size, shelf, x, z);
  const fit = isFree
    ? physics.nearestDepth(clamp(figDrag.wantZ, range[0], Math.max(...range)), range, fits)
    : fits(Infinity);
  if (!fit) return false;
  if (isFree) figDrag.wantZ = clamp(figDrag.wantZ, range[0], Math.max(...range));
  figDrag.spot = { shelf, x: fit.x, z: fit.z, position: new THREE.Vector3(left + fit.x, floorY, fit.z) };
  return true;
}

function endFigDrag() {
  figDrag = null;
  controls.enabled = true;
  canvas.style.cursor = '';
}

function setFigures(next) {
  snapshot();
  apply(series, free, dims, next);
}

function setBoardHeight(k, y) {
  for (const board of movableBoards) if (board.userData.board === k) board.position.y = y + BOARD / 2;
}

function updateShelfDrag(event) {
  const hit = planeHit(event, CASE_D / 2);
  if (!hit) return;
  const { k, base, grabY } = shelfDrag;
  const room = BOARD + LIP + MIN_ROW + 0.02;
  const y = clamp(base + hit.y - grabY, BOARD_Y[k - 1] + room, BOARD_Y[k + 1] - room);
  const ys = BOARD_Y.map((value, index) => (index === k ? y : value));
  const clears = rowClears(ys);
  // Stop where the last shelf able to take any book would become too short.
  if (clears.some((clear) => clear >= MAX_BOOK_H + 0.01)) shelfDrag.y = y;
  if (Math.abs(shelfDrag.y - base) > 0.005) shelfDrag.moved = true;
  setBoardHeight(k, shelfDrag.y);
  const shown = BOARD_Y.map((value, index) => (index === k ? shelfDrag.y : value));
  const [below, above] = [rowClears(shown)[k - 1], rowClears(shown)[k]].map((clear) => (clear / INCH).toFixed(1));
  tooltip.replaceChildren(`${above} in clear above · ${below} in below`);
  tooltip.hidden = false;
  tooltip.style.left = `${Math.min(event.clientX + 14, window.innerWidth - 330)}px`;
  tooltip.style.top = `${event.clientY + 14}px`;
  canvas.style.cursor = 'ns-resize';
}

function endShelfDrag(keep) {
  const { k, y, base, moved } = shelfDrag;
  shelfDrag = null;
  controls.enabled = true;
  tooltip.hidden = true;
  canvas.style.cursor = '';
  if (!keep || !moved) {
    setBoardHeight(k, base);
    return;
  }
  const boards = BOARD_Y.slice(1, SHELVES).map((value, index) => (index + 1 === k ? y : value) / INCH);
  changeDims({ boards }, false);
}

const BLOCKER_TEXT = {
  wall: 'Touches wall',
  ceiling: 'Hits shelf board',
  neighbour: 'Blocked by neighbour',
  figure: 'Blocked by figure',
  depth: 'Hits depth limit',
};

const angleHudEl = document.getElementById('angle-hud');
let angleHudTimer = 0;

function showAngleHud(axisIndex, q, status) {
  clearTimeout(angleHudTimer);
  const e = poseToEuler(q);
  let main;
  if (axisIndex === 1) main = `Yaw ${Math.round(e.yaw)}°`;
  else if (axisIndex === 0) main = `Pitch ${Math.round(e.pitch)}°`;
  else if (axisIndex === 2) main = `Roll ${Math.round(e.roll)}°`;
  else main = `Y ${Math.round(e.yaw)}° · P ${Math.round(e.pitch)}° · R ${Math.round(e.roll)}°`;

  const note = status?.blocked
    ? BLOCKER_TEXT[status.stoppedBy] || 'Blocked'
    : status?.willTip
      ? 'Needs support'
      : '';
  angleHudEl.replaceChildren(main);
  if (note) {
    const tag = document.createElement('span');
    tag.className = status?.blocked ? 'hud-blocked' : 'hud-warn';
    tag.textContent = ` · ${note}`;
    angleHudEl.append(tag);
  }
  angleHudEl.dataset.state = status?.blocked ? 'blocked' : status?.willTip ? 'warn' : 'ok';
  angleHudEl.hidden = false;
  positionAngleHud();
}

function flashAngleHud(axisIndex, q, status, ms = 1400) {
  showAngleHud(axisIndex, q, status);
  angleHudTimer = setTimeout(hideAngleHud, ms);
}

function hideAngleHud() {
  clearTimeout(angleHudTimer);
  angleHudEl.hidden = true;
}

const INSPECT_PRESETS = {
  front: COVER_OUT_Q,
  spine: IDENTITY_Q,
  back: poseFromEuler(90, 0, 0),
  top: poseFromEuler(0, 90, 0),
  reset: COVER_OUT_Q,
};

function openInspect(slot) {
  if (poseSession) closePoseSession(false);
  inspectedKey = slot.key;
  tooltip.hidden = true;
  quatFromTuple(COVER_OUT_Q, inspectQuat);
  inspectTargetQuat = null;
  inspectSpin.axis.set(0, 1, 0);
  inspectSpin.omega = 0;
  const id = materialKey(slot);
  if (anime) drawRatings(seriesMaterials.get(id));
  useLargeCover(id);
  flyTo(new THREE.Vector3(slot.position.x, slot.position.y, INSPECT_Z), 3, 2.6, 5.5);
  if (groupId !== slot.series.id) groupId = null;
  select(slot.series.id, { reveal: true });
  renderLayoutNote();
}

function closeInspect() {
  if (!inspectedKey) return;
  const mesh = books.get(inspectedKey);
  if (mesh) layBadge(mesh, mesh.userData.slot.look, mesh.userData.slot.q);
  inspectedKey = null;
  inspectTargetQuat = null;
  inspectSpin.omega = 0;
  renderLayoutNote();
}

function setInspectPreset(name) {
  const q = INSPECT_PRESETS[name];
  if (!q || !inspectedKey) return;
  inspectSpin.omega = 0;
  inspectTargetQuat = quatFromTuple(q);
}

function rotateInspectStep(axisIndex, angleRad) {
  if (!inspectedKey) return;
  inspectSpin.omega = 0;
  const base = inspectTargetQuat ?? inspectQuat;
  inspectTargetQuat = quatFromTuple(rotateWorldAxis(tupleFromQuat(base), axisIndex, angleRad));
}

function keepInspectAngle() {
  if (!inspectedKey || layoutMode !== 'free') return;
  const mesh = books.get(inspectedKey);
  if (!mesh) return;
  const slot = mesh.userData.slot;
  const targetQ = tupleFromQuat(inspectTargetQuat ?? inspectQuat);
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const res = physics.fitRotation(slot.shelf, others, slot.look, { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q }, targetQ);
  mesh.userData.eased = true;
  closeInspect();
  moveBook(slot, { ...res, shelf: slot.shelf });
  if (res.blocked || res.willTip) flashAngleHud(null, res.q, res);
}

function endInspectDrag() {
  inspectDrag = null;
  controls.enabled = true;
  canvas.style.cursor = '';
}

function openPoseSession(slot, { axis = 1 } = {}) {
  if (!slot || layoutMode !== 'free') return;
  const mesh = books.get(slot.key);
  if (!mesh) return;
  if (inspectedKey) closeInspect();
  tooltip.hidden = true;
  poseSession = {
    key: slot.key,
    mesh,
    originPose: { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q },
    preview: null,
    activeAxis: axis,
    snap: true,
  };
  gizmo.show(slot.position, gizmoRadiusFor(slot), { touch: lastPointer === 'touch' });
  gizmo.sync(slot.position, gizmoRadiusFor(slot), { activeAxis: null, blocked: false });
  select(slot.series.id, { reveal: true });
  renderActions();
}

function closePoseSession(restoreOrigin = false) {
  if (!poseSession) return;
  const session = poseSession;
  if (gizmoDrag) endGizmoDrag(false);
  if (scrubDrag) scrubDrag = null;
  poseSession = null;
  gizmo.hide();
  hideAngleHud();
  const mesh = books.get(session.key);
  const slot = mesh?.userData.slot;
  if (restoreOrigin && slot && layoutMode === 'free') {
    const { originPose } = session;
    const same =
      originPose.shelf === slot.shelf &&
      quatEqual(originPose.q, slot.q) &&
      Math.hypot(originPose.x - slot.x, originPose.y - slot.y, originPose.z - slot.z) < 1e-4;
    if (!same) {
      mesh.userData.eased = true;
      moveBook(slot, originPose);
    } else {
      layBadge(mesh, slot.look, slot.q);
    }
  } else if (mesh && slot) {
    layBadge(mesh, slot.look, slot.q);
  }
  renderActions();
}

function applySessionPreview(basePose, targetQ, axisIndex, { snap = true, startAngle = null, deltaAngle = null } = {}) {
  if (!poseSession) return null;
  const slot = poseSession.mesh.userData.slot;
  const qUse = snap ? snapPoseDetent(targetQ, axisIndex) : targetQ;
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const res = physics.fitRotation(slot.shelf, others, slot.look, basePose, qUse);
  const pos = worldPosForSpot(slot.shelf, res.x, res.y, res.z);
  poseSession.preview = { ...res, shelf: slot.shelf, position: pos };
  layBadge(poseSession.mesh, slot.look, res.q);
  gizmo.sync(pos, gizmoRadiusFor(slot), { activeAxis: axisIndex, blocked: res.blocked });
  if (axisIndex !== null && startAngle !== null && deltaAngle !== null) {
    gizmo.setAngleArc(axisIndex, startAngle, deltaAngle, res.blocked);
  } else {
    gizmo.setAngleArc(null, 0, 0, false);
  }
  showAngleHud(axisIndex, res.q, res);
  updateAngleStripReadout(res.q);
  return poseSession.preview;
}

function endGizmoDrag(commit = true) {
  if (!gizmoDrag) return;
  const { moved } = gizmoDrag;
  gizmoDrag = null;
  controls.enabled = true;
  canvas.style.cursor = '';
  if (!poseSession) return;
  const preview = poseSession.preview;
  const slot = poseSession.mesh.userData.slot;
  poseSession.preview = null;
  gizmo.setAngleArc(null, 0, 0, false);
  if (commit && moved && preview) {
    poseSession.mesh.userData.eased = true;
    moveBook(slot, preview);
    const updated = books.get(poseSession.key)?.userData.slot;
    if (updated) {
      gizmo.sync(updated.position, gizmoRadiusFor(updated), { activeAxis: null, blocked: false });
      updateAngleStripReadout(updated.q);
    }
    if (preview.blocked || preview.willTip) flashAngleHud(poseSession.activeAxis, preview.q, preview);
    else hideAngleHud();
  } else {
    layBadge(poseSession.mesh, slot.look, slot.q);
    gizmo.sync(slot.position, gizmoRadiusFor(slot), { activeAxis: null, blocked: false });
    updateAngleStripReadout(slot.q);
    hideAngleHud();
  }
}

function stepPoseSession(deltaDeg) {
  if (!poseSession) return;
  const slot = poseSession.mesh.userData.slot;
  const axis = poseSession.activeAxis ?? 1;
  const originPose = { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q };
  const targetQ = rotateWorldAxis(slot.q, axis, THREE.MathUtils.degToRad(deltaDeg));
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const res = physics.fitRotation(slot.shelf, others, slot.look, originPose, targetQ);
  poseSession.mesh.userData.eased = true;
  moveBook(slot, { ...res, shelf: slot.shelf });
  const updated = books.get(poseSession.key)?.userData.slot;
  if (updated) {
    gizmo.sync(updated.position, gizmoRadiusFor(updated), { activeAxis: null, blocked: false });
    updateAngleStripReadout(updated.q);
  }
  flashAngleHud(axis, res.q, res);
}

// Whether an event comes from the pointer holding the current grab, or no grab is on.
function ownPointer(event) {
  const grab = gizmoDrag || inspectDrag || figDrag || shelfDrag || drag;
  return !grab || grab.pointerId === event.pointerId;
}

// A second finger landing before the first has moved anything means a pinch or a two-finger pan,
// not a grab. Put the grabbed thing back and hand the first finger to OrbitControls, which never
// saw its press because it was disabled.
let replaying = false;
function cancelGrabForGesture() {
  const grab = gizmoDrag || inspectDrag || figDrag || shelfDrag || drag;
  if (!grab || (grab === shelfDrag ? grab.far : grab.moved)) return;
  const { event } = grab;
  if (gizmoDrag) endGizmoDrag(false);
  if (inspectDrag) endInspectDrag();
  if (figDrag) endFigDrag();
  if (shelfDrag) endShelfDrag(false);
  if (drag) endDrag();
  replaying = true;
  canvas.dispatchEvent(
    new PointerEvent('pointerdown', {
      bubbles: true, cancelable: true, composed: true,
      pointerId: event.pointerId, pointerType: event.pointerType, isPrimary: true, button: 0, buttons: 1,
      clientX: event.clientX, clientY: event.clientY, screenX: event.screenX, screenY: event.screenY,
    }),
  );
  replaying = false;
}

// Runs before OrbitControls sees the press, so grabbing a gizmo, inspected book, figure, board,
// or free-float book does not also orbit the camera.
window.addEventListener(
  'pointerdown',
  (event) => {
    if (replaying || event.target !== canvas) return;
    if (!event.isPrimary) {
      cancelGrabForGesture();
      return;
    }
    if (event.button !== 0 || gizmoDrag || inspectDrag || drag || shelfDrag || figDrag) return;
    shiftHeld = event.shiftKey;

    if (poseSession && layoutMode === 'free') {
      pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const handle = gizmo.pickHandle(raycaster);
      if (handle) {
        const slot = poseSession.mesh.userData.slot;
        const basePose = { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q };
        const center = slot.position.clone();
        let startAngle = 0;
        let lastAngle = 0;
        let angleMode = 'plane';
        if (handle.kind === 'ring') {
          const hit = ringAngleFromPointer(raycaster, center, handle.axis, camera);
          if (hit) {
            startAngle = hit.angle;
            lastAngle = hit.angle;
            angleMode = hit.mode;
          }
          poseSession.activeAxis = handle.axis;
        } else {
          poseSession.activeAxis = null;
        }
        gizmoDrag = {
          handle,
          basePose,
          center,
          startAngle,
          lastAngle,
          cumDelta: 0,
          angleMode,
          currentQuat: quatFromTuple(slot.q),
          lastX: event.clientX,
          lastY: event.clientY,
          pointerId: event.pointerId,
          event,
          moved: false,
        };
        hovered = null;
        tooltip.hidden = true;
        controls.enabled = false;
        canvas.style.cursor = 'grabbing';
        canvas.setPointerCapture(event.pointerId);
        renderActions();
        return;
      }
    }

    if (inspectedKey) {
      const inspMesh = books.get(inspectedKey);
      if (inspMesh) {
        const { look } = inspMesh.userData.slot;
        const bookRadius = Math.hypot(look.thickness, look.height, look.depth) / 2;
        if (hitTestScreen(event.clientX, event.clientY, inspMesh.position, bookRadius, camera, canvas.getBoundingClientRect(), 1.3)) {
          inspectTargetQuat = null;
          inspectSpin.omega = 0;
          inspectDrag = {
            key: inspectedKey,
            mesh: inspMesh,
            pointerId: event.pointerId,
            event,
            startX: event.clientX,
            startY: event.clientY,
            lastX: event.clientX,
            lastY: event.clientY,
            lastTime: performance.now(),
            moved: false,
          };
          hovered = null;
          controls.enabled = false;
          canvas.setPointerCapture(event.pointerId);
          return;
        }
      }
    }

    const mesh = pickAny(event);
    if (!mesh) return;
    if (mesh.userData.figure) {
      const fig = mesh.userData.figure;
      const hit = planeHit(event, mesh.userData.position.z);
      figDrag = {
        group: mesh, fig, event,
        offsetX: hit ? hit.x - mesh.userData.position.x : 0,
        wantZ: figureZ(fig), planeZ: mesh.userData.position.z, anchor: null, moved: false, spot: null,
        pointerId: event.pointerId,
      };
      hovered = null;
      controls.enabled = false;
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (mesh.userData.board) {
      const hit = planeHit(event, CASE_D / 2);
      if (!hit) return;
      const k = mesh.userData.board;
      shelfDrag = { k, grabY: hit.y, base: BOARD_Y[k], y: BOARD_Y[k], moved: false, far: false, pointerId: event.pointerId, event };
      hovered = null;
      controls.enabled = false;
      canvas.setPointerCapture(event.pointerId);
      return;
    }
    if (layoutMode !== 'free') return;
    const { slot } = mesh.userData;
    const planeZ = slot.z + extent(slot.look, slot.q).d / 2;
    const hit = planeHit(event, planeZ);
    drag = {
      mesh, slot, event,
      offsetX: hit ? hit.x - slot.position.x : 0,
      wantZ: slot.z, planeZ, anchor: null, q: slot.q, moved: false, spot: null,
      pointerId: event.pointerId,
    };
    controls.enabled = false;
    canvas.setPointerCapture(event.pointerId);
  },
  true,
);

function startMoving() {
  drag.moved = true;
  if (inspectedKey) closeInspect();
  if (poseSession) closePoseSession(false);
  hovered = null;
  tooltip.hidden = true;
  canvas.style.cursor = 'grabbing';
}

function updateDrag() {
  const hit = planeHit(drag.event, drag.planeZ);
  if (!hit) return false;
  const range = zRange(extent(drag.slot.look, drag.q).d);
  const fixed = shiftDepth(drag, hit, range);
  drag.wantZ = clamp(drag.wantZ, range[0], Math.max(...range));
  const { shelf, floorY, left } = shelfAt(hit, fixed);
  const spot = physics.resolveDepth(
    shelf,
    physics.bodiesIn(free.books, shelf, drag.slot.key),
    drag.slot.look,
    hit.x - drag.offsetX - left,
    drag.wantZ,
    drag.q,
  );
  if (!spot) return false;
  drag.spot = { ...spot, shelf, position: new THREE.Vector3(left + spot.x, floorY + spot.y, spot.z) };
  return true;
}

function endDrag() {
  if (heldSpin?.targetKind === 'drag') {
    heldSpin = null;
    hideAngleHud();
  }
  layBadge(drag.mesh, drag.slot.look, drag.slot.q);
  drag = null;
  controls.enabled = true;
  canvas.style.cursor = '';
}

function moveBook(slot, spot) {
  const same =
    spot.shelf === slot.shelf &&
    quatEqual(spot.q, slot.q) &&
    !spot.pushed &&
    Math.hypot(spot.x - slot.x, spot.y - slot.y, spot.z - slot.z) < 1e-4;
  if (same) return;
  snapshot();
  const nextBooks = { ...free.books, [slot.key]: { shelf: spot.shelf, x: spot.x, y: spot.y, z: spot.z, q: spot.q } };
  for (const [key, { x }] of Object.entries(spot.pushed ?? {})) nextBooks[key] = { ...nextBooks[key], x };
  physics.stabilize(nextBooks, slot.shelf);
  if (spot.shelf !== slot.shelf) physics.stabilize(nextBooks, spot.shelf);
  apply(series, { ...free, books: nextBooks });
}

function moveSeries(slot, spot) {
  const { series: moving, look } = slot;
  const { w, h, d } = extent(look, IDENTITY_Q);
  snapshot();
  const nextBooks = { ...free.books };
  const touched = new Set();
  const keys = [];
  for (let vol = 1; vol <= moving.count; vol++) {
    const key = `${moving.id}:${vol}`;
    keys.push(key);
    if (!nextBooks[key]) continue;
    touched.add(nextBooks[key].shelf);
    delete nextBooks[key];
  }
  let shelf = spot.shelf;
  let z = spot.z;
  let x = clamp(spot.x, w / 2, surface(shelf).width - w / 2);
  for (const key of keys) {
    let place = null;
    if (x + w / 2 <= surface(shelf).width + 1e-9) {
      const next = physics.dropSpot(shelf, physics.bodiesIn(nextBooks, shelf), look, x, z, IDENTITY_Q);
      if (next && Math.abs(next.x - x) < 1e-6 && Math.abs(next.z - z) < 1e-6) place = { shelf, ...next };
    }
    if (!place) {
      const gap = firstGap(nextBooks, w, h, surface(shelf).top ? 0 : shelf, d);
      place = { shelf: gap.shelf, x: gap.x, y: h / 2, z: frontZFor(look.depth), q: IDENTITY_Q };
    }
    nextBooks[key] = place;
    touched.add(place.shelf);
    ({ shelf, z } = place);
    x = place.x + w;
  }
  for (const index of touched) physics.stabilize(nextBooks, index);
  apply(series, { ...free, books: nextBooks });
}

const TOGETHER_KEY = shelfKey('together-v1');
const TOGETHER_MODES = ['off', 'shelf', 'bookcase'];
let keepTogether = TOGETHER_MODES.includes(localStorage.getItem(TOGETHER_KEY)) ? localStorage.getItem(TOGETHER_KEY) : 'off';
let groupId = null;

function dropBook(slot, spot) {
  const follows =
    groupId === slot.series.id ||
    (keepTogether === 'shelf' && spot.shelf !== slot.shelf) ||
    (keepTogether === 'bookcase' && surface(spot.shelf).case !== surface(slot.shelf).case);
  if (follows && slot.series.count > 1) moveSeries(slot, spot);
  else moveBook(slot, spot);
}

function standUp(slot) {
  if (!slot || quatEqual(slot.q, IDENTITY_Q)) return;
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const upright = extent(slot.look, IDENTITY_Q);
  const surf = surface(slot.shelf);
  const halfExtents = [slot.look.thickness / 2, slot.look.height / 2, slot.look.depth / 2];
  const stands = (spot) =>
    !physics
      .unstable([...others, makeOBB(slot.key, slot.shelf, spot.x, spot.y, spot.z, spot.q, halfExtents)], surf)
      .some((f) => f.body.key === slot.key);
  const [back, front] = zRange(upright.d);
  const here = makeOBB(
    slot.key,
    slot.shelf,
    slot.x,
    upright.h / 2,
    clamp(slot.z, back, Math.max(back, front)),
    IDENTITY_Q,
    halfExtents,
  );
  for (const place of [here, ...physics.leanSpots(here, others, surf, Infinity)]) {
    const spot = physics.dropSpot(slot.shelf, others, slot.look, place.x, place.z, IDENTITY_Q, true);
    if (spot && stands(spot)) {
      const mesh = books.get(slot.key);
      if (mesh) mesh.userData.eased = true;
      moveBook(slot, { ...spot, shelf: slot.shelf });
      return;
    }
  }
}

function turnInPlace(slot, axis) {
  const targetQ = quarterTurn(slot.q, axis);
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const direct = physics.dropSpot(slot.shelf, others, slot.look, slot.x, slot.z, targetQ);
  const mesh = books.get(slot.key);
  if (direct) {
    if (mesh) mesh.userData.eased = true;
    moveBook(slot, { ...direct, shelf: slot.shelf });
    return;
  }
  const fit = physics.fitRotation(slot.shelf, others, slot.look, { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q }, targetQ);
  if (!fit.blocked) {
    if (mesh) mesh.userData.eased = true;
    moveBook(slot, { ...fit, shelf: slot.shelf });
  } else {
    flashAngleHud(axis, slot.q, fit);
  }
}

function nudgeYawInPlace(slot, deltaDeg) {
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const originPose = { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q };
  const targetQ = rotateWorldAxis(slot.q, 1, THREE.MathUtils.degToRad(deltaDeg));
  const res = physics.fitRotation(slot.shelf, others, slot.look, originPose, targetQ);
  const mesh = books.get(slot.key);
  if (mesh) mesh.userData.eased = true;
  moveBook(slot, { ...res, shelf: slot.shelf });
  if (poseSession && poseSession.key === slot.key) {
    const updated = books.get(slot.key)?.userData.slot;
    if (updated) {
      gizmo.sync(updated.position, gizmoRadiusFor(updated), { activeAxis: null, blocked: false });
      updateAngleStripReadout(updated.q);
    }
  }
  flashAngleHud(1, res.q, res);
}

function pushBook(slot, dz) {
  const range = zRange(extent(slot.look, slot.q).d);
  const want = clamp(slot.z + dz, range[0], Math.max(...range));
  const spot = physics.resolveDepth(slot.shelf, physics.bodiesIn(free.books, slot.shelf, slot.key), slot.look, slot.x, want, slot.q);
  if (spot && (spot.z - slot.z) * dz > 1e-6) moveBook(slot, { ...spot, shelf: slot.shelf });
}

function moveFigure(id, shelf, x, z = Infinity) {
  const f = figures.find((item) => item.id === id);
  const fit = f && figureFits(figures, id, f.size, shelf, x, layoutMode === 'free' ? z : Infinity);
  if (fit) setFigures(figures.map((item) => (item.id === id ? { ...item, shelf, ...fit } : item)));
  return fit;
}

function pushFigure(f, dz) {
  const range = zRange(FIGURE_SIZES[f.size].w);
  const want = clamp(figureZ(f) + dz, range[0], Math.max(...range));
  const fit = physics.nearestDepth(want, range, (z) => figureFits(figures, f.id, f.size, f.shelf, f.x, z));
  if (fit && (fit.z - figureZ(f)) * dz > 1e-6) moveFigure(f.id, f.shelf, f.x, fit.z);
}

let actionTarget = null; // { kind: 'book', key } | { kind: 'figure', id } | null
const targetItem = (target) =>
  target?.kind === 'book' ? books.get(target.key)?.userData.slot : figures.find((f) => f.id === target?.id);

function endActions() {
  actionTarget = null;
  if (poseSession) closePoseSession(false);
  if (inspectedKey) closeInspect();
  groupId = null;
  renderLayoutNote();
}

const KEY_TURNS = { r: 2, t: 1, f: 0 };
const KEY_DEPTH = { ArrowUp: -DEPTH_KEY_STEP, ArrowDown: DEPTH_KEY_STEP };

const actionsEl = document.getElementById('book-actions');

function makeBtn(label, action, extra = {}) {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.textContent = label;
  btn.dataset.action = action;
  for (const [k, v] of Object.entries(extra)) btn.dataset[k] = v;
  return btn;
}

const angleStripEl = document.createElement('div');
angleStripEl.className = 'angle-strip';
const angleTopEl = document.createElement('div');
angleTopEl.className = 'angle-top';
const angleTabsEl = document.createElement('div');
angleTabsEl.className = 'angle-tabs';
const AXIS_TAB_SPEC = [
  { label: 'Yaw', axis: '1' },
  { label: 'Pitch', axis: '0' },
  { label: 'Roll', axis: '2' },
  { label: 'Free', axis: 'free' },
];
const axisTabButtons = AXIS_TAB_SPEC.map(({ label, axis }) => {
  const btn = makeBtn(label, 'angle-axis', { axis });
  angleTabsEl.append(btn);
  return btn;
});
const angleMetaEl = document.createElement('div');
angleMetaEl.className = 'angle-meta';
const angleReadoutEl = document.createElement('span');
angleReadoutEl.className = 'angle-readout';
const angleSnapBtn = makeBtn('Snap', 'angle-snap');
angleSnapBtn.className = 'angle-snap';
angleMetaEl.append(angleReadoutEl, angleSnapBtn);
angleTopEl.append(angleTabsEl, angleMetaEl);

const scrubberEl = document.createElement('div');
scrubberEl.className = 'angle-scrubber';
const scrubberHintEl = document.createElement('span');
scrubberHintEl.className = 'angle-scrubber-hint';
scrubberEl.append(scrubberHintEl);

const angleQuickEl = document.createElement('div');
angleQuickEl.className = 'angle-quick';
const angleMinus90Btn = makeBtn('−90°', 'angle-minus90');
const anglePlus90Btn = makeBtn('+90°', 'angle-plus90');
const angleStandBtn = makeBtn('Stand up', 'angle-stand');
const angleDoneBtn = makeBtn('Done', 'done');
angleQuickEl.append(angleMinus90Btn, anglePlus90Btn, angleStandBtn, angleDoneBtn);

angleStripEl.append(angleTopEl, scrubberEl, angleQuickEl);

const inspectRowEl = document.createElement('div');
inspectRowEl.className = 'action-row';
const inspectButtons = {
  front: makeBtn('Front', 'inspect-front'),
  spine: makeBtn('Spine', 'inspect-spine'),
  back: makeBtn(anime ? 'Back · Ratings' : 'Back', 'inspect-back'),
  top: makeBtn('Top', 'inspect-top'),
  reset: makeBtn('Reset', 'inspect-reset'),
  keep: makeBtn('Keep angle', 'keep-angle'),
  done: makeBtn('Done', 'done'),
};
inspectRowEl.append(...Object.values(inspectButtons));

const shelfRowEl = document.createElement('div');
shelfRowEl.className = 'action-row';
const shelfButtons = {
  angle: makeBtn('360° Angle', 'open-angle'),
  stand: makeBtn('Stand up', 'stand'),
  back: makeBtn('Push back', 'back'),
  forward: makeBtn('Pull forward', 'forward'),
  series: makeBtn('Move whole series', 'series'),
  done: makeBtn('Done', 'done'),
};
shelfRowEl.append(...Object.values(shelfButtons));

actionsEl.append(angleStripEl, inspectRowEl, shelfRowEl);

function updateAngleStripReadout(q) {
  if (!poseSession) return;
  const e = poseToEuler(q);
  const axis = poseSession.activeAxis;
  let deg = 0;
  if (axis === 1) {
    deg = Math.round(e.yaw);
    angleReadoutEl.textContent = `${deg}°`;
    scrubberEl.dataset.mode = 'axis';
    scrubberHintEl.textContent = 'Drag to yaw';
  } else if (axis === 0) {
    deg = Math.round(e.pitch);
    angleReadoutEl.textContent = `${deg}°`;
    scrubberEl.dataset.mode = 'axis';
    scrubberHintEl.textContent = 'Drag to pitch';
  } else if (axis === 2) {
    deg = Math.round(e.roll);
    angleReadoutEl.textContent = `${deg}°`;
    scrubberEl.dataset.mode = 'axis';
    scrubberHintEl.textContent = 'Drag to roll';
  } else {
    angleReadoutEl.textContent = `${Math.round(e.yaw)}°/${Math.round(e.pitch)}°/${Math.round(e.roll)}°`;
    scrubberEl.dataset.mode = 'free';
    scrubberHintEl.textContent = 'Drag to tumble';
  }
  scrubberEl.style.setProperty('--ruler-offset', `${(deg * 72) / 90}px`);
}

function setTarget(target) {
  actionTarget = target;
  renderActions();
}

function renderActions() {
  const item = actionTarget && targetItem(actionTarget);
  if (!item) actionTarget = null;

  angleStripEl.hidden = true;
  inspectRowEl.hidden = true;
  shelfRowEl.hidden = true;

  if (poseSession && layoutMode === 'free') {
    const slot = poseSession.mesh.userData.slot;
    angleStripEl.hidden = false;
    const axisKey = poseSession.activeAxis === null ? 'free' : String(poseSession.activeAxis);
    for (const btn of axisTabButtons) {
      btn.setAttribute('aria-pressed', String(btn.dataset.axis === axisKey));
    }
    angleSnapBtn.setAttribute('aria-pressed', String(poseSession.snap));
    angleStandBtn.disabled = quatEqual(slot.q, IDENTITY_Q);
    updateAngleStripReadout(poseSession.preview ? poseSession.preview.q : slot.q);
    actionsEl.hidden = false;
    positionAngleHud();
    return;
  }

  const showInspect = Boolean(inspectedKey && books.has(inspectedKey));
  const showTouchFree =
    lastPointer === 'touch' &&
    layoutMode === 'free' &&
    Boolean(actionTarget) &&
    (actionTarget.kind === 'book' || actionTarget.kind === 'figure');

  if (showInspect) {
    inspectRowEl.hidden = false;
    inspectButtons.keep.hidden = layoutMode !== 'free';
    inspectButtons.done.hidden = showTouchFree;
  }

  if (showTouchFree) {
    shelfRowEl.hidden = false;
    const isBook = actionTarget.kind === 'book';
    shelfButtons.angle.hidden = !isBook;
    shelfButtons.stand.hidden = !isBook;
    shelfButtons.series.hidden = !isBook;
    shelfButtons.back.hidden = false;
    shelfButtons.forward.hidden = false;
    shelfButtons.done.hidden = false;
    if (isBook && item) {
      shelfButtons.stand.disabled = quatEqual(item.q, IDENTITY_Q);
      shelfButtons.series.setAttribute('aria-pressed', String(groupId === item.series.id));
    }
  }

  actionsEl.hidden = !showInspect && !showTouchFree;
  positionAngleHud();
}

scrubberEl.addEventListener('pointerdown', (event) => {
  if (!poseSession || !event.isPrimary || event.button !== 0) return;
  event.stopPropagation();
  const slot = poseSession.mesh.userData.slot;
  scrubDrag = {
    pointerId: event.pointerId,
    basePose: { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q },
    axis: poseSession.activeAxis,
    startX: event.clientX,
    lastX: event.clientX,
    lastY: event.clientY,
    currentQuat: quatFromTuple(slot.q),
    moved: false,
  };
  scrubberEl.setPointerCapture(event.pointerId);
});

scrubberEl.addEventListener('pointermove', (event) => {
  if (!scrubDrag || scrubDrag.pointerId !== event.pointerId || !poseSession) return;
  if (scrubDrag.axis !== null) {
    const dxTotal = event.clientX - scrubDrag.startX;
    if (Math.abs(dxTotal) > 2) scrubDrag.moved = true;
    const deltaRad = THREE.MathUtils.degToRad(dxTotal * 1.25);
    const rawQ = rotateWorldAxis(scrubDrag.basePose.q, scrubDrag.axis, deltaRad);
    applySessionPreview(scrubDrag.basePose, rawQ, scrubDrag.axis, { snap: poseSession.snap && !shiftHeld });
  } else {
    const dx = event.clientX - scrubDrag.lastX;
    const dy = event.clientY - scrubDrag.lastY;
    scrubDrag.lastX = event.clientX;
    scrubDrag.lastY = event.clientY;
    if (dx !== 0 || dy !== 0) {
      scrubDrag.moved = true;
      const dq = trackballDelta(dx, dy, camera, 0.01);
      scrubDrag.currentQuat.premultiply(dq).normalize();
      applySessionPreview(scrubDrag.basePose, tupleFromQuat(scrubDrag.currentQuat), null, {
        snap: poseSession.snap && !shiftHeld,
      });
    }
  }
});

function endScrubDrag(commit) {
  if (!scrubDrag) return;
  const { moved, axis } = scrubDrag;
  scrubDrag = null;
  if (!poseSession) return;
  const preview = poseSession.preview;
  const slot = poseSession.mesh.userData.slot;
  poseSession.preview = null;
  gizmo.setAngleArc(null, 0, 0, false);
  if (commit && moved && preview) {
    poseSession.mesh.userData.eased = true;
    moveBook(slot, preview);
    const updated = books.get(poseSession.key)?.userData.slot;
    if (updated) {
      gizmo.sync(updated.position, gizmoRadiusFor(updated), { activeAxis: null, blocked: false });
      updateAngleStripReadout(updated.q);
    }
    if (preview.blocked || preview.willTip) flashAngleHud(axis, preview.q, preview);
    else hideAngleHud();
  } else {
    layBadge(poseSession.mesh, slot.look, slot.q);
    gizmo.sync(slot.position, gizmoRadiusFor(slot), { activeAxis: null, blocked: false });
    updateAngleStripReadout(slot.q);
    hideAngleHud();
  }
}

scrubberEl.addEventListener('pointerup', (event) => {
  if (scrubDrag && scrubDrag.pointerId === event.pointerId) endScrubDrag(true);
});
scrubberEl.addEventListener('pointercancel', (event) => {
  if (scrubDrag && scrubDrag.pointerId === event.pointerId) endScrubDrag(false);
});

actionsEl.addEventListener('click', (event) => {
  const btn = event.target.closest('button');
  if (!btn) return;
  const act = btn.dataset.action;

  if (act === 'done') {
    endActions();
    return;
  }
  if (act === 'angle-axis' && poseSession) {
    poseSession.activeAxis = btn.dataset.axis === 'free' ? null : Number(btn.dataset.axis);
    renderActions();
    return;
  }
  if (act === 'angle-snap' && poseSession) {
    poseSession.snap = !poseSession.snap;
    renderActions();
    return;
  }
  if (act === 'angle-minus90' && poseSession) {
    stepPoseSession(-90);
    return;
  }
  if (act === 'angle-plus90' && poseSession) {
    stepPoseSession(90);
    return;
  }
  if (act === 'angle-stand' && poseSession) {
    standUp(poseSession.mesh.userData.slot);
    renderActions();
    return;
  }

  if (act.startsWith('inspect-')) {
    setInspectPreset(act.slice(8));
    return;
  }
  if (act === 'keep-angle') {
    keepInspectAngle();
    return;
  }

  const item = actionTarget && targetItem(actionTarget);
  if (!item) return;
  if (act === 'open-angle' && actionTarget.kind === 'book') {
    openPoseSession(item);
    return;
  }
  if (inspectedKey) closeInspect();
  if (act === 'stand' && actionTarget.kind === 'book') standUp(item);
  else if (act === 'back') (actionTarget.kind === 'book' ? pushBook : pushFigure)(item, -DEPTH_KEY_STEP);
  else if (act === 'forward') (actionTarget.kind === 'book' ? pushBook : pushFigure)(item, DEPTH_KEY_STEP);
  else if (act === 'series' && actionTarget.kind === 'book') {
    groupId = groupId === item.series.id ? null : item.series.id;
    renderLayoutNote();
  }
  renderActions();
});

canvas.addEventListener(
  'wheel',
  (event) => {
    if (figDrag) {
      event.preventDefault();
      if (layoutMode !== 'free') return;
      figDrag.moved = true;
      nudgeDepth(figDrag, event.deltaY * 0.002);
      updateFigDrag();
      return;
    }
    if (!drag) return;
    event.preventDefault();
    if (!drag.moved) startMoving();
    nudgeDepth(drag, event.deltaY * 0.002);
    updateDrag();
  },
  { passive: false },
);
canvas.addEventListener('pointercancel', (event) => {
  if (!ownPointer(event)) return;
  if (gizmoDrag) endGizmoDrag(false);
  if (inspectDrag) endInspectDrag();
  if (drag) endDrag();
  if (shelfDrag) endShelfDrag(false);
  if (figDrag) endFigDrag();
});

canvas.addEventListener('pointermove', (event) => {
  if (!ownPointer(event)) return;
  if (gizmoDrag) {
    gizmoDrag.event = event;
    shiftHeld = event.shiftKey;
    if (gizmoDrag.handle.kind === 'ring') {
      pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
      raycaster.setFromCamera(pointer, camera);
      const hit = ringAngleFromPointer(raycaster, gizmoDrag.center, gizmoDrag.handle.axis, camera);
      if (hit) {
        let step = hit.angle - gizmoDrag.lastAngle;
        if (hit.mode === 'plane' && gizmoDrag.angleMode === 'plane') {
          if (step > Math.PI) step -= Math.PI * 2;
          else if (step < -Math.PI) step += Math.PI * 2;
        } else if (hit.mode !== gizmoDrag.angleMode) {
          step = 0;
        }
        gizmoDrag.lastAngle = hit.angle;
        gizmoDrag.angleMode = hit.mode;
        gizmoDrag.cumDelta += step;
        if (Math.abs(gizmoDrag.cumDelta) > 0.002) gizmoDrag.moved = true;
        const rawQ = rotateWorldAxis(gizmoDrag.basePose.q, gizmoDrag.handle.axis, gizmoDrag.cumDelta);
        applySessionPreview(gizmoDrag.basePose, rawQ, gizmoDrag.handle.axis, {
          snap: poseSession.snap && !shiftHeld,
          startAngle: gizmoDrag.angleMode === 'plane' ? gizmoDrag.startAngle : 0,
          deltaAngle: gizmoDrag.cumDelta,
        });
      }
    } else {
      const dx = event.clientX - gizmoDrag.lastX;
      const dy = event.clientY - gizmoDrag.lastY;
      gizmoDrag.lastX = event.clientX;
      gizmoDrag.lastY = event.clientY;
      if (dx !== 0 || dy !== 0) {
        gizmoDrag.moved = true;
        const dq = trackballDelta(dx, dy, camera);
        gizmoDrag.currentQuat.premultiply(dq).normalize();
        applySessionPreview(gizmoDrag.basePose, tupleFromQuat(gizmoDrag.currentQuat), null, {
          snap: poseSession.snap && !shiftHeld,
        });
      }
    }
    return;
  }
  if (inspectDrag) {
    const dx = event.clientX - inspectDrag.lastX;
    const dy = event.clientY - inspectDrag.lastY;
    const now = performance.now();
    const dtMove = Math.max((now - inspectDrag.lastTime) / 1000, 1 / 240);
    inspectDrag.lastX = event.clientX;
    inspectDrag.lastY = event.clientY;
    inspectDrag.lastTime = now;
    inspectDrag.event = event;
    if (!inspectDrag.moved && Math.hypot(event.clientX - inspectDrag.startX, event.clientY - inspectDrag.startY) > 5) {
      inspectDrag.moved = true;
      tooltip.hidden = true;
      canvas.style.cursor = 'grabbing';
    }
    if (inspectDrag.moved && (dx !== 0 || dy !== 0)) {
      const dq = trackballDelta(dx, dy, camera);
      inspectQuat.premultiply(dq).normalize();
      const wClamped = clamp(dq.w, -1, 1);
      const angle = 2 * Math.acos(Math.abs(wClamped));
      const sinHalf = Math.sqrt(Math.max(0, 1 - wClamped * wClamped));
      if (angle > 1e-5 && sinHalf > 1e-6) {
        const sign = wClamped < 0 ? -1 : 1;
        inspectSpin.axis.set((sign * dq.x) / sinHalf, (sign * dq.y) / sinHalf, (sign * dq.z) / sinHalf).normalize();
        const instOmega = Math.min(angle / dtMove, 14);
        inspectSpin.omega = inspectSpin.omega * 0.4 + instOmega * 0.6;
      }
      layBadge(inspectDrag.mesh, inspectDrag.mesh.userData.slot.look, tupleFromQuat(inspectQuat));
    }
    return;
  }
  if (shelfDrag) {
    shelfDrag.event = event;
    if (downAt && Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 5) shelfDrag.far = true;
    updateShelfDrag(event);
    return;
  }
  if (figDrag) {
    figDrag.event = event;
    shiftHeld = event.shiftKey;
    if (!figDrag.moved && downAt && Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 5) {
      figDrag.moved = true;
      tooltip.hidden = true;
      canvas.style.cursor = 'grabbing';
    }
    if (figDrag.moved) updateFigDrag();
    return;
  }
  if (drag) {
    drag.event = event;
    shiftHeld = event.shiftKey;
    if (!drag.moved && downAt && Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 5) startMoving();
    if (drag.moved) updateDrag();
    return;
  }
  if (poseSession && !event.buttons) {
    pointer.set((event.clientX / window.innerWidth) * 2 - 1, -(event.clientY / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(pointer, camera);
    const handle = gizmo.pickHandle(raycaster);
    gizmo.setHighlight(handle);
    if (handle) {
      hovered = null;
      tooltip.hidden = true;
      canvas.style.cursor = 'grab';
      return;
    }
  }
  const under = event.buttons ? null : pickAny(event);
  hovered = under && under.userData.slot ? under : null;
  showTooltip(event);
  if (under?.userData.board) canvas.style.cursor = 'ns-resize';
  if (under?.userData.figure) {
    const { name, size } = under.userData.figure;
    const { label, h } = FIGURE_SIZES[size];
    const small = document.createElement('small');
    small.textContent = `${label} · ${Math.round(h * 10)} cm tall`;
    tooltip.replaceChildren(name || 'Figure', small);
    tooltip.hidden = false;
    tooltip.style.left = `${Math.min(event.clientX + 14, window.innerWidth - 330)}px`;
    tooltip.style.top = `${event.clientY + 14}px`;
    canvas.style.cursor = 'grab';
  }
});
canvas.addEventListener('pointerleave', () => {
  hovered = null;
  tooltip.hidden = true;
  if (poseSession && !gizmoDrag) gizmo.setHighlight(null);
});
// A press that ever had a second finger with it was a gesture, not a tap.
canvas.addEventListener('pointerdown', (event) => (downAt = event.isPrimary ? [event.clientX, event.clientY] : null));
canvas.addEventListener('pointerup', (event) => {
  if (!event.isPrimary || !ownPointer(event)) return;
  if (gizmoDrag) {
    endGizmoDrag(true);
    return;
  }
  if (inspectDrag) {
    const { moved, lastTime } = inspectDrag;
    if (performance.now() - lastTime > 90) inspectSpin.omega = 0;
    endInspectDrag();
    if (!moved) closeInspect();
    return;
  }
  if (shelfDrag) {
    const { moved } = shelfDrag;
    endShelfDrag(true);
    if (moved) return;
  }
  if (figDrag) {
    const { moved, fig, spot } = figDrag;
    endFigDrag();
    if (moved) {
      if (spot) setFigures(figures.map((f) => (f.id === fig.id ? { ...f, shelf: spot.shelf, x: spot.x, z: spot.z } : f)));
      if (isTouchLike(event)) setTarget({ kind: 'figure', id: fig.id });
      return;
    }
  }
  if (drag) {
    const { moved, slot, spot } = drag;
    endDrag();
    if (moved) {
      if (spot) dropBook(slot, spot);
      if (isTouchLike(event)) setTarget({ kind: 'book', key: slot.key });
      return;
    }
  }
  if (!downAt || Math.hypot(event.clientX - downAt[0], event.clientY - downAt[1]) > 5) return;
  const touch = isTouchLike(event);
  const hit = pickAny(event);
  const mesh = hit?.userData.slot ? hit : null;
  clearTimeout(clickTimer);
  if (event.button === 2) {
    if (!mesh) return;
    const { id } = mesh.userData.slot.series;
    groupId = groupId === id ? null : id;
    if (inspectedKey) closeInspect();
    if (poseSession) closePoseSession(false);
    select(groupId, { reveal: true });
    renderLayoutNote();
    return;
  }
  if (event.button !== 0) return;
  if (touch && hit?.userData.figure) {
    if (inspectedKey) closeInspect();
    if (poseSession) closePoseSession(false);
    groupId = null;
    renderLayoutNote();
    setTarget({ kind: 'figure', id: hit.userData.figure.id });
    return;
  }
  if (!mesh) {
    if (inspectedKey) closeInspect();
    if (poseSession) closePoseSession(false);
    groupId = null;
    actionTarget = null;
    select(null);
    renderLayoutNote();
    return;
  }
  const { slot } = mesh.userData;
  if (touch) actionTarget = { kind: 'book', key: slot.key };
  const open = () => {
    if (inspectedKey === slot.key) closeInspect();
    else openInspect(slot);
  };
  // In free float a double-click stands the book up, so wait a moment to see if one is coming.
  if (layoutMode === 'free' && !touch) clickTimer = setTimeout(open, 230);
  else open();
});

let clickTimer = 0;
canvas.addEventListener('dblclick', (event) => {
  if (layoutMode !== 'free') return;
  clearTimeout(clickTimer);
  const mesh = pick(event);
  if (!mesh) return;
  if (inspectedKey) closeInspect();
  if (poseSession) closePoseSession(false);
  standUp(mesh.userData.slot);
});
canvas.addEventListener('contextmenu', (event) => event.preventDefault());

// ---------------------------------------------------------------------------
// Side panel
// ---------------------------------------------------------------------------

const listEl = document.getElementById('list');
const totalsEl = document.getElementById('totals');
const searchEl = document.getElementById('search');
const undoEl = document.getElementById('undo');
const peekSeriesEl = document.getElementById('peek-series');
const sheetHintEl = document.getElementById('sheet-hint');
const sheetHandleEl = document.getElementById('sheet-handle');

// On a narrow screen the panel is a bottom sheet, peeking or open. Elsewhere the CSS ignores this.
const sheetQuery = matchMedia('(max-width: 720px) and (min-height: 501px), (max-width: 720px) and (orientation: portrait)');
function setSheet(state) {
  const changed = panel.dataset.sheet !== state;
  panel.dataset.sheet = state;
  sheetHandleEl.setAttribute('aria-expanded', String(state === 'open'));
  if (changed && overviewShown) overview(false); // refit the shelves to the room the sheet leaves
}
const toggleSheet = () => {
  if (sheetQuery.matches) setSheet(panel.dataset.sheet === 'open' ? 'peek' : 'open');
};
sheetQuery.addEventListener('change', () => {
  if (sheetQuery.matches) setSheet('peek');
});
sheetHandleEl.addEventListener('click', toggleSheet);
panel.querySelector('header').addEventListener('click', toggleSheet);

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function renderList() {
  const volumes = series.reduce((sum, s) => sum + s.count, 0);
  totalsEl.textContent = `${series.length} series · ${volumes} ${anime ? "DVDs" : "volumes"}` +
    (figures.length ? ` · ${figures.length} figure${figures.length === 1 ? '' : 's'}` : '');
  undoEl.disabled = undoStack.length === 0;

  const picked = series.find((s) => s.id === selectedId);
  peekSeriesEl.hidden = !picked;
  sheetHintEl.hidden = !!picked;
  if (picked) {
    peekSeriesEl.querySelector('.title').textContent = picked.title;
    peekSeriesEl.querySelector('.count').textContent = String(picked.count);
    peekSeriesEl.querySelector('[data-act="dec"]').disabled = picked.count <= 1;
  }

  const query = searchEl.value.trim().toLowerCase();
  const showScore = orderBy === 'userRating' || orderBy === 'communityRating' || (isOrderableLayout(layoutMode) && orderBy === 'mal');
  const shown = orderedSeries(series, layoutMode).filter(
    (s) => !query || `${s.title} ${s.author}`.toLowerCase().includes(query),
  );
  const rows = shown.map((s) => {
    const li = el('li', s.id === selectedId ? 'selected' : '');
    li.dataset.id = s.id;
    const cover = coverOf(s);
    const swatch = el(cover ? 'img' : 'span', 'swatch');
    swatch.style.background = (cover && cover.color) || cssColor(lookOf(s));
    if (cover) {
      swatch.crossOrigin = 'anonymous';
      swatch.loading = 'lazy';
      swatch.alt = '';
      swatch.title = `Cover: ${cover.match}`;
      swatch.src = cover.cover;
    }
    const text = el('div', 'text');
    const baseAuthor = anime ? s.count + (s.count === 1 ? ' season' : ' seasons') : s.author || '—';
    const score = showScore ? (anime ? averageRating(s.seasons, orderBy) : malScoreOf(s)) : null;
    const authorLine = showScore
      ? `${baseAuthor} · ${score !== null ? `★ ${score.toFixed(2)}` : 'Unrated'}`
      : baseAuthor;
    text.append(el('div', 'title', s.title), el('div', 'author', authorLine));
    text.title = s.title;
    const controlsEl = el('div', 'controls');
    const del = el('button', 'remove', '✕');
    del.dataset.act = 'del';
    del.setAttribute('aria-label', `Remove ${s.title} from the shelf`);
    del.title = 'Remove series';
    if (anime) {
      controlsEl.append(del);
      li.append(swatch, text, controlsEl);
      return li;
    }
    const dec = el('button', '', '−');
    dec.dataset.act = 'dec';
    dec.disabled = s.count <= 1;
    dec.setAttribute('aria-label', `Remove a volume of ${s.title}`);
    const inc = el('button', '', '+');
    inc.dataset.act = 'inc';
    inc.setAttribute('aria-label', `Add a volume of ${s.title}`);
    controlsEl.append(dec, el('span', 'count', String(s.count)), inc, del);
    const sizeBox = el('div', 'series-size');
    const sizeHeader = el('div', 'series-size-header');
    const toggleLabel = el('label', 'series-size-toggle');
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.dataset.act = 'toggle-size';
    toggle.checked = Boolean(s.bookSize?.enabled);
    toggle.setAttribute('aria-label', `Custom book size for ${s.title}`);
    toggleLabel.append(toggle, ' Custom size');
    sizeHeader.append(toggleLabel);
    if (s.bookSize?.enabled) {
      sizeHeader.append(el('span', 'series-size-summary', formatBookSize(s.bookSize)));
    }
    sizeBox.append(sizeHeader);
    if (s.bookSize?.enabled) {
      const fields = el('div', 'series-size-fields');
      for (const [dim, label] of [
        ['height', 'Height'],
        ['width', 'Width'],
        ['length', 'Length'],
      ]) {
        const fieldLabel = el('label', '', label);
        const input = document.createElement('input');
        input.type = 'number';
        input.step = '0.01';
        input.min = String(BOOK_SIZE_LIMITS[dim][0]);
        input.max = String(BOOK_SIZE_LIMITS[dim][1]);
        input.dataset.dim = dim;
        input.value = String(s.bookSize[dim]);
        input.setAttribute('aria-label', `${s.title} custom ${label.toLowerCase()} in inches`);
        fieldLabel.append(input);
        fields.append(fieldLabel);
      }
      sizeBox.append(fields);
    }
    li.append(swatch, text, controlsEl, sizeBox);
    return li;
  });
  if (!rows.length) rows.push(el('li', 'empty', series.length ? 'No matches.' : anime ? 'Enter a profile above to fill your DVD shelf.' : 'The shelf is empty. Add a series above.'));
  const scroll = listEl.scrollTop;
  listEl.replaceChildren(...rows);
  listEl.scrollTop = scroll;
}

function select(id, { reveal = false, focus = false } = {}) {
  selectedId = id;
  if (id && reveal && searchEl.value && !listEl.querySelector(`[data-id="${CSS.escape(id)}"]`)) searchEl.value = '';
  renderList();
  if (id && reveal) listEl.querySelector('.selected')?.scrollIntoView({ block: 'nearest' });
  if (id && focus) focusSeries(id);
}

listEl.addEventListener('click', (event) => {
  const row = event.target.closest('li[data-id]');
  if (!row) return;
  if (event.target.closest('.series-size')) return;
  const id = row.dataset.id;
  const act = event.target.closest('button')?.dataset.act;
  if (act === 'inc') changeCount(id, 1);
  else if (act === 'dec') changeCount(id, -1);
  else if (act === 'del') commit(series.filter((s) => s.id !== id));
  else {
    setSheet('peek'); // first, so the camera fits the series into the shelf left showing
    select(id, { focus: true });
  }
});

listEl.addEventListener('change', (event) => {
  const row = event.target.closest('li[data-id]');
  if (!row) return;
  const id = row.dataset.id;
  const target = event.target;
  if (target.matches('input[data-act="toggle-size"]')) {
    setSeriesBookSize(id, (prev) => ({ ...prev, enabled: target.checked }));
  } else if (target.matches('input[data-dim]')) {
    const dim = target.dataset.dim;
    setSeriesBookSize(id, (prev) => ({ ...prev, enabled: true, [dim]: target.value }));
  }
});

peekSeriesEl.addEventListener('click', (event) => {
  const act = event.target.closest('button')?.dataset.act;
  if (selectedId && act) changeCount(selectedId, act === 'inc' ? 1 : -1);
});

searchEl.addEventListener('input', renderList);

const layoutButtons = [...document.querySelectorAll('#layout-modes button')];
const layoutNoteEl = document.getElementById('layout-note');
const LAYOUT_NOTES = {
  standard: 'One row of upright books per shelf.',
  efficient: (stacks) =>
    `Two rows deep, the back row raised on risers so it shows${stacks ? ', flat stacks on top of it' : ', no books lying on top of each other'}.`,
  dense: 'Two rows deep with flat stacks on top of both. Holds the most, but the back row is hidden.',
  free: 'Drag a book or figure to any spot on any shelf or onto the top of a bookcase. While dragging, scroll, press ↑ / ↓, or hold Shift and move the pointer to push it back or pull it forward. Tap R, T or F for a quarter turn, hold them to spin smoothly, press Q or E for 15° turns, or press A for the 3D angle rings. Double-click stands a book back up, and right-click picks its whole series. An upright book with nothing to lean on falls over.',
  freeTouch: 'Drag a book or figure to any spot on any shelf or onto the top of a bookcase. Tap a book to inspect it in 3D, or tap 360° Angle to rotate it on the shelf with the rings or angle ruler. Use Stand up, Push back, Pull forward, or Move whole series from the bar. An upright book with nothing to lean on falls over.',
};
const freeTools = document.getElementById('free-tools');
const removeCaseEl = document.getElementById('remove-case');
const togetherEl = document.getElementById('together');
const togetherSelect = document.getElementById('together-mode');
const orderByEl = document.getElementById('order-by');
const orderSelect = document.getElementById('order-mode');
const stacksEl = document.getElementById('stacks');
const stacksInput = document.getElementById('stacks-on');
stacksInput.checked = efficientStacks;
stacksInput.addEventListener('change', () => {
  efficientStacks = stacksInput.checked;
  localStorage.setItem(STACKS_KEY, efficientStacks ? 'on' : 'off');
  syncScene();
  overview(false);
});
togetherSelect.value = keepTogether;
togetherSelect.addEventListener('change', () => {
  keepTogether = TOGETHER_MODES.includes(togetherSelect.value) ? togetherSelect.value : 'off';
  localStorage.setItem(TOGETHER_KEY, keepTogether);
});

function setOrderBy(nextMode) {
  orderBy = normalizeOrderMode(nextMode);
  localStorage.setItem(ORDER_KEY, orderBy);
  orderSelect.value = orderBy;
  if (orderBy === 'mal') ensureMalRatings();
  if (layoutMode === 'free') {
    snapshot();
    apply(series, seedFree('standard'));
    overview(false);
  } else if (anime || layoutMode === 'standard') {
    renderList();
    syncScene();
    overview(false);
  } else {
    renderList();
    renderLayoutNote();
  }
}

orderSelect.value = orderBy;
orderSelect.addEventListener('change', () => setOrderBy(orderSelect.value));

function renderLayoutNote() {
  for (const button of layoutButtons) {
    const mode = button.dataset.mode;
    button.setAttribute('aria-pressed', String(mode === layoutMode));
    if (mode === 'free' && layoutMode !== 'free') {
      button.querySelector('small').textContent = 'placed by hand';
      continue;
    }
    const cases = mode === layoutMode ? layout.cases : computeLayout(series, mode).cases;
    button.querySelector('small').textContent = `${cases} bookcase${cases === 1 ? '' : 's'}`;
  }
  const picked = layoutMode === 'free' && series.find((s) => s.id === groupId);
  const touch = lastPointer === 'touch';
  const note = LAYOUT_NOTES[touch && layoutMode === 'free' ? 'freeTouch' : layoutMode];
  const letGo = touch ? 'Tap Move whole series again or Done to let go.' : 'Right-click it again or press Esc to let go.';
  layoutNoteEl.textContent = picked
    ? `Whole series picked: ${picked.title}. Drag any of its books to move all ${picked.count} together. ${letGo}`
    : typeof note === 'function'
      ? note(efficientStacks)
      : note;
  if (anime) layoutNoteEl.textContent = layoutNoteEl.textContent.replace(/\bbook(s?)\b/g, 'DVD$1');
  if (orderBy === 'mal' && isOrderableLayout(layoutMode) && malPending > 0) {
    layoutNoteEl.textContent += ` Fetching MyAnimeList ratings (${malPending} remaining)…`;
  }
  freeTools.hidden = layoutMode !== 'free';
  togetherEl.hidden = layoutMode !== 'free';
  orderByEl.hidden = !anime && !isOrderableLayout(layoutMode);
  orderSelect.value = orderBy;
  stacksEl.hidden = layoutMode !== 'efficient';
  removeCaseEl.disabled = layout.cases < 2 || !emptyCases().length;
  renderActions();
}

// Bookcases holding no books and no figures, wherever they are in the row.
function emptyCases() {
  const used = new Set();
  for (const slot of layout.slots) used.add(surface(slot.shelf).case);
  for (const f of figures) used.add(surface(f.shelf).case);
  const empty = [];
  for (let index = 0; index < layout.cases; index++) if (!used.has(index)) empty.push(index);
  return empty;
}

// Take out every empty bookcase and close the gaps, keeping at least one.
function removeEmptyCases() {
  const empty = new Set(emptyCases());
  const moved = new Map(); // old bookcase index -> new one
  for (let index = 0; index < layout.cases; index++) if (!empty.has(index)) moved.set(index, moved.size);
  const shift = (shelf) => shelfOf(moved.get(surface(shelf).case), surface(shelf).row);
  const books = {};
  for (const [key, p] of Object.entries(free.books)) books[key] = { ...p, shelf: shift(p.shelf) };
  apply(series, { cases: Math.max(1, moved.size), books }, dims, figures.map((f) => ({ ...f, shelf: shift(f.shelf) })));
}

freeTools.addEventListener('click', (event) => {
  const act = event.target.closest('button')?.id;
  if (!act || layoutMode !== 'free') return;
  snapshot();
  if (act === 'add-case') apply(series, { ...free, cases: layout.cases + 1 });
  else if (act === 'remove-case') removeEmptyCases();
  else apply(series, seedFree('standard')); // reset-places
  overview(false);
});

document.getElementById('layout-modes').addEventListener('click', (event) => {
  const mode = event.target.closest('button')?.dataset.mode;
  if (!mode || mode === layoutMode) return;
  if (layoutMode !== 'free') seedFrom = layoutMode;
  layoutMode = mode;
  localStorage.setItem(LAYOUT_KEY, layoutMode);
  if (poseSession) closePoseSession(false);
  if (inspectedKey) closeInspect();
  renderList();
  syncScene();
  overview(false);
});

// Bookcase size
const caseForm = document.getElementById('case-form');
const caseInputs = Object.fromEntries(
  Object.keys(DEFAULT_DIMS).map((name) => [name, document.getElementById(`case-${name}`)]),
);
const caseSummaryEl = document.getElementById('case-summary');
const caseNoteEl = document.getElementById('case-note');
const caseResetEl = document.getElementById('case-reset');
const caseEvenEl = document.getElementById('case-even');

function renderDims() {
  for (const [name, input] of Object.entries(caseInputs)) {
    input.value = dims[name];
    [input.min, input.max] = DIM_LIMITS[name];
  }
  const most = Math.min(DIM_LIMITS.shelves[1], maxShelves(dims.height));
  caseInputs.shelves.max = most;
  caseSummaryEl.textContent =
    `${dims.height} × ${dims.width} × ${dims.depth} in · ${dims.shelves} ${dims.shelves === 1 ? 'shelf' : 'shelves'}`;
  caseNoteEl.textContent =
    `Inches. Up to ${most} ${most === 1 ? 'shelf fits' : 'shelves fit'} at this height.` +
    ' Drag a shelf board in the scene to move it.' +
    (TWO_DEEP ? '' : ' Too shallow for a second row of books.');
  caseEvenEl.disabled = !dims.boards;
  caseResetEl.disabled = !dims.boards && Object.keys(DEFAULT_DIMS).every((name) => dims[name] === DEFAULT_DIMS[name]);
}

function changeDims(raw, fly = true) {
  let next = cleanDims({ ...dims, ...raw });
  // A new height or shelf count puts the boards back to even spacing.
  if (next.height !== dims.height || next.shelves !== dims.shelves) next = { ...next, boards: null };
  if (JSON.stringify(next) === JSON.stringify(dims)) {
    renderDims(); // put back anything that was typed out of range
    return;
  }
  snapshot();
  const oldShelves = SHELVES;
  dims = next;
  deriveCase();
  if (poseSession) closePoseSession(false);
  if (inspectedKey) closeInspect();
  const cases = layout.cases;
  const refit = refitFigures(oldShelves);
  figures = refit.figures;
  figureNotice = refit.lost
    ? refit.lost === 1
      ? '1 figure no longer fits anywhere and was removed. Undo brings it back.'
      : `${refit.lost} figures no longer fit anywhere and were removed. Undo brings them back.`
    : '';
  apply(series, refitFree(oldShelves));
  if (fly || layout.cases !== cases) overview(false); // keep every bookcase in view
}

caseForm.addEventListener('change', () => {
  const raw = {};
  for (const [name, input] of Object.entries(caseInputs)) {
    if (Number.isFinite(input.valueAsNumber)) raw[name] = input.valueAsNumber;
  }
  changeDims(raw);
});
caseForm.addEventListener('submit', (event) => event.preventDefault());
caseResetEl.addEventListener('click', () => changeDims({ ...DEFAULT_DIMS, boards: null }));
caseEvenEl.addEventListener('click', () => changeDims({ boards: null }, false));

// Figures
const figureForm = document.getElementById('figure-form');
const figureNameEl = document.getElementById('figure-name');
const figureSizeEl = document.getElementById('figure-size');
const figureListEl = document.getElementById('figure-list');
const figureCountEl = document.getElementById('figure-count');
const figureNoteEl = document.getElementById('figure-note');
let figureNotice = ''; // one-off message, such as a figure that found no shelf
for (const [key, size] of Object.entries(FIGURE_SIZES)) {
  const option = el('option', '', `${size.label} · ${Math.round(size.h * 10)} cm`);
  option.value = key;
  figureSizeEl.append(option);
}
figureSizeEl.value = '1/7';

function renderFigures() {
  figureCountEl.textContent = figures.length ? String(figures.length) : '';
  figureNoteEl.textContent = figureNotice || 'Drag a figure to move it. Books stay behind figures.';
  const rows = figures.map((f) => {
    const li = el('li');
    li.dataset.id = f.id;
    const dot = el('span', 'dot');
    dot.style.background = figureColors(f).hair;
    const remove = el('button', 'remove', '✕');
    remove.setAttribute('aria-label', `Remove ${f.name || 'figure'}`);
    li.append(dot, el('span', 'name', f.name || 'Figure'), el('span', 'size', FIGURE_SIZES[f.size].label), remove);
    return li;
  });
  figureListEl.replaceChildren(...rows);
}

figureForm.addEventListener('submit', (event) => {
  event.preventDefault();
  const size = figureSizeEl.value;
  const spot = findFigureSpot(figures, size);
  if (!spot) {
    const inches = (FIGURE_SIZES[size].h / INCH).toFixed(1);
    figureNotice = `No shelf has room for a ${FIGURE_SIZES[size].label} figure. It needs ${inches} in of height: move a shelf board or resize the bookcase.`;
    renderFigures();
    return;
  }
  figureNotice = '';
  const id = newId();
  setFigures([...figures, { id, name: figureNameEl.value.trim().replace(/\s+/g, ' ').slice(0, 80), size, ...spot }]);
  figureNameEl.value = '';
  setSheet('peek');
  focusFigure(id);
});

figureListEl.addEventListener('click', (event) => {
  const id = event.target.closest('li')?.dataset.id;
  if (!id) return;
  if (event.target.closest('button')) {
    figureNotice = '';
    setFigures(figures.filter((f) => f.id !== id));
  } else {
    setSheet('peek');
    focusFigure(id);
  }
});

document.getElementById('add-form').addEventListener('submit', (event) => {
  event.preventDefault();
  const titleEl = document.getElementById('add-title');
  const authorEl = document.getElementById('add-author');
  const countEl = document.getElementById('add-count');
  const title = titleEl.value.trim().replace(/\s+/g, ' ');
  const count = Math.max(1, Math.round(Number(countEl.value)) || 1);
  if (!title) return;

  // Adding a title that is already on the shelf adds volumes to it instead of duplicating it.
  const existing = series.find((s) => s.title.toLowerCase() === title.toLowerCase());
  const id = existing ? existing.id : newId();
  if (existing) changeCount(id, count);
  else {
    commit([...series, { id, title, author: authorEl.value, count }]);
    lookupCover(title);
  }

  titleEl.value = '';
  authorEl.value = '';
  countEl.value = '1';
  select(id, { reveal: true, focus: true });
  titleEl.focus();
});

undoEl.addEventListener('click', () => {
  if (!undoStack.length) return;
  const previous = undoStack.pop();
  figureNotice = '';
  apply(previous.series, previous.free, previous.dims, previous.figures);
});

document.getElementById('reset').addEventListener('click', () => {
  commit(anime ? [] : seed);
  overview(false);
});

document.getElementById('export').addEventListener('click', () => {
  const data = anime ? series : series.map(({ title, author, count, bookSize }) =>
    bookSize ? { title, author, count, bookSize } : { title, author, count },
  );
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a');
  link.href = url;
  link.download = anime ? 'anime-collection.json' : 'manga-collection.json';
  link.click();
  URL.revokeObjectURL(url);
});

const importFile = document.getElementById('import-file');
document.getElementById('import').addEventListener('click', () => importFile.click());
importFile.addEventListener('change', async () => {
  const file = importFile.files[0];
  importFile.value = '';
  if (!file) return;
  try {
    const items = normalize(JSON.parse(await file.text()));
    commit(items.map((item) => ({ ...item, id: newId() })));
    overview(false);
  } catch (err) {
    alert(`Could not import ${file.name}: ${err.message}`);
  }
});

if (anime) {
  document.body.classList.add('anime');
  document.title = document.querySelector('h1').textContent = 'Anime Shelf';
  const link = document.querySelector('#switch-shelf');
  link.href = location.pathname;
  link.textContent = 'Manga shelf';
  searchEl.placeholder = 'Search shows…';
  orderSelect.querySelector('[value=mal]').remove();
  orderSelect.add(new Option('Your rating', 'userRating'));
  orderSelect.add(new Option('Community rating', 'communityRating'));
  orderSelect.value = orderBy;
  document.querySelector('#order-mode option[value=count]').textContent = 'Number of DVDs';
  for (const node of document.querySelectorAll('#sheet-hint span, #hint span, #stacks')) {
    node.innerHTML = node.innerHTML.replace(/\bbook(s?)\b/g, 'DVD$1').replace(/ · <kbd>.*volume/, '');
  }
  const profile = document.querySelector('#profile');
  profile.hidden = false;
  if (sheetQuery.matches && !series.length) setSheet('open');
  const status = profile.querySelector('small');
  if (series.some(show => show.seasons.some(season => !('userRating' in season)))) {
    status.textContent = 'Reload your profile to add ratings. This replaces your current DVD shelf.';
  }
  profile.onsubmit = async event => {
    event.preventDefault();
    const name = profile.querySelector('input').value.trim();
    if (!name) return;
    const source = profile.querySelector('select').value;
    for (const field of profile.elements) field.disabled = true;
    status.textContent = 'Loading shows and cover art…';
    try {
      const shows = await fetchShows(source, name);
      if (!shows.length) {
        status.textContent = 'No TV or web series found. Planned shows are skipped.';
        return;
      }
      searchEl.value = '';
      commit(shows);
      overview(false);
      status.textContent = `Loaded ${name} from ${source}. Loading another profile replaces these DVDs.`;
      setSheet('peek');
    } catch (error) {
      status.textContent = error.message;
    } finally {
      for (const field of profile.elements) field.disabled = false;
    }
  };
}

const listImportEl = document.getElementById('list-import');
const listNoteEl = document.getElementById('list-import-note');
const listFormEl = document.getElementById('list-import-form');
const listUserEl = document.getElementById('list-import-user');
const malFileEl = document.getElementById('mal-file');
const listButtons = [...listImportEl.querySelectorAll('button')];
const MAX_COVER_LOOKUPS = 20;

// A search guess can be a different series (Kaiju No. 8 finds its spin-off), so only curated
// covers and list-import covers may fold entries together.
const exactCoverId = (s) => {
  const k = titleKey(s.title);
  return seedCovers[k]?.id ?? (lookedUp[k]?.exact ? lookedUp[k].id : undefined);
};

async function importList(source, load) {
  listButtons.forEach((b) => (b.disabled = true));
  listNoteEl.textContent = 'Loading…';
  try {
    const entries = await load();
    if (!entries.length) {
      listNoteEl.textContent = `No series to import from that ${source} list. Plan to read entries and light novels are skipped.`;
      return;
    }
    const { next, covers, added, updated } = mergeImport(series, entries, {
      titleKey,
      coverId: exactCoverId,
      newId,
      maxCount: MAX_COUNT,
    });
    // The list already carries covers, so asking AniList about each title again would only
    // run into its rate limit.
    let coversWritten = false;
    for (const { title, cover } of covers) {
      const k = titleKey(title);
      if (seedCovers[k] || lookedUp[k]?.exact) continue;
      lookedUp[k] = { ...cover, exact: true };
      coversWritten = true;
    }
    if (coversWritten) localStorage.setItem(COVER_CACHE_KEY, JSON.stringify(lookedUp));
    if (!added && !updated) {
      if (coversWritten) {
        renderList();
        syncScene();
      }
      listNoteEl.textContent = `Nothing new: everything in your ${source} list is already in the collection.`;
      return;
    }
    const known = new Set(series.map((s) => s.id));
    commit(next);
    overview(false);
    const bare = next.filter((s) => !known.has(s.id) && !coverOf(s));
    if (bare.length <= MAX_COVER_LOOKUPS) {
      (async () => {
        for (const s of bare) await lookupCover(s.title);
      })();
    }
    listNoteEl.textContent = `Added ${added} series and updated ${updated} from ${source}. Plan to read entries and light novels were skipped.`;
  } catch (err) {
    listNoteEl.textContent = err.message || 'Import failed.';
  } finally {
    listButtons.forEach((b) => (b.disabled = false));
  }
}

listFormEl.addEventListener('submit', (event) => {
  event.preventDefault();
  const name = listUserEl.value.trim();
  if (name) importList('AniList', () => fetchAniList(name));
});

document.getElementById('mal-import').addEventListener('click', () => malFileEl.click());
malFileEl.addEventListener('change', () => {
  const file = malFileEl.files[0];
  malFileEl.value = '';
  if (file) importList('MyAnimeList', () => parseMalExport(file));
});

const HOLD_SPIN_MS = 180;
const HOLD_SPIN_SPEED = Math.PI / 2;

function updateHeldSpin(dt) {
  if (!heldSpin) return;
  if (performance.now() - heldSpin.startTime < HOLD_SPIN_MS) return;
  heldSpin.spinning = true;
  heldSpin.angle += HOLD_SPIN_SPEED * dt;

  if (heldSpin.targetKind === 'drag') {
    if (!drag) {
      heldSpin = null;
      hideAngleHud();
      return;
    }
    const rawQ = rotateWorldAxis(heldSpin.originQ, heldSpin.axis, heldSpin.angle);
    const nextQ = shiftHeld ? rawQ : snapPoseDetent(rawQ, heldSpin.axis);
    const before = drag.q;
    drag.q = nextQ;
    if (updateDrag()) {
      layBadge(drag.mesh, drag.slot.look, drag.q);
      showAngleHud(heldSpin.axis, drag.q, { blocked: false, willTip: false });
    } else {
      drag.q = before;
      showAngleHud(heldSpin.axis, drag.q, { blocked: true, stoppedBy: 'neighbour', willTip: false });
    }
    return;
  }

  const mesh = books.get(heldSpin.slot.key);
  if (!mesh || layoutMode !== 'free') {
    heldSpin = null;
    hideAngleHud();
    return;
  }
  const slot = mesh.userData.slot;
  const rawQ = rotateWorldAxis(heldSpin.originPose.q, heldSpin.axis, heldSpin.angle);
  const nextQ = shiftHeld ? rawQ : snapPoseDetent(rawQ, heldSpin.axis);
  const others = physics.bodiesIn(free.books, slot.shelf, slot.key);
  const res = physics.fitRotation(slot.shelf, others, slot.look, heldSpin.originPose, nextQ);
  const pos = worldPosForSpot(slot.shelf, res.x, res.y, res.z);
  heldSpin.preview = { ...res, shelf: slot.shelf, position: pos };
  layBadge(mesh, slot.look, res.q);
  showAngleHud(heldSpin.axis, res.q, res);
  if (poseSession && poseSession.key === slot.key) {
    gizmo.sync(pos, gizmoRadiusFor(slot), { activeAxis: heldSpin.axis, blocked: res.blocked });
    updateAngleStripReadout(res.q);
  }
}

function finishHeldSpin(commit) {
  if (!heldSpin) return;
  const spin = heldSpin;
  heldSpin = null;

  if (!spin.spinning) {
    if (!commit) return;
    if (spin.targetKind === 'drag' && drag) {
      const before = drag.q;
      drag.q = quarterTurn(before, spin.axis);
      if (updateDrag()) layBadge(drag.mesh, drag.slot.look, drag.q);
      else drag.q = before;
    } else if (spin.targetKind === 'shelf') {
      const slot = books.get(spin.slot.key)?.userData.slot;
      if (slot) turnInPlace(slot, spin.axis);
    }
    return;
  }

  if (spin.targetKind === 'shelf') {
    const mesh = books.get(spin.slot.key);
    const slot = mesh?.userData.slot;
    if (commit && slot && spin.preview) {
      mesh.userData.eased = true;
      moveBook(slot, spin.preview);
      const updated = books.get(spin.slot.key)?.userData.slot;
      if (poseSession && poseSession.key === spin.slot.key && updated) {
        gizmo.sync(updated.position, gizmoRadiusFor(updated), { activeAxis: null, blocked: false });
        updateAngleStripReadout(updated.q);
      }
      if (spin.preview.blocked || spin.preview.willTip) flashAngleHud(spin.axis, spin.preview.q, spin.preview);
      else hideAngleHud();
    } else {
      if (mesh && slot) layBadge(mesh, slot.look, slot.q);
      if (poseSession && poseSession.key === spin.slot.key && slot) {
        gizmo.sync(slot.position, gizmoRadiusFor(slot), { activeAxis: null, blocked: false });
        updateAngleStripReadout(slot.q);
      }
      hideAngleHud();
    }
  } else {
    hideAngleHud();
  }
}

function depthKey(event, d) {
  const dz = KEY_DEPTH[event.key];
  if (!dz) return false;
  event.preventDefault();
  nudgeDepth(d, dz);
  return true;
}

window.addEventListener('blur', () => {
  shiftHeld = false;
  if (heldSpin) finishHeldSpin(false);
});

window.addEventListener('keyup', (event) => {
  const lower = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  if (heldSpin && lower === heldSpin.keyChar) {
    finishHeldSpin(true);
    return;
  }
  if (event.key !== 'Shift') return;
  shiftHeld = false;
  if (figDrag?.moved && layoutMode === 'free') updateFigDrag();
  else if (drag?.moved) updateDrag();
});

window.addEventListener('keydown', (event) => {
  if (event.key === 'Shift') shiftHeld = true;
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (event.target.closest('input, textarea, select')) return;

  const lower = event.key.length === 1 ? event.key.toLowerCase() : event.key;
  const turnAxis = KEY_TURNS[lower];

  if (gizmoDrag) {
    if (event.key === 'Escape') endGizmoDrag(false);
    return;
  }
  if (shelfDrag) {
    if (event.key === 'Escape') endShelfDrag(false);
    return;
  }
  if (figDrag) {
    if (event.key === 'Escape') endFigDrag();
    else if (layoutMode === 'free') {
      if (depthKey(event, figDrag)) figDrag.moved = true;
      if (figDrag.moved && (event.key === 'Shift' || event.key.startsWith('Arrow'))) updateFigDrag();
    }
    return;
  }
  if (drag) {
    if (event.key === 'Escape') endDrag();
    else if (depthKey(event, drag)) {
      if (!drag.moved) startMoving();
      updateDrag();
    } else if (event.key === 'Shift' && drag.moved) updateDrag();
    else if (lower === 'q' || lower === 'e') {
      if (!drag.moved) startMoving();
      const before = drag.q;
      drag.q = rotateWorldAxis(before, 1, THREE.MathUtils.degToRad(lower === 'q' ? -15 : 15));
      if (updateDrag()) {
        layBadge(drag.mesh, drag.slot.look, drag.q);
        flashAngleHud(1, drag.q, { blocked: false, willTip: false });
      } else {
        drag.q = before;
        flashAngleHud(1, drag.q, { blocked: true, stoppedBy: 'neighbour', willTip: false });
      }
    } else if (turnAxis !== undefined) {
      if (event.repeat || heldSpin) return;
      if (!drag.moved) startMoving();
      heldSpin = {
        keyChar: lower,
        axis: turnAxis,
        targetKind: 'drag',
        slot: drag.slot,
        mesh: drag.mesh,
        originQ: drag.q,
        startTime: performance.now(),
        spinning: false,
        angle: 0,
        preview: null,
      };
    }
    return;
  }

  if (inspectedKey) {
    const step15 = THREE.MathUtils.degToRad(15);
    if (event.key === 'Escape') {
      closeInspect();
      return;
    }
    if (event.key === 'ArrowLeft') { event.preventDefault(); rotateInspectStep(1, -step15); return; }
    if (event.key === 'ArrowRight') { event.preventDefault(); rotateInspectStep(1, step15); return; }
    if (event.key === 'ArrowUp') { event.preventDefault(); rotateInspectStep(0, -step15); return; }
    if (event.key === 'ArrowDown') { event.preventDefault(); rotateInspectStep(0, step15); return; }
    if (lower === 'q') { rotateInspectStep(2, -step15); return; }
    if (lower === 'e') { rotateInspectStep(2, step15); return; }
    if (turnAxis !== undefined) { rotateInspectStep(turnAxis, Math.PI / 2); return; }
    if (event.key === '1') { setInspectPreset('front'); return; }
    if (event.key === '2') { setInspectPreset('spine'); return; }
    if (event.key === '3') { setInspectPreset('back'); return; }
    if (event.key === '4') { setInspectPreset('top'); return; }
    if (event.key === '0') { setInspectPreset('reset'); return; }
  }

  if (layoutMode === 'free') {
    if (lower === 'a' && !event.repeat) {
      if (poseSession) {
        if (hovered && hovered.userData.slot.key !== poseSession.key) openPoseSession(hovered.userData.slot);
        else closePoseSession(false);
      } else if (hovered) {
        openPoseSession(hovered.userData.slot);
      }
      return;
    }
    if (poseSession && event.key === '0') {
      standUp(poseSession.mesh.userData.slot);
      renderActions();
      return;
    }
    if ((lower === 'q' || lower === 'e') && (poseSession || hovered)) {
      const targetMesh = poseSession?.mesh ?? hovered;
      nudgeYawInPlace(targetMesh.userData.slot, lower === 'q' ? -15 : 15);
      return;
    }
    if (turnAxis !== undefined && (poseSession || hovered)) {
      if (event.repeat || heldSpin) return;
      const targetMesh = poseSession?.mesh ?? hovered;
      const slot = targetMesh.userData.slot;
      heldSpin = {
        keyChar: lower,
        axis: turnAxis,
        targetKind: 'shelf',
        slot,
        mesh: targetMesh,
        originPose: { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q },
        startTime: performance.now(),
        spinning: false,
        angle: 0,
        preview: null,
      };
      return;
    }
  }

  if (event.key === 'Escape') {
    if (heldSpin) {
      finishHeldSpin(false);
      return;
    }
    if (poseSession) {
      closePoseSession(true);
      return;
    }
    if (inspectedKey) closeInspect();
    groupId = null;
    actionTarget = null;
    select(null);
    renderLayoutNote();
  }
  if (!selectedId) return;
  if (event.key === '+' || event.key === '=') changeCount(selectedId, 1);
  if (event.key === '-' || event.key === '_') changeCount(selectedId, -1);
});

// ---------------------------------------------------------------------------
// Render loop
// ---------------------------------------------------------------------------

const clock = new THREE.Clock();
const goal = new THREE.Vector3();
const _targetQuat = new THREE.Quaternion();
const _spinStep = new THREE.Quaternion();

const GRAVITY = 60; // units per second squared; a unit is 10 cm
const BOUNCE = 0.25; // how much speed a landing keeps
const BOUNCE_MIN = 0.8; // a bounce slower than this is not one
const HOVER = 0.25; // how far a book in hand floats above where it would rest
const TOPPLE = 40; // how fast a book falling over speeds up its turn, in radians per second squared

// Move a book to the height it rests at. Up and sideways keep the ease; down is a fall with a
// bounce or two. The velocity lives on the mesh so it survives syncScene.
function dropTo(mesh, goalY, dt, ease) {
  const { position } = mesh;
  let vy = mesh.userData.vy ?? 0;
  if (goalY > position.y + 1e-4 || (!vy && goalY > position.y - 1e-4)) {
    mesh.userData.vy = 0;
    position.y += (goalY - position.y) * ease;
    return;
  }
  vy -= GRAVITY * dt;
  position.y += vy * dt;
  if (position.y <= goalY) {
    position.y = goalY;
    vy = -vy * BOUNCE;
    if (vy < BOUNCE_MIN) vy = 0;
  }
  mesh.userData.vy = vy;
}

function turnTo(mesh, target, easing, dt, ease) {
  const data = mesh.userData;
  if (easing) data.eased = true;
  if (data.eased) {
    mesh.quaternion.slerp(target, ease);
    data.spin = 0;
    if (!easing && mesh.quaternion.angleTo(target) < 0.02) {
      mesh.quaternion.copy(target);
      data.eased = false;
    }
    return;
  }
  if (mesh.quaternion.angleTo(target) < 1e-4) {
    mesh.quaternion.copy(target);
    data.spin = 0;
    return;
  }
  data.spin = (data.spin ?? 0) + TOPPLE * dt;
  mesh.quaternion.rotateTowards(target, data.spin * dt);
}

function tick() {
  const dt = Math.min(clock.getDelta(), 0.1);
  const ease = 1 - Math.exp(-dt * 10);
  const fastFollow = 1 - Math.exp(-dt * 30);

  if (heldSpin) updateHeldSpin(dt);

  if (inspectedKey && !inspectDrag) {
    const inspMesh = books.get(inspectedKey);
    if (inspectTargetQuat) {
      inspectQuat.slerp(inspectTargetQuat, ease);
      if (inspectQuat.angleTo(inspectTargetQuat) < 0.004) {
        inspectQuat.copy(inspectTargetQuat);
        inspectTargetQuat = null;
      }
      if (inspMesh) layBadge(inspMesh, inspMesh.userData.slot.look, tupleFromQuat(inspectQuat));
    } else if (inspectSpin.omega > 1e-4) {
      _spinStep.setFromAxisAngle(inspectSpin.axis, inspectSpin.omega * dt);
      inspectQuat.premultiply(_spinStep).normalize();
      inspectSpin.omega *= Math.exp(-8 * dt);
      if (inspectSpin.omega < 1e-3) inspectSpin.omega = 0;
      if (inspMesh) layBadge(inspMesh, inspMesh.userData.slot.look, tupleFromQuat(inspectQuat));
    }
  }

  const activePreview =
    (poseSession?.preview && { key: poseSession.key, spot: poseSession.preview }) ||
    (heldSpin?.targetKind === 'shelf' && heldSpin.preview && { key: heldSpin.slot.key, spot: heldSpin.preview }) ||
    null;

  for (const mesh of bookGroup.children) {
    const { slot } = mesh.userData;
    const held = drag && drag.mesh === mesh && drag.moved && drag.spot ? drag.spot : null;
    const previewing = !held && activePreview && activePreview.key === slot.key ? activePreview.spot : null;
    goal.copy(held ? held.position : previewing ? previewing.position : slot.position);

    const pushed =
      (drag && drag.moved && drag.spot && drag.spot.pushed?.[slot.key]) ||
      (activePreview && activePreview.spot.pushed?.[slot.key]);
    if (pushed) goal.x += pushed.x - slot.x;

    const inspected = slot.key === inspectedKey;
    const posed = Boolean(poseSession && poseSession.key === slot.key);
    if (held) {
      goal.z += 0.1;
      goal.y += HOVER;
    } else if (inspected) {
      goal.z = INSPECT_Z;
    } else if (!previewing && !posed && slot.pullable) {
      if (mesh === hovered) goal.z += 0.45;
      else if (slot.series.id === selectedId) goal.z += 0.2;
    }

    const follow = held || previewing ? fastFollow : ease;
    mesh.position.x += (goal.x - mesh.position.x) * follow;
    mesh.position.z += (goal.z - mesh.position.z) * follow;
    if (held || previewing) {
      mesh.userData.vy = 0;
      mesh.position.y += (goal.y - mesh.position.y) * follow;
    } else {
      dropTo(mesh, goal.y, dt, ease);
    }

    const easingTurn = Boolean(held || inspected || previewing || posed);
    const turnEase = (inspectDrag && inspected) || held || previewing ? fastFollow : ease;
    if (inspected && !held) {
      _targetQuat.copy(inspectQuat);
    } else {
      quatFromTuple(held ? held.q : previewing ? previewing.q : slot.q, _targetQuat);
    }
    turnTo(mesh, _targetQuat, easingTurn, dt, turnEase);
  }

  for (const group of figureGroup.children) {
    const held = figDrag && figDrag.group === group && figDrag.moved && figDrag.spot;
    group.position.lerp(held ? figDrag.spot.position : group.userData.position, held ? fastFollow : ease);
  }

  if (cameraGoal) {
    const camEase = 1 - Math.exp(-dt * 5);
    camera.position.lerp(cameraGoal.position, camEase);
    controls.target.lerp(cameraGoal.target, camEase);
    if (camera.position.distanceTo(cameraGoal.position) < 0.01) cameraGoal = null;
  }

  controls.update();
  renderer.render(scene, camera);
  requestAnimationFrame(tick);
}

resize();
renderList();
renderDims();
renderFigures();
syncScene();
if (orderBy === 'mal') ensureMalRatings();
overview(true);
tick();

// Handy for poking at the scene from the console.
window.__shelf = {
  get series() { return series; },
  get layout() { return layout; },
  books,
  layoutFor: (mode) => computeLayout(series, mode),
  get free() { return free; },
  resolveDepth: (key, shelf, x, wantZ, rot = 0) => {
    const look = lookById.get(seriesIdOf(key));
    return look ? physics.resolveDepth(shelf, physics.bodiesIn(free.books, shelf, key), look, x, wantZ, coercePose(rot)) : null;
  },
  dropSpot: (key, shelf, x, z, rot = 0, drag = false) => {
    const look = lookById.get(seriesIdOf(key));
    if (!look) return null;
    const bodies = physics.bodiesIn(free.books, shelf, key);
    const q = coercePose(rot);
    return drag ? physics.placeSpot(shelf, bodies, look, x, z, q) : physics.dropSpot(shelf, bodies, look, x, z, q);
  },
  moveBook: (key, shelf, x, z, rot = 0) => {
    const slot = layout.slots.find((item) => item.key === key);
    const spot = slot && window.__shelf.dropSpot(key, shelf, x, z, rot);
    if (spot) moveBook(slot, { ...spot, shelf });
    return spot;
  },
  camera,
  dropBook: (key, shelf, x, z, rot = 0) => {
    const slot = layout.slots.find((item) => item.key === key);
    const spot = slot && physics.placeSpot(shelf, physics.bodiesIn(free.books, shelf, key), slot.look, x, z, coercePose(rot));
    if (spot) dropBook(slot, { ...spot, shelf });
    return spot;
  },
  rotateBook: (key, rot, opts = {}) => {
    const slot = layout.slots.find((item) => item.key === key);
    if (!slot) return null;
    const targetQ = coercePose(rot);
    const res = physics.fitRotation(
      slot.shelf,
      physics.bodiesIn(free.books, slot.shelf, slot.key),
      slot.look,
      { shelf: slot.shelf, x: slot.x, y: slot.y, z: slot.z, q: slot.q },
      targetQ,
      opts,
    );
    if (opts.commit !== false) {
      const mesh = books.get(key);
      if (mesh) mesh.userData.eased = true;
      moveBook(slot, { ...res, shelf: slot.shelf });
    }
    return res;
  },
  poseOf: (key) => {
    const slot = layout.slots.find((item) => item.key === key);
    if (!slot) return null;
    return {
      q: slot.q,
      euler: poseToEuler(slot.q),
      cardinal: isCardinal(slot.q),
      shelf: slot.shelf,
      x: slot.x,
      y: slot.y,
      z: slot.z,
    };
  },
  poseFromEuler,
  poseToEuler,
  inspect: (key, rot) => {
    if (!key) {
      closeInspect();
      return null;
    }
    const slot = layout.slots.find((item) => item.key === key);
    if (!slot) return null;
    openInspect(slot);
    if (rot !== undefined) {
      quatFromTuple(coercePose(rot), inspectQuat);
      const mesh = books.get(key);
      if (mesh) layBadge(mesh, slot.look, tupleFromQuat(inspectQuat));
    }
    return tupleFromQuat(inspectQuat);
  },
  openGizmo: (key) => {
    const slot = layout.slots.find((item) => item.key === key);
    if (!slot || layoutMode !== 'free') return false;
    openPoseSession(slot);
    return true;
  },
  closeGizmo: () => closePoseSession(false),
  obbCollides: (keyA, keyB) => {
    const a = layout.slots.find((item) => item.key === keyA);
    const b = layout.slots.find((item) => item.key === keyB);
    if (!a || !b || a.shelf !== b.shelf) return false;
    const obbA = makeOBB(a.key, a.shelf, a.x, a.y, a.z, a.q, [a.look.thickness / 2, a.look.height / 2, a.look.depth / 2]);
    const obbB = makeOBB(b.key, b.shelf, b.x, b.y, b.z, b.q, [b.look.thickness / 2, b.look.height / 2, b.look.depth / 2]);
    return obbIntersects(obbA, obbB);
  },
  standUp: (key) => standUp(layout.slots.find((item) => item.key === key)),
  pickSeries: (id) => { groupId = id; },
  setTogether: (mode) => { keepTogether = mode; },
  get orderBy() { return orderBy; },
  setOrderBy,
  get dims() { return dims; },
  get figures() { return figures; },
  sizes: FIGURE_SIZES,
  addFigure: (name, size) => {
    const spot = findFigureSpot(figures, size);
    if (spot) setFigures([...figures, { id: newId(), name, size, ...spot }]);
    return spot;
  },
  moveFigure,
  setDims: (raw) => changeDims(raw),
  setBookSize: (id, raw) => setSeriesBookSize(id, (prev) => ({ ...prev, ...raw })),
  turns: TURNS,
  get limits() { return { SHELF_W, CASE_W, CASE_H, TOP_CLEAR, BOOK_D, CASE_D, BOOK_Z, SHELVES, TWO_DEEP, clears: ROW_CLEAR, floors: ROW_FLOOR }; },
  overhung: () => {
    const shelves = new Set(Object.values(free.books).map((p) => p.shelf));
    return [...shelves].flatMap((shelf) => physics.overhung(physics.bodiesIn(free.books, shelf)).map((f) => f.body.key));
  },
  unstable: () => {
    const shelves = new Set(Object.values(free.books).map((p) => p.shelf));
    return [...shelves].flatMap((shelf) => physics.unstable(physics.bodiesIn(free.books, shelf), surface(shelf)).map((f) => f.body.key));
  },
};
