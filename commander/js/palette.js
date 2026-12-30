// @ts-check
import { closeOutside, hintZones, listZone } from "./mouse.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Parancs keresése: ahogy gépelik a szavait, a lista rövidül. Üresen minden menütétel benne van.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {object} Entry
 * @property {string} [id]
 * @property {string} label
 * @property {string} group a menü címe, vagy "" ha egyik menüben sincs
 * @property {string[]} keys a billentyűi, ahogy a képernyőn látszanak
 * @property {boolean} hot a label nagybetűje a menüben a gyorsbillentyűje
 * @property {boolean} [checked]
 * @property {() => void} [action] nélküle most nem használható
 * @property {string} words más szavak, amelyekkel kereshetik
 */

const NORMAL = 0x3f;
const HOT = 0x3e;
const CURSOR = 0x0f;
const CURSOR_HOT = 0x0e;
const DISABLED = 0x30;
const CURSOR_DISABLED = 0x07;
const INPUT = 0x70;
const KEYS_WIDTH = 23;
const GROUP_WIDTH = 10;
const TITLE = " Look for a command ";

/** @param {string} text */
const wordsOf = (text) => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);

/** Mennyire illik rá egy szó: 0 a legjobban, -1 sehogy. @param {Entry} entry @param {string} word */
function rank({ label, group, keys, words }, word) {
  const text = label.toLowerCase();
  if (text.startsWith(word)) return 0;
  if (text.split(/[\s-]+/).some((part) => part.startsWith(word))) return 1;
  if (text.includes(word)) return 2;
  const others = wordsOf(`${words} ${group}`);
  if (/director/.test(text)) others.push("folder", "folders");
  if (others.some((other) => other.startsWith(word))) return 3;
  return keys.some((key) => key.toLowerCase() === word || key.toLowerCase().split("+").at(-1) === word) ? 3 : -1;
}

/** Amelyikre minden szó illik; elöl a legjobban illők, egyformák közt a menü sorrendje marad, de ami most nem használható, az hátul. @param {Entry[]} entries @param {string} query */
export function search(entries, query) {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return entries;
  return entries.flatMap((entry) => {
    const ranks = words.map((word) => rank(entry, word));
    return ranks.includes(-1) ? [] : [{ entry, score: ranks.reduce((sum, value) => sum + value, entry.action ? 0 : 100) }];
  }).sort((a, b) => a.score - b.score).map(({ entry }) => entry);
}

export class PaletteWindow {
  #entries; #done;
  #query = "";
  #found;
  #current = 0; #top = 0; #height = 10;
  #note = "";

  /** @param {Entry[]} entries @param {(entry: Entry | null) => void} done null = Esc */
  constructor(entries, done) {
    this.#entries = this.#found = entries;
    this.#done = done;
  }

  get hasCursor() {
    return true;
  }

  /** @param {string} query */
  #search(query) {
    this.#query = query;
    this.#found = search(this.#entries, query);
    this.#current = this.#top = 0;
  }

  /** @param {string} text */
  paste(text) {
    this.#search(this.#query + text.replace(/\s+/g, " "));
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    this.#note = "";
    if (key in moves) this.#current = clamp(this.#current + moves[key], 0, Math.max(0, this.#found.length - 1));
    else if (key === "Escape" || key === "F10") this.#done(null);
    else if (key === "Enter") this.#choose(this.#found[this.#current]);
    else if (key === "Backspace") this.#search([...this.#query].slice(0, -1).join(""));
    else if ([...key].length === 1) this.#search(this.#query + key);
  }

  /** @param {Entry | undefined} entry */
  #choose(entry) {
    if (entry?.action) this.#done(entry);
    else if (entry) this.#note = "This can't be used here now.";
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 4, 80);
    const height = Math.min(screen.rows - 3, 26);
    const x = Math.floor((screen.cols - width) / 2);
    const y = Math.max(0, Math.floor((screen.rows - height) / 2) - 1);
    const inner = width - 8;
    const line = "─".repeat(width - 6);
    this.#height = height - 6;
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current >= this.#top + this.#height) this.#top = this.#current - this.#height + 1;

    screen.attr(NORMAL);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 2, y, `╔${"═".repeat(width - 6)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 2, y + row, "║");
      screen.printAt(x + width - 3, y + row, "║");
    }
    screen.printAt(x + 2, y + 2, `╟${line}╢`);
    screen.printAt(x + 2, y + height - 3, `╟${line}╢`);
    screen.printAt(x + 2, y + height - 1, `╚${"═".repeat(width - 6)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y, TITLE);

    closeOutside(screen, x, y, width, height);
    listZone(screen, x + 4, y + 3, inner, this.#height, {
      top: this.#top, count: this.#found.length, current: this.#current, set: (index) => { this.#current = index; },
    });
    const shown = [...this.#query].slice(1 - inner).join("");
    screen.attr(INPUT);
    screen.printAt(x + 4, y + 1, shown.padEnd(inner));
    screen.goto(x + 4 + [...shown].length, y + 1);

    const room = inner - 3 - GROUP_WIDTH - KEYS_WIDTH;
    this.#found.slice(this.#top, this.#top + this.#height).forEach((entry, i) => {
      const current = this.#top + i === this.#current;
      const label = shorten(entry.label, room);
      const rowY = y + 3 + i;
      screen.attr(entry.action ? (current ? CURSOR : NORMAL) : current ? CURSOR_DISABLED : DISABLED);
      screen.printAt(x + 4, rowY, `${entry.checked ? "√" : " "} ${label.padEnd(room)} ${entry.group.padEnd(GROUP_WIDTH)}${shorten(entry.keys.join(", "), KEYS_WIDTH).padEnd(KEYS_WIDTH)}`);
      const hot = entry.hot && entry.action ? label.search(/[A-Z]/) : -1;
      if (hot < 0) return;
      screen.attr(current ? CURSOR_HOT : HOT);
      screen.colorize(x + 6 + hot, rowY, 1);
    });
    screen.attr(NORMAL);
    if (!this.#found.length) printCentered(screen, x + width / 2, y + 4, "There is no such command.");
    const hint = "Enter: do it   Esc: close";
    screen.attr(this.#note ? HOT : NORMAL);
    screen.printAt(x + 4, y + height - 2, (this.#note || hint).padEnd(inner));
    if (!this.#note) hintZones(screen, x + 4, y + height - 2, hint);
  }
}
