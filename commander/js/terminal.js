// @ts-check
/**
 * A panelek mögötti „DOS-képernyő”: a parancsok kimenete, a szokásos ANSI-vezérlőkódokkal.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ chars: string[], attrs: number[] }} Line
 */

const DEFAULT = 0x07;
const MAX_LINES = 2000;
/** Az ANSI színsorrendje (fekete, piros, zöld…) a DOS-éra fordítva. */
const ANSI = [0, 4, 2, 6, 1, 5, 3, 7];
const TOKEN = /\x1b\[([0-9;:?<=>!]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[()#%][^]|\x1b[^[\]()#%]|[\x00-\x1f\x7f]|[^\x00-\x1f\x7f]+/g;
/** Félbevágott vezérlőkód a darab végén: a folytatással együtt kell majd értelmezni. */
const PARTIAL = /\x1b(?:\[[0-9;:?<=>!]*[ -/]*|\][^\x07\x1b]{0,4096}\x1b?|[()#%])?$/;

export class Terminal {
  cols = 80;
  rows = 25;
  /** Ennyi sorral vagyunk visszagörgetve. */
  scroll = 0;
  /** Futás közben a kurzor sora is látszik, akkor is, ha üres. @type {boolean} */
  running = false;

  #lines = /** @type {Line[]} */ ([newLine()]);
  #x = 0; #y = 0; // a #y a teljes naplóban értendő
  #ink = 7; #paper = 0; #bold = false; #inverse = false;
  #rest = "";
  #decoder = new TextDecoder();

  /** @param {Uint8Array} bytes */
  writeBytes(bytes) {
    this.write(this.#decoder.decode(bytes, { stream: true }));
  }

  /** @param {string} text */
  write(text) {
    text = this.#rest + text;
    const partial = text.match(PARTIAL);
    this.#rest = partial ? partial[0] : "";
    if (partial) text = text.slice(0, partial.index);

    for (const [token, params, command] of text.matchAll(TOKEN)) {
      if (command) this.#control(command, params);
      else if (token >= " " && token[0] !== "\x7f") for (const char of token.normalize("NFC")) this.#put(char);
      else if (token === "\n") this.#newLine();
      else if (token === "\r") this.#x = 0;
      else if (token === "\b") this.#x = Math.max(0, this.#x - 1);
      else if (token === "\t") this.#x = Math.min(this.cols - 1, (this.#x & ~7) + 8);
      else if (token === "\x1bc") this.#clear();
    }
    this.scroll = 0;
  }

  /** Új parancs elé: alapszínek, és tiszta sor elején folytatjuk. */
  reset() {
    this.#rest = "";
    this.#decoder = new TextDecoder();
    this.#colors([0]);
    this.#y = this.#lines.length - 1;
    this.#x = 0;
    if (this.#lines[this.#y].chars.length) this.#newLine();
  }

  /** @param {number} delta @param {number} height */
  scrollBy(delta, height) {
    this.scroll = Math.max(0, Math.min(this.#count() - height, this.scroll + delta));
  }

  /** A legutolsó sorok, alulra igazítva. @param {Screen} screen @param {number} height */
  draw(screen, height) {
    const count = this.#count();
    const first = count - height - Math.min(this.scroll, Math.max(0, count - height));
    for (let y = Math.max(0, -first); y < height; y++) {
      const { chars, attrs } = this.#lines[first + y];
      for (let start = 0, x = 1; x <= chars.length; x++) {
        if (x < chars.length && attrs[x] === attrs[start]) continue;
        screen.attr(attrs[start], true);
        screen.printAt(start, y, chars.slice(start, x).join(""));
        start = x;
      }
    }
    screen.goto(Math.min(this.#x, this.cols - 1), this.#y - first);
  }

  /** A sorok száma a záró üres sor nélkül. */
  #count() {
    const last = this.#lines.length - 1;
    return this.#lines[last].chars.length || this.#y === last && this.running ? last + 1 : last;
  }

  // -------------------------------------------------------------- Belső

  /** @param {string} char */
  #put(char) {
    if (this.#x >= this.cols) this.#newLine();
    const line = this.#lines[this.#y];
    pad(line, this.#x);
    const ink = this.#bold ? this.#ink | 8 : this.#ink;
    line.chars[this.#x] = char;
    line.attrs[this.#x] = this.#inverse ? (ink << 4) | this.#paper : (this.#paper << 4) | ink;
    this.#x++;
  }

  #newLine() {
    this.#x = 0;
    this.#goToLine(this.#y + 1);
    if (this.#lines.length > MAX_LINES + 200) {
      const extra = this.#lines.length - MAX_LINES;
      this.#lines.splice(0, extra);
      this.#y = Math.max(0, this.#y - extra);
    }
  }

  /** @param {number} y */
  #goToLine(y) {
    this.#y = y;
    while (this.#lines.length <= y) this.#lines.push(newLine());
  }

  #clear() {
    this.#lines = [newLine()];
    this.#x = this.#y = 0;
  }

  /** @param {string} command @param {string} params */
  #control(command, params) {
    if (/[?<=>!]/.test(params)) return; // pl. a kurzor elrejtése
    const numbers = params.split(/[;:]/).map(Number);
    const n = Math.max(1, numbers[0]);
    const top = Math.max(0, this.#lines.length - this.rows);
    const line = this.#lines[this.#y];
    switch (command) {
      case "m": return this.#colors(numbers);
      case "A": this.#y = Math.max(top, this.#y - n); return;
      case "B": return this.#goToLine(Math.min(top + this.rows - 1, this.#y + n));
      case "C": this.#x = Math.min(this.cols - 1, this.#x + n); return;
      case "D": this.#x = Math.max(0, this.#x - n); return;
      case "G": this.#x = Math.min(this.cols, n) - 1; return;
      case "d": return this.#goToLine(top + Math.min(this.rows, n) - 1);
      case "H":
      case "f":
        this.#x = Math.min(this.cols, Math.max(1, numbers[1] ?? 1)) - 1;
        return this.#goToLine(top + Math.min(this.rows, n) - 1);
      case "J":
        if (numbers[0] >= 2) return this.#clear();
        if (numbers[0] === 0) {
          this.#lines.length = this.#y + 1;
          truncate(line, this.#x);
        }
        return;
      case "K":
        if (numbers[0] === 0) truncate(line, this.#x);
        else {
          const end = numbers[0] === 1 ? Math.min(this.#x + 1, line.chars.length) : line.chars.length;
          line.chars.fill(" ", 0, end);
          line.attrs.fill(DEFAULT, 0, end);
        }
    }
  }

  /** @param {number[]} codes */
  #colors(codes) {
    for (let i = 0; i < codes.length; i++) {
      const code = codes[i];
      if (code === 0) {
        this.#ink = 7;
        this.#paper = 0;
        this.#bold = this.#inverse = false;
      } else if (code === 1) this.#bold = true;
      else if (code === 22) this.#bold = false;
      else if (code === 7 || code === 27) this.#inverse = code === 7;
      else if (code >= 30 && code <= 37) this.#ink = ANSI[code - 30];
      else if (code >= 90 && code <= 97) this.#ink = ANSI[code - 90] | 8;
      else if (code >= 40 && code <= 47) this.#paper = ANSI[code - 40];
      else if (code >= 100 && code <= 107) this.#paper = ANSI[code - 100] | 8;
      else if (code === 39) this.#ink = 7;
      else if (code === 49) this.#paper = 0;
      else if (code === 38 || code === 48) {
        const rgb = codes[i + 1] === 2;
        const color = rgb ? nearest(codes.slice(i + 2, i + 5)) : indexed(codes[i + 2] ?? 7);
        i += rgb ? 4 : 2;
        if (code === 38) this.#ink = color;
        else this.#paper = color;
      }
    }
  }
}

/** @returns {Line} */
const newLine = () => ({ chars: [], attrs: [] });

/** @param {Line} line @param {number} length */
function truncate(line, length) {
  line.chars.length = Math.min(line.chars.length, length);
  line.attrs.length = line.chars.length;
}

/** @param {Line} line @param {number} length */
function pad(line, length) {
  while (line.chars.length < length) {
    line.chars.push(" ");
    line.attrs.push(DEFAULT);
  }
}

/** A 256 színű paletta egy színe. @param {number} n */
function indexed(n) {
  if (n < 16) return ANSI[n & 7] | (n & 8);
  if (n >= 232) return nearest(Array(3).fill((n - 232) * 10 + 8));
  const level = (/** @type {number} */ v) => (v ? v * 40 + 55 : 0);
  return nearest([level(Math.floor((n - 16) / 36)), level(Math.floor((n - 16) / 6) % 6), level((n - 16) % 6)]);
}

/** A legközelebbi a 16 DOS-színből. @param {number[]} rgb */
function nearest(rgb) {
  let best = 7;
  let bestDistance = Infinity;
  for (let color = 0; color < 16; color++) {
    const high = color & 8 ? 85 : 0;
    const vga = color === 6 ? [170, 85, 0] : [4, 2, 1].map((bit) => (color & bit ? 170 : 0) + high);
    const distance = vga.reduce((sum, value, i) => sum + (value - (rgb[i] ?? 0)) ** 2, 0);
    if (distance < bestDistance) [best, bestDistance] = [color, distance];
  }
  return best;
}
