// @ts-check
import * as local_ from "./local.js";
import { apiURL } from "./address.js";
import { ConnectionLost, problemOf } from "./connection.js";
import { HELPER_URL } from "./helper.js";
import { checkPasswordNeeded, passwordHeaders, withPasswords } from "./passwords.js";
import { driveRoot, isHelper, isLocal, ownerOf, resolvePath } from "./paths.js";
import { lookingRequest } from "./permits.js";
/**
 * @typedef {Record<string, string | number>} Params
 * @typedef {{ pid?: number, out?: string, cwd?: string }} RunMessage
 * @typedef {{ at?: number, bytes?: number, done?: boolean, stop?: number, exists?: boolean, notrash?: boolean, lost?: boolean, permit?: boolean, copied?: boolean, waiting?: string, error?: string, archive?: string, size?: number, failed?: string }} WorkMessage
 * @typedef {{ files: number, dirs: number, bytes: number, denied: number }} Counts
 * @typedef {Partial<Counts> & { sizes?: Counts[], found?: string, dir?: boolean, scan?: string, limit?: boolean, version?: number, time?: number, mode?: number, owner?: string, list?: FoundFile[], locked?: number, broken?: number, sum?: string }} ToolMessage
 * @typedef {{ found: string, dir?: boolean, size?: number, time?: number, mode?: number, owner?: string, group?: number, other?: boolean, unread?: boolean }} FoundFile
 * @typedef {object} FindOptions a keresés további feltételei; ami hiányzik, az nem szűr
 * @property {string} [exclude] @property {string[]} [only] csak ezek a keresés mappájából
 * @property {number} [minSize] @property {number} [maxSize] @property {number} [after] másodperc @property {number} [before]
 * @property {number} [depth] ennyi almappaszint @property {boolean} [case] @property {boolean} [word] @property {boolean} [regex]
 * @property {boolean} [without] amelyikben nincs benne a szöveg
 * @property {boolean} [archives] a tömörített fájlokban is @property {boolean} [bulk] csak a fájlok, csomagokban
 */

/** A szerver állapota; a readOnly az Options menüből kapcsolható, és a szerver maga is betartatja. A fixed: nem kapcsolható ki. A start: ide lép a panel, ha a mappája eltűnt. A demo: a demo/ mappa bemutatója. */
export const server = { readOnly: false, fixed: false, demo: false, start: "/" };

/** Ekkora fájlt töltünk le egyben a lejátszáshoz. */
const MEDIA_LIMIT = 2 ** 31;

/** @param {Params} params */
const encode = (params) => new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));

/*
 * Minden kérés innen indul. A böngészőben felvett helyi mappákat (L:/…) a local.js intézi, a segédprogram
 * útvonalait ("pc:/…") a segédprogram, a többit a szerver. A szerver és a segédprogram ugyanazt a nyelvet
 * beszéli; a kettő, vagy egyikük és egy helyi mappa közti másolást a local.js vezényli.
 */

/** @param {string} base */
const decodeText = (base) => Uint8Array.from(atob(base), (char) => char.charCodeAt(0));

/** @param {Params} params @param {AbortSignal} [signal] @param {Uint8Array} [body] nyers törzs; ekkor a paraméterek az URL-ben */
export const serverRequest = (params, signal, body) => withPasswords(() => sendToServer(params, signal, body), signal);

/** @param {Params} params @param {AbortSignal} [signal] @param {Uint8Array} [body] */
async function sendToServer(params, signal, body) {
  // A fejléc nélkül a szerver nem válaszol: más weboldal ilyet nem tud küldeni.
  const headers = { "X-Commander": "1", ...passwordHeaders(false), ...(body ? { "Content-Type": "application/octet-stream" } : {}) };
  const url = apiURL(body ? String(encode(params)) : "");
  let response;
  try {
    response = await fetch(url, { method: "POST", headers, body: body ? /** @type {BodyInit} */ (body) : encode(params), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ConnectionLost("The server can't be reached");
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  checkPasswordNeeded(response.status, data);
  throw problemOf(response.status, data, "Server");
}

/** @param {Params} params @param {AbortSignal} [signal] */
export async function serverCall(params, signal) {
  return (await serverRequest(params, signal)).json();
}

/** Az útvonal gazdája, ha nem helyi mappa: a szerver vagy a segédprogram. @param {string} path */
const requestFor = (path) => (isHelper(path) ? lookingRequest : serverRequest);

/** @param {string} path @param {Params} params @param {AbortSignal} [signal] @param {Uint8Array} [body] */
export const remoteRequest = (path, params, signal, body) => requestFor(path)(params, signal, body);

/** @param {string} path @param {Params} params @param {AbortSignal} [signal] */
export async function remoteCall(path, params, signal) {
  return (await requestFor(path)(params, signal)).json();
}

/** Ugyanannak a gazdának szólnak-e (helyi mappák esetén: mind helyi-e). Minden hálózati kapcsolat külön gazda. @param {string[]} paths */
const sameOwner = (paths) => paths.every((path) => ownerOf(path) === ownerOf(paths[0]));

/** @param {Params} params @param {AbortSignal} [signal] */
export async function call(params, signal) {
  const path = String(params.path ?? "");
  const local = isLocal(path);
  switch (params.action) {
    case "list": if (local) return { items: await local_.list(path) }; break;
    case "info": if (local) return local_.info(path); break;
    case "find": if (local) return local_.find(path, Number(params.offset), decodeText(String(params.text))); break;
    case "attributes": if (local) throw new Error("Attributes can't be changed on a local drive"); break;
    case "mkdir": {
      const name = String(params.name);
      const target = resolvePath(path, name);
      if (isLocal(target)) return local_.makeDirectory(path, name);
      if (!sameOwner([path, target])) return remoteCall(target, { ...params, path: isHelper(target) ? driveRoot(target) : "/", name: target }, signal);
      break;
    }
    case "scan": {
      const target = String(params.target ?? "");
      const resolved = target === "" ? path : resolvePath(path, target);
      if (local || !sameOwner([path, resolved])) {
        return local_.scan(path, JSON.parse(String(params.data)), target, params.move === "1");
      }
      // A segédprogram a teljes célt kapja; a / a végén azt jelenti, hogy a célmappába kerüljön.
      if (isHelper(path) && target !== "") return remoteCall(path, { ...params, target: resolved + (target.endsWith("/") ? "/" : "") }, signal);
      break;
    }
  }
  return remoteCall(path, params, signal);
}

/** @param {string} path @param {number} offset @param {number} length */
export async function readPart(path, offset, length) {
  if (isLocal(path)) return local_.readPart(path, offset, length);
  const response = await remoteRequest(path, { action: "read", path, offset, length });
  return { size: Number(response.headers.get("X-File-Size")), data: new Uint8Array(await response.arrayBuffer()) };
}

/** Egy kép a gyorsnézethez. @param {string} path @param {AbortSignal} [signal] */
export async function loadImage(path, signal) {
  if (isLocal(path)) return local_.image(path);
  return (await remoteRequest(path, { action: "image", path }, signal)).blob();
}

/** Egy dokumentum (docx, xlsx, odt…) szövege UTF-8-ban. @param {string} path @param {AbortSignal} signal */
export async function loadText(path, signal) {
  return new Uint8Array(await (await remoteRequest(path, { action: "text", path }, signal)).arrayBuffer());
}

/**
 * Egy videó vagy hangfájl címe a böngésző lejátszójának, amely darabokban kéri. Ahol ez nem megy (tömörített fájlban,
 * amit csak a rendszergazda olvashat, régi segédprogramnál, titkosítatlan oldalon), ott előbb az egészet letöltjük. A blob:
 * címet a végén vissza kell vonni.
 * @param {string} path @param {string} type @param {AbortSignal} signal
 */
export async function mediaAddress(path, type, signal) {
  if (isLocal(path)) return URL.createObjectURL(await local_.wholeFile(path));
  let url = "";
  try {
    ({ url } = await remoteCall(path, { action: "media", path }, signal));
  } catch (error) {
    if (/** @type {Error} */ (error).message !== "Unknown action") throw error;
  }
  if (url && isHelper(path)) return HELPER_URL + url;
  if (url && isSecureContext) return apiURL(String(encode({ action: "media", path })));
  const response = await remoteRequest(path, { action: "download", path }, signal);
  if (Number(response.headers.get("Content-Length")) > MEDIA_LIMIT) {
    void response.body?.cancel();
    throw new Error("The file is too large to play from here; copy it out first");
  }
  return URL.createObjectURL(new Blob([await response.blob()], { type }));
}

/** Az egész fájl bájtjai, méretkorlát nélkül. @param {string} path @param {AbortSignal} signal */
export async function wholeFile(path, signal) {
  if (isLocal(path)) return new Uint8Array(await (await local_.wholeFile(path)).arrayBuffer());
  return new Uint8Array(await (await remoteRequest(path, { action: "download", path }, signal)).arrayBuffer());
}

/** Az egész fájl a szerkesztőnek. Félig megérkezve nem adja oda: azt elmentve elveszne a fájl vége. @param {string} path @param {AbortSignal} [signal] @param {Params} [permit] a rendszergazda engedélye */
export async function loadFile(path, signal, permit = {}) {
  if (isLocal(path)) return local_.load(path);
  const response = await remoteRequest(path, { action: "load", path, ...permit }, signal);
  const header = (/** @type {string} */ name) => response.headers.get(name) ?? "";
  const size = header("X-File-Size"); // a /proc fájljainál 0
  const data = await response.arrayBuffer().catch((error) => {
    if (signal?.aborted) throw error;
    return null;
  });
  if (!data || data.byteLength < Number(size)) throw new ConnectionLost("The connection was lost before the whole file arrived");
  return { data: new Uint8Array(data), time: header("X-File-Time"), size, writable: header("X-File-Writable") === "1" };
}

/**
 * Mentés. A time és a size a betöltéskori állapot; ha azóta változott, {changed: true} jön vissza.
 * @param {string} path @param {Uint8Array} data @param {string} time @param {string} size @param {boolean} force @param {Params} [permit] a rendszergazda engedélye
 * @returns {Promise<{ changed?: boolean, time: number, size: number }>}
 */
export async function saveFile(path, data, time, size, force, permit = {}) {
  if (isLocal(path)) return local_.save(path, data, time, size, force);
  const text = await (await remoteRequest(path, { action: "save", path, time, size, force: force ? 1 : 0, ...permit }, undefined, data)).text();
  // A post_max_size-nál nagyobb kérést a PHP így is odaadja, de ha a hibákat kiírja, a válasz elé egy figyelmeztetés kerül, 200-as kóddal.
  const { error, ...result } = JSON.parse(text.slice(Math.max(0, text.indexOf('{"'))));
  if (error) throw new Error(error);
  return result;
}

/**
 * Hosszú művelet, amelynek az üzenetei menet közben érkeznek.
 * @param {Params} params @param {AbortSignal} [signal]
 * @returns {AsyncGenerator<RunMessage & WorkMessage & ToolMessage>}
 */
export async function* stream(params, signal) {
  const local = localStream(params, signal);
  if (local) {
    yield* local;
    return;
  }
  yield* remoteStream(streamPath(params), params, signal);
}

/**
 * Ugyanez, ha a gazda maga végzi az egészet. @param {string} path @param {Params} params @param {AbortSignal} [signal]
 * @returns {AsyncGenerator<RunMessage & WorkMessage & ToolMessage>}
 */
export async function* remoteStream(path, params, signal) {
  const response = await remoteRequest(path, params, signal);
  const reader = /** @type {ReadableStream<Uint8Array>} */ (response.body).getReader();
  const decoder = new TextDecoder();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return;
    const lines = (rest + decoder.decode(value, { stream: true })).split("\n");
    rest = (lines.pop() ?? "").trimStart(); // a kitöltő szóközök ne gyűljenek
    for (const line of lines) if (line.trim()) yield JSON.parse(line);
  }
}

/** Egy útvonal a hosszú művelet tételei közül: ez mondja meg, kié a munka. @param {Params} params */
function streamPath(params) {
  if (params.path !== undefined) return String(params.path);
  const [first] = JSON.parse(String(params.data ?? "[]"));
  return (typeof first === "string" ? first : first?.from) ?? "/";
}

/** A hosszú művelet böngészőből vezényelt változata, ha helyi mappát vagy két külön gazdát érint; különben null. @param {Params} params @param {AbortSignal} [signal] */
function localStream(params, signal) {
  const action = String(params.action);
  if (action === "run" && isLocal(String(params.path))) throw new Error("Commands can't run in a local folder");
  if (action === "findfiles" && isLocal(String(params.path))) {
    return local_.findFiles(String(params.path), String(params.mask), decodeText(String(params.text)), JSON.parse(String(params.options || "{}")), signal);
  }
  if (action === "duplicates" && isLocal(String(params.path))) {
    return local_.findDuplicates(String(params.path), String(params.mask), JSON.parse(String(params.options || "{}")), signal);
  }
  if (action === "tree" && isLocal(String(params.path))) {
    return local_.tree(String(params.path), String(params.mask), JSON.parse(String(params.options || "{}")), signal);
  }
  if (action === "digests" && isLocal(String(params.path))) return local_.digests(String(params.path), JSON.parse(String(params.data)), signal);
  if (action === "checksums" && isLocal(String(params.path))) return local_.checksums(String(params.path), JSON.parse(String(params.data)), signal);
  if (action === "sizes") {
    const paths = /** @type {string[]} */ (JSON.parse(String(params.data)));
    return paths.some(isLocal) ? local_.sizes(paths, signal) : null;
  }
  if (["copy", "move", "delete"].includes(action)) {
    /** @type {import("./local.js").Entry[]} */
    const entries = JSON.parse(String(params.data));
    const paths = entries.flatMap((entry) => (entry.to === undefined ? [entry.from] : [entry.from, entry.to]));
    if (!paths.some(isLocal) && sameOwner(paths)) return null;
    return local_.processEntries(/** @type {"copy" | "move" | "delete"} */ (action), entries, String(params.mode ?? "ask"), String(params.first ?? ""), signal, params.permit ? { permit: String(params.permit) } : {});
  }
  return null;
}
