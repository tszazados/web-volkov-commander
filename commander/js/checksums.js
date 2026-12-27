// @ts-check
import { isWindows, joinPath, normalize, splitDrive } from "./paths.js";
/**
 * Az ellenőrző összegek listája, ahogy a sha256sum program írja: soronként "összeg  név", a név a lista mappájához képest.
 * Olvasni a BSD-s alakot is tudja ("SHA256 (név) = összeg"), és a név nélküli, egyetlen összeget.
 * @typedef {{ name: string, sum: string }} Sum
 */

const LIST_NAME = /(\.sha256(sums?)?|^sha256sums?)(\.txt)?$/i;

/** Ilyen nevű fájl más fájlok összegeit tartalmazza. @param {string} name */
export const isSumList = (name) => LIST_NAME.test(name);

/** @param {Sum[]} sums */
export const formatSums = (sums) => sums.map(({ name, sum }) => {
  const plain = name.replaceAll("\\", "\\\\").replaceAll("\n", "\\n").replaceAll("\r", "\\r");
  return `${plain === name ? "" : "\\"}${sum}  ${plain}\n`; // az ilyen nevű sor elé a sha256sum is \ jelet tesz
}).join("");

/** @param {string} text @param {string} listName ebből derül ki, melyik fájlé a név nélküli összeg */
export function parseSums(text, listName) {
  /** @type {Sum[]} */
  const sums = [];
  for (const line of text.replace(/^\ufeff/, "").split(/\r?\n/)) {
    const usual = /^(\\?)([0-9a-f]{64})(?: [ *]|\t+| +)(.+)$/i.exec(line);
    const bsd = /^SHA256 \((.+)\) = ([0-9a-f]{64})\s*$/i.exec(line);
    const alone = /^\s*([0-9a-f]{64})\s*$/i.exec(line);
    if (usual) sums.push({ name: usual[1] ? usual[3].replace(/\\([\\nr])/g, (_, sign) => ({ n: "\n", r: "\r" })[/** @type {"n"} */ (sign)] ?? "\\") : usual[3], sum: usual[2].toLowerCase() });
    else if (bsd) sums.push({ name: bsd[1], sum: bsd[2].toLowerCase() });
    else if (alone && LIST_NAME.test(listName)) sums.push({ name: listName.replace(LIST_NAME, ""), sum: alone[1].toLowerCase() });
  }
  return sums.filter(({ name }) => name);
}

/** A listában lévő név teljes útvonala. @param {string} folder a lista mappája @param {string} name */
export function listedPath(folder, name) {
  if (isWindows(folder)) name = name.replaceAll("\\", "/");
  if (isWindows(folder) && /^[a-z]:\//i.test(name)) return normalize(`pc:/${name[0].toUpperCase()}${name.slice(1)}`);
  return normalize(name.startsWith("/") ? splitDrive(folder).drive + name : joinPath(folder, name));
}

/** Mit mutat az összevetés egy fájlnál; "", ha ép. @param {string} expected @param {{ sum?: string, error?: string } | undefined} found */
export function verdict(expected, found) {
  if (found?.sum) return found.sum === expected ? "" : "differs";
  return found?.error === "File not found" ? "missing" : "can't be read";
}
