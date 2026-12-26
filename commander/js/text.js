// @ts-check
/** @typedef {import("./screen.js").Screen} Screen */

/** A közepéből vág ki. @param {string} text @param {number} max */
export function shorten(text, max) {
  const chars = [...text];
  if (chars.length <= max) return text;
  const head = Math.ceil((max - 1) / 2);
  const tail = max - 1 - head;
  return chars.slice(0, head).join("") + "…" + chars.slice(chars.length - tail).join("");
}

/** A megadott oszlop köré középre ír. @param {Screen} screen @param {number} centerX @param {number} y @param {string} text */
export function printCentered(screen, centerX, y, text) {
  screen.printAt(centerX - Math.floor((text.length + 1) / 2), y, text);
}

/** @param {number} n */
export const groupDigits = (n) => String(n).replace(/\B(?=(\d{3})+$)/g, " ");

/** Mint a df -h: 205G, 1.3G. @param {number} bytes */
export function humanSize(bytes) {
  let unit = 0;
  while (bytes >= 1000 && unit < 5) {
    bytes /= 1024;
    unit++;
  }
  return (unit && bytes < 10 ? bytes.toFixed(1) : String(Math.round(bytes))) + "BKMGTP"[unit];
}

/** @param {number} value @param {number} min @param {number} max */
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

/** "26-12-24 18:30" @param {number} time másodperc */
export function stamp(time) {
  const date = new Date(time * 1000);
  const two = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${two(date.getFullYear() % 100)}-${two(date.getMonth() + 1)}-${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}`;
}
