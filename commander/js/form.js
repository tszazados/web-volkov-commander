// @ts-check
import { isClick } from "./screen.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Több mezős párbeszédablak a VC beállítóablakainak mintájára (Configuration, Find File, Attributes):
 * jelölőnégyzetek, rádiógombok, beviteli mezők és gombok, soronként akár több is.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ type: "label", text: string, bright?: boolean }} Label
 * @typedef {{ type: "check", name: string, text: string, value: boolean, mixed?: boolean }} Check a mixed: a kijelölt fájlokon eltérő, és még nem nyúltak hozzá (a values-ben undefined)
 * @typedef {{ type: "radio", name: string, text: string, value: string, checked?: boolean }} Radio
 * @typedef {{ type: "input", name: string, value: string, width: number, secret?: boolean }} Input
 * @typedef {{ type: "button", text: string, id: string }} Button
 * @typedef {{ type: "view", height: () => number, draw: (screen: Screen, x: number, y: number, width: number) => void }} View több soros rajz a mezők közt
 * @typedef {Label | Check | Radio | Input | Button | View} Field
 * @typedef {{ id: string, values: Record<string, any> }} FormResult
 * @typedef {object} FormOptions
 * @property {string} title
 * @property {Field[][]} rows soronként a mezők, balról jobbra
 * @property {"box" | "config"} [colors] szürke ablak, vagy a beállítóablakok ciánja
 * @property {boolean} [centered] a sorok középre igazítva
 * @property {number} [minWidth]
 * @property {(values: Record<string, string | boolean>) => void} [onChange] ha valamelyik mező értéke változott
 * @property {(radio: Radio, field: (name: string) => Input | undefined) => void} [onChoose] egy rádiógomb kiválasztásakor; a beviteli mezők értéke átírható
 */

const COLORS = {
  box: { normal: 0x70, bright: 0x7e, cursor: 0x30, input: 0x30, inputCursor: 0x30 },
  config: { normal: 0x3f, bright: 0x3e, cursor: 0x0f, input: 0x70, inputCursor: 0x0f },
};

/** Az eltérő értékből először bekapcsolt lesz. @param {Check} field */
function toggle(field) {
  field.value = field.mixed ? true : !field.value;
  field.mixed = false;
}

export class Form {
  #options; #done; #colors;
  /** @type {{ field: Exclude<Field, Label | View>, row: number }[]} */
  #focusable = [];
  #focus = 0;
  #caret = 0; #offset = 0; #typed = false;

  /** @param {FormOptions} options @param {(result: FormResult | null) => void} done */
  constructor(options, done) {
    this.#options = options;
    this.#done = done;
    this.#colors = COLORS[options.colors ?? "box"];
    options.rows.forEach((fields, row) => {
      for (const field of fields) if (field.type !== "label" && field.type !== "view") this.#focusable.push({ field, row });
    });
    this.#startInput();
  }

  get hasCursor() {
    return this.#current?.type === "input";
  }

  get #current() {
    return this.#focusable[this.#focus]?.field;
  }

  /** A mezők mostani értékei. */
  get values() {
    /** @type {Record<string, any>} */
    const values = {};
    for (const { field } of this.#focusable) {
      if (field.type === "check" && field.mixed) continue;
      if (field.type === "check" || field.type === "input") values[field.name] = field.value;
      else if (field.type === "radio" && field.checked) values[field.name] = field.value;
    }
    return values;
  }

  #startInput() {
    const field = this.#current;
    if (field?.type !== "input") return;
    this.#caret = [...field.value].length;
    this.#offset = 0;
    this.#typed = false;
  }

  /** @param {number} step */
  #move(step, group = false) {
    const count = this.#focusable.length;
    const from = this.#current;
    // Tab a rádiógombok csoportját egyben ugorja át, a csoporton belül a kiválasztottra áll.
    const sameGroup = (/** @type {Field | undefined} */ field) => group && from?.type === "radio" && field?.type === "radio" && field.name === from.name;
    for (let i = 0; i < count; i++) {
      this.#focus = (this.#focus + step + count) % count;
      if (!sameGroup(this.#current)) break;
    }
    const field = this.#current;
    if (group && field?.type === "radio") {
      const checked = this.#focusable.findIndex(({ field: candidate }) => candidate.type === "radio" && candidate.name === field.name && candidate.checked);
      if (checked >= 0) this.#focus = checked;
    }
    this.#startInput();
  }

  /** @param {string} id */
  #finish(id) {
    this.#done({ id, values: this.values });
  }

  /** @param {string} key */
  key(key) {
    const before = this.#options.onChange && JSON.stringify(this.values);
    this.#key(key);
    if (before && before !== JSON.stringify(this.values)) this.#options.onChange?.(this.values);
  }

  /** @param {string} key */
  #key(key) {
    const field = this.#current;
    if (key === "Escape" || key === "F10") return this.#done(null);
    if (key === "Enter") {
      const first = this.#focusable.find(({ field: candidate }) => candidate.type === "button")?.field;
      return this.#finish(field?.type === "button" ? field.id : first?.type === "button" ? first.id : "ok");
    }
    if (key === "Tab") return this.#move(1, true);
    if (key === "Shift+Tab") return this.#move(-1, true);
    if (key === "ArrowDown") return this.#move(1);
    if (key === "ArrowUp") return this.#move(-1);
    if (!field) return;
    if (field.type === "input") return this.#edit(field, key);
    if (key === "ArrowRight") return this.#move(1);
    if (key === "ArrowLeft") return this.#move(-1);
    if (key === " ") {
      if (field.type === "check") toggle(field);
      else if (field.type === "radio") this.#check(field);
      else this.#finish(field.id);
      return;
    }
    // Gyorsbillentyű: a felirat nagybetűje.
    if (key.length === 1) {
      const hit = this.#focusable.findIndex(({ field: candidate }) =>
        candidate.type !== "input" && candidate.text.match(/[A-Z]/)?.[0] === key.toUpperCase());
      if (hit < 0) return;
      this.#focus = hit;
      const target = this.#focusable[hit].field;
      if (target.type === "check") toggle(target);
      else if (target.type === "radio") this.#check(target);
      else if (target.type === "button") this.#finish(target.id);
    }
  }

  /** @param {Radio} radio */
  #check(radio) {
    for (const { field } of this.#focusable) if (field.type === "radio" && field.name === radio.name) field.checked = field === radio;
    this.#options.onChoose?.(radio, (name) => {
      const found = this.#focusable.find(({ field }) => field.type === "input" && field.name === name)?.field;
      return found?.type === "input" ? found : undefined;
    });
  }

  /** @param {Input} field @param {string} key */
  #edit(field, key) {
    let chars = [...field.value];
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
    field.value = chars.join("");
  }

  /** Beillesztés a beviteli mezőbe. @param {string} text */
  paste(text) {
    for (const char of text) if (this.#current?.type === "input") this.key(char);
  }

  /** @param {Exclude<Field, Label | View>} field @param {number} at a mezőn belüli hely @returns {string} a lenyomandó billentyű */
  #click(field, at) {
    const same = field === this.#current;
    this.#focus = this.#focusable.findIndex((candidate) => candidate.field === field);
    if (field.type === "button") return "Enter";
    if (field.type !== "input") return " ";
    if (!same) this.#offset = 0;
    this.#caret = Math.min([...field.value].length, this.#offset + at);
    this.#typed = true;
    return "";
  }

  /** @param {Field} field */
  #width(field) {
    switch (field.type) {
      case "label": return field.text.length;
      case "check": case "radio": return field.text.length + 4;
      case "input": return field.width;
      case "button": return field.text.length;
      case "view": return 0;
    }
  }

  /**
   * A mezők helye, soronként. A csupa jelölőnégyzetből (vagy csupa rádiógombból) álló sorokban az oszlopok egy vonalban állnak,
   * akkor is, ha csak felirat vagy vonal van köztük; a sor utolsó mezője után nincs mit igazítani, az lehet hosszabb.
   */
  #widths() {
    const { rows } = this.#options;
    const widths = rows.map((fields) => fields.map((field) => this.#width(field)));
    /** @type {{ type: string, rows: number[][] }} */
    let block = { type: "", rows: [] };
    const align = () => {
      for (let i = 0; ; i++) {
        const above = block.rows.filter((row) => row.length > i + 1);
        if (!above.length) return;
        const most = Math.max(...above.map((row) => row[i]));
        for (const row of above) row[i] = most;
      }
    };
    rows.forEach((fields, row) => {
      const type = fields.every((field) => field.type === fields[0].type) ? fields[0].type : "";
      if (type === "label") return;
      if (type !== block.type) {
        align();
        block = { type, rows: [] };
      }
      if (type === "check" || type === "radio") block.rows.push(widths[row]);
    });
    align();
    return widths;
  }

  /** @param {Screen} screen */
  draw(screen) {
    const { title, rows, centered } = this.#options;
    const { normal, bright, cursor, input, inputCursor } = this.#colors;
    const gap = 3;
    const widths = this.#widths();
    const rowWidths = widths.map((row) => row.reduce((sum, width) => sum + width + gap, -gap));
    const longest = Math.min(screen.cols - 16, Math.max(title.length, this.#options.minWidth ?? 0, ...rowWidths));
    const width = longest + 10;
    const viewHeight = (/** @type {Field[]} */ fields) => (fields[0]?.type === "view" ? fields[0].height() : 1);
    const height = rows.reduce((sum, fields) => sum + viewHeight(fields), 4);
    const x = clamp(Math.floor((screen.cols - width) / 2), 0, screen.cols - width - 2);
    const y = clamp(Math.floor((screen.rows - height) / 2) - 1, 0, screen.rows - height);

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
    printCentered(screen, x + Math.floor((width + 1) / 2), y + 1, title);

    let cursorAt = /** @type {[number, number] | null} */ (null);
    let nextY = y + 2;
    rows.forEach((fields, row) => {
      const rowY = nextY;
      nextY += viewHeight(fields);
      if (fields[0]?.type === "view") return fields[0].draw(screen, x + 5, rowY, longest);
      if (fields.length === 1 && fields[0].type === "label" && fields[0].text.startsWith("─")) {
        screen.attr(normal);
        screen.printAt(x + 3, rowY, `╟${"─".repeat(longest + 2)}╢`);
        return;
      }
      let column = centered || fields.every((field) => field.type === "button")
        ? x + 5 + Math.floor((longest - rowWidths[row]) / 2) : x + 5;
      fields.forEach((field, i) => {
        const focused = field === this.#current;
        if (field.type !== "label" && field.type !== "view") {
          const start = column;
          screen.zone(column, rowY, this.#width(field), 1, (mouse) => (isClick(mouse) ? this.#click(field, mouse.x - start) : ""));
        }
        switch (field.type) {
          case "label":
            screen.attr(field.bright ? bright : normal);
            screen.printAt(column, rowY, shorten(field.text, longest));
            break;
          case "check":
          case "radio": {
            const on = field.type === "check" ? field.value : field.checked;
            const mark = field.type === "check" ? `[${field.mixed ? "?" : on ? "√" : " "}]` : `(${on ? "•" : " "})`;
            screen.attr(focused ? cursor : normal);
            screen.printAt(column, rowY, `${mark} ${field.text}`);
            const hot = field.text.search(/[A-Z]/);
            if (hot >= 0 && !focused) {
              screen.attr(bright);
              screen.printAt(column + 4 + hot, rowY, field.text[hot]);
            }
            break;
          }
          case "input": {
            if (focused) {
              if (this.#caret < this.#offset) this.#offset = this.#caret;
              if (this.#caret >= this.#offset + field.width) this.#offset = this.#caret - field.width + 1;
            }
            const offset = focused ? this.#offset : 0;
            screen.attr(focused ? inputCursor : input);
            const shown = field.secret ? "*".repeat([...field.value].length) : field.value;
            screen.printAt(column, rowY, [...shown].slice(offset, offset + field.width).join("").padEnd(field.width));
            if (focused) cursorAt = [column + this.#caret - this.#offset, rowY];
            break;
          }
          case "button":
            screen.attr(focused ? cursor : normal);
            screen.printAt(column, rowY, field.text);
            break;
        }
        column += widths[row][i] + gap;
      });
    });
    if (cursorAt) screen.goto(...cursorAt);
  }
}
