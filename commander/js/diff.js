// @ts-check
import { encodeText } from "./text.js";
/**
 * Két szöveg összehasonlítása soronként. Előbb a mindkettőben egyszer előforduló sorok adják a vázat (patience diff), és csak
 * a köztük lévő darabokat veti össze a lassabb, de pontos módszer (Myers). Így a nagy fájl is gyors, és az áthelyezett zárójelek
 * nem keverik össze a függvényeket.
 * @typedef {"same" | "changed" | "left" | "right"} Kind left: csak a bal oldalon van
 * @typedef {{ left: number, right: number, kind: Kind }} Row a sorok sorszáma, vagy -1
 * @typedef {[from: number, to: number]} Range
 */

const MOST_STEPS = 1500; // ennyi eltérésnél többet egy darabon belül már nem keres pontosan
const MOST_PAIRS = 200000; // a hasonló sorok párosításának összes összevetése
const ALIKE = 0.35;
const TOKENS = 3000;

/** @param {string[]} a @param {string[]} b @returns {[Int32Array, Int32Array]} az egyforma szövegek egyforma számok */
function intern(a, b) {
  const ids = /** @type {Map<string, number>} */ (new Map());
  const convert = (/** @type {string[]} */ list) => Int32Array.from(list, (text) => {
    const id = ids.get(text) ?? ids.size;
    ids.set(text, id);
    return id;
  });
  return [convert(a), convert(b)];
}

/** Egy leghosszabb közös részsorozat (közelítően): melyik elem párja melyik, -1: nincs párja. @param {Int32Array} a @param {Int32Array} b */
function pair(a, b) {
  const pairs = new Int32Array(a.length).fill(-1);
  /** @type {[number, number, number, number][]} */
  const work = [[0, a.length, 0, b.length]];
  for (let part = work.pop(); part; part = work.pop()) {
    let [a0, a1, b0, b1] = part;
    while (a0 < a1 && b0 < b1 && a[a0] === b[b0]) pairs[a0++] = b0++;
    while (a0 < a1 && b0 < b1 && a[a1 - 1] === b[b1 - 1]) pairs[--a1] = --b1;
    if (a0 === a1 || b0 === b1) continue;
    const anchors = uniquePairs(a, b, a0, a1, b0, b1);
    if (!anchors.length) {
      shortestEdit(a, b, a0, a1, b0, b1, pairs);
      continue;
    }
    for (const [i, j] of anchors) {
      pairs[i] = j;
      work.push([a0, i, b0, j]);
      [a0, b0] = [i + 1, j + 1];
    }
    work.push([a0, a1, b0, b1]);
  }
  return pairs;
}

/**
 * A mindkét oldalon pontosan egyszer előforduló elemek közül a legtöbb, amelyik sorban van.
 * @param {Int32Array} a @param {Int32Array} b @param {number} a0 @param {number} a1 @param {number} b0 @param {number} b1
 * @returns {[number, number][]}
 */
function uniquePairs(a, b, a0, a1, b0, b1) {
  const MANY = -2;
  const inA = /** @type {Map<number, number>} */ (new Map());
  const inB = /** @type {Map<number, number>} */ (new Map());
  for (let i = a0; i < a1; i++) inA.set(a[i], inA.has(a[i]) ? MANY : i);
  for (let j = b0; j < b1; j++) if (inA.has(b[j])) inB.set(b[j], inB.has(b[j]) ? MANY : j);
  // A leghosszabb növekvő részsorozat, kupacokkal.
  /** @type {{ i: number, j: number, before: any }[]} */
  const piles = [];
  for (const [id, i] of inA) {
    const j = i === MANY ? undefined : inB.get(id);
    if (j === undefined || j === MANY) continue;
    let low = 0;
    let high = piles.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if (piles[middle].j < j) low = middle + 1;
      else high = middle;
    }
    piles[low] = { i, j, before: piles[low - 1] ?? null };
  }
  /** @type {[number, number][]} */
  const result = [];
  for (let at = piles[piles.length - 1] ?? null; at; at = at.before) result.push([at.i, at.j]);
  return result.reverse();
}

/**
 * Myers O(ND) módszere; ha túl sok az eltérés, a darab pár nélkül marad.
 * @param {Int32Array} a @param {Int32Array} b @param {number} a0 @param {number} a1 @param {number} b0 @param {number} b1 @param {Int32Array} pairs
 */
export function shortestEdit(a, b, a0, a1, b0, b1, pairs) {
  const n = a1 - a0;
  const m = b1 - b0;
  const most = Math.min(n + m, MOST_STEPS);
  const reach = new Int32Array(2 * most + 3);
  const middle = most + 1;
  /** @type {Int32Array[]} */
  const trace = [];
  for (let d = 0; d <= most; d++) {
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && reach[middle + k - 1] < reach[middle + k + 1]) ? reach[middle + k + 1] : reach[middle + k - 1] + 1;
      while (x < n && x - k < m && a[a0 + x] === b[b0 + x - k]) x++;
      reach[middle + k] = x;
      if (x < n || x - k < m) continue;
      for (let y = m, step = d; step >= 0; step--) { // vissza az elejére; a trace[step]: a step előtti állapot
        const last = step ? trace[step - 1] : null;
        const line = x - y;
        const at = (/** @type {number} */ k) => (last && Math.abs(k) <= step - 1 ? last[k + step - 1] : -1);
        const down = !last || line === -step || (line !== step && at(line - 1) < at(line + 1));
        const from = !last ? 0 : down ? at(line + 1) : at(line - 1);
        const start = !last ? 0 : down ? from : from + 1;
        while (x > start && y > 0) pairs[a0 + --x] = b0 + --y;
        if (!last) break;
        if (down) y--;
        else x--;
      }
      return;
    }
    trace.push(reach.slice(middle - d, middle + d + 1));
  }
}

/** @param {string} text @returns {Map<string, number>} */
function bigrams(text) {
  const found = new Map();
  const clean = text.trim().slice(0, 300);
  for (let i = 0; i < Math.max(1, clean.length - 1); i++) {
    const two = clean.slice(i, i + 2);
    found.set(two, (found.get(two) ?? 0) + 1);
  }
  return found;
}

/** 0: semmi közös, 1: egyforma. @param {Map<string, number>} a @param {Map<string, number>} b */
function alike(a, b) {
  let common = 0;
  let total = 0;
  for (const [two, count] of a) {
    common += Math.min(count, b.get(two) ?? 0);
    total += count;
  }
  for (const count of b.values()) total += count;
  return total ? (2 * common) / total : 1;
}

/**
 * Egy lecserélt darab sorai egymás mellé: a leginkább hasonlók, a köztük lévők pedig sorban.
 * @param {string[]} left @param {string[]} right @param {{ pairs: number }} budget @returns {[number, number][]} a párok
 */
function alignChanged(left, right, budget) {
  const [n, m] = [left.length, right.length];
  if (n * m > budget.pairs || (n === 1 && m === 1)) return [];
  budget.pairs -= n * m;
  const [a, b] = [left.map(bigrams), right.map(bigrams)];
  const width = m + 1;
  const best = new Float64Array((n + 1) * width);
  const score = new Float64Array(n * m);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      const value = alike(a[i], b[j]);
      score[i * m + j] = value >= ALIKE ? value : 0;
      best[i * width + j] = Math.max(best[(i + 1) * width + j], best[i * width + j + 1], score[i * m + j] ? score[i * m + j] + best[(i + 1) * width + j + 1] : 0);
    }
  }
  /** @type {[number, number][]} */
  const result = [];
  for (let i = 0, j = 0; i < n && j < m;) {
    const here = best[i * width + j];
    if (score[i * m + j] && here === score[i * m + j] + best[(i + 1) * width + j + 1]) result.push([i++, j++]);
    else if (here === best[(i + 1) * width + j]) i++;
    else j++;
  }
  return result;
}

/**
 * A két szöveg egymás mellé állított sorai.
 * @param {string[]} left @param {string[]} right @param {boolean} [ignoreSpace] a szóközök, tabok nem számítanak
 * @returns {Row[]}
 */
export function diffLines(left, right, ignoreSpace = false) {
  const plain = (/** @type {string[]} */ lines) => (ignoreSpace ? lines.map((line) => line.replace(/\s+/g, "")) : lines);
  const pairs = pair(...intern(plain(left), plain(right)));
  const budget = { pairs: MOST_PAIRS };
  /** @type {Row[]} */
  const rows = [];
  /** @param {number} i0 @param {number} i1 @param {number} j0 @param {number} j1 */
  const together = (i0, i1, j0, j1) => {
    for (; i0 < i1 && j0 < j1; i0++, j0++) rows.push({ left: i0, right: j0, kind: "changed" });
    for (; i0 < i1; i0++) rows.push({ left: i0, right: -1, kind: "left" });
    for (; j0 < j1; j0++) rows.push({ left: -1, right: j0, kind: "right" });
  };
  let [i, j] = [0, 0];
  for (let next = 0; next <= left.length; next++) {
    const end = next === left.length ? right.length : pairs[next];
    if (end < 0) continue;
    if (i < next && j < end) {
      let [a, b] = [i, j];
      for (const [x, y] of alignChanged(left.slice(i, next), right.slice(j, end), budget)) {
        together(a, i + x, b, j + y);
        rows.push({ left: i + x, right: j + y, kind: "changed" });
        [a, b] = [i + x + 1, j + y + 1];
      }
      together(a, next, b, end);
    } else together(i, next, j, end);
    if (next < left.length) rows.push({ left: next, right: end, kind: "same" });
    [i, j] = [next + 1, end + 1];
  }
  return rows;
}

/** Az egymás utáni eltérő sorok csoportjai. @param {Row[]} rows @returns {Range[]} */
export function hunksOf(rows) {
  /** @type {Range[]} */
  const hunks = [];
  rows.forEach(({ kind }, i) => {
    if (kind === "same") return;
    const last = hunks[hunks.length - 1];
    if (last?.[1] === i) last[1]++;
    else hunks.push([i, i + 1]);
  });
  return hunks;
}

/**
 * Egy megváltozott sor eltérő részei a két oldalon; ha alig van bennük közös, az egész sor.
 * @param {string} left @param {string} right @param {boolean} [ignoreSpace] @returns {[Range[], Range[]]}
 */
export function diffWords(left, right, ignoreSpace = false) {
  const split = (/** @type {string} */ line) => line.match(/[\p{L}\p{N}_]+|\s+|[^\p{L}\p{N}_\s]/gu) ?? [];
  const [a, b] = [split(left), split(right)];
  /** @type {[Range[], Range[]]} */
  const whole = [[[0, left.length]], [[0, right.length]]];
  if (a.length > TOKENS || b.length > TOKENS) return whole;
  const pairs = pair(...intern(a, b));
  const used = new Set(pairs);
  const ink = (/** @type {string[]} */ words) => words.reduce((sum, word) => sum + word.trim().length, 0);
  const common = ink(a.filter((_, i) => pairs[i] >= 0));
  if (common * 4 < Math.max(ink(a), ink(b))) return whole;
  /** @param {string[]} words @param {(i: number) => boolean} paired @returns {Range[]} */
  const ranges = (words, paired) => {
    /** @type {Range[]} */
    const list = [];
    let at = 0;
    words.forEach((word, i) => {
      if (!paired(i) && !(ignoreSpace && !word.trim())) {
        const last = list[list.length - 1];
        if (last?.[1] === at) last[1] += word.length;
        else list.push([at, at + word.length]);
      }
      at += word.length;
    });
    return list;
  };
  return [ranges(a, (i) => pairs[i] >= 0), ranges(b, (j) => used.has(j))];
}

/**
 * Egy fájl szövege, soronként a sorvéggel (az utolsóé hiányozhat). Ebből a fájl bájtra pontosan visszaírható.
 * @typedef {{ lines: string[], breaks: string[], encoding: "UTF-8" | "UTF-8 with BOM" | "windows-1250" }} Text
 */

/** null, ha nem szöveg. @param {Uint8Array} bytes @returns {Text | null} */
export function readText(bytes) {
  if (bytes.subarray(0, 65536).includes(0)) return null;
  /** @type {Text["encoding"]} */
  let encoding = "UTF-8";
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    if (text.startsWith("\ufeff")) {
      encoding = "UTF-8 with BOM";
      text = text.slice(1);
    }
  } catch {
    encoding = "windows-1250";
    text = new TextDecoder("windows-1250").decode(bytes);
  }
  const lines = text.split(/\r?\n/);
  const breaks = /** @type {string[]} */ (text.match(/\r?\n/g) ?? []);
  if (lines[lines.length - 1] === "") lines.pop();
  else breaks.push("");
  return { lines, breaks, encoding };
}

/** A fájl bájtjai; null, ha a kódolása nem ismeri valamelyik betűjét. @param {Text} text */
export const writeText = ({ lines, breaks, encoding }) =>
  encodeText((encoding === "UTF-8 with BOM" ? "\ufeff" : "") + lines.map((line, i) => line + breaks[i]).join(""), encoding === "windows-1250" ? encoding : "utf-8");

/** A sorvégek leírása; "", ha egy sincs. @param {Text} text */
export function endsOf({ breaks }) {
  const crlf = breaks.filter((end) => end === "\r\n").length;
  const all = breaks.filter((end) => end).length;
  if (!all) return "";
  return (crlf === all ? "CRLF" : crlf ? "mixed line ends" : "LF") + (breaks[breaks.length - 1] === "" ? ", no line end at the end" : "");
}

/** Ami a legtöbb sor végén van. @param {Text} text @returns {string} */
function usualBreak({ breaks }) {
  const ends = breaks.filter((end) => end);
  return !ends.length ? "" : ends.filter((end) => end === "\r\n").length * 2 >= ends.length ? "\r\n" : "\n";
}

/**
 * Egy eltérés átvétele: a másik oldal sorai kerülnek ide, az itteni sorvégekkel. A többi sor párosítása nem változik.
 * @param {Row[]} rows @param {{ left: Text, right: Text }} texts @param {Range} hunk @param {"left" | "right"} to
 * @returns {{ rows: Row[], text: Text }} az új sorok, és a megváltozott oldal szövege
 */
export function takeHunk(rows, texts, [start, end], to) {
  const from = to === "left" ? "right" : "left";
  const own = texts[to];
  const other = texts[from];
  const lines = (/** @type {"left" | "right"} */ side) => rows.slice(start, end).map((row) => row[side]).filter((line) => line >= 0);
  const [taken, removed] = [lines(from), lines(to)];
  const at = start ? rows[start - 1][to] + 1 : 0;
  const usual = usualBreak(own) || usualBreak(other) || "\n";

  const text = {
    encoding: own.encoding,
    lines: own.lines.slice(0, at).concat(taken.map((line) => other.lines[line]), own.lines.slice(at + removed.length)),
    breaks: own.breaks.slice(0, at).concat(taken.map((line) => other.breaks[line] && usual), own.breaks.slice(at + removed.length)),
  };
  // Sorvég csak a legvégén hiányozhat.
  for (const line of [at - 1, at + taken.length - 1]) if (line >= 0 && line < text.breaks.length - 1) text.breaks[line] ||= usual;

  const shift = taken.length - removed.length;
  const same = taken.map((line, i) => /** @type {Row} */ ({ ...{ left: at + i, right: at + i }, [from]: line, kind: "same" }));
  return { text, rows: rows.slice(0, start).concat(same, shift ? rows.slice(end).map((row) => (row[to] < 0 ? row : { ...row, [to]: row[to] + shift })) : rows.slice(end)) };
}
