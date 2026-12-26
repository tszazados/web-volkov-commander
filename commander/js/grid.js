// @ts-check
/**
 * A karakterrács mérete. A betűk csak egész pixel szélesek lehetnek, ezért nem a karakterek száma adott, hanem az,
 * hogy minden fokozat (Shift+F11) láthatóan kisebb betűket adjon az előzőnél: 1, 1.5, majd 2-szer annyi karakterhez.
 */

/** Hányszor annyi karakter legyen a képernyőn. */
export const DENSITIES = [1, 1.5, 2];
export const SMALLEST = 4;

/**
 * @param {number} width a képernyő pixelben @param {number} height
 * @param {number} cols ennyi oszlop kell sűrítés nélkül @param {number | "auto"} rows "auto": amennyi kifér
 * @param {number} step a DENSITIES egyik sorszáma @param {(cellW: number) => number} heightOf az ilyen széles betű magassága
 * @returns {{ cellW: number, cols: number, rows: number }} a cols mindig páros: a két panel egyforma
 */
export function gridFor(width, height, cols, rows, step, heightOf) {
  let base = Math.max(SMALLEST, Math.floor(width / cols));
  if (rows !== "auto") while (base > SMALLEST && heightOf(base) * rows > height) base--;
  if (!step) return { cellW: base, cols, rows: rows === "auto" ? Math.max(10, Math.floor(height / heightOf(base))) : rows };

  let cellW = base;
  for (const density of DENSITIES.slice(1, step + 1)) cellW = Math.min(cellW - 1, Math.round(base / Math.sqrt(density)));
  cellW = Math.max(SMALLEST, cellW);
  // Kötött sorszámnál a rács képe marad ugyanakkora, különben az egész képernyőt kitölti.
  const across = rows === "auto" ? width : cols * base;
  const down = rows === "auto" ? height : rows * heightOf(base);
  return { cellW, cols: Math.max(cols, 2 * Math.floor(across / cellW / 2)), rows: Math.max(10, Math.floor(down / heightOf(cellW))) };
}
