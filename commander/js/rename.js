// @ts-check
import { readPart } from "./api.js";
import { baseName, dirName, joinPath } from "./paths.js";
/**
 * Ctrl+M: csoportos átnevezés, a Total Commander mintájának jeleivel. Itt a nevek kiszámítása van, az ellenőrzésük
 * és az átnevezések sorrendje; az ablak a renamer.js-ben, a végrehajtás az operations.js-ben.
 * @typedef {import("./files.js").Item} Item
 * @typedef {{ item: Item, name: string, ext: string, folder: string, parent: string }} Source a fájl saját neve, a mappája a panelhez képest
 * @typedef {object} Rules
 * @property {string} name @property {string} ext a minták
 * @property {string} find @property {string} replace @property {boolean} regex @property {boolean} matchCase
 * @property {"same" | "lower" | "upper" | "first" | "words"} letters
 * @property {number} start @property {number} step @property {number} digits
 * @typedef {{ from: string, to: string, note: string, bad: boolean }} Preview a régi és az új név a mappájukon belül
 * @typedef {{ from: string, to: string, dir: boolean }} Step teljes útvonalak
 */

/** @type {Rules} */
export const PLAIN = { name: "[N]", ext: "[E]", find: "", replace: "", regex: false, matchCase: false, letters: "same", start: 1, step: 1, digits: 1 };

/** @param {Item} item @param {string} base a panel mappája @returns {Source} */
export function sourceOf(item, base) {
  const full = baseName(item.fullName);
  const folder = item.fullName.slice(0, Math.max(0, item.fullName.lastIndexOf("/")));
  const dot = item.dir ? -1 : full.lastIndexOf(".");
  return {
    item, folder, parent: baseName(folder || base),
    name: dot > 0 ? full.slice(0, dot) : full, ext: dot > 0 ? full.slice(dot + 1) : "",
  };
}

/** Szól-e valamelyik jel a fénykép készítésének idejéről. @param {Rules} rules */
export const wantsPhotoDate = (rules) => /\[x[^\]]*\]/.test(rules.name + rules.ext);

const pad = (/** @type {number} */ n, width = 2) => String(n).padStart(width, "0");

/** "Y-M-D" → "2026-12-24" @param {string} letters @param {Date} date */
const dateText = (letters, date) => letters.replace(/[YyMDhms]/g, (letter) => {
  switch (letter) {
    case "Y": return pad(date.getFullYear(), 4);
    case "y": return pad(date.getFullYear() % 100);
    case "M": return pad(date.getMonth() + 1);
    case "D": return pad(date.getDate());
    case "h": return pad(date.getHours());
    case "m": return pad(date.getMinutes());
    default: return pad(date.getSeconds());
  }
});

/** A név része: "2-5" a 2.–5. betű, "3" a 3., "3-" a 3.-tól, "2,4" a 2.-tól 4 betű, "-5-" az utolsó 5. @param {string} text @param {string} range @returns {string | null} */
function part(text, range) {
  if (range === "") return text;
  const match = /^(-?\d+)(?:(-|,)(-?\d*))?$/.exec(range);
  if (!match || Number(match[1]) === 0) return null;
  const chars = [...text];
  const place = (/** @type {number} */ n) => (n < 0 ? Math.max(0, chars.length + n) : n - 1);
  const from = place(Number(match[1]));
  if (!match[2]) return chars[from] ?? "";
  if (match[3] === "" || match[3] === "-") return match[2] === "-" && match[3] === "" ? chars.slice(from).join("") : null;
  const second = Number(match[3]);
  if (match[2] === ",") return second < 0 ? null : chars.slice(from, from + second).join("");
  return chars.slice(from, place(second) + 1).join("");
}

class Unknown extends Error {}
class NoPhotoDate extends Error {}

/**
 * A minta kitöltése. @param {string} mask @param {Source} source @param {number} index hányadik a fájlok közt
 * @param {Rules} rules @param {Date | null | undefined} photo
 */
function fill(mask, source, index, rules, photo) {
  return mask.replace(/\[(\[|\]|[^\]]*)\]?/g, (whole, token) => {
    if (token === "[") return "[";
    if (!whole.endsWith("]")) throw new Unknown(whole);
    const kind = token[0];
    const rest = token.slice(1);
    let text = /** @type {string | null} */ (null);
    if (kind === "N") text = part(source.name, rest);
    else if (kind === "E") text = part(source.ext, rest);
    else if (kind === "P") text = part(source.parent, rest);
    else if (kind === "C") {
      const match = /^(-?\d+)?(?:\+(\d+))?(?::(\d+))?$/.exec(rest);
      if (match) {
        const value = Number(match[1] ?? rules.start) + index * Number(match[2] ?? rules.step);
        text = (value < 0 ? "-" : "") + pad(Math.abs(value), Math.min(20, Number(match[3] ?? rules.digits)));
      }
    } else if (/^x?[YyMDhms][YyMDhms\-_. ]*$/.test(token)) {
      if (kind !== "x") text = dateText(token, source.item.date);
      else if (photo) text = dateText(rest, photo);
      else throw new NoPhotoDate();
    }
    if (text === null) throw new Unknown(whole);
    return text;
  });
}

/** @param {string} text @param {Rules["letters"]} letters */
function applyLetters(text, letters) {
  const lower = text.toLocaleLowerCase("hu");
  if (letters === "lower") return lower;
  if (letters === "upper") return text.toLocaleUpperCase("hu");
  if (letters === "first") return lower.replace(/\p{L}/u, (char) => char.toLocaleUpperCase("hu"));
  if (letters === "words") return lower.replace(/(?<![\p{L}\p{N}'’])\p{L}/gu, (char) => char.toLocaleUpperCase("hu"));
  return text;
}

/** @param {Rules} rules @returns {(name: string) => string} */
function replacer(rules) {
  if (!rules.find) return (name) => name;
  const flags = rules.matchCase ? "gu" : "giu";
  if (rules.regex) {
    const pattern = new RegExp(rules.find, flags);
    return (name) => name.replace(pattern, rules.replace);
  }
  const pattern = new RegExp(rules.find.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&"), flags);
  return (name) => name.replace(pattern, () => rules.replace);
}

/**
 * Az új nevek. A photos-ban a fényképek ideje van, null, ha nincs bennük; ami hiányzik, azt még olvassuk.
 * @param {Source[]} sources @param {Rules} rules @param {Map<Item, Date | null>} photos
 * @returns {{ rows: Preview[], error: string }} az error az egész mintára vonatkozik
 */
export function newNames(sources, rules, photos) {
  let error = "";
  /** @type {(name: string) => string} */
  let replace = (name) => name;
  try {
    replace = replacer(rules);
  } catch {
    error = "Invalid regular expression";
  }
  const rows = sources.map((source, index) => {
    const from = source.ext ? `${source.name}.${source.ext}` : source.name;
    const photo = photos.get(source.item);
    try {
      let name = fill(rules.name, source, index, rules, photo);
      let ext = fill(rules.ext, source, index, rules, photo);
      if (rules.letters === "lower" || rules.letters === "upper") ext = applyLetters(ext, rules.letters);
      name = applyLetters(name, rules.letters);
      return { from, to: replace(ext ? `${name}.${ext}` : name), note: "", bad: false };
    } catch (problem) {
      if (problem instanceof NoPhotoDate) return { from, to: from, note: photo === null ? "no photo date" : "reading", bad: false };
      if (!(problem instanceof Unknown)) throw problem;
      error ||= `Unknown sign: ${problem.message}`;
      return { from, to: from, note: "", bad: false };
    }
  });
  return { rows, error };
}

/**
 * Megjelöli a hibás és az ütköző neveket.
 * @param {Source[]} sources @param {Preview[]} rows @param {Map<string, string[]>} existing mappánként minden ott lévő név
 * @param {{ windows: boolean }} system Windowson szigorúbbak a nevek, és nem számít a kis- és nagybetű
 */
export function checkNames(sources, rows, existing, { windows }) {
  const key = (/** @type {string} */ name) => (windows ? name.toLowerCase() : name);
  const same = (/** @type {number} */ i) => `${sources[i].folder}/${key(rows[i].to)}`;
  const counts = new Map();
  rows.forEach((_, i) => counts.set(same(i), (counts.get(same(i)) ?? 0) + 1));
  const leaving = new Set(rows.flatMap((row, i) => [`${sources[i].folder}/${key(row.from)}`]));
  const staying = new Set();
  for (const [folder, names] of existing) {
    for (const name of names) if (!leaving.has(`${folder}/${key(name)}`)) staying.add(`${folder}/${key(name)}`);
  }
  rows.forEach((row, i) => {
    const problem = nameProblem(row.to, windows) ||
      ((counts.get(same(i)) ?? 0) > 1 ? "same name twice" : staying.has(same(i)) ? "already exists" : "");
    if (!problem) return;
    if (row.to === row.from && problem !== "same name twice") return; // ami marad, az eddig is jó volt
    row.note = problem;
    row.bad = true;
  });
}

/** @param {string} name @param {boolean} windows */
function nameProblem(name, windows) {
  if (!name) return "empty name";
  if (name === "." || name === ".." || /[/\0-\x1f]/.test(name)) return "invalid name";
  if (new TextEncoder().encode(name).length > 255) return "too long";
  if (windows && (/[<>:"\\|?*]/.test(name) || /[. ]$/.test(name) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name))) return "invalid on Windows";
  return "";
}

/**
 * Az átnevezések olyan sorrendben, hogy mindig szabad legyen az új név: a.txt → b.txt előtt a b.txt → c.txt.
 * Ha körbeérnek (két fájl nevet cserél), az egyik közben átmeneti nevet kap. A mélyebben lévők előre kerülnek,
 * mert a mappájuk is kaphat új nevet.
 * @param {string} base @param {Source[]} sources @param {Preview[]} rows
 * @param {{ windows: boolean, recase: boolean }} system recase: a csak betűméretben eltérő név is átmeneti nevet kér
 * @returns {Step[]}
 */
export function planSteps(base, sources, rows, { windows, recase }) {
  const key = (/** @type {string} */ path) => (windows ? path.toLowerCase() : path);
  const wanted = sources.flatMap((source, i) => {
    if (rows[i].from === rows[i].to) return [];
    const folder = source.folder ? joinPath(base, source.folder) : base;
    return [{ from: joinPath(folder, rows[i].from), to: joinPath(folder, rows[i].to), dir: source.item.dir, depth: source.folder ? source.folder.split("/").length : 0 }];
  }).sort((a, b) => b.depth - a.depth);
  const pending = new Map(wanted.map((step) => [key(step.from), step]));
  /** @type {Step[]} */
  const steps = [];
  for (const first of wanted) {
    // A lánc: akinek a helyére a következő menne, az előbb megy el.
    const chain = [];
    for (let step = pending.has(key(first.from)) ? first : undefined; step; step = pending.get(key(step.to))) {
      chain.push(step);
      pending.delete(key(step.from));
    }
    if (!chain.length) continue;
    const last = chain[chain.length - 1];
    const loop = key(last.to) === key(first.from) && (chain.length > 1 || recase);
    const temporary = joinPath(dirName(last.from), temporaryName());
    if (loop) steps.push({ from: last.from, to: temporary, dir: last.dir });
    for (const { from, to, dir } of chain.reverse()) if (!loop || from !== last.from) steps.push({ from, to, dir });
    if (loop) steps.push({ from: temporary, to: last.to, dir: last.dir });
  }
  return steps;
}

const TEMPORARY = /^\.commander-rename-[0-9a-f]{12}$/;
export const isTemporary = (/** @type {string} */ path) => TEMPORARY.test(baseName(path));
const temporaryName = () => `.commander-rename-${Array.from(crypto.getRandomValues(new Uint8Array(6)), (byte) => pad16(byte)).join("")}`;
const pad16 = (/** @type {number} */ byte) => byte.toString(16).padStart(2, "0");

/** Visszafelé ugyanaz. @param {Step[]} steps @returns {Step[]} */
export const reversed = (steps) => steps.map(({ from, to, dir }) => ({ from: to, to: from, dir })).reverse();

/** Hol van most, ami itt volt. @param {string} path @param {Step[]} steps */
export function follow(path, steps) {
  for (const { from, to } of steps) if (path === from || path.startsWith(`${from}/`)) path = to + path.slice(from.length);
  return path;
}

// ------------------------------------------------------------------ A fényképek ideje

/** A készítés ideje a JPEG-fájl elejéből, vagy null. @param {Uint8Array} data @returns {Date | null} */
export function photoDate(data) {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
  try {
    if (view.getUint16(0) !== 0xffd8) return null;
    for (let at = 2; ;) {
      const marker = view.getUint16(at);
      if ((marker & 0xff00) !== 0xff00 || marker === 0xffda) return null;
      if (marker === 0xffe1 && view.getUint32(at + 4) === 0x45786966) return exifDate(view, at + 10);
      at += 2 + view.getUint16(at + 2);
    }
  } catch (error) {
    if (error instanceof RangeError) return null; // sérült vagy csonka
    throw error;
  }
}

/** @param {DataView} view @param {number} start a TIFF-fejléc helye */
function exifDate(view, start) {
  const little = view.getUint16(start) === 0x4949;
  const short = (/** @type {number} */ at) => view.getUint16(at, little);
  const long = (/** @type {number} */ at) => view.getUint32(at, little);
  /** @param {number} folder @param {number} tag @returns {number} a bejegyzés helye, vagy 0 */
  const entry = (folder, tag) => {
    for (let i = 0, count = short(folder); i < count; i++) if (short(folder + 2 + 12 * i) === tag) return folder + 2 + 12 * i;
    return 0;
  };
  const pointer = entry(start + long(start + 4), 0x8769);
  if (!pointer) return null;
  const folder = start + long(pointer + 8);
  for (const tag of [0x9003, 0x9004]) { // DateTimeOriginal, DateTimeDigitized
    const found = entry(folder, tag);
    if (!found) continue;
    const at = start + long(found + 8);
    let text = "";
    for (let i = 0; i < 19; i++) text += String.fromCharCode(view.getUint8(at + i));
    const match = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)$/.exec(text);
    if (!match || Number(match[1]) === 0) continue;
    const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
    return new Date(year, month - 1, day, hour, minute, second);
  }
  return null;
}

/** @param {string} path @returns {Promise<Date | null>} */
export async function readPhotoDate(path) {
  if (!/\.(jpe?g|jpe)$/i.test(path)) return null;
  return photoDate((await readPart(path, 0, 256 << 10)).data);
}
