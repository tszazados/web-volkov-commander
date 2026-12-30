// @ts-check
import { isClick } from "./screen.js";
import { clamp } from "./text.js";
/**
 * Az F9 legördülő menüje, a Volkov Commander kiosztásával (VCMENU.INC).
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ text: string, action?: () => void, checked?: boolean, id?: string, label?: string }} MenuItem akció nélkül a tétel
 *   kikapcsolt; az id a parancsé (keys.js), a label a felirat a billentyű nélkül, és ahol a menün kívül is érthető
 * @typedef {{ title: string, items: (MenuItem | null)[], action?: () => void }} MenuColumn a null elválasztó vonal; akció csak annak
 *   a címnek van, amelyik alatt nincs lista: ez maga a parancs
 */

const BAR = 0x30;
const BAR_CURSOR = 0x0f;
const BORDER = 0x30;
const TEXT = 0x3f;
const HOT = 0x3e;
const CURSOR = 0x0f;
const CURSOR_HOT = 0x0e;
const DISABLED = 0x30;

export class Menu {
  active = false;
  #column = 0;
  /** A kiválasztott tétel, vagy -1, ha csak a felső sor aktív. */
  #item = -1;
  /** Nyitott listáról léptek egy olyan címre, amelyik alatt nincs: a következőnél megint lenyílik. */
  #passing = false;
  #build;
  #done;
  /** Az utoljára rajzolt lista helye; ha nem fér ki, a top az első látható tétele. */
  #box = { x: 0, width: 0, top: 0, rows: 0 };

  /** @param {() => MenuColumn[]} build az aktuális állapotnak megfelelő menü @param {() => void} done minden parancs után lefut */
  constructor(build, done) {
    this.#build = build;
    this.#done = done;
  }

  /** @param {number} column */
  open(column) {
    this.active = true;
    this.#column = column;
    this.#item = -1;
    this.#passing = false;
  }

  /** Az egérrel megnyitott menü: a cím alatti lista azonnal lenyílik. @param {number} x @param {number} column ha nem egy címre mutat */
  openAt(x, column) {
    this.open(column);
    this.#titleAt(x);
  }

  /** @param {number} x @returns {boolean} van-e ott cím */
  #titleAt(x) {
    const columns = this.#build();
    let from = 2;
    for (const [i, { title, items }] of columns.entries()) {
      if (x >= from && x < from + title.length + 4) {
        if (this.#column !== i || this.#item < 0) this.#item = next(items, -1, 1);
        this.#column = i;
        return true;
      }
      from += title.length + 4;
    }
    return false;
  }

  /** @param {import("./screen.js").Mouse} mouse */
  #mouse(mouse) {
    const { kind, x, y } = mouse;
    if (kind === "wheel") return this.#item >= 0 ? (mouse.wheel > 0 ? "ArrowDown" : "ArrowUp") : "";
    if (kind === "down" && mouse.button !== 0) return "Escape";
    if (y === 0) {
      if (!this.#titleAt(x)) return isClick(mouse) ? "Escape" : "";
      return kind === "up" && this.#build()[this.#column].action ? "Enter" : "";
    }
    const items = this.#build()[this.#column].items;
    const inside = this.#item >= 0 && x >= this.#box.x && x < this.#box.x + this.#box.width && y >= 1 && y <= this.#box.rows + 2;
    if (!inside) return isClick(mouse) ? "Escape" : "";
    const index = y >= 2 && y < this.#box.rows + 2 ? this.#box.top + y - 2 : -1;
    if (!items[index]?.action) return "";
    this.#item = index;
    return kind === "up" ? "Enter" : ""; // felengedésre indul, addig odébb lehet húzni
  }

  /** @param {string} key */
  key(key) {
    const columns = this.#build();
    const { items, action } = columns[this.#column];
    const opened = this.#item >= 0;

    switch (key) {
      case "ArrowLeft":
      case "ArrowRight": {
        const step = key === "ArrowLeft" ? columns.length - 1 : 1;
        this.#column = (this.#column + step) % columns.length;
        if (opened || this.#passing) this.#item = next(columns[this.#column].items, -1, 1);
        this.#passing = (opened || this.#passing) && this.#item < 0;
        return;
      }
      case "ArrowDown":
        if (action) return this.#run({ text: "", action });
        this.#item = next(items, this.#item, 1);
        return;
      case "ArrowUp":
        if (opened) this.#item = next(items, this.#item, -1);
        return;
      case "Home":
      case "PageUp":
        if (opened) this.#item = next(items, -1, 1);
        return;
      case "End":
      case "PageDown":
        if (opened) this.#item = next(items, items.length, -1);
        return;
      case "Enter":
        if (action) this.#run({ text: "", action });
        else if (opened) this.#run(items[this.#item]);
        else this.#item = next(items, -1, 1);
        return;
      case "Escape":
      case "F9":
      case "F10":
        this.active = false;
        return;
    }

    const letter = key.toUpperCase();
    if (letter.length !== 1) return;
    if (opened) {
      const item = items.find((candidate) => candidate?.action && hotLetter(candidate.text) === letter);
      if (item) this.#run(item);
    } else {
      const column = columns.findIndex(({ title }) => title[0] === letter);
      if (column < 0) return;
      const { items: list, action: command } = columns[column];
      if (command) return this.#run({ text: "", action: command });
      this.#column = column;
      this.#item = next(list, -1, 1);
    }
  }

  /** @param {MenuItem | null} item */
  #run(item) {
    this.active = false;
    item?.action?.();
    this.#done();
  }

  /** @param {Screen} screen */
  draw(screen) {
    screen.zone(0, 0, screen.cols, screen.rows, (mouse) => this.#mouse(mouse));
    const columns = this.#build();
    screen.attr(BAR);
    screen.fill(0, 0, screen.cols, 1, " ");
    let x = 4;
    let boxX = 0;
    columns.forEach(({ title }, i) => {
      screen.attr(i === this.#column ? BAR_CURSOR : BAR);
      screen.printAt(x - 2, 0, `  ${title}  `);
      if (i === this.#column) boxX = x - 2;
      x += title.length + 4;
    });
    if (this.#item >= 0) this.#drawBox(screen, boxX, columns[this.#column].items);
  }

  /** @param {Screen} screen @param {number} x @param {(MenuItem | null)[]} items */
  #drawBox(screen, x, items) {
    const inner = Math.max(...items.map((item) => item?.text.length ?? 0));
    const width = inner + 4;
    const rows = Math.min(items.length, screen.rows - 3);
    const top = clamp(x === this.#box.x ? this.#box.top : 0, this.#item - rows + 1, Math.min(this.#item, items.length - rows));
    this.#box = { x, width, top, rows };
    screen.attr(BORDER);
    screen.printAt(x, 1, `┌${"─".repeat(width - 2)}┐`);
    if (top) screen.printAt(x + width - 3, 1, "↑");
    items.slice(top, top + rows).forEach((item, at) => {
      const i = top + at;
      const y = at + 2;
      screen.attr(BORDER);
      screen.printAt(x, y, `│ ${(item ? "" : "─".repeat(inner)).padEnd(inner)} │`);
      screen.shadow(x + width, y, 2);
      if (!item) return;
      const current = i === this.#item;
      screen.attr(!item.action ? DISABLED : current ? CURSOR : TEXT);
      screen.printAt(x + 1, y, `${item.checked ? "√" : " "}${item.text.padEnd(inner)} `);
      if (!item.action) return;
      screen.attr(current ? CURSOR_HOT : HOT);
      const hot = item.text.search(/[A-Z]/);
      screen.printAt(x + 2 + hot, y, item.text[hot]);
    });
    const bottom = rows + 2;
    screen.attr(BORDER);
    screen.printAt(x, bottom, `└${"─".repeat(width - 2)}┘`);
    if (top + rows < items.length) screen.printAt(x + width - 3, bottom, "↓");
    screen.shadow(x + width, bottom, 2);
    screen.shadow(x + 2, bottom + 1, width);
  }
}

/** @param {string} text */
const hotLetter = (text) => text.match(/[A-Z]/)?.[0];

/** A következő választható tétel körbeforgással; -1, ha a lista üres. @param {(MenuItem | null)[]} items @param {number} from @param {1 | -1} step */
function next(items, from, step) {
  for (let i = 1; i <= items.length; i++) {
    const index = (from + step * i + items.length * 2) % items.length;
    if (items[index]?.action) return index;
  }
  return items.length ? 0 : -1;
}
