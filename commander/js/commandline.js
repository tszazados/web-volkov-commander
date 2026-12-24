// @ts-check
import { isClick } from "./screen.js";
import { clamp, shorten } from "./text.js";
/** @typedef {import("./screen.js").Screen} Screen */

const HISTORY_KEY = "commander.history";
const MAX_HISTORY = 100;

/** Az alsó parancssor és az előzményei. */
export class CommandLine {
  #chars = /** @type {string[]} */ ([]);
  #caret = 0;
  #history = loadHistory();
  #position = this.#history.length;

  /** A korábbi parancsok, a legrégebbi elöl. */
  get history() {
    return [...this.#history];
  }

  get text() {
    return this.#chars.join("");
  }

  /** @param {string} text */
  set text(text) {
    this.#chars = [...text];
    this.#caret = this.#chars.length;
  }

  /** @param {string} text */
  insert(text) {
    const chars = [...text.normalize("NFC")];
    this.#chars.splice(this.#caret, 0, ...chars);
    this.#caret += chars.length;
  }

  /** @param {number} delta */
  move(delta) {
    this.#caret = Math.max(0, Math.min(this.#chars.length, this.#caret + delta));
  }

  backspace() {
    if (this.#caret > 0) this.#chars.splice(--this.#caret, 1);
  }

  delete() {
    this.#chars.splice(this.#caret, 1);
  }

  /** @param {-1 | 1} step */
  recall(step) {
    this.#position = Math.max(0, Math.min(this.#history.length, this.#position + step));
    this.text = this.#history[this.#position] ?? "";
  }

  /** Kiüríti a sort, és megjegyzi a parancsot. @returns {string} */
  take() {
    const command = this.text;
    this.text = "";
    this.#history = [...this.#history.filter((old) => old !== command), command].slice(-MAX_HISTORY);
    this.#position = this.#history.length;
    localStorage.setItem(HISTORY_KEY, JSON.stringify(this.#history));
    return command;
  }

  /** @param {Screen} screen @param {number} y @param {string} path */
  draw(screen, y, path) {
    const prompt = shorten(path, Math.floor(screen.cols / 2)) + ">";
    const room = screen.cols - prompt.length;
    const offset = Math.max(0, this.#caret - room + 1);
    screen.attr(0x07);
    screen.printAt(0, y, (prompt + this.#chars.slice(offset, offset + room).join("")).padEnd(screen.cols));
    screen.goto(prompt.length + this.#caret - offset, y);
    screen.zone(0, y, screen.cols, 1, (mouse) => {
      if (isClick(mouse)) this.#caret = clamp(mouse.x - prompt.length + offset, 0, this.#chars.length);
      return "";
    });
  }
}

/** @returns {string[]} */
function loadHistory() {
  try {
    const saved = JSON.parse(localStorage.getItem(HISTORY_KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((item) => typeof item === "string") : [];
  } catch {
    return [];
  }
}
