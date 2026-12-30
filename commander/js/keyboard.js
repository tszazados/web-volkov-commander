// @ts-check
import { closeOutside, hintZones, listZone } from "./mouse.js";
import { COMMANDS, CONTEXTS, defaultKeys, keyText } from "./keys.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Options / Keyboard: a billentyűk átállítása. Enter után a következő leütés lesz a parancs új billentyűje, Ins után még egy
 * billentyűje. Minden billentyűnek külön sora van.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./keys.js").Context} Context
 * @typedef {import("./keys.js").Command} Command
 * @typedef {{ context: Context, command?: Command, at: number, key: string }} Row at: a parancs hányadik billentyűje; parancs nélkül a csoport címe
 */

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const CURSOR = 0x0f;
const INPUT = 0x70;
const KEY_WIDTH = 16;

export class KeyboardWindow {
  /** A következő leütést kéri, bármi legyen is az. */
  waiting = false;
  #keys; #confirm; #finish;
  #current = 1; #top = 0; #height = 10;
  #note = "";
  /** Akinek épp még egy billentyűt adunk; addig annak is van sora. @type {Command | null} */
  #adding = null;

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

  /** @returns {Row[]} */
  get #rows() {
    return /** @type {Context[]} */ (Object.keys(COMMANDS)).flatMap((context) => [{ context, at: 0, key: "" }, ...COMMANDS[context].flatMap((command) => {
      const keys = this.#keys.keysOf(context, command.id);
      return (command === this.#adding || !keys.length ? [...keys, ""] : keys).map((key, at) => ({ context, command, at, key }));
    })]);
  }

  /** @param {string} name a leütött billentyű */
  async take(name) {
    this.waiting = false;
    const { context, command, at } = this.#rows[this.#current];
    this.#adding = null;
    if (!command) return;
    this.#stand(context, command, at); // a kérdés alatt is
    if (name !== "Escape" && await this.#free(context, command, name)) this.#note = this.#keys.assign(context, command.id, name, at);
    this.#stand(context, command, at);
  }

  /** Elvehető-e attól, akié most; amit nem lehet kiosztani, azt nem kérdezzük. @param {Context} context @param {Command} command @param {string} name */
  async #free(context, command, name) {
    const owner = this.#keys.ownerOf(context, name);
    return !owner || owner.id === command.id || this.#keys.problem(context, command.id, [name]) !== ""
      || this.#confirm(`${keyText(name)} belongs to this command:`, owner.label, "Take it away?");
  }

  /** A változás után a kurzor maradjon a parancson, ha lehet, ugyanazon a billentyűjén. @param {Context} context @param {Command} command @param {number} at */
  #stand(context, command, at) {
    const rows = this.#rows;
    const first = rows.findIndex((row) => row.context === context && row.command === command);
    while (at && rows[first + at]?.command !== command) at--;
    this.#current = first + at;
  }

  /** @param {number} from @param {number} step */
  #move(from, step) {
    const rows = this.#rows;
    let at = clamp(from, 0, rows.length - 1);
    while (rows[at] && !rows[at].command) at += step;
    this.#current = rows[at] ? at : 1;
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
    else if (key === "End") this.#move(Infinity, -1);
    else if (key === "Tab") this.#nextGroup();
    else if (key === "Enter") this.waiting = true;
    else if (key === "Insert") this.#add();
    else if (key === "Delete") this.#remove();
    else if (key === "Backspace") void this.#restore();
    else if (key === "F8") void this.#restoreAll();
    else if (key === "Escape" || key === "F10") this.#finish();
    else if (key.length === 1) this.#jump(key.toLowerCase());
  }

  /** Még egy billentyű a parancsnak. */
  #add() {
    const { context, command } = this.#rows[this.#current];
    if (!command) return;
    this.#adding = command;
    this.waiting = true;
    this.#stand(context, command, this.#keys.keysOf(context, command.id).length);
  }

  #remove() {
    const { context, command, at } = this.#rows[this.#current];
    if (!command) return;
    this.#note = this.#keys.assign(context, command.id, "", at);
    this.#stand(context, command, at);
  }

  /** A parancs eredeti billentyűi vissza. */
  async #restore() {
    const { context, command, at } = this.#rows[this.#current];
    if (!command) return;
    const keys = [];
    for (const key of defaultKeys(context, command.id)) if (await this.#free(context, command, key)) keys.push(key);
    this.#note = this.#keys.set(context, command.id, keys);
    this.#stand(context, command, at);
  }

  async #restoreAll() {
    const { context, command, at } = this.#rows[this.#current];
    if (!(await this.#confirm("Do you want to restore the original keys?"))) return;
    this.#keys.reset();
    if (command) this.#stand(context, command, at);
  }

  #nextGroup() {
    const next = this.#rows.findIndex((row, i) => i > this.#current && !row.command);
    this.#move(next < 0 ? 0 : next, 1);
  }

  /** A következő parancs, amelyik ezzel a betűvel kezdődik. @param {string} letter */
  #jump(letter) {
    const rows = this.#rows;
    for (let i = 1; i <= rows.length; i++) {
      const at = (this.#current + i) % rows.length;
      if (!rows[at].at && rows[at].command?.label.toLowerCase().startsWith(letter)) {
        this.#current = at;
        return;
      }
    }
  }

  /** @param {Screen} screen */
  draw(screen) {
    const rows = this.#rows;
    const width = Math.min(screen.cols - 4, 76);
    const height = Math.min(screen.rows - 3, rows.length + 6);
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
      top: this.#top, count: rows.length, current: this.#current,
      set: (index) => { if (!this.waiting) this.#move(index, index < this.#current ? -1 : 1); },
    });
    rows.slice(this.#top, this.#top + this.#height).forEach(({ context, command, at, key }, i) => {
      const rowY = y + 1 + i;
      if (!command) {
        screen.attr(BRIGHT);
        screen.printAt(x + 4, rowY, CONTEXTS[context]);
        return;
      }
      const current = this.#top + i === this.#current;
      const changed = this.#keys.isChanged(context, command.id);
      screen.attr(current ? CURSOR : NORMAL);
      screen.printAt(x + 4, rowY, ` ${changed && !at ? "*" : " "} ${at ? "  also" : shorten(command.label, inner - KEY_WIDTH - 4)}`.padEnd(inner));
      screen.attr(current && this.waiting ? INPUT : current ? CURSOR : changed ? BRIGHT : NORMAL);
      screen.printAt(x + 4 + inner - KEY_WIDTH, rowY, (current && this.waiting ? "press the key..." : key ? keyText(key) : "-").padEnd(KEY_WIDTH));
    });
    screen.attr(this.#note ? BRIGHT : NORMAL);
    const [first, second] = this.#note ? [this.#note, ""]
      : this.waiting ? [this.#adding ? "Press one more key for the command." : "Press the new key of the command.", "Esc: leave it as it is"]
      : ["Enter: change   Ins: one more   Del: remove   Backspace: original", "F8: all original   Tab: next group   * changed   Esc: close"];
    screen.printAt(x + 4, y + height - 3, shorten(first, inner).padEnd(inner));
    screen.attr(NORMAL);
    screen.printAt(x + 4, y + height - 2, second.padEnd(inner));
    hintZones(screen, x + 4, y + height - 3, first);
    hintZones(screen, x + 4, y + height - 2, second);
  }
}
