// @ts-check
import { remoteCall, remoteRequest, remoteStream, serverCall } from "./api.js";
import { ConnectionLost, PermitNeeded, retrying } from "./connection.js";
import { helperCall, knowsHelper, probeHelper } from "./helper.js";
import { baseName, dirName, isLocal, isRoot, joinPath, maybeInArchive, normalize, ownerOf, resolvePath, splitDrive } from "./paths.js";
import { Sha256 } from "./sha256.js";
import { uploadFile } from "./uploads.js";
/**
 * A böngésző gépének helyi mappái (File System Access API, Chrome és Edge). A felhasználó választja ki őket,
 * L:, M:, N:, O:, P: meghajtóként látszanak, és ugyanazt tudják, mint a szerver mappái. A szerver és a helyi
 * mappák közti másolást (feltöltést, letöltést) is ez a modul vezényli.
 * @typedef {{ letter: string, name: string, handle: FileSystemDirectoryHandle }} LocalDrive
 * @typedef {{ name: string, dir: boolean, size: number, time: number, mode: number }} RawItem
 * @typedef {{ from: string, to?: string, dir: boolean, size: number, remove?: boolean, unread?: boolean }} Entry unread: nem olvasható mappa
 * @typedef {(message: Record<string, unknown>) => void} Send
 * @typedef {import("./uploads.js").Source} Source
 * @typedef {import("./uploads.js").Patient} Patient
 */

const LETTERS = ["L", "M", "N", "O", "P"];
export const MAX_LOCAL_DRIVES = LETTERS.length;
const READ_LIMIT = 1 << 20;
const EDIT_LIMIT = 30 << 20;
const IMAGE_LIMIT = 64 << 20;
const FOUND_LIMIT = 5000;
const BULK_LIMIT = 50000;
const TREE_LIMIT = 200000;
const HEAD_SIZE = 64 << 10; // az azonos fájlok keresésénél először ennyit nézünk
const REPORT_MS = 50;
const HEARTBEAT_MS = 150;
const SAME_PLACE = 5; // ennyiszer ugyanott megszakadó letöltésnél nem a hálózat a hibás
const PERMISSION = /** @type {const} */ ({ mode: "readwrite" });

class FileExists extends Error {}

/** A böngésző hibái a szerverével azonos szövegekkel. @param {unknown} error */
function explain(error) {
  const { name, message } = /** @type {DOMException} */ (error);
  if (name === "NotFoundError") return "File not found";
  if (name === "NotAllowedError" || name === "SecurityError") return "Permission denied";
  if (name === "TypeMismatchError") return "A file or directory with this name already exists";
  if (name === "InvalidModificationError") return "The directory is not empty";
  if (name === "NoModificationAllowedError") return "The file is in use";
  if (name === "QuotaExceededError") return "There is no space left on the device";
  return message || String(error);
}

/** A hibát a szerverével azonos szövegű hibára cseréli. @template T @param {() => Promise<T>} work @returns {Promise<T>} */
async function guard(work) {
  try {
    return await work();
  } catch (error) {
    if (/** @type {Error} */ (error).name === "AbortError" || error instanceof FileExists || error instanceof ConnectionLost) throw error;
    throw new Error(explain(error));
  }
}

// ------------------------------------------------------------------ A meghajtók listája

/** @returns {Promise<IDBDatabase>} */
function database() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("commander", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("drives", { keyPath: "letter" });
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

/** @param {IDBTransactionMode} mode @param {(store: IDBObjectStore) => IDBRequest | void} work @returns {Promise<any>} */
async function transact(mode, work) {
  const db = await database();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction("drives", mode);
    const request = work(transaction.objectStore("drives"));
    transaction.oncomplete = () => {
      db.close();
      resolve(request?.result);
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

let cached = /** @type {LocalDrive[] | null} */ (null);

/** A felvett helyi mappák betűrendben. @returns {Promise<LocalDrive[]>} */
export async function localDrives() {
  if (!globalThis.indexedDB) return [];
  cached ??= /** @type {LocalDrive[]} */ (await transact("readonly", (store) => store.getAll()))
    .sort((a, b) => a.letter.localeCompare(b.letter));
  return cached;
}

/** Miért nem lehet itt helyi mappát használni; üres, ha lehet. */
export function unsupportedReason() {
  if (!isSecureContext) return "The page isn't a secure (HTTPS) context";
  if (typeof (/** @type {any} */ (window)).showDirectoryPicker !== "function") return "This browser can't open local folders (use Chrome or Edge)";
  return "";
}

/**
 * Helyi mappa felvétele a böngésző mappaválasztójával. Billentyűleütés után kell hívni, különben a böngésző nem engedi.
 * @returns {Promise<LocalDrive | null>} null, ha a felhasználó mégsem választott
 */
export async function addLocalDrive() {
  const reason = unsupportedReason();
  if (reason) throw new Error(reason);
  const drives = await localDrives();
  const letter = LETTERS.find((candidate) => !drives.some((drive) => drive.letter === candidate));
  if (!letter) throw new Error(`You can add at most ${MAX_LOCAL_DRIVES} local folders`);
  /** @type {FileSystemDirectoryHandle} */
  let handle;
  try {
    handle = await (/** @type {any} */ (window)).showDirectoryPicker({ id: "commander", mode: "readwrite", startIn: "downloads" });
  } catch (error) {
    if (/** @type {Error} */ (error).name === "AbortError") return null;
    throw new Error(explain(error));
  }
  for (const drive of drives) if (await drive.handle.isSameEntry(handle)) return drive; // ez már megvan
  const drive = { letter, name: handle.name, handle };
  await transact("readwrite", (store) => store.put(drive));
  cached = null;
  return drive;
}

/** @param {string} letter */
export async function removeLocalDrive(letter) {
  await transact("readwrite", (store) => store.delete(letter));
  cached = null;
}

/**
 * A drives.js állítja be. Ha a böngésző újra engedélyt kér (pl. újratöltés után), ez kérdezi meg a felhasználót;
 * a válaszát jelentő billentyű után már megnyílhat a böngésző engedélyablaka.
 * @type {{ askPermission: (drive: LocalDrive) => Promise<boolean> }}
 */
export const hooks = { askPermission: async () => false };

/** Egyszerre csak egy kérdés látszik. */
let asking = Promise.resolve(true);
const pending = new Map();

/** @param {LocalDrive} drive */
async function ensurePermission(drive) {
  const handle = /** @type {any} */ (drive.handle);
  if ((await handle.queryPermission(PERMISSION)) === "granted") return;
  let request = pending.get(drive.letter);
  if (!request) {
    request = (async () => {
      if (!navigator.userActivation?.isActive) {
        const allowed = asking.then(() => hooks.askPermission(drive));
        asking = allowed.catch(() => false);
        if (!(await allowed)) return "denied";
      }
      return handle.requestPermission(PERMISSION);
    })().finally(() => pending.delete(drive.letter));
    pending.set(drive.letter, request);
  }
  if ((await request) !== "granted") throw new Error(`No access to ${drive.letter}: (${drive.name})`);
}

// ------------------------------------------------------------------ Behúzott fájlok

/** A behúzott fájlok és mappák egy rejtett meghajtó számozott mappáiban; innen a szokásos másolás viszi őket tovább. */
const DROP_DRIVE = "Z:/";
const dropped = /** @type {Map<string, FileSystemHandle>} */ (new Map());
let drops = 0;

const missing = (/** @type {string} */ name) => new DOMException(name, "NotFoundError");
const mismatch = (/** @type {string} */ name) => new DOMException(name, "TypeMismatchError");

/** Egy mappának látszó lista: a bejáráshoz és a másoláshoz ennyi kell. @param {string} name @param {Map<string, FileSystemHandle>} content */
function virtualFolder(name, content) {
  const get = (/** @type {string} */ wanted, /** @type {"file" | "directory"} */ kind) => {
    const found = content.get(wanted);
    if (!found) throw missing(wanted);
    if (found.kind !== kind) throw mismatch(wanted);
    return found;
  };
  const folder = /** @type {FileSystemDirectoryHandle} */ (/** @type {unknown} */ ({
    kind: "directory",
    name,
    getDirectoryHandle: async (/** @type {string} */ wanted) => get(wanted, "directory"),
    getFileHandle: async (/** @type {string} */ wanted) => get(wanted, "file"),
    async* entries() {
      yield* content.entries();
    },
    async* keys() {
      yield* content.keys();
    },
    isSameEntry: async (/** @type {unknown} */ other) => other === folder,
    resolve: async () => null,
    async removeEntry() {
      throw new DOMException("Dropped items are only copied", "NotAllowedError");
    },
  }));
  return folder;
}

const dropRoot = virtualFolder("", dropped);

/**
 * A behúzott elemek egy új rejtett mappában; az azonos nevűek közül az első marad. A végén a forgetDropped törli.
 * @param {FileSystemHandle[]} handles @returns {Promise<{ path: string, found: { name: string, dir: boolean, size: number }[] }>}
 */
export async function setDropped(handles) {
  const content = /** @type {Map<string, FileSystemHandle>} */ (new Map());
  for (const handle of handles) if (!content.has(handle.name)) content.set(handle.name, handle);
  const name = String(++drops);
  dropped.set(name, virtualFolder(name, content));
  const found = await Promise.all([...content.values()].map(async (handle) => ({
    name: handle.name,
    dir: handle.kind === "directory",
    size: handle.kind === "file" ? (await /** @type {FileSystemFileHandle} */ (handle).getFile()).size : 0,
  })));
  return { path: DROP_DRIVE + name, found };
}

/** @param {string} path */
export const forgetDropped = (path) => dropped.delete(path.slice(DROP_DRIVE.length));

/** @param {string} path @returns {Promise<LocalDrive>} */
async function driveOf(path) {
  const { drive } = splitDrive(path);
  if (`${drive}/` === DROP_DRIVE) return { letter: "Z", name: "dropped", handle: dropRoot };
  const found = (await localDrives()).find((candidate) => `${candidate.letter}:` === drive);
  if (!found) throw new Error(`The drive ${drive} is not available in this browser`);
  await ensurePermission(found);
  return found;
}

/** A meghajtó neve a listában és az Info panelen. @param {string} path */
export async function driveLabel(path) {
  const { drive } = splitDrive(path);
  const found = (await localDrives()).find((candidate) => `${candidate.letter}:` === drive);
  return found ? `${drive} ${found.name}` : drive;
}

// ------------------------------------------------------------------ Útvonalak feloldása

/** @param {string} path */
const partsOf = (path) => splitDrive(path).rest.split("/").filter(Boolean);

/** @param {string} path @param {boolean} [create] a hiányzó mappákat létrehozza @returns {Promise<FileSystemDirectoryHandle>} */
async function directory(path, create = false) {
  let handle = (await driveOf(path)).handle;
  for (const part of partsOf(path)) handle = await handle.getDirectoryHandle(part, { create });
  return handle;
}

/** @param {string} path @returns {Promise<FileSystemFileHandle>} */
async function fileHandle(path) {
  if (isRoot(path)) throw new Error("Not a regular file");
  const parent = await directory(dirName(path));
  try {
    return await parent.getFileHandle(baseName(path));
  } catch (error) {
    if (/** @type {Error} */ (error).name === "TypeMismatchError") throw new Error("Not a regular file");
    throw error;
  }
}

/** @param {string} path @returns {Promise<File>} */
const fileAt = async (path) => (await fileHandle(path)).getFile();

/**
 * Ami az útvonalon van, vagy null, ha nincs ott semmi.
 * @param {string} path @returns {Promise<{ kind: "file", handle: FileSystemFileHandle } | { kind: "directory", handle: FileSystemDirectoryHandle } | null>}
 */
async function entryAt(path) {
  if (isRoot(path)) return { kind: "directory", handle: await directory(path) };
  let parent;
  try {
    parent = await directory(dirName(path));
  } catch (error) {
    if (["NotFoundError", "TypeMismatchError"].includes(/** @type {Error} */ (error).name)) return null;
    throw error;
  }
  const name = baseName(path);
  try {
    return { kind: "directory", handle: await parent.getDirectoryHandle(name) };
  } catch (error) {
    const reason = /** @type {Error} */ (error).name;
    if (reason === "NotFoundError") return null;
    if (reason !== "TypeMismatchError") throw error;
  }
  return { kind: "file", handle: await parent.getFileHandle(name) };
}

/** @param {FileSystemDirectoryHandle} handle @returns {Promise<[string, FileSystemHandle][]>} */
async function children(handle) {
  /** @type {[string, FileSystemHandle][]} */
  const list = [];
  for await (const pair of /** @type {any} */ (handle).entries()) list.push(pair);
  return list.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
}

// ------------------------------------------------------------------ A panelek kérései

/** Egy mappa tartalma, a szerverével azonos alakban. A mappáknak itt nincs ideje. @param {string} path @returns {Promise<RawItem[]>} */
export const list = (path) => guard(async () => {
  const handle = await directory(path);
  /** @type {RawItem[]} */
  const items = isRoot(path) ? [] : [{ name: "..", dir: true, size: 0, time: 0, mode: 0o755 }];
  /** @type {FileSystemFileHandle[]} */
  const files = [];
  for await (const [name, child] of /** @type {any} */ (handle).entries()) {
    if (name.endsWith(".crswap")) continue; // a böngésző írás közbeni átmeneti fájlja
    if (child.kind === "directory") items.push({ name, dir: true, size: 0, time: 0, mode: 0o755 });
    else files.push(child);
  }
  const details = await Promise.all(files.map((file) => file.getFile().then(
    (data) => ({ name: file.name, dir: false, size: data.size, time: data.lastModified / 1000, mode: 0o644 }),
    () => ({ name: file.name, dir: false, size: 0, time: 0, mode: 0 }))));
  return items.concat(details);
});

/** Az Info panel adatai; a memória ezé a gépé, ha a segédprogram fut rajta, különben a szerveré. @param {string} path */
export const info = (path) => guard(async () => {
  await driveOf(path);
  let dirinfo = null;
  try {
    const file = await fileAt(joinPath(path, "dirinfo"));
    dirinfo = new TextDecoder().decode(await file.slice(0, 4096).arrayBuffer());
  } catch {
    // nincs ilyen fájl
  }
  const place = { device: "local", mount: await driveLabel(path), total: 0, free: 0, dirinfo, local: true };
  if (knowsHelper() && (await probeHelper())?.authorized) {
    try {
      const { memory, host } = await helperCall({ action: "memory" });
      return { ...place, memory: memory.MemTotal, memoryFree: memory.MemAvailable, helper: host };
    } catch {
      // egy régebbi segédprogram ezt még nem tudja
    }
  }
  try {
    const { memory, memoryFree } = await serverCall({ action: "info", path: "/" });
    return { ...place, memory, memoryFree };
  } catch {
    return { ...place, memory: 0, memoryFree: 0 }; // a szerver nélkül is látszik a többi
  }
});

/** A nézőkének: a fájl egy darabja és a teljes mérete. @param {string} path @param {number} offset @param {number} length */
export const readPart = (path, offset, length) => guard(async () => {
  const file = await fileAt(path);
  const end = offset + Math.min(length, READ_LIMIT);
  return { size: file.size, data: new Uint8Array(await file.slice(offset, end).arrayBuffer()) };
});

/** @param {Uint8Array} bytes */
const lowerAscii = (bytes) => bytes.map((byte) => (byte >= 65 && byte <= 90 ? byte + 32 : byte));

/** @param {Uint8Array} haystack @param {Uint8Array} needle @returns {number} */
function indexOf(haystack, needle) {
  if (!needle.length) return 0;
  const first = needle[0];
  outer: for (let i = haystack.indexOf(first); i >= 0 && i <= haystack.length - needle.length; i = haystack.indexOf(first, i + 1)) {
    for (let j = 1; j < needle.length; j++) if (haystack[i + j] !== needle[j]) continue outer;
    return i;
  }
  return -1;
}

/**
 * A szöveg első előfordulása az offset után, kis- és nagybetűtől függetlenül (ASCII), darabokban olvasva.
 * @param {File} file @param {number} offset @param {Uint8Array} needle @param {AbortSignal} [signal] @returns {Promise<number>}
 */
async function findIn(file, offset, needle, signal) {
  const wanted = lowerAscii(needle);
  const overlap = Math.max(0, wanted.length - 1);
  while (offset < file.size) {
    signal?.throwIfAborted();
    const end = Math.min(file.size, offset + READ_LIMIT + overlap);
    const chunk = lowerAscii(new Uint8Array(await file.slice(offset, end).arrayBuffer()));
    const found = indexOf(chunk, wanted);
    if (found >= 0) return offset + found;
    if (end >= file.size) break;
    offset = end - overlap;
  }
  return -1;
}

/** F7 a nézőkében. @param {string} path @param {number} offset @param {Uint8Array} needle */
export const find = (path, offset, needle) => guard(async () => ({ offset: await findIn(await fileAt(path), offset, needle) }));

/** Ctrl+Q egy képen. @param {string} path @returns {Promise<Blob>} */
export const image = (path) => guard(async () => {
  const file = await fileAt(path);
  if (file.size > IMAGE_LIMIT) throw new Error("The image is too large");
  return file;
});

/** F3 egy videón vagy hangfájlon. @param {string} path @returns {Promise<Blob>} */
export const wholeFile = (path) => guard(() => fileAt(path));

/** A szerkesztőnek. A time itt ezredmásodperc, de csak a mentéskori összevetéshez kell. @param {string} path */
export const load = (path) => guard(async () => {
  const file = await fileAt(path);
  if (file.size > EDIT_LIMIT) throw new Error("The file is too large");
  return { data: new Uint8Array(await file.arrayBuffer()), time: String(file.lastModified), size: String(file.size), writable: true };
});

/**
 * Mentés. A böngésző maga is átmeneti fájlba ír, és csak a végén cseréli le a régit.
 * @param {string} path @param {Uint8Array} data @param {string} time @param {string} size @param {boolean} force
 */
export const save = (path, data, time, size, force) => guard(async () => {
  let parent;
  try {
    parent = await directory(dirName(path));
  } catch {
    throw new Error("Directory not found");
  }
  const name = baseName(path);
  let existing = null;
  try {
    existing = await (await parent.getFileHandle(name)).getFile();
  } catch (error) {
    if (/** @type {Error} */ (error).name === "TypeMismatchError") throw new Error("Not a regular file");
    if (/** @type {Error} */ (error).name !== "NotFoundError") throw error;
  }
  if (existing && !force && time !== "" && (String(existing.lastModified) !== time || String(existing.size) !== size)) {
    return { changed: true, time: 0, size: 0 };
  }
  if (!existing && !force && time !== "") throw new Error("The file has been deleted");
  const handle = await parent.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  try {
    await writable.write(/** @type {BufferSource} */ (data));
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    throw error;
  }
  const saved = await handle.getFile();
  return { time: saved.lastModified, size: saved.size };
});

/** F7: új mappa; a név lehet több szintű is. @param {string} base @param {string} name */
export const makeDirectory = (base, name) => guard(async () => {
  const path = resolvePath(base, name);
  if (!isLocal(path) || splitDrive(path).drive !== splitDrive(base).drive) throw new Error("Invalid directory name");
  if (await entryAt(path)) throw new Error("A file or directory with this name already exists");
  await directory(path, true);
  return { path };
});

/**
 * Hosszú művelet üzenetei menet közben, ugyanúgy, ahogy a szerver küldi őket.
 * @param {(send: Send) => Promise<void>} work @returns {AsyncGenerator<any>}
 */
async function* channel(work) {
  /** @type {Record<string, unknown>[]} */
  const queue = [];
  let wake = () => {};
  let finished = false;
  let failure = /** @type {unknown} */ (null);
  work((message) => {
    queue.push(message);
    wake();
  }).catch((error) => { failure = error; }).finally(() => {
    finished = true;
    wake();
  });
  for (;;) {
    if (queue.length) {
      yield queue.shift();
      continue;
    }
    if (finished) {
      if (failure) throw failure;
      return;
    }
    await new Promise((resolve) => { wake = () => resolve(null); });
  }
}

/** Időnként küldendő üzenetekhez. @param {number} ms */
function every(ms) {
  let last = 0;
  return () => {
    if (performance.now() - last < ms) return false;
    last = performance.now();
    return true;
  };
}

/** Alt+F6 és Ctrl+Q mappán: a mappák teljes mérete. @param {string[]} paths @param {AbortSignal} [signal] */
export const sizes = (paths, signal) => channel(async (send) => {
  const due = every(HEARTBEAT_MS);
  const results = [];
  for (const [index, path] of paths.entries()) {
    const total = { files: 0, dirs: 0, bytes: 0, denied: 0 };
    const stack = [await guard(() => directory(path))];
    while (stack.length) {
      signal?.throwIfAborted();
      const dir = /** @type {FileSystemDirectoryHandle} */ (stack.pop());
      try {
        for await (const [, child] of /** @type {any} */ (dir).entries()) {
          if (child.kind === "directory") {
            total.dirs++;
            stack.push(child);
          } else {
            total.files++;
            total.bytes += await child.getFile().then((/** @type {File} */ file) => file.size, () => 0);
          }
        }
      } catch {
        total.denied++;
      }
      if (due()) send({ at: index, ...total });
    }
    results.push(total);
  }
  send({ sizes: results, done: true });
});

/** A DOS-os maszk, több maszk szóközzel vagy vesszővel elválasztva. @param {string} mask */
function maskPattern(mask) {
  const parts = mask.trim().split(/[\s,;]+/).filter(Boolean);
  if (!parts.length || parts.some((part) => part === "*" || part === "*.*")) return /^/;
  const source = parts.map((part) => part.replace(/[\\^$.+()[\]{}|/]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, "."));
  return new RegExp(`^(?:${source.join("|")})$`, "iu");
}

/**
 * Benne van-e a szöveg; null, ha a fájl nem olvasható. Reguláris kifejezéssel egész sorokat nézünk, a végtelen
 * hosszú sort (bináris fájl) kis átfedéssel darabolva.
 * @param {File} file @param {Uint8Array} text @param {RegExp | null} content @param {AbortSignal} [signal]
 */
async function contains(file, text, content, signal) {
  if (!content) return (await findIn(file, 0, text, signal)) >= 0;
  const decoder = new TextDecoder();
  let tail = "";
  for (let offset = 0; offset < file.size;) {
    signal?.throwIfAborted();
    const chunk = await file.slice(offset, offset + READ_LIMIT).arrayBuffer();
    offset += chunk.byteLength;
    const last = offset >= file.size;
    const data = tail + decoder.decode(chunk, { stream: !last });
    const end = last ? data.length : data.lastIndexOf("\n");
    if (end < 0 && data.length < 4 * READ_LIMIT) {
      tail = data;
      continue;
    }
    if (content.test(end < 0 ? data : data.slice(0, end))) return true;
    tail = end < 0 ? data.slice(-4096) : data.slice(end);
  }
  return false;
}

/** A tartalom mintája, ha az egyszerű keresés nem elég. @param {string} text @param {import("./api.js").FindOptions} options */
function contentPattern(text, options) {
  if (!text || !(options.case || options.word || options.regex || /[^\x00-\x7f]/.test(text))) return null;
  const source = options.regex ? text : text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");
  try {
    return new RegExp(options.word ? `(?<![\\p{L}\\p{N}_])(?:${source})(?![\\p{L}\\p{N}_])` : source, options.case ? "mu" : "imu");
  } catch {
    throw new Error("Invalid regular expression");
  }
}

/** Alt+F7. @param {string} path @param {string} mask @param {Uint8Array} text @param {import("./api.js").FindOptions} options @param {AbortSignal} [signal] */
export const findFiles = (path, mask, text, options, signal) => channel(async (send) => {
  const pattern = maskPattern(mask);
  const exclude = options.exclude?.trim() ? maskPattern(options.exclude) : null;
  const only = options.only?.length ? new Set(options.only) : null;
  const content = contentPattern(new TextDecoder().decode(text), options);
  const sized = options.minSize !== undefined || options.maxSize !== undefined;
  const due = every(HEARTBEAT_MS);
  let found = 0;
  send({ version: 2 });
  /** @type {[string, FileSystemDirectoryHandle, number][]} */
  const stack = [[normalize(path), await guard(() => directory(path)), 0]];
  while (stack.length) {
    signal?.throwIfAborted();
    const [dir, handle, depth] = /** @type {[string, FileSystemDirectoryHandle, number]} */ (stack.pop());
    if (due()) send({ scan: dir });
    let list;
    try {
      list = await children(handle);
    } catch {
      continue;
    }
    /** @type {[string, FileSystemDirectoryHandle, number][]} */
    const subdirs = [];
    for (const [name, child] of list) {
      if ((depth === 0 && only && !only.has(name)) || exclude?.test(name)) continue;
      const full = joinPath(dir, name);
      const isDir = child.kind === "directory";
      if (isDir && (options.depth === undefined || depth < options.depth)) subdirs.push([full, /** @type {FileSystemDirectoryHandle} */ (child), depth + 1]);
      if (!pattern.test(name) || (isDir && (text.length || sized || options.bulk))) continue;
      const file = isDir ? null : await /** @type {FileSystemFileHandle} */ (child).getFile().catch(() => null);
      if (!isDir && !file) continue;
      const size = file?.size ?? 0;
      const time = Math.floor((file?.lastModified ?? 0) / 1000);
      if (size < (options.minSize ?? 0) || size > (options.maxSize ?? Infinity)) continue;
      if (time < (options.after ?? -Infinity) || time > (options.before ?? Infinity)) continue;
      if (file && text.length && (await contains(file, text, content, signal)) === Boolean(options.without)) continue;
      send({ found: full, dir: isDir, size, time, mode: isDir ? 0o755 : 0o644 });
      if (++found >= (options.bulk ? BULK_LIMIT : FOUND_LIMIT)) {
        send({ done: true, limit: true });
        return;
      }
    }
    stack.push(...subdirs.reverse()); // így ábécérendben jönnek ki
  }
  send({ done: true });
});

/**
 * Azonos tartalmú fájlok, mint a segédprogram duplicates.go-ja: méret, a fájl eleje, végül az egész tartalom szerint.
 * @param {string} path @param {string} mask @param {import("./api.js").FindOptions} options @param {AbortSignal} [signal]
 */
export const findDuplicates = (path, mask, options, signal) => channel(async (send) => {
  /** @typedef {import("./api.js").FoundFile & { size: number }} Candidate */
  /** @type {Map<number, Candidate[]>} */
  const bySize = new Map();
  for await (const message of findFiles(path, mask, new Uint8Array(), { ...options, bulk: true }, signal)) {
    if (message.scan) send({ scan: message.scan });
    if (!message.found || !message.size) continue;
    const file = { found: message.found, dir: false, size: message.size, time: message.time, mode: message.mode };
    bySize.set(file.size, [...(bySize.get(file.size) ?? []), file]);
  }
  const sizes = [...bySize].filter(([, files]) => files.length > 1).sort(([a], [b]) => b - a);
  const total = sizes.reduce((sum, [size, files]) => sum + size * files.length, 0);
  const due = every(HEARTBEAT_MS);
  let read = 0;
  let denied = 0;
  let groups = 0;

  /** Az eleje, vagy az egész ellenőrző összege; a böngésző darabonként nem tud számolni, ezért láncolva. @param {Candidate} item @param {number} limit */
  const digest = async (item, limit) => {
    const found = await entryAt(item.found);
    const file = found?.kind === "file" ? await found.handle.getFile() : null;
    if (file?.size !== item.size) throw new Error("Changed");
    let sum = new Uint8Array(0);
    for (let offset = 0; offset < limit; offset += READ_LIMIT) {
      signal?.throwIfAborted();
      if (due()) send({ scan: item.found, bytes: read + offset, size: total });
      const part = new Uint8Array(await file.slice(offset, Math.min(limit, offset + READ_LIMIT)).arrayBuffer());
      const data = new Uint8Array(sum.length + part.length);
      data.set(sum);
      data.set(part, sum.length);
      sum = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    }
    return sum.join();
  };
  /** @param {Candidate[]} files @param {number} limit */
  const refine = async (files, limit) => {
    /** @type {Map<string, Candidate[]>} */
    const sets = new Map();
    for (const file of files) {
      try {
        const sum = await digest(file, limit);
        sets.set(sum, [...(sets.get(sum) ?? []), file]);
      } catch {
        signal?.throwIfAborted();
        denied++;
      }
      if (limit === file.size) read += file.size;
    }
    return [...sets.values()].filter((set) => set.length > 1);
  };

  for (const [size, files] of sizes) {
    for (const set of size > HEAD_SIZE ? await refine(files, HEAD_SIZE) : [files]) {
      for (const same of await refine(set, size)) {
        groups++;
        send({ list: same.map((file) => ({ ...file, group: groups })) });
      }
    }
  }
  send({ done: true, denied });
});

/**
 * Egy mappa teljes listája az összehasonlításhoz, mint a segédprogram sync.go-ja: ami nem olvasható, az is benne van.
 * @param {string} path @param {string} mask @param {import("./api.js").FindOptions} options @param {AbortSignal} [signal]
 */
export const tree = (path, mask, options, signal) => channel(async (send) => {
  const pattern = maskPattern(mask);
  const exclude = options.exclude?.trim() ? maskPattern(options.exclude) : null;
  const due = every(HEARTBEAT_MS);
  let count = 0;
  /** @param {string} dir @param {[string, FileSystemHandle][]} list @param {number} depth @returns {Promise<boolean>} false: túl sok */
  const walk = async (dir, list, depth) => {
    for (const [name, child] of list) {
      signal?.throwIfAborted();
      if (due()) send({ scan: dir });
      if (exclude?.test(name)) continue;
      const full = joinPath(dir, name);
      /** @type {import("./api.js").FoundFile} */
      const found = { found: full, dir: child.kind === "directory", size: 0, time: 0 };
      let below = null;
      if (child.kind === "directory") {
        if (options.depth === undefined || depth < options.depth) {
          below = await children(/** @type {FileSystemDirectoryHandle} */ (child)).catch(() => null);
          if (!below) found.unread = true;
        }
      } else {
        if (!pattern.test(name)) continue;
        const file = await /** @type {FileSystemFileHandle} */ (child).getFile().catch(() => null);
        if (file) Object.assign(found, { size: file.size, time: Math.floor(file.lastModified / 1000) });
        else found.other = true;
      }
      send({ list: [found] });
      if (++count >= TREE_LIMIT) return false;
      if (below && !(await walk(full, below, depth + 1))) return false;
    }
    return true;
  };
  const root = normalize(path);
  const all = await walk(root, await children(await guard(() => directory(path))), 0);
  send(all ? { done: true } : { done: true, limit: true });
});

/**
 * Fájlok összegei. @param {string} path @param {string[]} names a mappához mért nevek
 * @param {(file: File, report: (bytes: number) => void) => Promise<string>} sumOf @param {AbortSignal} [signal]
 */
const sumsOf = (path, names, sumOf, signal) => channel(async (send) => {
  const due = every(HEARTBEAT_MS);
  let read = 0;
  for (const [at, name] of names.entries()) {
    try {
      const sum = await sumOf(await fileAt(joinPath(path, name)), (bytes) => {
        signal?.throwIfAborted();
        read += bytes;
        if (due()) send({ scan: joinPath(path, name), bytes: read });
      });
      send({ at, sum });
    } catch (error) {
      signal?.throwIfAborted();
      send({ at, error: explain(error) });
    }
  }
  send({ done: true });
});

/** Láncolt ellenőrző összegek az összehasonlításhoz, ugyanazok, mint a segédprogramé. @param {string} path @param {string[]} names @param {AbortSignal} [signal] */
export const digests = (path, names, signal) => sumsOf(path, names, async (file, report) => {
  let sum = new Uint8Array(0);
  for (let offset = 0; offset < file.size; offset += READ_LIMIT) {
    const part = new Uint8Array(await file.slice(offset, offset + READ_LIMIT).arrayBuffer());
    const data = new Uint8Array(sum.length + part.length);
    data.set(sum);
    data.set(part, sum.length);
    sum = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
    report(part.length);
  }
  return [...sum].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}, signal);

/** A szokásos SHA-256 összegek. @param {string} path @param {string[]} names @param {AbortSignal} [signal] */
export const checksums = (path, names, signal) => sumsOf(path, names, async (file, report) => {
  const hash = new Sha256();
  for (let offset = 0; offset < file.size; offset += READ_LIMIT) {
    const part = new Uint8Array(await file.slice(offset, offset + READ_LIMIT).arrayBuffer());
    hash.update(part);
    report(part.length);
  }
  return hash.digest();
}, signal);

// ------------------------------------------------------------------ Másolás, áthelyezés, törlés

/**
 * Egy útvonal állapota, akár helyi, akár a szerveren van.
 * Archívumban lévőnél az archívum, a rajta belüli hely, és ha nem írható, annak az oka.
 * @param {string} path @param {Record<string, string>} [rights] a rendszergazda engedélye, ha van
 * @returns {Promise<{ exists: boolean, dir: boolean, size: number, archive?: string, inner?: string, readonly?: string }>}
 */
export async function stat(path, rights = {}) {
  if (!isLocal(path)) {
    const question = { action: "stat", path, target: 1 }; // a target miatt a még nem létező archívumba szánt fájlról is kiderül, hogy oda való
    return remoteCall(path, question).catch((error) => {
      if (!(error instanceof PermitNeeded) || !rights.permit) throw error;
      return remoteCall(path, { ...question, ...rights });
    });
  }
  const found = await entryAt(path);
  if (!found) return { exists: false, dir: false, size: 0 };
  if (found.kind === "directory") return { exists: true, dir: true, size: 0 };
  return { exists: true, dir: false, size: (await found.handle.getFile()).size };
}

/** @param {string} path @param {Patient} patient */
async function makeDirectories(path, patient) {
  if (!isLocal(path)) return void (await patient(() => remoteCall(path, { action: "mkdirs", path, ...patient.rights(path) })));
  try {
    await directory(path, true);
  } catch (error) {
    if (/** @type {Error} */ (error).name === "TypeMismatchError") throw new Error("A file with this name already exists");
    throw error;
  }
}

/** Egy fájl vagy üres mappa törlése; emptied: csak ha a mappa kiürült. @param {string} path @param {boolean} emptied @param {Patient} patient */
async function removePath(path, emptied, patient) {
  if (!isLocal(path)) {
    return patient((attempt) => remoteCall(path, { action: "remove", path, emptied: emptied ? 1 : 0, ...patient.rights(path) }).catch((error) => {
      if (!attempt || error.message !== "File not found") throw error; // különben már az első kérés törölte, csak a válasza veszett el
    }));
  }
  if (isRoot(path)) throw new Error("The root of a drive can't be deleted");
  const parent = await directory(dirName(path));
  if (emptied) {
    const found = await entryAt(path);
    if (found?.kind !== "directory") return;
    for await (const _ of /** @type {any} */ (found.handle).keys()) return; // nem ürült ki: valamit kihagytak belőle
  }
  await parent.removeEntry(baseName(path));
}

/**
 * Több fájl egy archívumból egyetlen kéréssel, sorban: külön letöltve mindegyikhez elölről kellene kibontani.
 */
class BulkSource {
  #paths;
  #signal;
  /** @type {ReadableStreamDefaultReader<Uint8Array> | null} */
  #reader = null;
  #rest = new Uint8Array(0);

  /** @param {string[]} paths ebben a sorrendben kérik majd @param {AbortSignal} signal */
  constructor(paths, signal) {
    this.#paths = paths;
    this.#signal = signal;
  }

  /** @returns {Promise<Uint8Array>} a következő darab */
  async #more() {
    if (this.#rest.length) {
      const data = this.#rest;
      this.#rest = new Uint8Array(0);
      return data;
    }
    const { done, value } = await /** @type {ReadableStreamDefaultReader<Uint8Array>} */ (this.#reader).read();
    if (done) throw new Error("The archive couldn't be read completely");
    return value;
  }

  /** @param {string} path */
  async open(path) {
    if (!this.#reader) {
      const wanted = this.#paths.slice(this.#paths.indexOf(path));
      const response = await remoteRequest(path, { action: "bulk", data: JSON.stringify(wanted) }, this.#signal);
      this.#reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
    }
    let line = new Uint8Array(0);
    for (;;) {
      const data = await this.#more();
      const end = data.indexOf(10);
      const joined = new Uint8Array(line.length + (end < 0 ? data.length : end));
      joined.set(line);
      joined.set(end < 0 ? data : data.subarray(0, end), line.length);
      line = joined;
      if (end >= 0) {
        this.#rest = data.slice(end + 1);
        break;
      }
    }
    const header = JSON.parse(new TextDecoder().decode(line));
    if (header.error) throw new Error(header.error);
    if (header.from !== path) throw new Error("The archive couldn't be read completely");
    const source = this;
    return {
      time: header.time,
      size: header.size,
      async* chunks() { // csak elölről, egyszer
        for (let left = header.size; left > 0;) {
          const data = await source.#more();
          source.#rest = data.slice(left);
          left -= Math.min(left, data.length);
          yield data.length - source.#rest.length === data.length ? data : data.subarray(0, data.length - source.#rest.length);
        }
      },
    };
  }

  close() {
    this.#reader?.cancel().catch(() => {});
  }
}

/** A forrás tartalma darabokban, bárhonnan elkezdve, és az ideje másodpercben. @param {string} path @param {AbortSignal} signal @param {Patient} patient @returns {Promise<Source>} */
async function openSource(path, signal, patient) {
  if (isLocal(path)) {
    const file = await fileAt(path);
    return {
      time: Math.floor(file.lastModified / 1000),
      size: file.size,
      async* chunks(from) {
        for (let offset = from; offset < file.size; offset += READ_LIMIT) {
          yield new Uint8Array(await file.slice(offset, offset + READ_LIMIT).arrayBuffer());
        }
      },
    };
  }
  /** @param {number} offset */
  const open = async (offset) => {
    const response = await remoteRequest(path, { action: "download", path, ...(offset ? { offset } : {}), ...patient.rights(path) }, signal);
    const start = Number(response.headers.get("X-File-Offset") ?? 0); // a régi segédprogram mindig elölről kezdi
    return {
      reader: /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader(),
      skip: offset - start,
      time: Number(response.headers.get("X-File-Time") ?? 0),
      size: start + Number(response.headers.get("Content-Length") ?? NaN),
    };
  };
  let opened = await patient(() => open(0));
  let fresh = true;
  const { time, size } = opened;
  const reopen = async (/** @type {number} */ offset) => {
    const next = await open(offset);
    if (next.time !== time || !Object.is(next.size, size)) throw new Error("The file has changed while it was being copied");
    return next;
  };
  return {
    time, size,
    async* chunks(from) {
      if (from || !fresh) {
        void opened.reader.cancel().catch(() => {});
        opened = await patient(() => reopen(from));
      }
      fresh = false;
      let at = from;
      let failedAt = -1;
      let stuck = 0; // hányszor szakadt meg ugyanott
      try {
        for (;;) {
          let part;
          try {
            part = await opened.reader.read();
          } catch (error) {
            if (signal.aborted) throw error;
            const lost = new ConnectionLost("The connection was lost");
            stuck = at > failedAt ? 0 : stuck + 1;
            failedAt = at;
            if (stuck >= SAME_PLACE) throw lost;
            opened = await patient((attempt) => (attempt ? reopen(at) : Promise.reject(lost))); // előbb várjon egy kicsit
            continue;
          }
          if (part.done) return;
          const data = part.value.subarray(Math.min(opened.skip, part.value.length));
          opened.skip -= part.value.length - data.length;
          at += data.length;
          if (data.length) yield data;
        }
      } finally {
        void opened.reader.cancel().catch(() => {});
      }
    },
  };
}

/**
 * Egy fájl átvitele bárhonnan bárhová (ahol legalább az egyik oldal helyi). A kész fájl csak a végén
 * kapja meg a nevét, így megszakadáskor a régi ép marad.
 * @param {string} from @param {string} to @param {boolean} append a meglévő fájl végére @param {number} existingSize
 * @param {(bytes: number) => void} report @param {AbortSignal} signal @param {Patient} patient @param {BulkSource} bulk
 * @param {boolean} staged egy archívum átmeneti mappájába megy, amely megszakadáskor eltűnik
 */
async function transferFile(from, to, append, existingSize, report, signal, patient, bulk, staged) {
  const packed = !isLocal(from) && maybeInArchive(from);
  const source = packed ? await bulk.open(from) : await openSource(from, signal, patient);
  report(0);
  if (!isLocal(to)) {
    const admin = Object.keys(patient.rights(to)).length > 0; // a félkész fájl az övé: később nem tudnánk folytatni
    return uploadFile(source, from, to, report, signal, patient, { append, later: !append && !packed && !staged && !admin });
  }

  const parent = await directory(dirName(to), true);
  const name = baseName(to);
  const created = !(await stat(to)).exists;
  const handle = await parent.getFileHandle(name, { create: true });
  const writable = await handle.createWritable({ keepExistingData: append });
  let copied = 0;
  try {
    if (append) await writable.seek(existingSize);
    for await (const chunk of source.chunks(0)) {
      signal.throwIfAborted();
      await writable.write(/** @type {BufferSource} */ (chunk));
      copied += chunk.length;
      report(copied);
    }
    await writable.close();
  } catch (error) {
    await writable.abort().catch(() => {});
    if (created) await parent.removeEntry(name).catch(() => {}); // a getFileHandle üresen már létrehozta
    throw error;
  }
}

/**
 * Ami egy másik gépen lévő archívumba kerül, előbb egy átmeneti mappába megy az archívum mellé, és a végén
 * egyszerre kerül bele: így nem kell az archívumot fájlonként újraírni. Az eredeti törlése (áthelyezésnél)
 * is a végére marad; ha az eredeti van archívumban, azok törlése is egy lépés.
 */
class ArchiveQueue {
  /** @type {Map<string, string>} archívum → átmeneti mappa */
  #staged = new Map();
  /** @type {Entry[]} */
  #removals = [];
  bulk;
  /** A soros tételnél: a másolat már kész, csak az eredeti törlése van hátra. */
  left = false;
  #patient;

  /** @param {BulkSource} bulk az archívumból jövő fájlok @param {Patient} patient */
  constructor(bulk, patient) {
    this.bulk = bulk;
    this.#patient = patient;
  }

  /** Hová kell feltölteni, ha a cél archívumban van; különben null. @param {{ archive?: string, inner?: string, readonly?: string }} target */
  place(target) {
    if (!target.archive) return null;
    if (target.readonly) throw new Error(target.readonly);
    let folder = this.#staged.get(target.archive);
    if (!folder) {
      const token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
      folder = joinPath(dirName(target.archive), `.commander-pack-${token}`);
      this.#staged.set(target.archive, folder);
    }
    return folder + target.inner;
  }

  /** Törlés most, vagy ha várni kell vele, a végén. @param {Entry} entry @param {boolean} emptied */
  async remove(entry, emptied) {
    if (this.#staged.size || this.#removals.length || (!isLocal(entry.from) && maybeInArchive(entry.from))) this.#removals.push({ ...entry, remove: emptied });
    else await removePath(entry.from, emptied, this.#patient);
  }

  /** @param {(message: import("./api.js").WorkMessage) => void} send @param {AbortSignal} signal */
  async finish(send, signal) {
    for (const [archive, folder] of this.#staged) {
      await finished(remoteStream(archive, { action: "pack", path: archive, staged: folder }, signal), send);
      this.#staged.delete(archive);
    }
    const removals = this.#removals.splice(0);
    const inside = removals.filter(({ from }) => !isLocal(from) && maybeInArchive(from));
    for (const { from, remove } of removals) if (isLocal(from) || !maybeInArchive(from)) await removePath(from, Boolean(remove), this.#patient);
    if (inside.length) {
      const data = JSON.stringify(inside.map(({ from, remove }) => ({ from, remove })));
      await finished(remoteStream(inside[0].from, { action: "delete", data }, signal), send);
    }
  }

  /** Megszakításkor az archívum és az eredetik is érintetlenek maradnak. */
  async cancel() {
    for (const [archive, folder] of this.#staged) await remoteCall(archive, { action: "unstage", staged: folder }).catch(() => {});
    this.#staged.clear();
  }
}

/** @param {AsyncGenerator<import("./api.js").WorkMessage>} messages @param {(message: import("./api.js").WorkMessage) => void} send */
async function finished(messages, send) {
  let done = false;
  for await (const message of messages) {
    if (message.archive) send(message);
    if (message.failed || message.error) throw new Error(message.failed ?? message.error);
    if (message.done) done = true;
  }
  if (!done) throw new Error("The connection was lost");
}

/** @param {Entry} entry @param {string} mode @param {(bytes: number) => void} report @param {AbortSignal} signal @param {Patient} patient @param {ArchiveQueue} queue */
async function copyEntry(entry, mode, report, signal, patient, queue) {
  const to = /** @type {string} */ (entry.to);
  const target = entry.dir && !(maybeInArchive(to) && !isLocal(to)) ? null : await patient(() => stat(to, patient.rights(to)));
  const staged = target && queue.place(target);
  if (entry.dir) return makeDirectories(staged ?? to, patient);
  if (target?.dir) throw new Error("A directory with this name already exists");
  if (mode === "ask" && target?.exists) throw new FileExists();
  if (staged && mode === "append" && target?.exists) throw new Error("Can't append to a file inside an archive from another computer");
  await transferFile(entry.from, staged ?? to, mode === "append" && Boolean(target?.exists), target?.size ?? 0, report, signal, patient, queue.bulk, staged !== null);
}

/** @param {Entry} entry @param {string} mode @param {(bytes: number) => void} report @param {AbortSignal} signal @param {Patient} patient @param {ArchiveQueue} queue */
async function moveEntry(entry, mode, report, signal, patient, queue) {
  const to = /** @type {string} */ (entry.to);
  if (mode === "remove" && !entry.dir) {
    queue.left = true;
    return queue.remove(entry, false);
  }
  // Helyben a böngésző át tudja nevezni; ha nem megy, marad a másolás és törlés. (A mappa a tartalma után, a remove tétellel megy.)
  if (!entry.dir && isLocal(entry.from) && isLocal(to) && mode !== "append" && !(await stat(to)).exists) {
    try {
      const handle = /** @type {any} */ (await fileHandle(entry.from));
      if (typeof handle.move === "function") {
        await handle.move(await directory(dirName(to), true), baseName(to));
        report(entry.size);
        return;
      }
    } catch {
      // másolással próbáljuk
    }
  }
  await copyEntry(entry, mode, report, signal, patient, queue);
  if (entry.dir) return;
  queue.left = true;
  await queue.remove(entry, false);
}

/**
 * F5, F6, F8, ha legalább az egyik oldal helyi. Ugyanúgy jelent, mint a szerver: {"at","bytes"} menet közben,
 * a végén {"done"}, vagy {"stop","exists"} illetve {"stop","error"}, ha egy tételről a felhasználónak kell döntenie.
 * Amíg egy megszakadt kapcsolatra vár, {"at","bytes","waiting"}; ha feladta, a hiba mellett ott a lost: onnan folytatható.
 * A permit: rendszergazda engedélyével még sikerülhet; a copied: a másolat kész, csak az eredetit nem lehetett törölni. Ilyenkor a
 * first lehet "remove". @param {"copy" | "move" | "delete"} action @param {Entry[]} entries @param {string} mode @param {string} first
 * @param {AbortSignal} [signal] @param {Record<string, string>} [permit] a rendszergazda engedélye a saját gép fájljaihoz
 */
export const processEntries = (action, entries, mode, first, signal = new AbortController().signal, permit = {}) => channel(async (send) => {
  const due = every(REPORT_MS);
  const packed = entries.filter(({ from, dir, remove }) => !dir && !remove && !isLocal(from) && maybeInArchive(from));
  let at = 0;
  let copied = 0;
  /** @type {Patient} */
  const patient = Object.assign(
    (/** @type {(attempt: number) => Promise<any>} */ work) => retrying(work, signal, (waiting) => send({ at, bytes: copied, waiting })),
    { rights: (/** @type {string} */ path) => (ownerOf(path) === "helper" ? permit : {}) },
  );
  const queue = new ArchiveQueue(new BulkSource(packed.map(({ from }) => from), signal), patient);
  /** Az archívumok kiírása. @returns {Promise<boolean>} */
  const finish = async () => {
    queue.bulk.close();
    try {
      await queue.finish(send, signal);
      return true;
    } catch (error) {
      if (signal.aborted) throw error;
      send({ failed: explain(error) });
      return false;
    } finally {
      await queue.cancel();
    }
  };
  for (const [index, entry] of entries.entries()) {
    const entryMode = index === 0 && first ? first : mode;
    at = index;
    copied = 0;
    queue.left = false;
    const report = (/** @type {number} */ bytes) => {
      copied = bytes;
      if (due()) send({ at: index, bytes });
    };
    send({ at: index, bytes: 0 });
    try {
      if (entry.unread && !entry.remove && action !== "delete") throw new Error("Access denied"); // különben szó nélkül üres mappa lenne belőle
      if (action === "delete") await removePath(entry.from, false, patient);
      else if (action === "move" && entry.remove) await queue.remove(entry, true);
      else if (action === "move") await moveEntry(entry, entryMode, report, signal, patient, queue);
      else await copyEntry(entry, entryMode, report, signal, patient, queue);
    } catch (error) {
      if (signal.aborted) {
        await queue.cancel();
        throw error;
      }
      const { left } = queue;
      if (!(await finish())) return;
      if (error instanceof FileExists) send({ stop: index, exists: true });
      else send({ stop: index, error: explain(error), lost: error instanceof ConnectionLost, permit: error instanceof PermitNeeded, copied: left });
      return;
    }
  }
  if (await finish()) send({ done: true });
});

/**
 * Helyi mappa bejárása: előbb a mappa, aztán a tartalma; áthelyezésnél a végén még egyszer, törlésre.
 * @param {FileSystemHandle} handle @param {string} path @param {string} to @param {boolean} move @param {Entry[]} into
 */
async function walkLocal(handle, path, to, move, into) {
  const target = to === "" ? {} : { to };
  if (handle.kind === "file") {
    const size = await /** @type {FileSystemFileHandle} */ (handle).getFile().then((file) => file.size, () => 0);
    into.push({ from: path, dir: false, size, ...target });
    return;
  }
  const item = { from: path, dir: true, size: 0, ...target };
  into.push(item);
  for (const [name, child] of await children(/** @type {FileSystemDirectoryHandle} */ (handle))) {
    await walkLocal(child, joinPath(path, name), to === "" ? "" : joinPath(to, name), move, into);
  }
  if (move) into.push({ ...item, remove: true });
}

/**
 * A művelet összes tétele, mint a szerver scan-je, ha a forrás vagy a cél helyi.
 * @param {string} base a forrás mappája @param {string[]} names @param {string} target a beírt cél @param {boolean} move
 * @returns {Promise<{ items: Entry[] }>}
 */
export const scan = (base, names, target, move) => guard(async () => {
  const verb = move ? "move" : "copy";
  const destination = target === "" ? "" : resolvePath(base, target);
  if (destination.startsWith("~")) throw new Error("Type the full path instead of ~");
  const into = target !== "" && (names.length > 1 || target.endsWith("/") || (await stat(destination)).dir);
  /** @type {Entry[]} */
  const items = [];

  // A szerveren lévő forrást a szerver járja be; a célokat itt tesszük hozzá.
  /** @type {Map<string, Entry[]>} */
  const remote = new Map();
  if (!isLocal(base)) {
    const { items: found } = await remoteCall(base, { action: "scan", path: base, data: JSON.stringify(names), target: "", move: "" });
    const prefix = joinPath(base, "");
    for (const entry of /** @type {Entry[]} */ (found)) {
      const name = entry.from.slice(prefix.length).split("/")[0];
      if (!remote.has(name)) remote.set(name, []);
      remote.get(name)?.push(entry);
    }
  }

  for (const name of names) {
    if (!name || name === "." || name === ".." || name.includes("/")) throw new Error("Invalid file name");
    const root = joinPath(base, name);
    const to = target === "" ? "" : into ? joinPath(destination, name) : destination;

    if (isLocal(root)) {
      const source = await entryAt(root);
      if (!source) throw new Error(`File not found: ${root}`);
      if (to !== "" && isLocal(to)) await checkNotItself(source.handle, to, verb);
      await walkLocal(source.handle, root, to, move, items);
      continue;
    }

    // Szerverről helyire: a tartalom után jön a mappák törlése, a legmélyebb előbb.
    const open = /** @type {Entry[]} */ ([]);
    for (const entry of remote.get(name) ?? []) {
      while (move && open.length && !entry.from.startsWith(`${open[open.length - 1].from}/`)) items.push({ .../** @type {Entry} */ (open.pop()), remove: true });
      const item = { from: entry.from, dir: entry.dir, size: entry.size, ...(to === "" ? {} : { to: to + entry.from.slice(root.length) }), ...(entry.unread ? { unread: true } : {}) };
      items.push(item);
      if (entry.dir) open.push(item);
    }
    while (move && open.length) items.push({ .../** @type {Entry} */ (open.pop()), remove: true });
  }
  if (!isLocal(base) && maybeInArchive(joinPath(base, "x"))) {
    // Az archívum a fájlokat a saját sorrendjében sorolja (a mappák elöl), hogy egyszer kelljen végigolvasni:
    // a kiürült mappák törlése ezért az egész végére kerül, a legmélyebb előbb.
    const rest = items.filter((item) => !item.remove);
    const removals = items.filter((item) => item.remove).sort((a, b) => b.from.length - a.from.length);
    return { items: [...rest, ...removals] };
  }
  return { items };
});

/** @param {FileSystemHandle} source @param {string} to @param {string} verb */
async function checkNotItself(source, to, verb) {
  const target = await entryAt(to);
  if (target && (await source.isSameEntry(target.handle))) throw new Error(`You can't ${verb} a file to itself`);
  if (source.kind !== "directory") return;
  // A cél legközelebbi létező mappája nem lehet a forrás mappán belül.
  let path = to;
  /** @type {FileSystemHandle | null} */
  let found = target?.kind === "directory" ? target.handle : null;
  while (!found) {
    if (isRoot(path)) {
      found = await directory(path);
      break;
    }
    path = dirName(path);
    const candidate = await entryAt(path);
    if (candidate?.kind === "directory") found = candidate.handle;
  }
  if ((await /** @type {FileSystemDirectoryHandle} */ (source).resolve(found)) !== null) {
    throw new Error(`You can't ${verb} a directory into itself`);
  }
}
