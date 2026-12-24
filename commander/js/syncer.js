// @ts-check
import { hintZones, listZone } from "./mouse.js";
import { allowed, visibleRows } from "./sync.js";
import { clamp, humanSize, printCentered, shorten } from "./text.js";
/**
 * A szinkronizálás ablaka: soronként egy fájl, a két oldala, és hogy mi lesz vele.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./sync.js").Row} Row
 * @typedef {import("./sync.js").Side} Side
 * @typedef {import("./sync.js").Action} Action
 */

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const DIM = 0x30;
const CURSOR = 0x0f;
const DELETE = 0x4f;
const SIDE = 20; // méret és idő
const MARK = 5;

/** @type {Record<Action, string>} */
const MARKS = { none: "", right: "──►", left: "◄──", deleteRight: " DEL", deleteLeft: "DEL " };

/** @param {number} time */
function stamp(time) {
  const date = new Date(time * 1000);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${two(date.getFullYear() % 100)}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}

/** @param {Side | undefined} side */
const describe = (side) => (!side ? "" : side.dir ? "<DIR>".padStart(SIDE - 15) : side.other || side.unread ? "?".padStart(5)
  : `${humanSize(side.size).padStart(5)} ${stamp(side.time)}`);

export class SyncWindow {
  #rows; #left; #right; #finish;
  /** @type {Row[]} */
  #shown = [];
  #equal = false; // az egyformák is látszanak
  #current = 0; #top = 0; #height = 10;

  /**
   * @param {Row[]} rows már eldöntve @param {string} left @param {string} right a két mappa
   * @param {(choice: "start" | "options" | null) => void} finish
   */
  constructor(rows, left, right, finish) {
    this.#rows = visibleRows(rows);
    this.#left = left;
    this.#right = right;
    this.#finish = finish;
    this.#filter();
  }

  get hasCursor() {
    return false;
  }

  #filter() {
    const at = this.#shown[this.#current];
    this.#shown = this.#equal ? this.#rows : this.#rows.filter((row) => row.state !== "equal");
    this.#current = Math.max(0, this.#shown.indexOf(at));
  }

  /** @param {Action} action */
  #set(action) {
    const row = this.#shown[this.#current];
    if (!row || !allowed(row, action)) return;
    row.action = action;
    this.#move(1);
  }

  /** @param {number} step */
  #move(step) {
    this.#current = clamp(this.#current + step, 0, Math.max(0, this.#shown.length - 1));
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    const row = this.#shown[this.#current];
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (key in moves) this.#move(moves[key]);
    else if (key === "ArrowRight") this.#set("right");
    else if (key === "ArrowLeft") this.#set("left");
    else if (key === " ") this.#set("none");
    else if (key === "Delete") this.#set(row?.left ? "deleteLeft" : "deleteRight");
    else if (key === "Backspace" && row) this.#set(row.original);
    else if (key === "=" || key === "e" || key === "E") {
      this.#equal = !this.#equal;
      this.#filter();
    } else if (key === "Enter") this.#finish("start");
    else if (key === "o" || key === "O") this.#finish("options");
    else if (key === "Escape" || key === "F10") this.#finish(null);
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 4, 156);
    const height = screen.rows - 3;
    const x = Math.floor((screen.cols - width) / 2);
    const y = 0;
    const inner = width - 6;
    const name = inner - 2 * SIDE - MARK - 2;
    this.#height = height - 8;
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current >= this.#top + this.#height) this.#top = this.#current - this.#height + 1;

    screen.attr(NORMAL);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 1, y, `╔${"═".repeat(width - 4)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 1, y + row, "║");
      screen.printAt(x + width - 2, y + row, "║");
    }
    for (const row of [2, height - 5]) screen.printAt(x + 1, y + row, `╟${"─".repeat(width - 4)}╢`);
    screen.printAt(x + 1, y + height - 1, `╚${"═".repeat(width - 4)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y, " Synchronize directories ");

    const half = Math.floor((inner - 5) / 2);
    screen.attr(BRIGHT);
    screen.printAt(x + 3, y + 1, `${shorten(this.#left, half).padEnd(half)}  │  ${shorten(this.#right, half)}`);

    listZone(screen, x + 3, y + 3, inner, this.#height, {
      top: this.#top, count: this.#shown.length, current: this.#current, set: (index) => { this.#current = index; }, double: "",
    });
    this.#shown.slice(this.#top, this.#top + this.#height).forEach((row, i) => {
      const rowY = y + 3 + i;
      const current = this.#top + i === this.#current;
      const removes = row.action === "deleteLeft" || row.action === "deleteRight";
      const color = current ? CURSOR : row.action !== "none" ? BRIGHT : row.state === "equal" ? DIM : NORMAL;
      screen.attr(color);
      const label = row.key.length && (row.left ?? row.right) ? /** @type {Side} */ (row.left ?? row.right) : null;
      screen.printAt(x + 3, rowY, shorten(label ? label.name + (label.dir ? "/" : "") : row.key, name).padEnd(name + 1));
      const mark = row.action !== "none" ? MARKS[row.action] : row.state === "equal" ? " = " : row.state === "conflict" ? " ! " : " ≠ ";
      const sides = row.note ? row.note.padEnd(2 * SIDE + MARK).slice(0, 2 * SIDE + MARK) : "";
      if (sides) screen.printAt(x + 4 + name, rowY, sides);
      else {
        screen.printAt(x + 4 + name, rowY, describe(row.left).padEnd(SIDE));
        screen.attr(removes ? DELETE : color);
        screen.printAt(x + 4 + name + SIDE, rowY, ` ${mark}`.padEnd(MARK));
        screen.attr(color);
        screen.printAt(x + 4 + name + SIDE + MARK, rowY, describe(row.right).padEnd(SIDE));
      }
    });
    if (!this.#shown.length) {
      screen.attr(BRIGHT);
      printCentered(screen, x + width / 2, y + 5, "The two directories are the same");
    }

    const total = (/** @type {Action} */ action, /** @type {"left" | "right"} */ side) => {
      const rows = this.#rows.filter((row) => row.action === action);
      return `${rows.length}${rows.length ? ` (${humanSize(rows.reduce((sum, row) => sum + (row[side]?.size ?? 0), 0))})` : ""}`;
    };
    const count = (/** @type {(row: Row) => boolean} */ test) => this.#rows.filter(test).length;
    const deletes = count(({ action }) => action === "deleteLeft" || action === "deleteRight");
    screen.attr(NORMAL);
    const lines = [
      `Copy ►: ${total("right", "left")}   Copy ◄: ${total("left", "right")}   Delete: ${deletes}   Undecided: ${count(({ action, state }) => action === "none" && state !== "equal")}   Equal: ${count(({ state }) => state === "equal")}`,
      "◄ ►: copy that way   Space: nothing   Del: delete   Backspace: original",
      `Enter: synchronize   =: ${this.#equal ? "hide" : "show"} the equal ones   O: options   Esc: close`,
    ];
    lines.forEach((line, i) => screen.printAt(x + 3, y + height - 4 + i, shorten(line, inner).padEnd(inner)));
    lines.slice(1).forEach((line, i) => hintZones(screen, x + 3, y + height - 3 + i, line));
    if (deletes) {
      screen.attr(DELETE);
      const at = lines[0].indexOf("Delete:");
      if (at < inner - 12) screen.printAt(x + 3 + at, y + height - 4, `Delete: ${deletes}`);
    }
  }
}
