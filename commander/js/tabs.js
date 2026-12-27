// @ts-check
import { shorten } from "./text.js";
import { TEMP, baseName, shownPath } from "./paths.js";
/**
 * A panelek fülei a felső keret sorában: a nyitott fülé a teljes útvonal, a többié a mappája neve.
 * @typedef {{ index: number, x: number, text: string }} Tab x: a sor elejétől
 */

/** Ennyi fül lehet egy panelen; a Ctrl+1…9 is eddig megy. */
export const MAX_TABS = 9;
const LONGEST_NAME = 14;
/** Ennyi hely mindig jusson a nyitott fülnek, ha kell neki, inkább a többi neve legyen rövidebb. */
const CURRENT_WIDTH = 20;

/** A fül felirata, amíg nem az van nyitva. @param {{ path: string, results: { tab?: string } | null }} panel */
export const tabName = ({ path, results }) => (path === TEMP ? "temporary" : results?.tab ?? (baseName(path) || shownPath(path)) + (results ? "*" : ""));

/**
 * @param {number} width ennyi oszlop van @param {string[]} names @param {number} current
 * @param {(room: number) => string} title a nyitott fül szövege, legfeljebb ekkora
 * @returns {Tab[]}
 */
export function tabStrip(width, names, current, title) {
  /** Ha a névre nem jut hely, csak a szám marad. @param {number} index @param {number} limit */
  const closed = (index, limit) => (limit < 3 ? String(index + 1) : ` ${index + 1}:${shorten(names[index], limit)} `);
  const room = (/** @type {number} */ limit) => names.reduce((left, _, i) => (i === current ? left : left - closed(i, limit).length - 1), width);
  const wanted = Math.min(CURRENT_WIDTH, title(Infinity).length + 4);
  let limit = LONGEST_NAME;
  while (limit > 2 && room(limit) < wanted) limit--;
  let x = 0;
  return names.map((_, index) => {
    const text = index === current ? ` ${index + 1}:${title(Math.max(1, room(limit) - 4))} ` : closed(index, limit);
    const tab = { index, x, text };
    x += text.length + 1;
    return tab;
  });
}
