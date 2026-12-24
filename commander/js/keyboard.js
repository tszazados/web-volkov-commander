// @ts-check
import { closeOutside, hintZones, listZone } from "./mouse.js";
import { COMMANDS, CONTEXTS, defaultKey, keyText } from "./keys.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Options / Keyboard: a billentyűk átállítása. Enter után a következő leütés lesz a parancs új billentyűje.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./keys.js").Context} Context
 * @typedef {import("./keys.js").Command} Command
 * @typedef {{ context: Context, command?: Command }} Row parancs nélkül a csoport címe
 */

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const CURSOR = 0x0f;
const INPUT = 0x70;
const KEY_WIDTH = 16;

/** @type {Row[]} */
const ROWS = /** @type {Context[]} */ (Object.keys(COMMANDS)).flatMap((context) =>
  [{ context }, ...COMMANDS[context].map((command) => ({ context, command }))]);

export class KeyboardWindow {
  /** A következő leütést kéri, bármi legyen is az. */
  waiting = false;
  #keys; #confirm; #finish;
  #current = 1; #top = 0; #height = 10;
  #note = "";

  /**
   * @param {import("./keys.js").KeyMap} keys
   * @param {(...text: string[]) => Promise<boolean>} confirm @param {() => void} finish
   */
  constructor(keys, confirm, finish) {
    this.#keys = keys;
    this.#confirm = confirm;
    this.#finish = finish;
  }

  get hasCursor() {
    return false;
  }

  /** @param {string} name a leütött billentyű */
  async take(name) {
    this.waiting = false;
    const { context, command } = ROWS[this.#current];
    if (!command || name === "Escape") return;
    const owner = this.#keys.ownerOf(context, name);
    if (owner && owner.id !== command.id && this.#keys.assignable(context, command.id, name) === ""
      && !(await this.#confirm(`${keyText(name)} belongs to this command:`, owner.label, "Take it away?"))) return;
    this.#assign(name);
  }

  /** @param {string} name */
  #assign(name) {
    const { context, command } = ROWS[this.#current];
    if (command) this.#note = this.#keys.assign(context, command.id, name);
  }

  /** @param {number} from @param {number} step */
  #move(from, step) {
    let at = clamp(from, 0, ROWS.length - 1);
    while (ROWS[at] && !ROWS[at].command) at += step;
    this.#current = ROWS[at] ? at : 1;
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    this.#note = "";
    if (key === "ArrowUp") this.#move(this.#current - 1, -1);
    else if (key === "ArrowDown") this.#move(this.#current + 1, 1);
    else if (key === "PageUp") this.#move(this.#current - page, -1);
    else if (key === "PageDown") this.#move(this.#current + page, 1);
    else if (key === "Home") this.#move(0, 1);
    else if (key === "End") this.#move(ROWS.length - 1, -1);
    else if (key === "Tab") this.#nextGroup();
    else if (key === "Enter") this.waiting = true;
    else if (key === "Delete") this.#assign("");
    else if (key === "Backspace") void this.#restore();
    else if (key === "F8") void this.#restoreAll();
    else if (key === "Escape" || key === "F10") this.#finish();
    else if (key.length === 1) this.#jump(key.toLowerCase());
  }

  /** Az eredeti billentyű vissza. */
  async #restore() {
    const { command } = ROWS[this.#current];
    if (!command) return;
    const key = defaultKey(command.id);
    if (key) await this.take(key);
    else this.#assign("");
  }

  async #restoreAll() {
    if (await this.#confirm("Do you want to restore the original keys?")) this.#keys.reset();
  }

  #nextGroup() {
    const next = ROWS.findIndex((row, i) => i > this.#current && !row.command);
    this.#move(next < 0 ? 0 : next, 1);
  }

  /** A következő parancs, amelyik ezzel a betűvel kezdődik. @param {string} letter */
  #jump(letter) {
    for (let i = 1; i <= ROWS.length; i++) {
      const at = (this.#current + i) % ROWS.length;
      if (ROWS[at].command?.label.toLowerCase().startsWith(letter)) {
        this.#current = at;
        return;
      }
    }
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 4, 76);
    const height = Math.min(screen.rows - 3, ROWS.length + 6);
    const x = Math.floor((screen.cols - width) / 2);
    const y = Math.max(0, Math.floor((screen.rows - height) / 2) - 1);
    const inner = width - 8;
    this.#height = height - 6;
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current === 1) this.#top = 0;
    if (this.#current >= this.#top + this.#height) this.#top = this.#current - this.#height + 1;

    screen.attr(NORMAL);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 2, y, `╔${"═".repeat(width - 6)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 2, y + row, "║");
      screen.printAt(x + width - 3, y + row, "║");
    }
    screen.printAt(x + 2, y + height - 4, `╟${"─".repeat(width - 6)}╢`);
    screen.printAt(x + 2, y + height - 1, `╚${"═".repeat(width - 6)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y, " Keyboard ");

    closeOutside(screen, x, y, width, height);
    listZone(screen, x + 4, y + 1, inner, this.#height, {
      top: this.#top, count: ROWS.length, current: this.#current,
      set: (index) => { if (!this.waiting) this.#move(index, index < this.#current ? -1 : 1); },
    });
    ROWS.slice(this.#top, this.#top + this.#height).forEach(({ context, command }, i) => {
      const rowY = y + 1 + i;
      if (!command) {
        screen.attr(BRIGHT);
        screen.printAt(x + 4, rowY, CONTEXTS[context]);
        return;
      }
      const current = this.#top + i === this.#current;
      const changed = this.#keys.isChanged(context, command.id);
      const key = this.#keys.keyOf(context, command.id);
      screen.attr(current ? CURSOR : NORMAL);
      screen.printAt(x + 4, rowY, ` ${changed ? "*" : " "} ${shorten(command.label, inner - KEY_WIDTH - 4)}`.padEnd(inner));
      screen.attr(current && this.waiting ? INPUT : current ? CURSOR : changed ? BRIGHT : NORMAL);
      screen.printAt(x + 4 + inner - KEY_WIDTH, rowY, (current && this.waiting ? "press the key..." : key ? keyText(key) : "-").padEnd(KEY_WIDTH));
    });
    screen.attr(this.#note ? BRIGHT : NORMAL);
    const [first, second] = this.#note ? [this.#note, ""]
      : this.waiting ? ["Press the new key of the command.", "Esc: leave it as it is"]
      : ["Enter: change   Del: no key   Backspace: original   * changed", "F8: all original   Tab: next group   Esc: close"];
    screen.printAt(x + 4, y + height - 3, shorten(first, inner).padEnd(inner));
    screen.attr(NORMAL);
    screen.printAt(x + 4, y + height - 2, second.padEnd(inner));
    hintZones(screen, x + 4, y + height - 3, first);
    hintZones(screen, x + 4, y + height - 2, second);
  }
}
