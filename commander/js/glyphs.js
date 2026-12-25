// @ts-check
/**
 * Keret- és blokkrajzoló karakterek, font nélkül.
 * Mindig a cella széléig érnek, ezért bármilyen méretnél hézag nélkül illeszkednek.
 */

/**
 * Melyik irányba hány vonal indul a cella közepéből: [fel, jobbra, le, balra].
 * 0 = semmi, 1 = szimpla, 2 = dupla.
 * @type {Record<string, [number, number, number, number]>}
 */
const BOX = {
  "─": [0, 1, 0, 1], "│": [1, 0, 1, 0], "┌": [0, 1, 1, 0], "┐": [0, 0, 1, 1], "└": [1, 1, 0, 0], "┘": [1, 0, 0, 1],
  "├": [1, 1, 1, 0], "┤": [1, 0, 1, 1], "┬": [0, 1, 1, 1], "┴": [1, 1, 0, 1], "┼": [1, 1, 1, 1],
  "═": [0, 2, 0, 2], "║": [2, 0, 2, 0], "╔": [0, 2, 2, 0], "╗": [0, 0, 2, 2], "╚": [2, 2, 0, 0], "╝": [2, 0, 0, 2],
  "╠": [2, 2, 2, 0], "╣": [2, 0, 2, 2], "╦": [0, 2, 2, 2], "╩": [2, 2, 0, 2], "╬": [2, 2, 2, 2],
  "╒": [0, 2, 1, 0], "╓": [0, 1, 2, 0], "╕": [0, 0, 1, 2], "╖": [0, 0, 2, 1],
  "╘": [1, 2, 0, 0], "╙": [2, 1, 0, 0], "╛": [1, 0, 0, 2], "╜": [2, 0, 0, 1],
  "╞": [1, 2, 1, 0], "╟": [2, 1, 2, 0], "╡": [1, 0, 1, 2], "╢": [2, 0, 2, 1],
  "╤": [0, 2, 1, 2], "╥": [0, 1, 2, 1], "╧": [1, 2, 0, 2], "╨": [2, 1, 0, 1],
  "╪": [1, 2, 1, 2], "╫": [2, 1, 2, 1],
};

/** Téglalap-karakterek a cella arányában: [x0, y0, x1, y1]. @type {Record<string, number[]>} */
const BLOCKS = {
  "█": [0, 0, 1, 1], "▀": [0, 0, 1, 0.5], "▄": [0, 0.5, 1, 1], "▌": [0, 0, 0.5, 1], "▐": [0.5, 0, 1, 1],
  "■": [0.15, 0.35, 0.85, 0.65],
};

/** Háromszögek csúcsai a cella arányában. @type {Record<string, number[][]>} */
const TRIANGLES = {
  "▶": [[0.08, 0.35], [0.92, 0.52], [0.08, 0.69]],
  "◀": [[0.92, 0.35], [0.08, 0.52], [0.92, 0.69]],
  "▲": [[0.5, 0.36], [0.95, 0.69], [0.05, 0.69]],
  "▼": [[0.05, 0.36], [0.95, 0.36], [0.5, 0.69]],
};
TRIANGLES["►"] = TRIANGLES["▶"];
TRIANGLES["◄"] = TRIANGLES["◀"];

/** Egy lakat, mint SVG-útvonal, 12×16-os rajzlapon: a csak olvasható panelek jele. Nincs ilyen karakter, ezért saját kódot kap. */
export const LOCK = "\ue000";
const LOCK_PATH = "M1 7h10v8H1zM2.5 7V4.5a3.5 3.5 0 0 1 7 0V7H7.7V4.6a1.7 1.7 0 0 0-3.4 0V7z";

/**
 * Megrajzolja a karaktert a (0,0)-nál kezdődő w×h-s cellába, az aktuális fillStyle-lal.
 * @param {CanvasRenderingContext2D} ctx
 * @param {string} char
 * @param {number} w
 * @param {number} h
 * @returns {boolean} false, ha ezt a karaktert a fontból kell venni
 */
export function drawGlyph(ctx, char, w, h) {
  if (BOX[char]) {
    drawBox(ctx, BOX[char], w, h);
    return true;
  }
  const block = BLOCKS[char];
  if (block) {
    const [x0, y0, x1, y1] = [block[0] * w, block[1] * h, block[2] * w, block[3] * h].map(Math.round);
    ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
    return true;
  }
  const triangle = TRIANGLES[char];
  if (triangle) {
    ctx.beginPath();
    for (const [x, y] of triangle) ctx.lineTo(x * w, y * h);
    ctx.fill();
    return true;
  }
  if (char === LOCK) {
    const size = Math.min(w / 12, h / 16);
    ctx.save();
    ctx.translate((w - 12 * size) / 2, (h - 16 * size) / 2);
    ctx.scale(size, size);
    ctx.fill(new Path2D(LOCK_PATH));
    ctx.restore();
    return true;
  }
  if (char === "√") {
    ctx.strokeStyle = ctx.fillStyle;
    ctx.lineWidth = Math.max(1, w / 8);
    ctx.beginPath();
    ctx.moveTo(w * 0.1, h * 0.52);
    ctx.lineTo(w * 0.35, h * 0.7);
    ctx.lineTo(w * 0.9, h * 0.3);
    ctx.stroke();
    return true;
  }
  const shade = "░▒▓".indexOf(char);
  if (shade >= 0) {
    drawShade(ctx, shade, w, h);
    return true;
  }
  return false;
}

/**
 * @param {CanvasRenderingContext2D} ctx
 * @param {[number, number, number, number]} arms
 * @param {number} w
 * @param {number} h
 */
function drawBox(ctx, arms, w, h) {
  const t = Math.max(1, Math.round(w / 14)); // vonalvastagság
  const gap = Math.max(2 * t, Math.round(w / 5)); // a dupla vonal távolsága a középvonaltól; a két szál közt jól látható hézag
  const cx = Math.floor((w - t) / 2);
  const cy = Math.floor((h - t) / 2);

  for (let dir = 0; dir < 4; dir++) {
    const arm = arms[dir];
    if (!arm) continue;
    const opposite = arms[(dir + 2) % 4];
    const vertical = dir % 2 === 0;
    // A két merőleges irány: a kisebb koordináta (bal/fel) és a nagyobb (jobb/le) felől.
    const low = vertical ? arms[3] : arms[0];
    const high = vertical ? arms[1] : arms[2];

    /** Meddig ér a vonal: pozitív = a közép előtt megáll, negatív = túlfut rajta. @type {[number, number][]} */
    const lines = arm === 2
      ? [[-gap, doubleEnd(low, opposite, high, gap)], [gap, doubleEnd(high, opposite, low, gap)]]
      : [[0, singleEnd(low, opposite, high, gap)]];

    const center = vertical ? cy : cx;
    const size = vertical ? h : w;
    for (const [offset, stop] of lines) {
      const towardsStart = dir === 0 || dir === 3;
      const from = towardsStart ? 0 : center + stop;
      const to = towardsStart ? center - stop + t : size;
      if (vertical) ctx.fillRect(cx + offset, from, t, to - from);
      else ctx.fillRect(from, cy + offset, to - from, t);
    }
  }
}

/** @param {number} near @param {number} opposite @param {number} far @param {number} gap */
function doubleEnd(near, opposite, far, gap) {
  if (near === 2) return gap;
  if (opposite === 2) return 0;
  return far === 2 ? -gap : 0;
}

/** @param {number} low @param {number} opposite @param {number} high @param {number} gap */
function singleEnd(low, opposite, high, gap) {
  if (opposite) return 0;
  if (low === 2 && high === 2) return gap;
  return low === 2 || high === 2 ? -gap : 0;
}

/**
 * VGA-szerű raszter 8×16-os rácson, így a szomszédos cellák mintája folytonos.
 * @param {CanvasRenderingContext2D} ctx
 * @param {number} level 0 = ░, 1 = ▒, 2 = ▓
 * @param {number} w
 * @param {number} h
 */
function drawShade(ctx, level, w, h) {
  for (let row = 0; row < 16; row++) {
    for (let col = 0; col < 8; col++) {
      const light = row % 2 === 0 ? col % 4 === 0 : col % 4 === 2;
      const on = level === 0 ? light : level === 1 ? (row + col) % 2 === 0 : !light;
      if (!on) continue;
      const x0 = Math.round((col * w) / 8);
      const y0 = Math.round((row * h) / 16);
      ctx.fillRect(x0, y0, Math.round(((col + 1) * w) / 8) - x0, Math.round(((row + 1) * h) / 16) - y0);
    }
  }
}
