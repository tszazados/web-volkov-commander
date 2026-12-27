// @ts-check
import { call, readPart } from "./api.js";
import { languageOf, scan, syntax, TEXT as PLAIN, TONES } from "./syntax.js";
import { groupDigits, shorten } from "./text.js";
/**
 * F3: fájlnézőke a Volkov Commander mintájára (VCVIEW.INC). Bájtpozíciókkal dolgozik, és a fájlnak csak azokat
 * a darabjait tölti le, amelyek kellenek, ezért a mérete nem számít.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ start: number, next: number, chars: string[], offsets: number[] }} Row egy képernyősor; offsets: a betűk helye a fájlban
 * @typedef {object} Colors a forráskód színei a fájl elejétől az upTo helyig
 * @property {Uint8Array} kinds a betűk első bájtjának helyén a fajtájuk (syntax.js)
 * @property {number} upTo
 * @property {import("./syntax.js").State} state
 * @property {boolean} busy
 */

const TEXT = 0x1b;
const FOUND = 0x30;
const ARROW = 0x1e;
const STATUS = 0x30;

const BLOCK = 65536;
const MAX_BLOCKS = 64;
const MAX_LINE = 16384; // az ennél hosszabb sort mindenképp eltörjük
const HEX_BYTES = 16;
const MAX_COLORED = 1 << 20; // a színezéshez a fájl elejétől kell olvasni, ezért a nagyobb fájl sima marad

/** Egy szerveroldali fájl bájtjai, darabokban gyorsítótárazva. */
class FileBytes {
  size = 0;
  #blocks = /** @type {Map<number, Uint8Array>} */ (new Map());

  /** @param {string} path */
  constructor(path) {
    this.path = path;
  }

  /** Le vannak-e már töltve a megadott tartomány bájtjai. @param {number} from @param {number} to */
  has(from, to) {
    for (let block = Math.floor(from / BLOCK); block * BLOCK < to; block++) if (!this.#blocks.has(block)) return false;
    return true;
  }

  /** Utána a megadott tartomány bájtjai azonnal olvashatók. @param {number} from @param {number} to */
  async load(from, to) {
    const missing = [];
    for (let block = Math.floor(from / BLOCK); block * BLOCK < to; block++) if (!this.#blocks.has(block)) missing.push(block);
    for (const block of missing) {
      const { size, data } = await readPart(this.path, block * BLOCK, BLOCK);
      this.size = size;
      for (const old of this.#blocks.keys()) {
        if (this.#blocks.size < MAX_BLOCKS) break;
        if (old * BLOCK >= to || (old + 1) * BLOCK <= from) this.#blocks.delete(old);
      }
      this.#blocks.set(block, data);
    }
  }

  /** A szöveg (UTF-8 vagy a fájl kódolása) következő helye és hossza, vagy null. @param {string} text @param {number} offset @param {boolean} utf8 */
  async find(text, offset, utf8) {
    const needle = String.fromCharCode(...(utf8 ? new TextEncoder().encode(text) : toWindows1250(text)));
    const found = (await call({ action: "find", path: this.path, offset, text: btoa(needle) })).offset;
    return found < 0 ? null : { from: found, to: found + needle.length };
  }

  /** @param {number} offset @returns {number} a bájt, vagy -1 */
  at(offset) {
    return this.#blocks.get(Math.floor(offset / BLOCK))?.[offset % BLOCK] ?? -1;
  }

  /** @param {number} from @param {number} to */
  slice(from, to) {
    return Uint8Array.from({ length: to - from }, (_, i) => Math.max(0, this.at(from + i)));
  }
}

/** Egy dokumentum kiolvasott szövege, egészben a memóriában. */
class TextBytes extends FileBytes {
  #bytes;

  /** @param {string} path @param {Uint8Array} bytes */
  constructor(path, bytes) {
    super(path);
    this.#bytes = bytes;
    this.size = bytes.length;
  }

  has() {
    return true;
  }

  async load() {}

  /** @param {number} offset */
  at(offset) {
    return this.#bytes[offset] ?? -1;
  }

  /** Itt az ékezetes betűk kis- és nagybetűje is egyforma. @param {string} text @param {number} offset */
  async find(text, offset) {
    const length = (/** @type {string} */ part) => new TextEncoder().encode(part).length;
    const rest = new TextDecoder().decode(this.#bytes.subarray(offset));
    const lower = rest.toLowerCase();
    const at = lower.length === rest.length ? lower.indexOf(text.toLowerCase()) : rest.indexOf(text);
    if (at < 0) return null;
    // Ha az offset egy betű közepére esik, a dekódolt eleje hosszabb lenne: a végétől számolunk.
    const from = this.size - length(rest.slice(at));
    return { from, to: from + length(rest.slice(at, at + text.length)) };
  }
}

export class Viewer {
  wrap = true;
  hex = false;
  path;

  #file;
  #onChange; #onError;
  #width = 80; #height = 23;
  #top = 0; // a legfelső sor helye a fájlban
  #column = 0; // vízszintes görgetés, ha nincs tördelés
  #rows = /** @type {Row[]} */ ([]);
  #atEnd = false;
  #decoder = new TextDecoder("utf-8");
  #utf8 = true;
  #found = { from: -1, to: -1 };
  #colors = /** @type {Colors | null} */ (null);
  #queue = Promise.resolve();

  /**
   * @param {string} path @param {() => void} onChange @param {(error: Error) => void} onError
   * @param {Uint8Array} [text] egy dokumentum szövege; ekkor ezt mutatja a fájl bájtjai helyett
   */
  constructor(path, onChange, onError, text) {
    this.path = path;
    this.document = text !== undefined;
    this.#file = text ? new TextBytes(path, text) : new FileBytes(path);
    this.#onChange = onChange;
    this.#onError = onError;
  }

  /** Betölti a fájl elejét, és abból eldönti a kódolást. */
  async open() {
    await this.#file.load(0, 1);
    try {
      new TextDecoder("utf-8", { fatal: true }).decode(this.#file.slice(0, Math.min(BLOCK, this.#file.size)), { stream: true });
    } catch {
      this.#utf8 = false;
      this.#decoder = new TextDecoder("windows-1250");
    }
    await this.#layout();
    const { size } = this.#file;
    if (this.document || size > MAX_COLORED) return;
    const state = languageOf(this.path, this.#rows[0]?.chars.join("") ?? "");
    if (state) this.#colors = { kinds: new Uint8Array(size), upTo: 0, state, busy: false };
  }

  get continued() {
    return this.#found.from >= 0;
  }

  // ------------------------------------------------------------ Parancsok

  /** @param {string} key @returns {boolean} a nézőke billentyűje volt-e */
  key(key) {
    const move = this.#moves[key];
    if (move) this.#run(move);
    return Boolean(move);
  }

  /** @type {Record<string, () => void | Promise<void>>} */
  #moves = {
    "ArrowUp": async () => { this.#top = await this.#previous(this.#top); },
    "ArrowDown": () => { if (!this.#atEnd) this.#top = this.#rows[0].next; },
    "PageUp": async () => {
      for (let i = 0; i < Math.max(1, this.#height - 2); i++) this.#top = await this.#previous(this.#top);
    },
    "PageDown": () => { if (!this.#atEnd) this.#top = this.#rows[Math.max(1, this.#height - 2)].start; },
    "Home": () => { this.#top = this.#column = 0; },
    "End": async () => { this.#top = await this.#lastPage(); },
    "ArrowLeft": () => this.#scroll(-1),
    "ArrowRight": () => this.#scroll(1),
    "Ctrl+ArrowLeft": () => this.#scroll(-40),
    "Ctrl+ArrowRight": () => this.#scroll(40),
  };

  /** @param {number} columns */
  #scroll(columns) {
    if (!this.hex && !this.wrap) this.#column = Math.max(0, this.#column + columns);
  }

  toggleWrap() {
    this.#run(async () => {
      if (this.hex) return;
      this.wrap = !this.wrap;
      this.#column = 0;
      this.#top = await this.#align(this.#top);
    });
  }

  toggleHex() {
    this.#run(async () => {
      this.hex = !this.hex;
      this.#top = await this.#align(this.#top);
    });
  }

  /** A találat sora kerül felülre. @param {string} text @param {boolean} next az előző találat után folytassa @returns {Promise<boolean>} */
  async search(text, next) {
    const place = await this.#file.find(text, next && this.continued ? this.#found.from + 1 : this.#top, this.#utf8);
    if (!place) return false;
    const { from: found } = place;
    await this.#run(async () => {
      this.#found = place;
      this.#top = await this.#align(found);
      const row = await this.#rowAt(this.#top);
      const column = row.offsets.findIndex((at) => at >= found);
      this.#column = !this.hex && !this.wrap && column >= this.#width - text.length ? column - Math.floor(this.#width / 2) : 0;
    });
    return true;
  }

  /** A műveletek sorban futnak, mert menet közben újabb darabra várhatnak. @param {() => void | Promise<void>} action */
  #run(action) {
    this.#queue = this.#queue.then(async () => {
      await action();
      await this.#layout();
    }).catch(this.#onError).then(this.#onChange);
    return this.#queue;
  }

  // ------------------------------------------------------------- Tördelés

  /** @param {boolean} [fill] az utolsó oldal mindig tele van */
  async #layout(fill = true) {
    this.#rows = [];
    for (let offset = this.#top; this.#rows.length < this.#height && (offset < this.#file.size || offset === 0);) {
      const row = await this.#rowAt(offset);
      this.#rows.push(row);
      offset = row.next;
      if (offset >= this.#file.size) break;
    }
    this.#atEnd = !this.#rows.length || this.#rows[this.#rows.length - 1].next >= this.#file.size;
    if (fill && this.#rows.length < this.#height && this.#top > 0) {
      this.#top = await this.#lastPage();
      await this.#layout(false);
    }
  }

  async #lastPage() {
    let offset = this.#file.size;
    for (let i = 0; i < this.#height && offset > 0; i++) offset = await this.#previous(offset);
    return offset;
  }

  /** Az offset helyén lévő bájtot tartalmazó sor eleje. @param {number} offset */
  #align(offset) {
    return this.#previous(Math.min(offset + 1, this.#file.size));
  }

  /** Annak a sornak az eleje, amelyik az offset előtt ér véget. @param {number} offset @returns {Promise<number>} */
  async #previous(offset) {
    if (offset <= 0) return 0;
    if (this.hex) return Math.floor((offset - 1) / HEX_BYTES) * HEX_BYTES;
    const file = this.#file;
    const limit = Math.max(0, offset - MAX_LINE);
    await file.load(limit, offset);
    let start = offset - 1; // az előző sort lezáró soremelés nem számít
    while (start > limit && file.at(start - 1) !== 10) start--;
    while (this.#utf8 && start > 0 && start < offset - 1 && (file.at(start) & 0xc0) === 0x80) start++;
    for (;;) {
      const { next } = await this.#rowAt(start);
      if (next >= offset) return start;
      start = next;
    }
  }

  /** @param {number} start @returns {Promise<Row>} */
  async #rowAt(start) {
    const file = this.#file;
    const chars = /** @type {string[]} */ ([]);
    const offsets = /** @type {number[]} */ ([]);
    if (this.hex) {
      await file.load(start, start + HEX_BYTES);
      return { start, next: Math.min(start + HEX_BYTES, Math.max(file.size, start + 1)), chars, offsets };
    }

    await file.load(start, start + MAX_LINE + 4);
    const limit = Math.min(file.size, start + MAX_LINE);
    let i = start;
    while (i < limit) {
      const byte = file.at(i);
      if (byte === 10 || (byte === 13 && file.at(i + 1) === 10)) {
        i += byte === 10 ? 1 : 2;
        break;
      }
      if (this.wrap && chars.length >= this.#width) break;
      if (byte === 9) {
        do {
          chars.push(" ");
          offsets.push(i);
        } while (chars.length % 8 && !(this.wrap && chars.length >= this.#width));
        i++;
        continue;
      }
      const length = this.#utf8 ? this.#charLength(i) : 1;
      const char = byte < 32 || byte === 127 || !length ? "." : byte < 128 ? String.fromCharCode(byte) : this.#decoder.decode(file.slice(i, i + length));
      chars.push(char);
      offsets.push(i);
      i += length || 1;
    }
    return { start, next: Math.max(i, start + 1), chars, offsets };
  }

  /** Egy UTF-8 betű hossza, hibás bájtnál 0. @param {number} offset */
  #charLength(offset) {
    const byte = this.#file.at(offset);
    const length = byte < 0x80 ? 1 : byte >= 0xf0 && byte < 0xf5 ? 4 : byte >= 0xe0 && byte < 0xf0 ? 3 : byte >= 0xc2 && byte < 0xe0 ? 2 : 0;
    for (let i = 1; i < length; i++) if ((this.#file.at(offset + i) & 0xc0) !== 0x80) return 0;
    return length;
  }

  // -------------------------------------------------------------- Színek

  /** A látható sorok aljáig kiszínezi a szöveget. Ami már le van töltve, azzal rögtön kész; különben a letöltés után újrarajzol. */
  async #paint() {
    const [colors, file] = [this.#colors, this.#file];
    if (!colors || colors.busy || !syntax.on || this.hex) return;
    colors.busy = true;
    let waited = false;
    try {
      while (colors.upTo < Math.min(this.#rows[this.#rows.length - 1]?.next ?? 0, colors.kinds.length)) {
        const to = Math.min(colors.upTo + BLOCK, colors.kinds.length);
        if (!file.has(colors.upTo, to)) {
          waited = true;
          await file.load(colors.upTo, to);
        }
        this.#paintPart(colors, to);
      }
    } catch {
      this.#colors = null; // a szöveg színek nélkül is olvasható
    }
    colors.busy = false;
    if (waited) this.#onChange();
  }

  /** A letöltött rész egész sorai. @param {Colors} colors @param {number} to */
  #paintPart(colors, to) {
    const { kinds } = colors;
    const bytes = this.#file.slice(colors.upTo, to);
    const base = colors.upTo;
    for (let start = 0; start < bytes.length;) {
      const found = bytes.indexOf(10, start);
      if (found < 0 && start > 0 && to < kinds.length) return; // a sor vége a következő részben van
      const end = found < 0 ? bytes.length : found;
      const line = this.#decoder.decode(bytes.subarray(start, end));
      const plain = !this.#utf8 || line.length === end - start; // egy betű egy bájt
      let [index, at] = [0, base + start];
      colors.state = scan(line, colors.state, (from, until, kind) => {
        if (plain) return void kinds.fill(kind, base + start + from, base + start + until);
        for (; index < until; index++) {
          if (index >= from) kinds[at] = kind;
          const code = line.charCodeAt(index);
          at += code < 0x80 ? 1 : code < 0x800 ? 2 : code >= 0xd800 && code < 0xdc00 ? 4 : code >= 0xdc00 && code < 0xe000 ? 0 : 3;
        }
      });
      start = found < 0 ? end : end + 1;
      colors.upTo = base + start;
    }
  }

  // ------------------------------------------------------------- Rajzolás

  /** @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {number} height */
  draw(screen, x, y, width, height) {
    screen.zone(x, y, width, height, (mouse) => {
      if (mouse.kind !== "wheel") return;
      for (let i = 0; i < Math.abs(mouse.wheel); i++) this.key(mouse.wheel > 0 ? "ArrowDown" : "ArrowUp");
      return "";
    });
    if (width !== this.#width || height !== this.#height) { // átméretezték a képernyőt
      this.#run(async () => {
        this.#width = width;
        this.#height = height;
        this.#top = await this.#align(this.#top);
      });
    }
    void this.#paint();
    screen.attr(TEXT);
    screen.fill(x, y, width, height, " ");
    this.#rows.slice(0, height).forEach((row, i) => {
      if (this.hex) this.#drawHex(screen, x, y + i, width, row);
      else this.#drawText(screen, x, y + i, width, row);
    });
  }

  /** @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {Row} row */
  #drawText(screen, x, y, width, { chars, offsets }) {
    const from = this.#column;
    const { from: found, to: foundEnd } = this.#found;
    const kinds = syntax.on ? this.#colors?.kinds : undefined;
    let last = PLAIN;
    screen.attr(TEXT);
    // Betűnként, hogy egy összetett karakter se tolja el a többit.
    for (let i = from; i < Math.min(chars.length, from + width); i++) {
      const kind = kinds?.[offsets[i]] ?? PLAIN;
      if (kind !== last) screen.attr(TONES[(last = kind)]);
      screen.printAt(x + i - from, y, chars[i]);
    }
    screen.attr(FOUND);
    for (let i = from; i < Math.min(chars.length, from + width); i++) {
      if (offsets[i] >= found && offsets[i] < foundEnd) screen.colorize(x + i - from, y, 1);
    }
    screen.attr(ARROW);
    if (chars.length > from + width) screen.printAt(x + width - 1, y, "→");
    if (from > 0) screen.printAt(x, y, "←");
  }

  /** Cím, 16 bájt négyes csoportokban, végül ugyanaz betűkkel. @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {Row} row */
  #drawHex(screen, x, y, width, { start, next }) {
    /** @param {number} column @param {string} text @param {number} attr */
    const print = (column, text, attr) => {
      screen.attr(attr);
      screen.printAt(x + column, y, text.slice(0, Math.max(0, width - column)));
    };
    print(1, start.toString(16).toUpperCase().padStart(8, "0"), TEXT);
    for (let i = 0; i < HEX_BYTES && start + i < Math.min(next, this.#file.size); i++) {
      const byte = this.#file.at(start + i);
      const attr = start + i >= this.#found.from && start + i < this.#found.to ? FOUND : TEXT;
      print(11 + i * 3 + Math.floor(i / 4), Math.max(0, byte).toString(16).toUpperCase().padStart(2, "0"), attr);
      const char = byte < 32 || byte === 127 || (this.#utf8 && byte > 127) ? "." : this.#decoder.decode(Uint8Array.of(byte));
      print(63 + i, char, attr);
    }
  }

  /** A felső állapotsor. @param {Screen} screen */
  drawStatus(screen) {
    const { cols } = screen;
    const { size } = this.#file;
    screen.attr(STATUS);
    screen.fill(0, 0, cols, 1, " ");
    screen.printAt(0, 0, `View: ${shorten(this.path, cols - 47)}`);
    screen.printAt(cols - 40, 0, `Col ${this.hex ? 0 : this.#column}`);
    screen.printAt(cols - 29, 0, `${groupDigits(size)} Byte${size === 1 ? "" : "s"}`);
    const percent = this.#atEnd ? 100 : Math.floor((this.#top / size) * 100);
    screen.printAt(cols - 5, 0, `${String(percent).padStart(3)}%`);
  }
}

/** @param {string} text */
function toWindows1250(text) {
  const decoder = new TextDecoder("windows-1250");
  const table = new Map(Array.from({ length: 256 }, (_, byte) => [decoder.decode(Uint8Array.of(byte)), byte]));
  return [...text].map((char) => table.get(char) ?? 63);
}
