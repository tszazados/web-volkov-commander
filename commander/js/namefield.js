// @ts-check
import { closeOutside } from "./mouse.js";
import { isClick } from "./screen.js";
import { clamp } from "./text.js";
/**
 * Shift+F6: a név átírása ott, ahol a panelben áll.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ x: number, y: number, width: number, left: number, right: number }} Place a név oszlopa, és a panel belsejének két széle
 */

const TEXT = 0x0f;
const MARKED = 0x70;

export class NameField {
  hasCursor = true;
  #chars; #caret; #marked; #place; #done;
  #offset = 0;

  /**
   * @param {string} name @param {number} marked az elejéből ennyi betű van kijelölve: az első leütött betű ezt cseréli le
   * @param {() => Place} place @param {(name: string | null) => void} done null = Esc
   */
  constructor(name, marked, place, done) {
    this.#chars = [...name];
    this.#marked = marked;
    this.#caret = marked || this.#chars.length;
    this.#place = place;
    this.#done = done;
  }

  /** @param {string} key */
  key(key) {
    if (key === "Escape" || key === "F10") return this.#done(null);
    if (key === "Enter") return this.#done(this.#chars.join(""));
    const marked = this.#marked;
    const typed = [...key].length === 1;
    if (!typed && !["ArrowLeft", "ArrowRight", "Home", "End", "Backspace", "Delete"].includes(key)) return;
    this.#marked = 0;
    if (key === "ArrowLeft") this.#caret = marked ? 0 : Math.max(0, this.#caret - 1);
    else if (key === "ArrowRight") this.#caret = marked ? marked : Math.min(this.#chars.length, this.#caret + 1);
    else if (key === "Home") this.#caret = 0;
    else if (key === "End") this.#caret = this.#chars.length;
    else if (marked) {
      this.#chars.splice(0, marked, ...(typed ? [key] : []));
      this.#caret = typed ? 1 : 0;
    } else if (typed) this.#chars.splice(this.#caret++, 0, key);
    else if (key === "Delete") this.#chars.splice(this.#caret, 1);
    else if (this.#caret > 0) this.#chars.splice(--this.#caret, 1);
  }

  /** @param {string} text */
  paste(text) {
    for (const char of text) this.key(char);
  }

  /** @param {Screen} screen */
  draw(screen) {
    const place = this.#place();
    // A hosszabb név túlnyúlik az oszlopán, de a panelen nem.
    const width = clamp(this.#chars.length + 1, place.width, place.right - place.left);
    const x = Math.min(place.x, place.right - width);
    this.#offset = clamp(this.#offset, Math.max(0, this.#caret - width + 1), Math.min(this.#caret, Math.max(0, this.#chars.length + 1 - width)));
    closeOutside(screen, x, place.y, width, 1);
    screen.attr(TEXT);
    screen.printAt(x, place.y, this.#chars.slice(this.#offset, this.#offset + width).join("").padEnd(width));
    const marked = clamp(this.#marked - this.#offset, 0, width);
    if (marked) {
      screen.attr(MARKED);
      screen.colorize(x, place.y, marked);
    }
    screen.zone(x, place.y, width, 1, (mouse) => {
      if (!isClick(mouse)) return "";
      this.#marked = 0;
      this.#caret = clamp(this.#offset + mouse.x - x, 0, this.#chars.length);
      return "";
    });
    screen.goto(x + this.#caret - this.#offset, place.y);
  }
}
