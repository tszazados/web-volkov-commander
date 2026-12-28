// @ts-check
import { closeOutside, listZone } from "./mouse.js";
import { isClick } from "./screen.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Párbeszédablak a Volkov Commander méretezésével és színeivel (VCSUB1.INC, DialBox).
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ button: number, value: string, key?: string }} Result
 * @typedef {object} Options
 * @property {string} title
 * @property {string[]} text
 * @property {{ value: string, width: number }} [input]
 * @property {string} [bright] ez a rész kiemelve látszik a szövegben
 * @property {number} [minWidth]
 * @property {string[]} [buttons]
 * @property {string[]} [list] gombok helyett függőleges lista; a tételek első betűje a gyorsbillentyű
 * @property {boolean} [hotkeys] false: a lista tételeinek nincs gyorsbillentyűje
 * @property {number} [selected] a lista kiinduló tétele
 * @property {string[]} [keys] ezekre a billentyűkre is bezárul, a kijelölt tétellel és a billentyűvel
 * @property {number} [centerX] erre az oszlopra igazítva, különben középen
 * @property {boolean} [error] piros ablak
 * @property {(index: number) => void} [onMove] a lista kurzora másik tételre lépett
 */

const BOX = { normal: 0x70, bright: 0x7e, cursor: 0x30, y: 5 };
const ERROR = { normal: 0x4f, bright: 0x4e, cursor: 0x70, y: 9 };

export class Dialog {
  #options; #done; #colors;
  #value = ""; #caret = 0; #offset = 0;
  #typed = false; // az első leütött betű lecseréli a felkínált szöveget
  #button = 0;
  #listTop = 0; // a hosszú lista első látható tétele
  #onInput;
  /** Elfogja a billentyűket, de még nem látszik. @type {boolean} */
  hidden = false;

  /** @param {Options} options @param {(result: Result | null) => void} done null = Esc */
  constructor(options, done) {
    this.#options = options;
    this.#done = done;
    this.#colors = options.error ? ERROR : BOX;
    this.#value = options.input?.value ?? "";
    this.#onInput = Boolean(options.input);
    this.#button = options.selected ?? 0;
  }

  /** @param {string[]} text */
  set text(text) {
    this.#options.text = text;
  }

  get hasCursor() {
    return this.#onInput;
  }

  /** @param {string} key */
  key(key) {
    const { list } = this.#options;
    const buttons = list ?? this.#options.buttons ?? [];
    if (this.hidden && key !== "Escape") return;
    if (key === "Escape" || key === "F10") return this.#done(null);
    if (!buttons.length && !this.#options.input) return; // csak megszakítani lehet
    const before = this.#button;
    this.#press(key, buttons);
    if (this.#button !== before) this.#options.onMove?.(this.#button);
  }

  /** @param {string} key @param {string[]} buttons */
  #press(key, buttons) {
    const { list } = this.#options;
    if (key === "Enter") return this.#done({ button: this.#button, value: this.#value });
    if (this.#options.keys?.includes(key)) return this.#done({ button: this.#button, value: this.#value, key });
    if (this.#options.input && buttons.length && ["Tab", "ArrowUp", "ArrowDown"].includes(key)) {
      this.#onInput = !this.#onInput;
    } else if (this.#onInput) {
      this.#edit(key);
    } else if (buttons.length) {
      if (list && key === "ArrowUp") key = "ArrowLeft";
      if (list && (key === "ArrowDown" || key === " ")) key = "ArrowRight";
      if (key === "Home" || key === "PageUp") this.#button = 0;
      else if (key === "End" || key === "PageDown") this.#button = buttons.length - 1;
      else if (key === "ArrowLeft") this.#button = (this.#button + buttons.length - 1) % buttons.length;
      else if (key === "ArrowRight" || key === "Tab") this.#button = (this.#button + 1) % buttons.length;
      else if (key.length === 1 && this.#options.hotkeys !== false) {
        // A listában a számjegy is gyorsbillentyű (a szerver meghajtói 0-tól számozva).
        const hotkey = list ? /[A-Z0-9]/ : /[A-Z]/;
        const hit = buttons.findIndex((label) => label.match(hotkey)?.[0] === key.toUpperCase());
        if (hit >= 0) this.#done({ button: hit, value: this.#value });
      }
    }
  }

  /** @param {string} key */
  #edit(key) {
    let chars = [...this.#value];
    if (key === "ArrowLeft") this.#caret = Math.max(0, this.#caret - 1);
    else if (key === "ArrowRight") this.#caret = Math.min(chars.length, this.#caret + 1);
    else if (key === "Home") this.#caret = 0;
    else if (key === "End") this.#caret = chars.length;
    else if (key === "Delete") chars.splice(this.#caret, 1);
    else if (key === "Backspace") {
      if (this.#caret > 0) chars.splice(--this.#caret, 1);
    } else if ([...key].length === 1) {
      if (!this.#typed) {
        chars = [];
        this.#caret = 0;
      }
      chars.splice(this.#caret++, 0, key);
    } else return;
    this.#typed = true;
    this.#value = chars.join("");
  }

  /** @param {Screen} screen */
  draw(screen) {
    if (this.hidden) return;
    const { title, text, input, buttons = [], error, bright, list = [] } = this.#options;
    const { normal, cursor, bright: highlight, y: baseY } = this.#colors;
    const gap = 3;
    const buttonsWidth = buttons.reduce((sum, label) => sum + label.length + gap, -gap);
    const limit = screen.cols - 16;
    const longest = Math.min(limit, Math.max(title.length, this.#options.minWidth ?? 0, input?.width ?? 0, buttonsWidth, ...[...text, ...list].map((line) => line.length)));

    // A kereten kívül oldalt 3 karakter, fent és lent 1 sor margó van.
    const width = longest + 10;
    const x = clamp((this.#options.centerX ?? Math.floor(screen.cols / 2)) - Math.floor((width + 1) / 2), 0, screen.cols - width - 2);
    const center = x + Math.floor((width + 1) / 2);
    const separator = buttons.length > 0 && !error;
    const visible = Math.max(1, Math.min(list.length, screen.rows - Math.floor((baseY * screen.rows) / 25) - text.length - (input ? 1 : 0) - (separator ? 1 : 0) - (buttons.length ? 1 : 0) - 5));
    if (this.#button < this.#listTop) this.#listTop = this.#button;
    if (this.#button >= this.#listTop + visible) this.#listTop = this.#button - visible + 1;
    const content = text.length + Math.min(list.length, visible) + (input ? 1 : 0) + (separator ? 1 : 0) + (buttons.length ? 1 : 0);
    const height = content + 4;
    const y = Math.floor((baseY * screen.rows) / 25);

    if (list.length) closeOutside(screen, x, y, width, height); // a többinek van gombja
    screen.attr(normal);
    screen.fill(x, y, width, height, " ");
    const line = "═".repeat(longest + 2);
    screen.printAt(x + 3, y + 1, `╔${line}╗`);
    for (let row = 2; row < height - 2; row++) {
      screen.printAt(x + 3, y + row, "║");
      screen.printAt(x + width - 4, y + row, "║");
    }
    screen.printAt(x + 3, y + height - 2, `╚${line}╝`);
    for (let row = 1; row < height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);

    screen.attr(normal);
    printCentered(screen, center, y + 1, title);
    let row = y + 2;
    for (const item of text) {
      printCentered(screen, center, row, shorten(item, longest));
      const at = bright ? item.indexOf(bright) : -1;
      if (bright && at >= 0) {
        screen.attr(highlight);
        screen.colorize(center - Math.floor((item.length + 1) / 2) + at, row, bright.length);
        screen.attr(normal);
      }
      row++;
    }
    if (list.length) {
      listZone(screen, x + 4, row, longest + 2, Math.min(list.length, visible), {
        top: this.#listTop, count: list.length, current: this.#button, set: (index) => {
          this.#button = index;
          this.#options.onMove?.(index);
        },
      });
    }
    list.slice(this.#listTop, this.#listTop + visible).forEach((item, at) => {
      screen.attr(this.#listTop + at === this.#button ? cursor : normal);
      screen.printAt(x + 4, row++, ` ${shorten(item, longest).padEnd(longest)} `);
    });

    if (input) {
      if (this.#caret < this.#offset) this.#offset = this.#caret;
      if (this.#caret >= this.#offset + input.width) this.#offset = this.#caret - input.width + 1;
      screen.attr(cursor);
      screen.printAt(x + 5, row, [...this.#value].slice(this.#offset, this.#offset + input.width).join("").padEnd(input.width));
      screen.zone(x + 5, row, input.width, 1, (mouse) => {
        if (!isClick(mouse)) return "";
        this.#onInput = this.#typed = true;
        this.#caret = Math.min([...this.#value].length, this.#offset + mouse.x - x - 5);
        return "";
      });
      if (this.#onInput) screen.goto(x + 5 + this.#caret - this.#offset, row);
      row++;
    }
    if (separator) {
      screen.attr(normal);
      screen.printAt(x + 3, row++, `╟${"─".repeat(longest + 2)}╢`);
    }
    let buttonX = center - Math.floor((buttonsWidth + 1) / 2);
    buttons.forEach((label, i) => {
      screen.attr(i === this.#button && !this.#onInput ? cursor : normal);
      screen.printAt(buttonX, row, label);
      screen.zone(buttonX, row, label.length, 1, (mouse) => {
        if (!isClick(mouse)) return "";
        this.#onInput = false;
        this.#button = i;
        return "Enter";
      });
      buttonX += label.length + gap;
    });
  }
}
