// @ts-check
import { loadFile, saveFile } from "./api.js";
import { Highlighter, languageOf, syntax, TONES } from "./syntax.js";
import { encodeText, shorten } from "./text.js";
/**
 * F4: szövegszerkesztő a VC szerkesztőjének billentyűivel (VCEDIT.INC), néhány mai kiegészítéssel:
 * kijelölés Shifttel, vágólap, többszintű visszavonás, csere. A fájl kódolását és sorvégeit megtartja.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ row: number, col: number }} Position col: UTF-16 index a soron belül
 * @typedef {{ start: Position, removed: string, inserted: string, before: Position, after: Position, kind: string }} Change
 * @typedef {object} Ui
 * @property {(options: import("./dialog.js").Options) => Promise<import("./dialog.js").Result | null>} ask
 */

const TEXT = 0x1b;
const SELECTED = 0x30;
const STATUS = 0x30;
const ARROW = 0x1e;
const TAB = 8;
const MAX_UNDO = 2000;
const MANY_LINES = 10000;
const WIDTH = 64;

/** @param {Position} a @param {Position} b */
const before = (a, b) => a.row < b.row || (a.row === b.row && a.col < b.col);
/** @param {Position} a @param {Position} b */
const same = (a, b) => a.row === b.row && a.col === b.col;
/** @param {string} char */
const isWord = (char) => /[\p{L}\p{N}_]/u.test(char);

/**
 * Egy fájl mentése. Ha a megnyitása óta más is megváltoztatta, rákérdez, felülírja-e.
 * @param {Ui} ui @param {string} title @param {string} path @param {Uint8Array} data @param {string} time @param {string} size a megnyitásakor; "": új fájl
 * @returns {Promise<{ time: string, size: string } | null>} null, ha nem sikerült, vagy mégsem kell
 */
export async function storeFile(ui, title, path, data, time, size) {
  for (let force = false; ; force = true) {
    let result;
    try {
      result = await saveFile(path, data, time, size, force);
    } catch (error) {
      await ui.ask({ title, error: true, buttons: [" Ok "], text: ["There was an error writing the file", shorten(path, WIDTH), /** @type {Error} */ (error).message] });
      return null;
    }
    if (!result.changed) return { time: String(result.time), size: String(result.size) };
    const answer = await ui.ask({
      title, error: true, buttons: ["Overwrite", "Cancel"],
      text: ["The file has been changed by someone else", "since you opened it.", shorten(path, WIDTH)],
    });
    if (answer?.button !== 0) return null;
  }
}

export class Editor {
  path;
  lines = [""];
  /** Beszúró vagy felülíró mód (Insert). */
  overwrite = false;
  /** A legutóbb keresett és a csere szövege. */
  search = { text: "", replace: "" };

  /** Ha nem egy fájl szövege: ide mennek mentéskor a sorok, és bezáráskor ez fut le. @type {{ save: (lines: string[]) => void, close: () => void } | null} */
  owner = null;

  #ui;
  #eol = "\n";
  #finalNewline = true;
  #encoding = /** @type {"utf-8" | "windows-1250"} */ ("utf-8");
  #time = ""; #size = "";
  #writable = true;
  #cursor = { row: 0, col: 0 };
  #anchor = /** @type {Position | null} */ (null);
  #goal = -1; // a függőleges mozgásnál megtartott képernyőoszlop
  #top = 0; #left = 0;
  #width = 80; #height = 23;
  #undo = /** @type {Change[]} */ ([]);
  #redo = /** @type {Change[]} */ ([]);
  #colors = /** @type {Highlighter | null} */ (null);
  #saved = 0; // az undo verem mélysége mentéskor; -1: a mentett állapot már nem érhető el

  /** @param {string} path @param {Ui} ui */
  constructor(path, ui) {
    this.path = path;
    this.#ui = ui;
  }

  /** A nyelvet a fájl neve vagy az első sora adja meg. */
  #chooseColors() {
    const first = this.owner ? null : languageOf(this.path, this.lines[0]);
    this.#colors = first && new Highlighter(first);
  }

  /** Betölti a fájlt; ha nincs ilyen, és new igaz, üres új fájl lesz. @param {boolean} [create] */
  async open(create = false) {
    let file;
    try {
      file = await loadFile(this.path);
    } catch (error) {
      if (create && /** @type {Error} */ (error).message === "File not found") return this.#chooseColors();
      throw error;
    }
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(file.data);
    } catch {
      this.#encoding = "windows-1250";
      text = new TextDecoder("windows-1250").decode(file.data);
    }
    if (text.startsWith("﻿")) text = text.slice(1); // a BOM-ot mentéskor nem írjuk vissza: UTF-8-nál fölösleges
    const crlf = (text.match(/\r\n/g) ?? []).length;
    const lf = (text.match(/\n/g) ?? []).length;
    this.#eol = crlf > 0 && crlf * 2 >= lf ? "\r\n" : "\n";
    this.#finalNewline = text === "" || /\r?\n$/.test(text);
    this.lines = text.replace(/\r?\n$/, "").split(/\r?\n/);
    this.#time = file.time;
    this.#size = file.size;
    this.#writable = file.writable;
    this.#chooseColors();
  }

  get modified() {
    return this.#saved !== this.#undo.length;
  }

  get readOnly() {
    return !this.#writable && this.#time !== "";
  }

  // ------------------------------------------------------------- Szöveg

  /** @param {Position} a @param {Position} b */
  #textBetween(a, b) {
    if (a.row === b.row) return this.lines[a.row].slice(a.col, b.col);
    return [this.lines[a.row].slice(a.col), ...this.lines.slice(a.row + 1, b.row), this.lines[b.row].slice(0, b.col)].join("\n");
  }

  /** Az alapművelet: a két pozíció közti szöveget lecseréli. @param {Position} start @param {Position} end @param {string} text @returns {Position} a beszúrt szöveg vége */
  #splice(start, end, text) {
    const head = this.lines[start.row].slice(0, start.col);
    const tail = this.lines[end.row].slice(end.col);
    const parts = text.split("\n");
    const last = parts.length - 1;
    const replacement = parts.map((part, i) => (i === 0 ? head : "") + part + (i === last ? tail : ""));
    // Nem splice: annak a sorok egyenként a paraméterei, és százezernyi már nem fér el (egy nagy fájl egészének visszavonása).
    if (replacement.length > MANY_LINES) this.lines = this.lines.slice(0, start.row).concat(replacement, this.lines.slice(end.row + 1));
    else this.lines.splice(start.row, end.row - start.row + 1, ...replacement);
    this.#colors?.changed(start.row);
    return { row: start.row + last, col: (last ? 0 : head.length) + parts[last].length };
  }

  /**
   * Szerkesztés visszavonhatóan. Az egymás utáni gépelés egyetlen lépés lesz.
   * @param {Position} start @param {Position} end @param {string} text @param {string} [kind]
   */
  #change(start, end, text, kind = "edit") {
    if (start.row === end.row && start.col === end.col && text === "") return;
    const removed = this.#textBetween(start, end);
    const after = this.#splice(start, end, text);
    const last = this.#undo[this.#undo.length - 1];
    const merge = kind === "type" && last?.kind === "type" && same(last.after, start) && !text.includes("\n") && !/\s/.test(text) === !/\s$/.test(last.inserted)
      && this.#saved !== this.#undo.length;
    if (merge) {
      last.inserted += text;
      last.removed += removed;
      last.after = after;
    } else {
      this.#undo.push({ start, removed, inserted: text, before: { ...this.#cursor }, after, kind });
      if (this.#undo.length > MAX_UNDO) {
        this.#undo.shift();
        this.#saved--;
      }
    }
    this.#redo = [];
    this.#cursor = after;
    this.#anchor = null;
    this.#goal = -1;
  }

  /** @param {Position} start @param {string} text */
  #endOf(start, text) {
    const parts = text.split("\n");
    return { row: start.row + parts.length - 1, col: (parts.length > 1 ? 0 : start.col) + parts[parts.length - 1].length };
  }

  undo() {
    const change = this.#undo.pop();
    if (!change) return;
    this.#splice(change.start, this.#endOf(change.start, change.inserted), change.removed);
    this.#redo.push(change);
    this.#cursor = { ...change.before };
    this.#anchor = null;
  }

  redo() {
    const change = this.#redo.pop();
    if (!change) return;
    this.#splice(change.start, this.#endOf(change.start, change.removed), change.inserted);
    this.#undo.push(change);
    this.#cursor = { ...change.after };
    this.#anchor = null;
  }

  // ------------------------------------------------------------ Kijelölés

  /** @returns {[Position, Position] | null} */
  get #selection() {
    if (!this.#anchor || same(this.#anchor, this.#cursor)) return null;
    return before(this.#anchor, this.#cursor) ? [this.#anchor, this.#cursor] : [this.#cursor, this.#anchor];
  }

  get selectedText() {
    const selection = this.#selection;
    return selection ? this.#textBetween(...selection) : "";
  }

  /** Beírás a kijelölés helyére. @param {string} text @param {string} [kind] */
  insert(text, kind = "edit") {
    text = text.replace(/\r\n?/g, "\n");
    const selection = this.#selection;
    if (selection) return this.#change(...selection, text);
    const { row, col } = this.#cursor;
    const line = this.lines[row];
    // Felülíró módban a sor végéig cseréli a betűket.
    const end = this.overwrite && !text.includes("\n") ? Math.min(line.length, col + text.length) : col;
    this.#change(this.#cursor, { row, col: end }, text, kind);
  }

  cut() {
    const text = this.selectedText;
    if (text) this.insert("");
    return text;
  }

  selectAll() {
    this.#anchor = { row: 0, col: 0 };
    this.#cursor = { row: this.lines.length - 1, col: this.lines[this.lines.length - 1].length };
  }

  // -------------------------------------------------------------- Mozgás

  /** @param {Position} to @param {boolean} select */
  #moveTo(to, select) {
    if (select) this.#anchor ??= { ...this.#cursor };
    else this.#anchor = null;
    this.#cursor = to;
  }

  /** Egy kódpontnyi lépés, hogy egy emoji se essen szét. @param {number} step */
  #stepped(step) {
    let { row, col } = this.#cursor;
    const line = this.lines[row];
    if (step < 0) {
      if (col > 0) col -= col > 1 && /[\uDC00-\uDFFF]/.test(line[col - 1]) ? 2 : 1;
      else if (row > 0) col = this.lines[--row].length;
    } else if (col < line.length) col += /[\uD800-\uDBFF]/.test(line[col]) ? 2 : 1;
    else if (row < this.lines.length - 1) {
      row++;
      col = 0;
    }
    return { row, col };
  }

  /** Szóeleje balra vagy szó vége után jobbra, sorhatáron át. @param {-1 | 1} step */
  #word(step) {
    let position = { ...this.#cursor };
    const charAt = (/** @type {Position} */ p) => (step < 0 ? this.lines[p.row][p.col - 1] : this.lines[p.row][p.col]) ?? "\n";
    const next = (/** @type {Position} */ p) => {
      const saved = this.#cursor;
      this.#cursor = p;
      const moved = this.#stepped(step);
      this.#cursor = saved;
      return moved;
    };
    const atEdge = (/** @type {Position} */ p) => step < 0 ? p.row === 0 && p.col === 0 : p.row === this.lines.length - 1 && p.col === this.lines[p.row].length;
    if (step < 0) {
      while (!atEdge(position) && !isWord(charAt(position))) position = next(position);
      while (!atEdge(position) && isWord(charAt(position))) position = next(position);
    } else {
      while (!atEdge(position) && isWord(charAt(position))) position = next(position);
      while (!atEdge(position) && !isWord(charAt(position))) position = next(position);
    }
    return position;
  }

  /** @param {import("./screen.js").Mouse} mouse @param {number} x @param {number} y a szöveg bal felső sarka @returns {string} */
  #mouse(mouse, x, y) {
    if (mouse.kind === "wheel") this.#goVertical(mouse.wheel, false);
    if (mouse.button !== 0 || (mouse.kind !== "down" && mouse.kind !== "drag")) return "";
    const row = Math.max(0, Math.min(this.lines.length - 1, this.#top + mouse.y - y));
    this.#goal = -1;
    this.#moveTo({ row, col: this.#indexAt(row, this.#left + mouse.x - x) }, mouse.kind === "drag" || mouse.shift);
    if (mouse.kind === "down" && mouse.double) {
      const { col } = this.#cursor;
      const line = this.lines[row];
      let [from, to] = [col, col];
      while (from > 0 && isWord(line[from - 1])) from--;
      while (to < line.length && isWord(line[to])) to++;
      this.#moveTo({ row, col: from }, false);
      this.#moveTo({ row, col: to }, true);
    }
    return "";
  }

  /** @param {number} rows */
  #vertical(rows) {
    const goal = this.#goal >= 0 ? this.#goal : this.#visual(this.#cursor.row, this.#cursor.col);
    const row = Math.max(0, Math.min(this.lines.length - 1, this.#cursor.row + rows));
    const to = { row, col: this.#indexAt(row, goal) };
    return { to, goal };
  }

  /** A képernyőoszlop, ahol a soron belüli index van (tabulátorok). @param {number} row @param {number} index */
  #visual(row, index) {
    const line = this.lines[row];
    let column = 0;
    for (let i = 0; i < index && i < line.length; i++) {
      if (line[i] === "\t") column += TAB - (column % TAB);
      else if (!/[\uDC00-\uDFFF]/.test(line[i])) column++;
    }
    return column;
  }

  /** @param {number} row @param {number} column */
  #indexAt(row, column) {
    const line = this.lines[row];
    let visual = 0;
    let i = 0;
    while (i < line.length) {
      const width = line[i] === "\t" ? TAB - (visual % TAB) : 1;
      if (visual + width > column) break;
      visual += width;
      i += /[\uD800-\uDBFF]/.test(line[i]) ? 2 : 1;
    }
    return i;
  }

  // ---------------------------------------------------------- Billentyűk

  /**
   * @param {string} name pl. "Shift+ArrowLeft", "Ctrl+y", vagy egy beírt betű
   * @returns {boolean} az övé volt-e
   */
  key(name) {
    const select = name.includes("Shift+");
    const base = name.replace("Shift+", "");
    const { row, col } = this.#cursor;
    const page = Math.max(1, this.#height - 1);
    const end = { row: this.lines.length - 1, col: this.lines[this.lines.length - 1].length };
    /** @type {Record<string, () => void>} */
    const moves = {
      "ArrowLeft": () => this.#moveTo(this.#selection && !select ? this.#selection[0] : this.#stepped(-1), select),
      "ArrowRight": () => this.#moveTo(this.#selection && !select ? this.#selection[1] : this.#stepped(1), select),
      "Ctrl+ArrowLeft": () => this.#moveTo(this.#word(-1), select),
      "Ctrl+ArrowRight": () => this.#moveTo(this.#word(1), select),
      "ArrowUp": () => this.#goVertical(-1, select),
      "ArrowDown": () => this.#goVertical(1, select),
      "PageUp": () => { this.#top = Math.max(0, this.#top - page); this.#goVertical(-page, select); },
      "PageDown": () => { this.#top = Math.min(Math.max(0, this.lines.length - page), this.#top + page); this.#goVertical(page, select); },
      // A Home előbb a behúzás végére ugrik, másodszorra a sor elejére.
      "Home": () => {
        const indent = this.lines[row].match(/^\s*/)?.[0].length ?? 0;
        this.#moveTo({ row, col: col === indent ? 0 : indent }, select);
      },
      "End": () => this.#moveTo({ row, col: this.lines[row].length }, select),
      "Ctrl+Home": () => this.#moveTo({ row: 0, col: 0 }, select),
      "Ctrl+End": () => this.#moveTo(end, select),
      "Ctrl+PageUp": () => this.#moveTo({ row: 0, col: 0 }, select),
      "Ctrl+PageDown": () => this.#moveTo(end, select),
    };
    const move = moves[base];
    if (move) {
      if (!base.startsWith("ArrowUp") && !base.startsWith("ArrowDown") && !base.startsWith("Page")) this.#goal = -1;
      move();
      return true;
    }

    /** @type {Record<string, () => void>} */
    const edits = {
      "Enter": () => this.insert("\n" + (this.lines[row].slice(0, col).match(/^[ \t]*/)?.[0] ?? "")),
      "Tab": () => this.insert("\t", "type"),
      "Backspace": () => this.#selection ? this.insert("") : this.#change(this.#stepped(-1), this.#cursor, ""),
      "Delete": () => this.#selection ? this.insert("") : this.#change(this.#cursor, this.#stepped(1), ""),
      "Ctrl+g": () => edits.Delete(),
      "Ctrl+Backspace": () => this.#change(this.#word(-1), this.#cursor, ""),
      "Ctrl+w": () => this.#change(this.#word(-1), this.#cursor, ""),
      "Ctrl+t": () => this.#change(this.#cursor, this.#word(1), ""),
      "Ctrl+Delete": () => this.#change(this.#cursor, this.#word(1), ""),
      "Ctrl+k": () => this.#change(this.#cursor, { row, col: this.lines[row].length }, ""),
      "Ctrl+y": () => {
        const last = row === this.lines.length - 1;
        if (last && row > 0) this.#change({ row: row - 1, col: this.lines[row - 1].length }, { row, col: this.lines[row].length }, "");
        else this.#change({ row, col: 0 }, last ? { row, col: this.lines[row].length } : { row: row + 1, col: 0 }, "");
        this.#cursor = { row: Math.min(row, this.lines.length - 1), col: 0 };
      },
      "Ctrl+u": () => this.undo(),
      "Ctrl+z": () => this.undo(),
      "Ctrl+Shift+z": () => this.redo(),
      "Ctrl+a": () => this.selectAll(),
      "Insert": () => { this.overwrite = !this.overwrite; },
    };
    const edit = edits[name];
    if (edit) {
      edit();
      return true;
    }
    if ([...name].length === 1) {
      this.insert(name, "type");
      return true;
    }
    return false;
  }

  /** @param {number} rows @param {boolean} select */
  #goVertical(rows, select) {
    const { to, goal } = this.#vertical(rows);
    this.#moveTo(to, select);
    this.#goal = goal;
  }

  // -------------------------------------------------- Keresés és csere

  /** A következő előfordulás a kurzortól (kis- és nagybetű nem számít); megtalálva kijelöli. @param {string} text */
  find(text) {
    if (!text) return false;
    const needle = text.toLocaleLowerCase();
    const start = this.#selection?.[1] ?? this.#cursor;
    // A kijelölt találat után keres tovább, egyébként a kurzortól.
    for (let i = 0; i <= this.lines.length; i++) {
      const row = (start.row + i) % this.lines.length;
      const from = i === 0 ? start.col : 0;
      const at = this.lines[row].toLocaleLowerCase().indexOf(needle, from);
      if (at >= 0 && !(i === this.lines.length && at >= start.col)) {
        this.#anchor = { row, col: at };
        this.#cursor = { row, col: at + text.length };
        this.#goal = -1;
        return true;
      }
    }
    return false;
  }

  /** A kijelölt találatot lecseréli. @param {string} text */
  replaceSelection(text) {
    if (this.#selection) this.insert(text);
  }

  // -------------------------------------------------------------- Mentés

  /**
   * @param {string} [path] Save as: új név
   * @returns {Promise<boolean>} sikerült-e
   */
  async save(path = this.path) {
    if (this.owner) {
      this.owner.save([...this.lines]);
      this.#saved = this.#undo.length;
      return true;
    }
    const ui = this.#ui;
    const text = this.lines.join(this.#eol) + (this.#finalNewline ? this.#eol : "");
    let encoding = this.#encoding;
    let data = encodeText(text, encoding);
    if (!data) {
      const answer = await ui.ask({
        title: " Edit ", error: true, buttons: ["Save as UTF-8", "Cancel"],
        text: ["Some characters can't be written", "in the windows-1250 encoding of the file."],
      });
      if (answer?.button !== 0) return false;
      encoding = "utf-8";
      data = /** @type {Uint8Array} */ (encodeText(text, encoding));
    }
    const fresh = path !== this.path;
    const saved = await storeFile(ui, " Edit ", path, data, fresh ? "" : this.#time, fresh ? "" : this.#size);
    if (!saved) return false;
    this.path = path;
    this.#encoding = encoding;
    this.#time = saved.time;
    this.#size = saved.size;
    this.#writable = true;
    this.#saved = this.#undo.length;
    this.#chooseColors();
    return true;
  }

  // ------------------------------------------------------------ Rajzolás

  /** A kurzor maradjon a képen. */
  #scroll() {
    const { row, col } = this.#cursor;
    if (row < this.#top) this.#top = row;
    if (row >= this.#top + this.#height) this.#top = row - this.#height + 1;
    const visual = this.#visual(row, col);
    if (visual < this.#left) this.#left = Math.max(0, visual - 10);
    if (visual >= this.#left + this.#width) this.#left = visual - this.#width + 10;
  }

  /** @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {number} height */
  draw(screen, x, y, width, height) {
    this.#width = width;
    this.#height = height;
    this.#scroll();
    screen.zone(x, y, width, height, (mouse) => this.#mouse(mouse, x, y));
    const selection = this.#selection;
    screen.attr(TEXT);
    screen.fill(x, y, width, height, " ");
    for (let i = 0; i < height; i++) {
      const row = this.#top + i;
      const line = this.lines[row];
      if (line === undefined) break;
      const kinds = syntax.on ? this.#colors?.kinds(this.lines, row) : undefined;
      let column = 0;
      for (let index = 0; index < line.length; index++) {
        const char = line[index];
        if (/[\uDC00-\uDFFF]/.test(char)) continue;
        const width_ = char === "\t" ? TAB - (column % TAB) : 1;
        const inside = selection && !before({ row, col: index }, selection[0]) && before({ row, col: index }, selection[1]);
        const shown = char === "\t" ? " " : /[\uD800-\uDBFF]/.test(char) ? line.slice(index, index + 2) : char;
        for (let k = 0; k < width_; k++) {
          const screenX = column + k - this.#left;
          if (screenX >= 0 && screenX < width) {
            screen.attr(inside ? SELECTED : kinds ? TONES[kinds[index]] : TEXT);
            screen.printAt(x + screenX, y + i, k ? " " : shown);
          }
        }
        column += width_;
        if (column - this.#left >= width) break;
      }
      // A kijelölt sorvége is látszik.
      if (selection && row >= selection[0].row && row < selection[1].row && column - this.#left < width && column >= this.#left) {
        screen.attr(SELECTED);
        screen.printAt(x + column - this.#left, y + i, " ");
      }
      screen.attr(ARROW);
      if (this.#left > 0 && line.length) screen.printAt(x, y + i, "←");
      if (this.#visual(row, line.length) - this.#left > width) screen.printAt(x + width - 1, y + i, "→");
    }
    screen.goto(x + this.#visual(this.#cursor.row, this.#cursor.col) - this.#left, y + this.#cursor.row - this.#top);
  }

  /** A felső állapotsor. @param {Screen} screen */
  drawStatus(screen) {
    const { cols } = screen;
    screen.attr(STATUS);
    screen.fill(0, 0, cols, 1, " ");
    const flags = `${this.modified ? "*" : " "}${this.readOnly ? " Read-only" : ""}`;
    screen.printAt(0, 0, `Edit: ${shorten(this.path, cols - 60)}${flags}`);
    screen.printAt(cols - 50, 0, `${this.overwrite ? "Ovr" : "Ins"}  ${this.#encoding === "utf-8" ? "UTF-8" : "1250 "} ${this.#eol === "\n" ? "LF  " : "CRLF"}`);
    screen.printAt(cols - 28, 0, `Line ${this.#cursor.row + 1}`);
    screen.printAt(cols - 14, 0, `Col ${this.#visual(this.#cursor.row, this.#cursor.col) + 1}`);
  }
}
