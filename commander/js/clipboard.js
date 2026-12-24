// @ts-check
import { helperCall, knowsHelper, probeHelper } from "./helper.js";
import { archiveOf, isHelper, isNetwork, joinPath } from "./paths.js";
/**
 * Ctrl+C, Ctrl+X és Ctrl+V a paneleken. A kijelölt fájlokat a böngésző tárolója jegyzi meg (így másik lapon is
 * be lehet illeszteni), a rendszer vágólapjára az útvonaluk kerül szövegként, és egy azonosító, amiből
 * beillesztéskor látszik, hogy azóta nem másoltak-e mást. Windowson a segédprogram magukat a fájlokat is a
 * vágólapra teszi, hogy az Intézőbe is be lehessen illeszteni őket.
 * @typedef {{ id: string, cut: boolean, path: string, items: { fullName: string, dir: boolean }[], serial?: number }} Copied
 */

const COPIED_KEY = "commander-clipboard";
/** Az azonosító formátuma a vágólapon; más weboldal nem tudja kitalálni, mi van benne. */
const COPIED_TYPE = "application/x-commander";

/** Ezen a gépen lévő fájl a gép saját útvonalával, a többi a Commanderével. @param {string} path */
export function nativePath(path) {
  if (!path.startsWith("pc:/")) return path;
  const rest = path.slice(3);
  return /^\/[A-Z]:/.test(rest) ? rest.slice(1).replace(/\//g, "\\").replace(/^(..)$/, "$1\\") : rest;
}

/** @param {string} path @param {{ fullName: string }[]} items */
export const pathList = (path, items) => items.map((item) => nativePath(joinPath(path, item.fullName))).join("\n");

/** @returns {Copied | null} */
function copied() {
  try {
    return JSON.parse(localStorage.getItem(COPIED_KEY) ?? "null");
  } catch {
    return null;
  }
}

export const forgetCopied = () => localStorage.removeItem(COPIED_KEY);

/** A copy és a cut eseményből. @param {ClipboardEvent} event @param {string} path @param {import("./files.js").Item[]} items @param {boolean} cut */
export function rememberFiles(event, path, items, cut) {
  const id = [...crypto.getRandomValues(new Uint8Array(16))].join("."); // a randomUUID csak HTTPS-en van
  /** @type {Copied} */
  const record = { id, cut, path, items: items.map(({ fullName, dir }) => ({ fullName, dir })) };
  localStorage.setItem(COPIED_KEY, JSON.stringify(record));
  event.clipboardData?.setData("text/plain", pathList(path, items));
  event.clipboardData?.setData(COPIED_TYPE, id);
  return record;
}

/** Tud-e a segédprogram fájlokat a vágólapra tenni. */
export const canShareFiles = async () => {
  const probe = knowsHelper() ? await probeHelper() : null;
  return Boolean(probe?.authorized && probe.os === "windows");
};

/** Ezen a gépen lévő, közönséges fájlok-e. @param {string} path */
export const onThisComputer = (path) => isHelper(path) && !isNetwork(path) && !archiveOf(path);

/** A fájlok a Windows vágólapjára. @param {Copied} record @param {string} folder ahol a gépen vannak */
export async function shareFiles(record, folder) {
  const data = JSON.stringify(record.items.map((item) => joinPath(folder, item.fullName)));
  const { serial } = await helperCall({ action: "clipboard", data, cut: record.cut ? 1 : 0 });
  if (copied()?.id === record.id) localStorage.setItem(COPIED_KEY, JSON.stringify({ ...record, serial }));
}

/** Átmeneti mappa a gépen a máshonnan letöltött fájloknak. @returns {Promise<string>} */
export const shareFolder = async () => (await helperCall({ action: "clipfolder" })).path;

/**
 * Amit a Commanderben másoltak, ha még az van a vágólapon.
 * @param {string} id a vágólapon lévő azonosító @returns {Promise<Copied | null>}
 */
export async function copiedFiles(id) {
  const record = copied();
  if (!record || record.id === id) return record;
  if (id || !record.serial) return null;
  // A segédprogram a saját adatait tette ki, azonosító nélkül: a vágólap sorszáma árulja el, hogy az van-e még ott.
  const now = await helperCall({ action: "clipserial" }).catch(() => null);
  return now?.serial === record.serial ? record : null;
}

/** @param {ClipboardEvent} event */
export const copiedId = (event) => event.clipboardData?.getData(COPIED_TYPE) ?? "";

/** Ha a vágólapon csak a szöveg látszik: a legutóbb másolt fájlok azonosítója, ha az útvonalaik vannak ott. @param {string} text */
export function copiedAs(text) {
  const record = copied();
  return record && pathList(record.path, record.items) === text.replaceAll("\r\n", "\n") ? record.id : "";
}

// ------------------------------------------------------------------ Máshol (pl. az Intézőben) másolt fájlok

/** Egy vágólapról jött fájl úgy, mint a behúzottak. @param {File} file @param {string} [name] @returns {FileSystemHandle} */
const fileHandle = (file, name = file.name) => /** @type {any} */ ({
  kind: "file", name, getFile: async () => file, isSameEntry: async () => false,
});

/** Egy mappa a régebbi felületen át. @param {any} entry @returns {FileSystemHandle} */
function entryHandle(entry) {
  if (entry.isFile) {
    return /** @type {any} */ ({
      kind: "file", name: entry.name, isSameEntry: async () => false,
      getFile: () => new Promise((resolve, reject) => entry.file(resolve, reject)),
    });
  }
  return /** @type {any} */ ({
    kind: "directory", name: entry.name, isSameEntry: async () => false, resolve: async () => null,
    async* entries() {
      const reader = entry.createReader();
      for (;;) { // egyszerre csak egy részét adja
        const part = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!part.length) return;
        for (const child of part) yield [child.name, entryHandle(child)];
      }
    },
  });
}

/** A vágólapon lévő fájlok; az eseményen belül kell elkérni, utána a lista kiürül. @param {ClipboardEvent} event @returns {FileSystemHandle[]} */
export function pastedFiles(event) {
  const items = [...(event.clipboardData?.items ?? [])].filter((item) => item.kind === "file");
  return items.flatMap((item) => {
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) return [entryHandle(entry)];
    const file = item.getAsFile();
    if (!file) return [];
    // A képernyőkép és a másolt kép mindig image.png: kapjon beszédes nevet. (Az valódi fájl ideje régebbi.)
    if (file.name === "image.png" && Date.now() - file.lastModified < 2000) return [fileHandle(file, `clipboard-${stamp()}.png`)];
    return [fileHandle(file)];
  });
}

/** 20261224-153012 */
function stamp() {
  const now = new Date();
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}
