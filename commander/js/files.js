// @ts-check
import { call } from "./api.js";
import { baseName, openedArchives } from "./paths.js";
/**
 * @typedef {{ fullName: string, name: string, ext: string, dir: boolean, size: number, date: Date, order: number, selected: boolean, mode: number, owner?: string, attributes?: number, sized?: boolean, group?: number }} Item
 * @typedef {{ device: string, mount: string, total: number, free: number, memory: number, memoryFree: number, dirinfo: string | null, local?: boolean, helper?: string, network?: string }} Info
 * @typedef {{ device: string, path: string, type: string, total: number, free: number }} Drive
 * @typedef {"name" | "ext" | "time" | "size" | "unsorted"} Sort
 */

const collator = new Intl.Collator("hu", { numeric: true });

/** @param {string} path @returns {Promise<Info>} */
export const loadInfo = (path) => call({ action: "info", path });

/** @returns {Promise<Drive[]>} */
export const loadDrives = async () => (await call({ action: "drives" })).drives;

/** Egy szerveroldali mappa tartalma, rendezetlenül. @param {string} path @returns {Promise<Item[]>} */
export async function listDirectory(path) {
  const { items, archive } = await call({ action: "list", path });
  if (archive) openedArchives.add(archive);
  else openedArchives.delete(path);
  return items.map(makeItem);
}

/**
 * @typedef {{ name: string, dir: boolean, size: number, time: number, mode: number, owner?: string, attributes?: number, group?: number }} RawItem
 * Az owner "felhasználó:csoport" alakú; nincs, ha nem tudni.
 * A név a keresés találatainál mappával együtt van: "alma/körte.txt".
 * @param {RawItem} raw @param {number} order @returns {Item}
 */
export function makeItem(raw, order) {
  const dot = raw.dir ? -1 : raw.name.lastIndexOf(".");
  const extended = dot > raw.name.lastIndexOf("/") + 1; // a .bashrc neve ".bashrc", nem kiterjesztés
  return {
    fullName: raw.name,
    name: extended ? raw.name.slice(0, dot) : raw.name,
    ext: extended ? raw.name.slice(dot + 1) : "",
    dir: raw.dir,
    size: raw.size,
    date: new Date(raw.time * 1000),
    order,
    selected: false,
    mode: raw.mode ?? 0,
    ...(raw.owner ? { owner: raw.owner } : {}),
    ...(raw.attributes === undefined ? {} : { attributes: raw.attributes }),
    group: raw.group,
  };
}

/** Mint a VC-ben: idő szerint a legújabb, méret szerint a legnagyobb van elöl. @type {Record<Sort, (a: Item, b: Item) => number>} */
const comparators = {
  name: () => 0,
  ext: (a, b) => collator.compare(a.ext, b.ext),
  time: (a, b) => b.date.getTime() - a.date.getTime(),
  size: (a, b) => b.size - a.size,
  unsorted: (a, b) => a.order - b.order,
};

/** A ".." mindig legfelül; a mappák elöl, kivéve rendezetlenül. @param {Item[]} items @param {Sort} sort */
export function sortItems(items, sort) {
  const compare = comparators[sort];
  items.sort((a, b) =>
    Number(b.fullName === "..") - Number(a.fullName === "..") ||
    (sort === "unsorted" ? 0 : Number(b.dir) - Number(a.dir)) ||
    compare(a, b) ||
    collator.compare(a.fullName, b.fullName));
}

/** DOS-os maszk: * és ?, a *.* mindenre illik. @param {string} mask @returns {RegExp} */
export function maskToRegExp(mask) {
  if (mask === "*.*") return /^/;
  const source = mask.replace(/[\\^$.+()[\]{}|/]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${source}$`, "iu");
}

export { TEMP, archiveOf, baseName, canCreateArchive, dirName, folderOf, isWindows, nativePath, quote, driveRoot, isHelper, isInside, isLocal, isNetwork, isPhone, isRoot, joinPath, networkName, opensOnEnter, isArchive, maybeInArchive, prefixOf, resolvePath } from "./paths.js";

/** A Windows attribútumai; csak ott van az Item-nek attributes mezője. */
export const READONLY = 1, HIDDEN = 2, SYSTEM = 4, ARCHIVE = 32;

/** Rejtett-e: ponttal kezdődik a neve, vagy a Windows annak tudja. @param {Item} item */
export const isHidden = (item) => item.fullName !== ".." && (baseName(item.fullName).startsWith(".") || ((item.attributes ?? 0) & HIDDEN) !== 0);
