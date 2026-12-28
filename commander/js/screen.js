// @ts-check
import { drawGlyph } from "./glyphs.js";
import { gridFor } from "./grid.js";

const FLASH = 1;
const FLASH_MS = 320; // Spectrum: 16 képkocka 50 Hz-en
const BLINK_MS = 500;
const ATLAS_COLS = 64;
const ATLAS_ROWS = 32;
/** Az egérkurzor alatti cella háttere, mint a szöveges módú egérkezelőknél. */
const MOUSE = "#e07000";

/**
 * Egy egéresemény, karakterhelyben. up: a gomb felengedése, drag: mozgás lenyomott gombbal; ezek ahhoz a területhez
 * mennek, ahol lenyomták. A wheel a görgetés sorokban, lefelé pozitív.
 * @typedef {{ kind: "down" | "drag" | "up" | "wheel", x: number, y: number, button: number, double: boolean, shift: boolean, alt: boolean, wheel: number }} Mouse
 * @typedef {(mouse: Mouse) => string | void} Zone a válasza egy billentyű, amit le kell nyomni, "" ha nincs több
 *   teendő; ha undefined, az alatta lévő terület is megkapja
 */

/** Bal gomb lenyomása. @param {Mouse} mouse */
export const isClick = (mouse) => mouse.kind === "down" && mouse.button === 0;

/** 0–7 a sima, 8–15 a BRIGHT színek, Spectrum-sorrendben. */
const PALETTE = [
  "#000000", "#0000d7", "#d70000", "#d700d7", "#00d700", "#00d7d7", "#d7d700", "#d7d7d7",
  "#000000", "#0000ff", "#ff0000", "#ff00ff", "#00ff00", "#00ffff", "#ffff00", "#ffffff",
];

/** A DOS szöveges mód 16 színe. */
const VGA = [
  "#000000", "#0000aa", "#00aa00", "#00aaaa", "#aa0000", "#aa00aa", "#aa5500", "#aaaaaa",
  "#555555", "#5555ff", "#55ff55", "#55ffff", "#ff5555", "#ff55ff", "#ffff55", "#ffffff",
];

/**
 * Karakteres képernyő canvason.
 *
 * A printAt & co. csak a cellapuffert írja. A rajzolás képkockánként legfeljebb egyszer fut,
 * és csak azokat a cellákat rajzolja újra, amelyek eltérnek a képernyőn lévőktől.
 */
export class Screen {
  cols = 0;
  rows = 0;
  /** A cella mérete fizikai pixelben. */
  cellW = 0;
  cellH = 0;
  stats = { frames: 0, cells: 0, ms: 0 };

  /** Minden képkocka előtt lefut: itt érdemes a pufferbe írni. @type {() => void} */
  onFrame = () => {};
  /** Minden rajzolás után lefut. @type {() => void} */
  onDrawn = () => {};

  #canvas; #ctx; #fontFamily; #fontWeight;
  #fontSize = 0; #baseline = 0;
  #originX = 0; #originY = 0;
  #pixelW = 0; #pixelH = 0;
  #requestedCols = 80; #requestedRows = /** @type {number | "auto"} */ (25);
  #step = 0;

  // Hátsó puffer (amit írunk) és elülső puffer (ami a képernyőn van).
  #chars = new Uint32Array(0); #inks = new Uint16Array(0); #papers = new Uint16Array(0); #attrs = new Uint8Array(0);
  #shown = new Float64Array(0);
  #changed = new Uint32Array(0);

  #colorIds = /** @type {Map<string, number>} */ (new Map());
  #colors = /** @type {string[]} */ ([]);

  #atlas = document.createElement("canvas");
  #atlasCtx;
  #tiles = /** @type {Map<number, number>} */ (new Map());

  #x = 0; #y = 0;
  #ink = /** @type {string | number} */ ("#ffffff"); #paper = /** @type {string | number} */ ("#000000");
  #inkId = 0; #paperId = 0;
  #bright = false; #inverse = false; #attr = 0;
  #tones = /** @type {Record<number, import("./colors.js").Tones>} */ ({});
  #border = "#000000";

  #cursorOn = true; #cursorBlink = true; #cursorCell = -1;
  #blinkTimer = 0;
  #flashPhase = false; #hasFlash = false;
  #framePending = false;
  #mouseCell = -1;
  #zones = /** @type {{ x: number, y: number, w: number, h: number, act: Zone }[]} */ ([]);

  /**
   * @param {HTMLCanvasElement} canvas
   * @param {{ cols: number, rows: number | "auto", step?: number, fontFamily: string, fontWeight?: number }} options
   */
  constructor(canvas, { cols, rows, step = 0, fontFamily, fontWeight = 400 }) {
    this.#canvas = canvas;
    this.#ctx = context2d(canvas);
    this.#atlasCtx = context2d(this.#atlas);
    this.#fontFamily = fontFamily;
    this.#fontWeight = fontWeight;
    this.#updateColors();

    const rect = canvas.getBoundingClientRect();
    this.#pixelW = Math.round(rect.width * devicePixelRatio);
    this.#pixelH = Math.round(rect.height * devicePixelRatio);
    this.setMode(cols, rows, step);
    this.#watchSize();

    this.#restartBlink();
    setInterval(() => {
      if (!this.#hasFlash) return;
      this.#flashPhase = !this.#flashPhase;
      this.invalidate();
    }, FLASH_MS);
  }

  // ---------------------------------------------------------------- BASIC

  /**
   * Képernyőmód. A rows: "auto" annyi sort ad, amennyi kifér.
   * @param {number} cols @param {number | "auto"} rows @param {number} [step] ennyi fokozattal kisebb betűk, és ezért több karakter
   */
  setMode(cols, rows, step = 0) {
    this.#requestedCols = cols;
    this.#requestedRows = rows;
    this.#step = step;
    this.#layout();
  }

  /** Törlés az aktuális paper színnel. */
  cls() {
    this.fill(0, 0, this.cols, this.rows, " ");
    this.#x = this.#y = 0;
  }

  /** @param {string | number} color CSS-szín vagy 0–7-es Spectrum-színkód */
  ink(color) { this.#ink = color; this.#updateColors(); }
  /** @param {string | number} color CSS-szín vagy 0–7-es Spectrum-színkód */
  paper(color) { this.#paper = color; this.#updateColors(); }
  /**
   * Ink és paper egyben, DOS-os színbájttal: 0x1b = világos cián kéken, vagy ami a választott színek szerint ennek felel meg.
   * @param {number} value @param {boolean} [plain] mindenképp az eredeti DOS-színek (a parancsok kimenete)
   */
  attr(value, plain = false) {
    const [ink, paper] = [value & 15, (value >> 4) & 15];
    const tones = plain ? undefined : this.#tones[paper];
    this.#ink = tones?.inks[ink] ?? VGA[ink];
    this.#paper = tones?.paper ?? VGA[paper];
    this.#updateColors();
  }

  /** Más színek; a következő rajzolástól érvényes. @param {Record<number, import("./colors.js").Tones>} tones a háttér DOS-os száma szerint */
  setColors(tones) {
    this.#tones = tones;
    this.invalidate();
  }
  /** A számmal megadott színek világosabb változata. @param {boolean} on */
  bright(on) { this.#bright = on; this.#updateColors(); }
  /** @param {boolean} on */
  inverse(on) { this.#inverse = on; this.#updateColors(); }
  /** @param {boolean} on */
  flash(on) { this.#attr = on ? FLASH : 0; }

  /** A karakterrács körüli keret színe. @param {string | number} color */
  border(color) {
    this.#border = this.#css(color);
    this.#repaintAll();
  }

  /** @param {number} x @param {number} y */
  goto(x, y) {
    this.#x = x;
    this.#y = y;
    this.invalidate();
  }

  /** A sor végén levágja a szöveget, a kurzort nem viszi magával. @param {number} x @param {number} y @param {string} text */
  printAt(x, y, text) {
    for (const char of text.normalize("NFC")) this.#put(x++, y, char);
    this.invalidate();
  }

  /** A kurzortól ír, a sor végén új sorba lép. @param {string | number} text */
  print(text) {
    for (const char of String(text).normalize("NFC")) {
      this.#put(this.#x++, this.#y, char);
      if (this.#x === this.cols) {
        this.#x = 0;
        this.#y = Math.min(this.#y + 1, this.rows - 1);
      }
    }
    this.invalidate();
  }

  /** Ami a képernyőn áll, soronként; a böngészős próbák ezt olvassák. */
  get text() {
    return Array.from({ length: this.rows }, (_, y) => String.fromCodePoint(...this.#chars.subarray(y * this.cols, (y + 1) * this.cols)));
  }

  /** Egy karakter színe, ugyancsak a próbáknak. @param {number} x @param {number} y */
  inkAt(x, y) {
    return this.#colors[this.#inks[y * this.cols + x]];
  }

  /** @param {number} x @param {number} y @param {number} w @param {number} h @param {string} char */
  fill(x, y, w, h, char) {
    for (let row = y; row < y + h; row++) for (let col = x; col < x + w; col++) this.#put(col, row, char);
    this.invalidate();
  }

  /** Átszínez egy sorszakaszt, a szöveghez nem nyúl. @param {number} x @param {number} y @param {number} count */
  colorize(x, y, count) {
    if (y < 0 || y >= this.rows) return;
    for (let col = Math.max(0, x); col < Math.min(this.cols, x + count); col++) {
      const i = y * this.cols + col;
      this.#inks[i] = this.#inkId;
      this.#papers[i] = this.#paperId;
      this.#attrs[i] = this.#attr;
    }
    this.invalidate();
  }

  /** VC-árnyék: a szöveg megmarad, a háttér fekete lesz, a betű fényereje átbillen. @param {number} x @param {number} y @param {number} count */
  shadow(x, y, count) {
    if (y < 0 || y >= this.rows) return;
    const black = this.#colorId(VGA[0]);
    for (let col = Math.max(0, x); col < Math.min(this.cols, x + count); col++) {
      const i = y * this.cols + col;
      const index = VGA.indexOf(this.#colors[this.#inks[i]]);
      this.#inks[i] = this.#colorId(VGA[index < 0 ? 8 : index ^ 8]);
      this.#papers[i] = black;
    }
    this.invalidate();
  }

  // ------------------------------------------------------------- Rajzolás

  /** Rajzolást kér a következő képkockára. Akárhányszor hívható, egy képkocka lesz belőle. */
  invalidate() {
    if (this.#framePending) return;
    this.#framePending = true;
    requestAnimationFrame(() => {
      const start = performance.now();
      this.#zones = [];
      this.onFrame();
      this.#framePending = false;
      this.#draw();
      this.stats.ms = performance.now() - start;
      this.stats.frames++;
      this.onDrawn();
    });
  }

  #draw() {
    const { cols, rows, cellW, cellH } = this;
    const ctx = this.#ctx;
    const cursorCell = this.#cursorOn && this.#cursorBlink ? this.#y * cols + this.#x : -1;
    // A régi kurzor alól vissza kell állítani a cellát.
    if (this.#cursorCell >= 0 && this.#cursorCell !== cursorCell) this.#shown[this.#cursorCell] = -1;

    // 1. kör: a változott cellák összegyűjtése és a hiányzó karakterképek elkészítése.
    // Azért külön kör, mert az atlasz felváltva írása és másolása nagyon lassú.
    if (this.#tiles.size >= ATLAS_COLS * ATLAS_ROWS) this.#tiles.clear();
    const changed = this.#changed;
    const mousePaper = this.#mouseCell < 0 ? 0 : this.#colorId(MOUSE);
    let drawn = 0;
    let hasFlash = false;
    for (let i = 0; i < cols * rows; i++) {
      let ink = this.#inks[i];
      let paper = this.#papers[i];
      if (this.#attrs[i] & FLASH) {
        hasFlash = true;
        if (this.#flashPhase) [ink, paper] = [paper, ink];
      }
      if (i === this.#mouseCell) paper = mousePaper;
      // karakter (21 bit) | ink (16 bit) | paper (16 bit): pontosan elfér egy double egész részében
      const key = (this.#chars[i] * 65536 + ink) * 65536 + paper;
      if (this.#shown[i] === key) continue;
      this.#shown[i] = key;
      changed[drawn++] = i;
      if (!this.#tiles.has(key)) this.#makeTile(key);
    }

    // 2. kör: másolás a képernyőre.
    for (let n = 0; n < drawn; n++) {
      const i = changed[n];
      const key = this.#shown[i];
      const tile = this.#tiles.get(key);
      const x = this.#originX + (i % cols) * cellW;
      const y = this.#originY + Math.floor(i / cols) * cellH;
      if (tile === undefined) this.#paintCell(ctx, x, y, key); // betelt az atlasz
      else ctx.drawImage(this.#atlas, (tile % ATLAS_COLS) * cellW, Math.floor(tile / ATLAS_COLS) * cellH, cellW, cellH, x, y, cellW, cellH);
      if (i === cursorCell) this.#cursorCell = -1;
    }
    this.#hasFlash = hasFlash;
    this.stats.cells = drawn;

    if (cursorCell !== this.#cursorCell) {
      if (cursorCell >= 0) {
        const thickness = Math.max(2, Math.round(cellH / 10));
        ctx.fillStyle = this.#colors[this.#inks[cursorCell]]; // mint a VGA-n: a cella betűszíne
        ctx.fillRect(this.#originX + this.#x * cellW, this.#originY + (this.#y + 1) * cellH - thickness * 2, cellW, thickness);
      }
      this.#cursorCell = cursorCell;
    }
  }

  /**
   * Előre megrajzol egy karaktert adott színekkel; utána már csak másolni kell.
   * @param {number} key
   */
  #makeTile(key) {
    const tile = this.#tiles.size;
    if (tile >= ATLAS_COLS * ATLAS_ROWS) return;
    this.#tiles.set(key, tile);
    this.#paintCell(this.#atlasCtx, (tile % ATLAS_COLS) * this.cellW, Math.floor(tile / ATLAS_COLS) * this.cellH, key);
  }

  /** @param {CanvasRenderingContext2D} ctx @param {number} x @param {number} y @param {number} key */
  #paintCell(ctx, x, y, key) {
    const { cellW, cellH } = this;
    const paper = key % 65536;
    const ink = Math.floor(key / 65536) % 65536;
    const char = String.fromCodePoint(Math.floor(key / 65536 / 65536));
    ctx.save();
    ctx.translate(x, y);
    ctx.beginPath();
    ctx.rect(0, 0, cellW, cellH);
    ctx.clip();
    ctx.fillStyle = this.#colors[paper];
    ctx.fillRect(0, 0, cellW, cellH);
    ctx.fillStyle = this.#colors[ink];
    if (char !== " " && !drawGlyph(ctx, char, cellW, cellH)) {
      ctx.font = this.#font(this.#fontSize);
      // A fontból hiányzó, szélesebb karaktereket (pl. emoji) a cellába nyomjuk össze.
      const width = ctx.measureText(char).width;
      if (width > cellW + 1) ctx.scale(cellW / width, 1);
      ctx.fillText(char, 0, this.#baseline);
    }
    ctx.restore();
  }

  // ----------------------------------------------------------- Méretezés

  #watchSize() {
    const observer = new ResizeObserver(([entry]) => {
      // Ahol van, a böngésző által kerekített, pontos fizikai méretet használjuk.
      const exact = entry.devicePixelContentBoxSize?.[0];
      this.#pixelW = exact?.inlineSize ?? Math.round(entry.contentRect.width * devicePixelRatio);
      this.#pixelH = exact?.blockSize ?? Math.round(entry.contentRect.height * devicePixelRatio);
      this.#layout();
    });
    try {
      observer.observe(this.#canvas, { box: "device-pixel-content-box" });
    } catch {
      observer.observe(this.#canvas);
    }
  }

  /** A legnagyobb cella, amiből az egész rács kifér, és amibe a font minden betűje belefér. */
  #layout() {
    const probe = 1000;
    this.#ctx.font = this.#font(probe);
    const metrics = this.#ctx.measureText("M");
    const advance = metrics.width / probe;
    const ascent = metrics.fontBoundingBoxAscent / probe;
    const height = ascent + metrics.fontBoundingBoxDescent / probe;

    const heightOf = (/** @type {number} */ cellW) => Math.ceil((cellW / advance) * height);
    const { cellW, cols, rows } = gridFor(this.#pixelW, this.#pixelH, this.#requestedCols, this.#requestedRows, this.#step, heightOf);
    this.cols = cols;
    this.cellW = cellW;
    this.cellH = heightOf(cellW);
    this.#fontSize = cellW / advance;
    this.#baseline = Math.round(this.#fontSize * ascent);

    this.#originX = Math.max(0, Math.floor((this.#pixelW - this.cols * this.cellW) / 2));
    this.#originY = Math.max(0, Math.floor((this.#pixelH - rows * this.cellH) / 2));

    const size = this.cols * rows;
    if (rows !== this.rows || size !== this.#chars.length) {
      this.rows = rows;
      this.#chars = new Uint32Array(size).fill(32);
      this.#inks = new Uint16Array(size).fill(this.#inkId);
      this.#papers = new Uint16Array(size).fill(this.#paperId);
      this.#attrs = new Uint8Array(size);
      this.#shown = new Float64Array(size);
      this.#changed = new Uint32Array(size);
      this.#x = Math.min(this.#x, this.cols - 1);
      this.#y = Math.min(this.#y, rows - 1);
    }

    this.#canvas.width = this.#pixelW;
    this.#canvas.height = this.#pixelH;
    this.#atlas.width = ATLAS_COLS * this.cellW;
    this.#atlas.height = ATLAS_ROWS * this.cellH;
    this.#tiles.clear();
    this.#repaintAll();
  }

  #repaintAll() {
    this.#ctx.fillStyle = this.#border;
    this.#ctx.fillRect(0, 0, this.#pixelW, this.#pixelH);
    this.#shown.fill(-1);
    this.#cursorCell = -1;
    this.invalidate();
  }

  /** @param {number} size */
  #font(size) {
    return `${this.#fontWeight} ${size}px ${this.#fontFamily}`;
  }

  // -------------------------------------------------------------- Belső

  /** @param {number} x @param {number} y @param {string} char */
  #put(x, y, char) {
    if (x < 0 || y < 0 || x >= this.cols || y >= this.rows) return;
    const code = /** @type {number} */ (char.codePointAt(0));
    const i = y * this.cols + x;
    this.#chars[i] = code < 32 || (code >= 127 && code < 160) ? 63 : code; // vezérlőkarakter helyett "?"
    this.#inks[i] = this.#inkId;
    this.#papers[i] = this.#paperId;
    this.#attrs[i] = this.#attr;
  }

  #updateColors() {
    const ink = this.#colorId(this.#css(this.#ink));
    const paper = this.#colorId(this.#css(this.#paper));
    [this.#inkId, this.#paperId] = this.#inverse ? [paper, ink] : [ink, paper];
  }

  /** @param {string | number} color */
  #css(color) {
    return typeof color === "number" ? PALETTE[(color & 7) + (this.#bright ? 8 : 0)] : color;
  }

  /** @param {string} css */
  #colorId(css) {
    let id = this.#colorIds.get(css);
    if (id === undefined) {
      id = this.#colors.push(css) - 1;
      this.#colorIds.set(css, id);
    }
    return id;
  }

  /** Billentyűnyomáskor hívva a kurzor azonnal látszik, és onnan villog tovább. */
  #restartBlink() {
    clearInterval(this.#blinkTimer);
    this.#cursorBlink = true;
    this.#blinkTimer = setInterval(() => {
      this.#cursorBlink = !this.#cursorBlink;
      this.invalidate();
    }, BLINK_MS);
  }

  /** A cellák helye a lapon, CSS-pixelben (pl. egy kép ráhelyezéséhez). @param {number} x @param {number} y @param {number} w @param {number} h */
  cellBox(x, y, w, h) {
    const rect = this.#canvas.getBoundingClientRect();
    const scale = rect.width / this.#pixelW;
    return {
      left: rect.left + (this.#originX + x * this.cellW) * scale,
      top: rect.top + (this.#originY + y * this.cellH) * scale,
      width: w * this.cellW * scale,
      height: h * this.cellH * scale,
    };
  }

  // ---------------------------------------------------------------- Egér

  /**
   * Kattintható terület. Rajzolás közben kell megadni, képkockánként újra; a később megadott van felül.
   * @param {number} x @param {number} y @param {number} w @param {number} h @param {Zone} act
   */
  zone(x, y, w, h, act) {
    this.#zones.push({ x, y, w, h, act });
  }

  /** A hely területei, felülről lefelé. @param {number} x @param {number} y */
  zonesAt(x, y) {
    return this.#zones.filter((zone) => x >= zone.x && x < zone.x + zone.w && y >= zone.y && y < zone.y + zone.h).map(({ act }) => act).reverse();
  }

  /** A lap egy pontja alatti cella; a rácson kívül a legközelebbi. @param {number} clientX @param {number} clientY */
  cellAt(clientX, clientY) {
    const { left, top, width, height } = this.cellBox(0, 0, 1, 1);
    const inside = (/** @type {number} */ value, /** @type {number} */ count) => Math.max(0, Math.min(count - 1, Math.floor(value)));
    return { x: inside((clientX - left) / width, this.cols), y: inside((clientY - top) / height, this.rows) };
  }

  /** Az egérkurzor cellája, vagy null, ha az egér nincs itt. @param {{ x: number, y: number } | null} cell */
  mouse(cell) {
    const index = cell ? cell.y * this.cols + cell.x : -1;
    if (index === this.#mouseCell) return;
    this.#mouseCell = index;
    this.invalidate();
  }

  /** @param {boolean} visible */
  cursor(visible) {
    if (this.#cursorOn === visible) return;
    this.#cursorOn = visible;
    this.#restartBlink();
    this.invalidate();
  }
}

/** @param {HTMLCanvasElement} canvas */
function context2d(canvas) {
  const ctx = canvas.getContext("2d", { alpha: false });
  if (!ctx) throw new Error("A böngésző nem ad 2D canvast.");
  return ctx;
}
