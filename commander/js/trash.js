// @ts-check
import { closeOutside, hintZones, listZone } from "./mouse.js";
import { clamp, humanSize, printCentered, shorten, stamp } from "./text.js";
/**
 * A lomtár ablaka: soronként egy törölt fájl vagy mappa, a régi helyével; a legutóbb törölt van felül.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ id: string, path: string, dir: boolean, size: number, time: number }} Trashed id: ahol most van, path: ahol a törlése előtt volt
 * @typedef {{ action: "trashrestore" | "trashpurge", items: Trashed[], all: boolean }} Choice
 */

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const DIM = 0x30;
const CURSOR = 0x0f;
const SIDE = 22; // méret és a törlés ideje

/** @param {Trashed[]} items */
export const newestFirst = (items) => [...items].sort((a, b) => b.time - a.time || (a.path < b.path ? -1 : 1));

export class TrashWindow {
  #items; #note; #finish;
  #marked = /** @type {Set<string>} */ (new Set());
  #sizes; // a mappák mérete utólag készül el
  #current = 0; #top = 0; #height = 10;

  /**
   * @param {Trashed[]} items @param {Map<string, number>} sizes a mappák mérete az id-jük szerint @param {string} note amit nem sikerült megnézni
   * @param {number} current itt álljon a kurzor @param {(choice: Choice | null) => void} finish
   */
  constructor(items, sizes, note, current, finish) {
    this.#items = items;
    this.#sizes = sizes;
    this.#note = note;
    this.#current = clamp(current, 0, Math.max(0, items.length - 1));
    this.#finish = finish;
  }

  get hasCursor() {
    return false;
  }

  get current() {
    return this.#current;
  }

  /** @param {Trashed} item @returns {number | undefined} */
  #size(item) {
    return item.dir ? this.#sizes.get(item.id) : item.size;
  }

  /** A megjelöltek, vagy ha nincs ilyen, amelyiken a kurzor áll. */
  get #chosen() {
    const marked = this.#items.filter(({ id }) => this.#marked.has(id));
    return marked.length ? marked : this.#items.slice(this.#current, this.#current + 1);
  }

  /** @param {number} step */
  #move(step) {
    this.#current = clamp(this.#current + step, 0, Math.max(0, this.#items.length - 1));
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (key in moves) this.#move(moves[key]);
    else if (key === "Escape" || key === "F10") this.#finish(null);
    else if (!this.#items.length) return;
    else if (key === "Insert" || key === " ") {
      const { id } = this.#items[this.#current];
      if (!this.#marked.delete(id)) this.#marked.add(id);
      this.#move(1);
    } else if (key === "Enter" || /^[rR]$/.test(key)) this.#finish({ action: "trashrestore", items: this.#chosen, all: false });
    else if (key === "Delete" || key === "F8") this.#finish({ action: "trashpurge", items: this.#chosen, all: false });
    else if (/^[eE]$/.test(key)) this.#finish({ action: "trashpurge", items: this.#items, all: true });
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 4, 120);
    const height = Math.min(screen.rows - 4, Math.max(16, this.#items.length + 8));
    const x = Math.floor((screen.cols - width) / 2);
    const y = 1;
    const inner = width - 6;
    const name = inner - SIDE - 2;
    this.#height = height - 6;
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current >= this.#top + this.#height) this.#top = this.#current - this.#height + 1;

    closeOutside(screen, x, y, width, height);
    screen.attr(NORMAL);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 1, y, `╔${"═".repeat(width - 4)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 1, y + row, "║");
      screen.printAt(x + width - 2, y + row, "║");
    }
    screen.printAt(x + 1, y + height - 4, `╟${"─".repeat(width - 4)}╢`);
    screen.printAt(x + 1, y + height - 1, `╚${"═".repeat(width - 4)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y, " Trash ");
    screen.attr(BRIGHT);
    screen.printAt(x + 3, y + 1, `  ${"Deleted from".padEnd(name)}${" Size".padEnd(6)} When`);

    listZone(screen, x + 3, y + 2, inner, this.#height, {
      top: this.#top, count: this.#items.length, current: this.#current, set: (index) => { this.#current = index; },
    });
    this.#items.slice(this.#top, this.#top + this.#height).forEach((item, i) => {
      const marked = this.#marked.has(item.id);
      const size = this.#size(item);
      screen.attr(this.#top + i === this.#current ? CURSOR : marked ? BRIGHT : NORMAL);
      const text = `${marked ? "√" : " "} ${shorten(item.path + (item.dir ? "/" : ""), name - 1).padEnd(name)}`;
      screen.printAt(x + 3, y + 2 + i, `${text}${(size === undefined ? "<DIR>" : humanSize(size)).padStart(5)}  ${stamp(item.time)}`.padEnd(inner).slice(0, inner));
    });
    if (!this.#items.length) {
      screen.attr(BRIGHT);
      printCentered(screen, x + width / 2, y + 4, "The trash is empty");
    }

    const total = this.#items.reduce((sum, item) => sum + (this.#size(item) ?? 0), 0);
    const count = this.#marked.size;
    const line = `${this.#items.length} ${this.#items.length === 1 ? "item" : "items"}, ${humanSize(total)}${count ? `, ${count} selected` : ""}${this.#note && `. ${this.#note}`}`;
    const hints = "Enter: restore   Ins: select   Del: delete permanently   E: empty the trash   Esc: close";
    screen.attr(NORMAL);
    screen.printAt(x + 3, y + height - 3, shorten(line, inner).padEnd(inner));
    screen.attr(this.#items.length ? NORMAL : DIM);
    screen.printAt(x + 3, y + height - 2, shorten(hints, inner).padEnd(inner));
    hintZones(screen, x + 3, y + height - 2, hints);
  }
}
