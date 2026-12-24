// @ts-check
import { Form } from "./form.js";
import { checkNames, newNames, readPhotoDate, wantsPhotoDate } from "./rename.js";
import { shorten } from "./text.js";
/**
 * Ctrl+M: a csoportos átnevezés ablaka, élő előnézettel.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./rename.js").Rules} Rules
 * @typedef {import("./rename.js").Source} Source
 * @typedef {import("./rename.js").Preview} Preview
 * @typedef {"rename" | "text" | "undo" | "saved" | null} Choice
 */

const NORMAL = 0x3f;
const CHANGED = 0x3e;
const BAD = 0x4f;
const READERS = 6; // ennyi fényképet olvasunk egyszerre
const FORM_ROWS = 17; // az előnézeten kívül ennyi sor kell

/** @param {Rules} rules @param {number} undo @param {() => number} height @param {import("./form.js").View["draw"]} draw @param {import("./form.js").Label} status @returns {import("./form.js").Field[][]} */
const layout = (rules, undo, height, draw, status) => [
  [{ type: "label", text: "Name" }, { type: "input", name: "name", value: rules.name, width: 36 },
    { type: "label", text: "Ext" }, { type: "input", name: "ext", value: rules.ext, width: 10 }],
  [{ type: "label", text: "Find" }, { type: "input", name: "find", value: rules.find, width: 24 },
    { type: "label", text: "Replace" }, { type: "input", name: "replace", value: rules.replace, width: 20 }],
  [{ type: "check", name: "regex", text: "reGular expression", value: rules.regex }, { type: "check", name: "matchCase", text: "match caSe", value: rules.matchCase }],
  [{ type: "label", text: "Counter from" }, { type: "input", name: "start", value: String(rules.start), width: 6 },
    { type: "label", text: "step" }, { type: "input", name: "step", value: String(rules.step), width: 4 },
    { type: "label", text: "digits" }, { type: "input", name: "digits", value: String(rules.digits), width: 3 }],
  [["same", "As is"], ["lower", "Lower"], ["upper", "Upper"], ["first", "First up"], ["words", "Words Up"]].map(([value, text]) =>
    ({ type: "radio", name: "letters", text, value, checked: rules.letters === value })),
  [{ type: "label", text: "[N] name  [N1-5] its part  [E] extension  [C] counter  [P] folder" }],
  [{ type: "label", text: "[YMD] [hms] file date, time   [xYMD] [xhms] when photo was taken" }],
  [{ type: "label", text: "─" }],
  [{ type: "view", height, draw }],
  [status],
  [{ type: "label", text: "─" }],
  [{ type: "button", text: "[ Rename ]", id: "rename" }, { type: "button", text: "[ as Text ]", id: "text" },
    ...(undo ? [{ type: /** @type {const} */ ("button"), text: "[ unDo ]", id: "undo" }] : []),
    { type: "button", text: "[ saVed ]", id: "saved" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
];

export class RenameWindow {
  /** A szövegként átírt nevek; amíg vannak, a minták nem számítanak. @type {string[] | null} */
  edited = null;
  /** @type {Preview[]} */
  rows = [];
  rules;

  #sources; #system; #onChange; #screenRows; #form;
  /** @type {Map<string, string[]> | null} */
  #existing = null;
  /** @type {Map<import("./files.js").Item, Date | null>} */
  #photos = new Map();
  #reading = false;
  #closed = false;
  #top = 0; #height = 5;
  #problem = "";
  #status = /** @type {import("./form.js").Label} */ ({ type: "label", text: "", bright: true });

  /**
   * @param {Source[]} sources @param {Rules} rules
   * @param {{ windows: boolean, undo: number, existing: Promise<Map<string, string[]>>, rows: () => number, pathOf: (source: Source) => string }} system
   * @param {() => void} onChange @param {(choice: Choice) => void} finish
   */
  constructor(sources, rules, system, onChange, finish) {
    this.#sources = sources;
    this.rules = { ...rules };
    this.#system = system;
    this.#onChange = onChange;
    this.#screenRows = system.rows;
    this.#form = new Form({
      title: ` Multi-rename: ${sources.length} ${sources.length === 1 ? "file" : "files"} `, colors: "config", minWidth: 64,
      rows: layout(this.rules, system.undo, () => this.#previewHeight(), (screen, x, y, width) => this.#drawPreview(screen, x, y, width), this.#status),
      onChange: (values) => this.#changed(values),
    }, (result) => {
      const id = /** @type {Choice | "cancel"} */ (result?.id ?? null);
      if (id === "rename" && !this.ready) return;
      this.#closed = true;
      finish(id === "cancel" ? null : id);
    });
    system.existing.then((existing) => {
      this.#existing = existing;
      this.#update();
    }, (error) => {
      this.#problem = error.message;
      this.#update();
    });
    this.#update();
  }

  get hasCursor() {
    return this.#form.hasCursor;
  }

  get changes() {
    return this.rows.filter((row) => row.from !== row.to).length;
  }

  /** Minden név rendben van, és van mit átnevezni. */
  get ready() {
    return !this.#problem && this.#existing !== null && this.changes > 0 && !this.rows.some((row) => row.bad || row.note === "reading");
  }

  /** @param {Record<string, string | boolean>} values */
  #changed(values) {
    const number = (/** @type {string} */ name, /** @type {number} */ min, /** @type {number} */ max) =>
      Math.min(max, Math.max(min, Number.parseInt(String(values[name]), 10) || 0));
    this.edited = null;
    this.rules = {
      name: String(values.name), ext: String(values.ext), find: String(values.find), replace: String(values.replace),
      regex: Boolean(values.regex), matchCase: Boolean(values.matchCase), letters: /** @type {Rules["letters"]} */ (values.letters),
      start: number("start", -1e9, 1e9), step: number("step", -1e6, 1e6), digits: number("digits", 1, 20),
    };
    this.#update();
  }

  /** @param {string[]} names a sources sorrendjében */
  setEdited(names) {
    this.edited = names;
    this.#update();
  }

  #update() {
    const photos = !this.edited && wantsPhotoDate(this.rules);
    if (photos) void this.#readPhotos();
    const { rows, error } = newNames(this.#sources, this.rules, this.#photos);
    this.rows = this.edited ? rows.map(({ from }, i) => ({ from, to: this.edited?.[i] ?? from, note: "", bad: false })) : rows;
    if (this.#existing) checkNames(this.#sources, this.rows, this.#existing, this.#system);
    const problem = this.#problem || (this.edited ? "" : error);
    const bad = this.rows.filter((row) => row.bad).length;
    const undated = this.rows.filter((row) => row.note === "no photo date").length;
    const reading = this.rows.filter((row) => row.note === "reading").length;
    const count = this.changes;
    this.#status.text = problem ? problem
      : !this.#existing ? "Reading the directory..."
      : reading ? `Reading the photos: ${this.rows.length - reading} of ${this.rows.length}`
      : bad ? `${bad} wrong ${bad === 1 ? "name" : "names"}: nothing is renamed until corrected (PgUp, PgDn)`
      : `${count} will be renamed${undated ? `, ${undated} without photo date stay` : ""}${this.edited ? "; edited as text" : ""}`;
    if (error && !this.edited) this.#problemRows();
    this.#onChange();
  }

  /** Hibás mintánál semmi nem indulhat. */
  #problemRows() {
    for (const row of this.rows) row.to = row.from;
  }

  async #readPhotos() {
    if (this.#reading) return;
    const queue = this.#sources.filter(({ item }) => !this.#photos.has(item));
    if (!queue.length) return;
    this.#reading = true;
    let last = 0;
    await Promise.all(Array.from({ length: READERS }, async () => {
      for (let source = queue.shift(); source && !this.#closed; source = queue.shift()) {
        this.#photos.set(source.item, source.item.dir ? null : await readPhotoDate(this.#system.pathOf(source)).catch(() => null));
        if (Date.now() - last < 200) continue;
        last = Date.now();
        this.#update();
      }
    }));
    this.#reading = false;
    if (!this.#closed) this.#update();
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    if (key === "PageDown" || key === "PageUp") this.#top += key === "PageDown" ? page : -page;
    else this.#form.key(key);
  }

  /** @param {string} text */
  paste(text) {
    this.#form.paste(text);
  }

  #previewHeight() {
    return Math.max(3, Math.min(this.rows.length, this.#screenRows() - FORM_ROWS));
  }

  /** @param {Screen} screen @param {number} x @param {number} y @param {number} width */
  #drawPreview(screen, x, y, width) {
    this.#height = this.#previewHeight();
    this.#top = Math.max(0, Math.min(this.#top, this.rows.length - this.#height));
    const old = Math.floor((width - 3) / 2);
    screen.zone(x, y, width, this.#height, (mouse) => {
      if (mouse.kind === "wheel") this.#top += mouse.wheel; // a határai közé a rajzolás igazítja
      return "";
    });
    this.rows.slice(this.#top, this.#top + this.#height).forEach((row, i) => {
      const note = row.note ? ` ${row.note}` : "";
      const rest = width - old - 3;
      screen.attr(NORMAL);
      screen.printAt(x, y + i, `${shorten(row.from, old).padEnd(old)} → `);
      screen.attr(row.bad ? BAD : row.from !== row.to ? CHANGED : NORMAL);
      screen.printAt(x + old + 3, y + i, (shorten(row.to, rest - note.length) + (note ? note.padStart(rest - Math.min([...row.to].length, rest - note.length)) : "")).padEnd(rest));
    });
  }

  /** @param {Screen} screen */
  draw(screen) {
    this.#form.draw(screen);
  }
}
