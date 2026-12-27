// @ts-check
import { diffLines, diffWords, endsOf, hunksOf, readText, takeHunk } from "./diff.js";
import { isClick } from "./screen.js";
import { clamp, groupDigits, printCentered, shorten } from "./text.js";
/**
 * Két fájl egymás mellett, színezve, ami eltér bennük; az eltérések átvehetők egyik oldalról a másikra. Ami nem szöveg, annak a bájtjai.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./diff.js").Range} Range
 * @typedef {import("./diff.js").Text} Text
 * @typedef {{ path: string, data: Uint8Array, locked?: string }} Side locked: miért nem változtatható
 * @typedef {{ texts: [Text, Text], rows: import("./diff.js").Row[], hunks: Range[], current: number, top: number, ignoreSpace: boolean }} Step
 */

const TEXT = 0x1b;
const DIM = 0x17;
const CHANGED = 0x1e; // egy sor, amelyiknek van párja, de nem egyforma
const WORD = 0x30; // benne az eltérő rész
const LEFT = 0x4f; // csak a bal oldalon van
const RIGHT = 0x2f; // csak a jobb oldalon van
const STATUS = 0x30;
const STATUS_BRIGHT = 0x3f;

/** @type {Record<import("./diff.js").Kind, string>} */
const SIGNS = { same: "│", changed: "≠", left: "◄", right: "►" };

/** A két fájl bájtonként egyforma-e. @param {Uint8Array} a @param {Uint8Array} b */
export const sameBytes = (a, b) => a.length === b.length && a.every((byte, i) => byte === b[i]);

/** @param {string} line @returns {{ char: string, at: number }[]} képernyőcellánként, a tabokat kifejtve; at: a betű helye a sorban */
function cellsOf(line) {
  /** @type {{ char: string, at: number }[]} */
  const cells = [];
  let at = 0;
  for (const char of line) {
    if (char === "\t") {
      do cells.push({ char: " ", at });
      while (cells.length % 8);
    } else cells.push({ char: char < " " || char === "\x7f" ? "." : char, at });
    at += char.length;
  }
  return cells;
}

export class DiffView {
  #left; #right;
  /** @type {[Text, Text] | null} */
  #texts;
  #tags = ["", ""]; // amiben a két szöveg a sorokon kívül különbözik
  #ignoreSpace = false;
  /** @type {import("./diff.js").Row[]} */
  #rows = [];
  /** @type {Range[]} */
  #hunks = [];
  #current = -1; // amelyik eltérésre legutóbb ugrott
  #top = 0; #column = 0; #height = 20;
  #perRow = 0; // bájtok egy sorban, ha nem szöveg
  #words = /** @type {Map<number, [Range[], Range[]]>} */ (new Map());
  /** Az átvételek előtti állapotok. @type {Step[]} */
  #undo = [];
  /** Ami a fájlokban van; a szövegek sosem változnak, minden átvétel újat készít. @type {[Text, Text] | null} */
  #saved;

  /** @param {Side} left @param {Side} right */
  constructor(left, right) {
    this.#left = left;
    this.#right = right;
    const texts = [readText(left.data), readText(right.data)];
    this.#texts = this.#saved = texts[0] && texts[1] ? [texts[0], texts[1]] : null;
    this.#compare();
    this.#describe();
  }

  #describe() {
    const facts = this.#texts?.map((text) => [text.encoding, endsOf(text) || "one line"]);
    const different = facts ? [0, 1].filter((i) => facts[0][i] !== facts[1][i]) : [];
    this.#tags = [0, 1].map((side) => (facts && different.length ? ` [${different.map((i) => facts[side][i]).join(", ")}]` : ""));
  }

  get isText() {
    return this.#texts !== null;
  }

  get ignoreSpace() {
    return this.#ignoreSpace;
  }

  /** Kódolás és sorvégek, oldalanként, ha eltérnek. */
  get tags() {
    return this.#tags;
  }

  get count() {
    return this.#hunks.length;
  }

  #compare() {
    if (!this.#texts) return;
    const [a, b] = this.#texts;
    this.#rows = diffLines(a.lines, b.lines, this.#ignoreSpace);
    this.#hunks = hunksOf(this.#rows);
    this.#words.clear();
    this.#current = -1;
  }

  // -------------------------------------------------------------- Átvétel

  /** @param {number} side */
  modified(side) {
    return this.#texts?.[side] !== this.#saved?.[side];
  }

  get canUndo() {
    return this.#undo.length > 0;
  }

  /** Van-e mit átvenni erre az oldalra, és szabad-e. @param {number} side */
  canTake(side) {
    return this.#texts !== null && this.#hunks.length > 0 && !this.#sides[side].locked;
  }

  /** @param {number} side @returns {Text | null} */
  text(side) {
    return this.#texts?.[side] ?? null;
  }

  /** Elmentették. @param {number} side @param {Text} text ami a fájlba került: közben már változhatott, vagy más a kódolása */
  markSaved(side, text) {
    if (!this.#texts || !this.#saved) return;
    const put = (/** @type {[Text, Text]} */ [left, right]) => /** @type {[Text, Text]} */ (side ? [left, text] : [text, right]); // a visszavonás a régi párokat őrzi
    if (text.lines === this.#texts[side].lines) this.#texts = put(this.#texts);
    this.#saved = put(this.#saved);
    this.#describe();
  }

  /**
   * A kiemelt eltérés sorai a másik oldalról, és tovább a következőre.
   * @param {0 | 1} side ami megváltozik @returns {string} miért nem lehet; "" ha megtörtént, vagy nincs mit
   */
  take(side) {
    const hunk = this.#hunks[this.#current];
    if (!this.#texts || !hunk) return "";
    if (hunk[1] <= this.#top || hunk[0] >= this.#top + this.#height) { // amit nem lát, azt ne írja át: előbb odamegy
      this.#goto(this.#current);
      return "";
    }
    const { locked } = this.#sides[side];
    if (locked) return locked;
    this.#undo.push({ texts: this.#texts, rows: this.#rows, hunks: this.#hunks, current: this.#current, top: this.#top, ignoreSpace: this.#ignoreSpace });
    const [left, right] = this.#texts;
    const { rows, text } = takeHunk(this.#rows, { left, right }, hunk, side ? "right" : "left");
    const shift = rows.length - this.#rows.length;
    this.#texts = side ? [left, text] : [text, right];
    this.#rows = rows;
    this.#hunks = this.#hunks.toSpliced(this.#current, 1).map(([from, to]) => (from >= hunk[1] ? [from + shift, to + shift] : [from, to]));
    this.#words.clear();
    this.#describe();
    const next = this.#hunks[this.#current];
    if (!next) this.#current = -1; // az utolsó után nem kezdi elölről
    else if (next[0] < this.#top || next[1] > this.#top + this.#height) this.#goto(this.#current);
    return "";
  }

  undo() {
    const step = this.#undo.pop();
    if (!step) return;
    this.#texts = step.texts;
    if (step.ignoreSpace === this.#ignoreSpace) [this.#rows, this.#hunks, this.#current] = [step.rows, step.hunks, step.current];
    else this.#compare();
    this.#words.clear();
    this.#describe();
    this.#scrollTo(step.top);
  }

  get #sides() {
    return [this.#left, this.#right];
  }

  /** A bájtok sorokra osztva; ablakméret szerint. @param {number} perRow */
  #compareBytes(perRow) {
    const [a, b] = [this.#left.data, this.#right.data];
    const first = this.#perRow ? this.#top * this.#perRow : 0;
    this.#perRow = perRow;
    this.#hunks = [];
    const most = Math.max(a.length, b.length);
    for (let i = 0; i < most; i++) {
      if (a[i] === b[i]) continue;
      const row = Math.floor(i / perRow);
      const last = this.#hunks[this.#hunks.length - 1];
      if (last && last[1] >= row) last[1] = row + 1;
      else this.#hunks.push([row, row + 1]);
      i = (row + 1) * perRow - 1;
    }
    this.#top = Math.floor(first / perRow);
  }

  get #total() {
    return this.#texts ? this.#rows.length : Math.ceil(Math.max(this.#left.data.length, this.#right.data.length) / (this.#perRow || 16));
  }

  /** @param {number} row */
  #scrollTo(row) {
    this.#top = clamp(row, 0, Math.max(0, this.#total - this.#height));
  }

  /** @param {number} index */
  #goto(index) {
    this.#current = clamp(index, 0, this.#hunks.length - 1);
    const [from, to] = this.#hunks[this.#current] ?? [0, 0];
    // Ha elfér, középre; egy hosszúnak az eleje látszódjon.
    this.#scrollTo(from - Math.max(2, Math.floor((this.#height - (to - from)) / 2)));
    if (this.#top > from) this.#scrollTo(from);
  }

  /** Az első eltéréshez. */
  first() {
    if (this.#hunks.length) this.#goto(0);
  }

  /** A következő vagy az előző eltérés; ha közben elgörgettek, a képernyőhöz képest. @param {number} step */
  #jump(step) {
    const bottom = this.#top + this.#height;
    const [from, to] = this.#hunks[this.#current] ?? [-1, -1];
    if (from >= 0 && to > this.#top && from < bottom) {
      const next = this.#current + step;
      if (next >= 0 && next < this.#hunks.length) this.#goto(next);
      return;
    }
    const next = step > 0 ? this.#hunks.findIndex(([from]) => from >= this.#top) : this.#hunks.findLastIndex(([from]) => from < bottom);
    if (next >= 0) this.#goto(next);
    else if (this.#hunks.length) this.#goto(step > 0 ? this.#hunks.length - 1 : 0);
  }

  /** @param {string} key @returns {boolean} a sajátja volt-e */
  key(key) {
    const page = Math.max(1, this.#height - 2);
    /** @type {Record<string, () => void>} */
    const moves = {
      ArrowUp: () => this.#scrollTo(this.#top - 1), ArrowDown: () => this.#scrollTo(this.#top + 1),
      PageUp: () => this.#scrollTo(this.#top - page), PageDown: () => this.#scrollTo(this.#top + page),
      Home: () => { this.#column = 0; this.#scrollTo(0); }, End: () => this.#scrollTo(Infinity),
      ArrowLeft: () => { this.#column = Math.max(0, this.#column - 8); }, ArrowRight: () => { this.#column += 8; },
      F8: () => this.#jump(1), Enter: () => this.#jump(1), " ": () => this.#jump(1), n: () => this.#jump(1),
      F7: () => this.#jump(-1), Backspace: () => this.#jump(-1), p: () => this.#jump(-1),
      F2: () => {
        if (!this.#texts) return;
        const at = this.#rows[this.#top];
        this.#ignoreSpace = !this.#ignoreSpace;
        this.#compare();
        if (at) this.#scrollTo(this.#rows.findIndex(({ left, right }) => (at.left >= 0 ? left === at.left : right === at.right)));
      },
    };
    const move = moves[key.length === 1 ? key.toLowerCase() : key];
    move?.();
    return Boolean(move);
  }

  /** @param {Screen} screen az első sortól az utolsó előttiig */
  draw(screen) {
    const { cols } = screen;
    const width = Math.floor((cols - 2) / 2); // középen a jelek, a jobb szélen a térkép
    this.#height = screen.rows - 2;
    if (!this.#texts) {
      const perRow = width >= 75 ? 16 : 8;
      if (perRow !== this.#perRow) {
        const start = !this.#perRow;
        this.#compareBytes(perRow);
        if (start) this.first();
      }
    }
    this.#scrollTo(this.#top);
    screen.zone(0, 1, cols, this.#height, (mouse) => {
      if (mouse.kind === "wheel") this.#scrollTo(this.#top + mouse.wheel * 3);
      else if (isClick(mouse)) {
        const row = this.#top + mouse.y - 1;
        const hunk = this.#hunks.findIndex(([from, to]) => row >= from && row < to);
        if (hunk >= 0) this.#current = hunk;
      }
      return "";
    });
    this.#drawStatus(screen, width);
    screen.attr(TEXT);
    screen.fill(0, 1, cols, this.#height, " ");
    const [from, to] = this.#hunks[this.#current] ?? [-1, -1];
    for (let y = 0; y < this.#height; y++) {
      const row = this.#top + y;
      const inside = row >= from && row < to;
      if (this.#texts) this.#drawText(screen, y + 1, width, row, inside);
      else this.#drawBytes(screen, y + 1, width, row, inside);
    }
    this.#drawMap(screen, cols - 1);
    if (!this.#hunks.length) {
      screen.attr(STATUS_BRIGHT);
      printCentered(screen, cols / 2, screen.rows - 2, this.#ignoreSpace ? " They differ only in spaces " : " No line differs ");
    }
  }

  /** @param {Screen} screen @param {number} width */
  #drawStatus(screen, width) {
    const place = this.#hunks.length ? ` ${this.#current >= 0 ? `${groupDigits(this.#current + 1)} of ` : ""}${groupDigits(this.#hunks.length)} ${this.#hunks.length === 1 ? "difference" : "differences"}` : "";
    screen.attr(STATUS);
    screen.fill(0, 0, screen.cols, 1, " ");
    const name = (/** @type {number} */ side, /** @type {number} */ room) => {
      const star = this.modified(side) ? "*" : "";
      return star + shorten(this.#sides[side].path, room - star.length - this.#tags[side].length) + this.#tags[side];
    };
    screen.printAt(1, 0, name(0, width - 2));
    screen.printAt(width, 0, "│");
    screen.printAt(width + 2, 0, name(1, screen.cols - width - 4 - place.length));
    screen.attr(STATUS_BRIGHT);
    screen.printAt(screen.cols - 1 - place.length, 0, place);
  }

  /** @param {Screen} screen @param {number} x a jelek oszlopa @param {number} y @param {import("./diff.js").Kind} kind @param {boolean} current */
  #drawSign(screen, x, y, kind, current) {
    screen.attr(current ? STATUS_BRIGHT : kind === "same" ? DIM : CHANGED);
    screen.printAt(x, y, SIGNS[kind]);
  }

  /** @param {Screen} screen @param {number} y @param {number} width @param {number} index @param {boolean} current */
  #drawText(screen, y, width, index, current) {
    const row = this.#rows[index];
    this.#drawSign(screen, width, y, row?.kind ?? "same", current && row !== undefined);
    if (!row || !this.#texts) return;
    const { left, right, kind } = row;
    const lines = [this.#texts[0].lines[left], this.#texts[1].lines[right]];
    let words = this.#words.get(index);
    if (kind === "changed" && !words) this.#words.set(index, (words = diffWords(lines[0], lines[1], this.#ignoreSpace)));
    const digits = width >= 60 ? String(Math.max(this.#texts[0].lines.length, this.#texts[1].lines.length)).length + 1 : 0;
    const room = width - digits;
    lines.forEach((line, side) => {
      const x = side * (width + 1);
      if (line === undefined) { // a másik oldalon van csak
        screen.attr(DIM);
        screen.printAt(x, y, "░".repeat(width));
        return;
      }
      const color = kind === "same" ? TEXT : kind === "changed" ? CHANGED : kind === "left" ? LEFT : RIGHT;
      if (digits) {
        screen.attr(DIM);
        screen.printAt(x, y, String((side ? right : left) + 1).padStart(digits - 1));
      }
      screen.attr(color);
      if (kind === "left" || kind === "right") screen.fill(x + digits, y, room, 1, " ");
      const cells = cellsOf(line);
      const shown = cells.slice(this.#column, this.#column + room);
      shown.forEach(({ char }, i) => screen.printAt(x + digits + i, y, char)); // betűnként, hogy egy összetett karakter se tolja el a többit
      if (words && kind === "changed") {
        screen.attr(WORD);
        shown.forEach(({ at }, i) => {
          if (words[side].some(([from, to]) => at >= from && at < to)) screen.colorize(x + digits + i, y, 1);
        });
      }
      screen.attr(CHANGED);
      if (cells.length > this.#column + room) screen.printAt(x + width - 1, y, "→");
      if (this.#column && cells.length) screen.printAt(x + digits, y, "←");
    });
  }

  /** @param {Screen} screen @param {number} y @param {number} width @param {number} index @param {boolean} current */
  #drawBytes(screen, y, width, index, current) {
    const start = index * this.#perRow;
    const pair = [this.#left.data, this.#right.data];
    const inRow = start < Math.max(pair[0].length, pair[1].length);
    const differs = inRow && Array.from({ length: this.#perRow }, (_, i) => pair[0][start + i] !== pair[1][start + i]);
    this.#drawSign(screen, width, y, differs && differs.includes(true) ? "changed" : "same", current);
    if (!differs) return;
    pair.forEach((data, side) => {
      const x = side * (width + 1);
      if (start >= data.length) return;
      const print = (/** @type {number} */ column, /** @type {string} */ text, /** @type {number} */ attr) => {
        screen.attr(attr);
        screen.printAt(x + column, y, text.slice(0, Math.max(0, width - column)));
      };
      print(0, start.toString(16).toUpperCase().padStart(8, "0"), DIM);
      for (let i = 0; i < this.#perRow && start + i < data.length; i++) {
        const byte = data[start + i];
        const attr = differs[i] ? WORD : TEXT;
        print(9 + i * 3 + Math.floor(i / 8), byte.toString(16).toUpperCase().padStart(2, "0"), attr);
        print(10 + this.#perRow * 3 + Math.floor(this.#perRow / 8) + i, byte < 32 || byte > 126 ? "." : String.fromCharCode(byte), attr);
      }
    });
  }

  /** A jobb szélen az egész fájl: hol vannak az eltérések, és melyik része látszik. @param {Screen} screen @param {number} x */
  #drawMap(screen, x) {
    const total = Math.max(this.#total, this.#height);
    let next = 0;
    for (let y = 0; y < this.#height; y++) {
      const [from, to] = [Math.floor((y * total) / this.#height), Math.floor(((y + 1) * total) / this.#height)];
      while (next < this.#hunks.length && this.#hunks[next][1] <= from) next++;
      const differs = next < this.#hunks.length && this.#hunks[next][0] < Math.max(to, from + 1);
      const visible = from < this.#top + this.#height && to > this.#top;
      screen.attr(differs ? CHANGED : visible ? TEXT : DIM);
      screen.printAt(x, y + 1, differs ? "█" : visible ? "▒" : "░");
    }
    screen.zone(x, 1, 1, this.#height, (mouse) => {
      if (isClick(mouse) || (mouse.kind === "drag" && mouse.button === 0)) this.#scrollTo(Math.floor(((mouse.y - 1) * total) / this.#height) - Math.floor(this.#height / 2));
      else if (mouse.kind === "wheel") this.#scrollTo(this.#top + mouse.wheel * 3);
      return "";
    });
  }
}
