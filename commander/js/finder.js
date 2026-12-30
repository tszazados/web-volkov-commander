// @ts-check
import { stream } from "./api.js";
import { listZone } from "./mouse.js";
import { isClick } from "./screen.js";
import { clamp, humanSize, printCentered, shorten } from "./text.js";
/**
 * Alt+F7: a Find File eredményablaka (VCFIND.INC), és az azonos fájlok keresőjéé. A keresés a szerveren fut,
 * a találatok menet közben jönnek. A "tab" keresés közben a háttérbe küldi, a végén új fülre teszi, amit talált.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ path: string, dir: boolean, size?: number, time?: number, mode?: number, owner?: string, attributes?: number, group?: number }} Found
 * @typedef {{ action: "findfiles" | "duplicates", title: string, path: string, mask: string, text: string, options: import("./api.js").FindOptions }} Query
 * @typedef {"new" | "tab" | "goto" | "panel" | "quit"} Choice
 */

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const CURSOR = 0x0f;
/** Az archívumokban kereséshez ilyen válasz kell; a 2-es a többi feltételt már ismeri. */
const ARCHIVES_VERSION = 3;

export class FindWindow {
  found = /** @type {Found[]} */ ([]);
  scanning = "";
  done = false;
  limited = false;
  error = "";
  notes = ""; // amit nem tudott megnézni
  progress = "";
  /** A háttérben fut, csak megnézik: az Esc nem állítja le, hanem ott hagyja. */
  background = false;
  #groups = 0;
  #spare = 0; // ennyi bájt szabadulna fel
  #current = 0;
  #top = 0;
  #height = 10;
  #button = /** @type {Choice | "stop"} */ ("goto");
  #controller; #onChange; #choose;

  /**
   * @param {Query} query @param {AbortController} controller ezzel állítható le
   * @param {() => void} onChange @param {(choice: Choice, found: Found | undefined) => void} choose
   */
  constructor(query, controller, onChange, choose) {
    this.query = query;
    this.#controller = controller;
    this.#onChange = onChange;
    this.#choose = choose;
    void this.#run();
  }

  get hasCursor() {
    return false;
  }

  async #run() {
    const { action, path, mask, text, options } = this.query;
    const bytes = new TextEncoder().encode(text);
    let version = 1; // a régi segédprogram a feltételeket szó nélkül figyelmen kívül hagyná
    const needed = options.archives ? ARCHIVES_VERSION : Object.keys(options).length ? 2 : 1;
    try {
      for await (const message of stream({ action, path, mask, text: btoa(String.fromCharCode(...bytes)), options: JSON.stringify(options) }, this.#controller.signal)) {
        if (message.version) version = message.version;
        if (version < needed) throw new Error("the helper program is too old for these options");
        for (const { found, dir, size, time, mode, owner, group } of message.found ? [/** @type {import("./api.js").FoundFile} */ (message)] : message.list ?? []) {
          this.found.push({ path: found, dir: Boolean(dir), size, time, mode, owner, group });
        }
        if (message.list) {
          this.#groups++;
          this.#spare += (message.list.length - 1) * (message.list[0].size ?? 0);
        }
        this.progress = message.size && message.bytes !== undefined ? `Comparing, ${Math.floor((message.bytes / message.size) * 100)}%: ` : "Scanning: ";
        this.notes = [[message.locked, "locked archive"], [message.broken, "bad archive"], [message.denied, "unreadable file"]]
          .filter(([count]) => count).map(([count, what]) => `, ${count} ${what}${count === 1 ? "" : "s"} skipped`).join("");
        if (message.scan) this.scanning = message.scan;
        if (message.limit) this.limited = true;
        this.#onChange();
      }
    } catch (error) {
      const { message } = /** @type {Error} */ (error);
      if (!this.#controller.signal.aborted) this.error = message === "Unknown action" ? "the helper program is too old for this" : message;
    }
    this.done = true;
    this.#onChange();
  }

  stop() {
    this.#controller.abort();
  }

  /** Mennyit talált eddig. */
  get summary() {
    const files = `${this.found.length} file${this.found.length === 1 ? "" : "s"}`;
    return (this.query.action === "duplicates"
      ? `${files} in ${this.#groups} group${this.#groups === 1 ? "" : "s"}, ${humanSize(this.#spare)} could be freed`
      : `${files} found`) + `${this.limited ? " (limit reached)" : ""}${this.notes}.`;
  }

  /** Hol tart, vagy mi lett a vége. */
  get status() {
    return this.error ? `Error: ${this.error}` : this.done ? this.summary : this.progress + this.scanning;
  }

  /** @returns {[id: Choice | "stop", label: string][]} */
  get #buttons() {
    return [this.done ? ["new", "[ New search ]"] : ["stop", "[ Stop ]"], ["tab", this.done ? "[ new Tab ]" : "[ Background ]"],
      ["goto", "[ Go to ]"], ["panel", "[ to Panel ]"], ["quit", "[ Quit ]"]];
  }

  /** @param {number} step */
  #moveButton(step) {
    const buttons = this.#buttons;
    this.#button = buttons[(buttons.findIndex(([id]) => id === this.#button) + step + buttons.length) % buttons.length][0];
  }

  /** @param {string} key */
  key(key) {
    const page = Math.max(1, this.#height - 1);
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (key in moves) this.#current = clamp(this.#current + moves[key], 0, Math.max(0, this.found.length - 1));
    else if (key === "Tab" || key === "ArrowRight") this.#moveButton(1);
    else if (key === "Shift+Tab" || key === "ArrowLeft") this.#moveButton(-1);
    else if (key === "Escape" || key === "F10") this.#press(this.background && !this.done ? "tab" : "quit");
    else if (key === "Enter") this.#press(this.#button);
    else if (/^[sSnN]$/.test(key)) this.#press(this.done ? "new" : "stop");
    else if (/^[bBtT]$/.test(key)) this.#press("tab");
    else if (/^[gG]$/.test(key)) this.#press("goto");
    else if (/^[pP]$/.test(key)) this.#press("panel");
    else if (/^[qQ]$/.test(key)) this.#press("quit");
  }

  /** @param {Choice | "stop"} button */
  #press(button) {
    if (button === "stop") return this.stop();
    const leaves = button === "tab" && !this.done; // a háttérben megy tovább
    if (!this.found.length && !leaves && button !== "new" && button !== "quit") return;
    if (!leaves) this.stop();
    this.#choose(button, this.found[this.#current]);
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
    printCentered(screen, x + width / 2, y + 1, this.query.title);

    const inner = width - 8;
    this.#height = height - 7;
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current >= this.#top + this.#height) this.#top = this.#current - this.#height + 1;
    listZone(screen, x + 4, y + 2, inner, this.#height, {
      top: this.#top, count: this.found.length, current: this.#current, set: (index) => { this.#current = index; }, double: "g",
    });
    this.found.slice(this.#top, this.#top + this.#height).forEach((item, i) => {
      screen.attr(this.#top + i === this.#current ? CURSOR : (item.group ?? 0) % 2 ? BRIGHT : NORMAL);
      screen.printAt(x + 4, y + 2 + i, shorten(item.path + (item.dir ? "/" : ""), inner).padEnd(inner));
    });

    screen.attr(NORMAL);
    screen.printAt(x + 4, y + height - 4, shorten(this.status, inner).padEnd(inner));
    if (!this.done) {
      const { summary } = this;
      screen.attr(BRIGHT);
      screen.printAt(x + width - 6 - summary.length, y + height - 4, ` ${summary}`);
    }
    if (this.#button === "stop" || this.#button === "new") this.#button = this.done ? "new" : "stop";
    const buttons = this.#buttons;
    let buttonX = x + Math.floor((width - buttons.map(([, label]) => label).join("   ").length) / 2);
    buttons.forEach(([id, label]) => {
      screen.attr(id === this.#button ? CURSOR : NORMAL);
      screen.printAt(buttonX, y + height - 3, label);
      screen.zone(buttonX, y + height - 3, label.length, 1, (mouse) => {
        if (!isClick(mouse)) return "";
        this.#button = id;
        return "Enter";
      });
      buttonX += label.length + 3;
    });
  }
}
