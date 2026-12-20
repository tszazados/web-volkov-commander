// @ts-check
import * as local_ from "./local.js";
import { isLocal, resolvePath } from "./paths.js";
/**
 * @typedef {Record<string, string | number>} Params
 * @typedef {{ pid?: number, out?: string, cwd?: string }} RunMessage
 * @typedef {{ at?: number, bytes?: number, done?: boolean, stop?: number, exists?: boolean, error?: string }} WorkMessage
 * @typedef {{ files: number, dirs: number, bytes: number, denied: number }} Counts
 * @typedef {Partial<Counts> & { sizes?: Counts[], found?: string, dir?: boolean, scan?: string, limit?: boolean }} ToolMessage
 */

/** @param {Params} params */
const encode = (params) => new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));

/*
 * Minden kérés innen indul. Ami a böngésző gépének helyi mappájára (L:/…) vonatkozik, azt a local.js intézi,
 * a többi a szerverhez megy. A két oldal közti másolást is a local.js vezényli.
 */

/** @param {string} base */
const decodeText = (base) => Uint8Array.from(atob(base), (char) => char.charCodeAt(0));

/** @param {Params} params @param {AbortSignal} [signal] @param {Uint8Array} [body] nyers törzs; ekkor a paraméterek az URL-ben */
export async function serverRequest(params, signal, body) {
  // A fejléc nélkül a szerver nem válaszol: más weboldal ilyet nem tud küldeni.
  const headers = { "X-Commander": "1", ...(body ? { "Content-Type": "application/octet-stream" } : {}) };
  const url = body ? `api.php?${encode(params)}` : "api.php";
  const response = await fetch(url, { method: "POST", headers, body: body ? /** @type {BodyInit} */ (body) : encode(params), signal });
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  throw new Error(data.error ?? `Server error (${response.status})`);
}

/** @param {Params} params @param {AbortSignal} [signal] */
export async function serverCall(params, signal) {
  return (await serverRequest(params, signal)).json();
}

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
      if (local) return serverCall({ action: "mkdir", path: "/", name: target }, signal);
      break;
    }
    case "scan": {
      const target = String(params.target ?? "");
      if (local || (target !== "" && isLocal(resolvePath(path, target)))) {
        return local_.scan(path, JSON.parse(String(params.data)), target, params.move === "1");
      }
      break;
    }
  }
  return serverCall(params, signal);
}

/** @param {string} path @param {number} offset @param {number} length */
export async function readPart(path, offset, length) {
  if (isLocal(path)) return local_.readPart(path, offset, length);
  const response = await serverRequest({ action: "read", path, offset, length });
  return { size: Number(response.headers.get("X-File-Size")), data: new Uint8Array(await response.arrayBuffer()) };
}

/** Egy kép a gyorsnézethez. @param {string} path @param {AbortSignal} [signal] */
export async function loadImage(path, signal) {
  if (isLocal(path)) return local_.image(path);
  return (await serverRequest({ action: "image", path }, signal)).blob();
}

/** Az egész fájl a szerkesztőnek. @param {string} path */
export async function loadFile(path) {
  if (isLocal(path)) return local_.load(path);
  const response = await serverRequest({ action: "load", path });
  const header = (/** @type {string} */ name) => response.headers.get(name) ?? "";
  return {
    data: new Uint8Array(await response.arrayBuffer()),
    time: header("X-File-Time"), size: header("X-File-Size"), writable: header("X-File-Writable") === "1",
  };
}

/**
 * Mentés. A time és a size a betöltéskori állapot; ha azóta változott, {changed: true} jön vissza.
 * @param {string} path @param {Uint8Array} data @param {string} time @param {string} size @param {boolean} force
 * @returns {Promise<{ changed?: boolean, time: number, size: number }>}
 */
export async function saveFile(path, data, time, size, force) {
  if (isLocal(path)) return local_.save(path, data, time, size, force);
  return (await serverRequest({ action: "save", path, time, size, force: force ? 1 : 0 }, undefined, data)).json();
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
  const response = await serverRequest(params, signal);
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

/** A hosszú művelet helyi változata, ha a tételei közt helyi is van; különben null. @param {Params} params @param {AbortSignal} [signal] */
function localStream(params, signal) {
  const action = String(params.action);
  if (action === "run" && isLocal(String(params.path))) throw new Error("Commands run on the server: change to a server drive first");
  if (action === "findfiles" && isLocal(String(params.path))) {
    return local_.findFiles(String(params.path), String(params.mask), decodeText(String(params.text)), signal);
  }
  if (action === "sizes") {
    const paths = /** @type {string[]} */ (JSON.parse(String(params.data)));
    return paths.some(isLocal) ? local_.sizes(paths, signal) : null;
  }
  if (["copy", "move", "delete"].includes(action)) {
    /** @type {import("./local.js").Entry[]} */
    const entries = JSON.parse(String(params.data));
    if (!entries.some((entry) => isLocal(entry.from) || (entry.to !== undefined && isLocal(entry.to)))) return null;
    return local_.processEntries(/** @type {"copy" | "move" | "delete"} */ (action), entries, String(params.mode ?? "ask"), String(params.first ?? ""), signal);
  }
  return null;
}
