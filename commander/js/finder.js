// @ts-check
import { stream } from "./api.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Alt+F7: a Find File eredményablaka (VCFIND.INC). A keresés a szerveren fut, a találatok menet közben jönnek.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ path: string, dir: boolean, size?: number, time?: number, mode?: number }} Found
 * @typedef {"new" | "goto" | "panel" | "quit"} Choice
 */

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const CURSOR = 0x0f;

export class FindWindow {
  found = /** @type {Found[]} */ ([]);
  scanning = "";
  done = false;
  limited = false;
  error = "";
  #current = 0;
  #top = 0;
  #height = 10;
  #button = 1;
  #controller = new AbortController();
  #onChange; #finish;

  /**
   * @param {{ path: string, mask: string, text: string, options: import("./api.js").FindOptions }} query
   * @param {() => void} onChange @param {(choice: Choice, found: Found | undefined) => void} finish
   */
  constructor(query, onChange, finish) {
    this.query = query;
    this.#onChange = onChange;
    this.#finish = finish;
    void this.#run();
  }

  get hasCursor() {
    return false;
  }

  async #run() {
    const { path, mask, text, options } = this.query;
    const bytes = new TextEncoder().encode(text);
    let known = false; // a régi segédprogram a feltételeket szó nélkül figyelmen kívül hagyná
    try {
      for await (const message of stream({ action: "findfiles", path, mask, text: btoa(String.fromCharCode(...bytes)), options: JSON.stringify(options) }, this.#controller.signal)) {
        if (message.version) known = true;
        if (!known && Object.keys(options).length) throw new Error("the helper program is too old for these options");
        if (message.found) this.found.push({ path: message.found, dir: Boolean(message.dir), size: message.size, time: message.time, mode: message.mode });
        if (message.scan) this.scanning = message.scan;
        if (message.limit) this.limited = true;
        this.#onChange();
      }
    } catch (error) {
      if (!this.#controller.signal.aborted) this.error = /** @type {Error} */ (error).message;
    }
    this.done = true;
    this.#onChange();
  }

  stop() {
    this.#controller.abort();
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (key in moves) this.#current = clamp(this.#current + moves[key], 0, Math.max(0, this.found.length - 1));
    else if (key === "Tab" || key === "ArrowRight") this.#button = (this.#button + 1) % 4;
    else if (key === "Shift+Tab" || key === "ArrowLeft") this.#button = (this.#button + 3) % 4;
    else if (key === "Escape" || key === "F10") this.#choose(3);
    else if (key === "Enter") this.#choose(this.#button);
    else if (/^[sSnN]$/.test(key)) this.#choose(0);
    else if (/^[gG]$/.test(key)) this.#choose(1);
    else if (/^[pP]$/.test(key)) this.#choose(2);
    else if (/^[qQ]$/.test(key)) this.#choose(3);
  }

  /** @param {number} button 0: Stop vagy New search, 1: Go to, 2: to Panel, 3: Quit */
  #choose(button) {
    if (button === 0 && !this.done) {
      this.stop();
      return;
    }
    if ((button === 1 || button === 2) && !this.found.length) return;
    this.stop();
    this.#finish(button === 0 ? "new" : button === 1 ? "goto" : button === 2 ? "panel" : "quit", this.found[this.#current]);
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 4, 76);
    const height = screen.rows - 4;
    const x = Math.floor((screen.cols - width) / 2);
    const y = 2;
    screen.attr(NORMAL);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 2, y + 1, `╔${"═".repeat(width - 6)}╗`);
    for (let row = 2; row < height - 1; row++) {
      screen.printAt(x + 2, y + row, "║");
      screen.printAt(x + width - 3, y + row, "║");
    }
    screen.printAt(x + 2, y + height - 5, `╟${"─".repeat(width - 6)}╢`);
    screen.printAt(x + 2, y + height - 2, `╚${"═".repeat(width - 6)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y + 1, " Find File ");

    const inner = width - 8;
    this.#height = height - 7;
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current >= this.#top + this.#height) this.#top = this.#current - this.#height + 1;
    this.found.slice(this.#top, this.#top + this.#height).forEach((item, i) => {
      screen.attr(this.#top + i === this.#current ? CURSOR : NORMAL);
      screen.printAt(x + 4, y + 2 + i, shorten(item.path + (item.dir ? "/" : ""), inner).padEnd(inner));
    });

    screen.attr(NORMAL);
    const count = `${this.found.length} file${this.found.length === 1 ? "" : "s"} found${this.limited ? " (limit reached)" : ""}.`;
    const status = this.error ? `Error: ${this.error}` : this.done ? count : `Scanning: ${this.scanning}`;
    screen.printAt(x + 4, y + height - 4, shorten(status, inner).padEnd(inner));
    if (!this.done) {
      screen.attr(BRIGHT);
      screen.printAt(x + width - 6 - count.length, y + height - 4, ` ${count}`);
    }
    const buttons = [this.done ? "[ New search ]" : "[ Stop ]", "[ Go to ]", "[ to Panel ]", "[ Quit ]"];
    let buttonX = x + Math.floor((width - buttons.join("   ").length) / 2);
    buttons.forEach((label, i) => {
      screen.attr(i === this.#button ? CURSOR : NORMAL);
      screen.printAt(buttonX, y + height - 3, label);
      buttonX += label.length + 3;
    });
  }
}
