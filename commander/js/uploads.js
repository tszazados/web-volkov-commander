// @ts-check
import { readPart, remoteCall, remoteRequest } from "./api.js";
import { ConnectionLost } from "./connection.js";
import { baseName, dirName, joinPath } from "./paths.js";
/**
 * Feltöltés darabokban a szerverre vagy a segédprogramhoz. A darabok átmeneti fájlba gyűlnek, és az utolsó adja meg a
 * végleges nevet. Ha a kapcsolat megszakad, a darabot újra elküldjük; ha az oldalt is bezárták, akkor a böngésző tárolója
 * emlékszik az átmeneti fájlra, és ugyanannak a fájlnak a következő másolása onnan megy tovább.
 * @typedef {{ time: number, size: number, chunks: (from: number) => AsyncIterable<Uint8Array> }} Source
 * @typedef {(<T>(work: (attempt: number) => Promise<T>) => Promise<T>) & { rights: (path: string) => Record<string, string> }} Patient
 *   ismétli, ha a kapcsolat szakadt meg; rights: a rendszergazda engedélye, ha van, a kérés paramétereihez
 */

const CHUNK = 1 << 20; // kis darabok: lassú feltöltésnél is mozogjon a folyamatjelző
const CHECKED = 2 * CHUNK; // az átmeneti fájl végéből ennyit vetünk össze a forrással; a félbeszakadt darab ebben van
const STORE = "commander-uploads";
const KEPT = 50; // ennyi feltöltésre emlékszünk

/** @returns {Record<string, string>} melyik feltöltés → az átmeneti fájl jele */
function remembered() {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}");
  } catch {
    return {};
  }
}

/** @param {string} key @param {string} token @param {boolean} keep */
function remember(key, token, keep) {
  const { [key]: known, ...others } = remembered();
  if (!keep && known !== token) return; // közben egy másik lap is elkezdte
  try {
    localStorage.setItem(STORE, JSON.stringify(Object.fromEntries([...Object.entries(others), ...(keep ? [[key, token]] : [])].slice(-KEPT))));
  } catch {
    // megtelt vagy tiltott tároló: akkor nem lehet később folytatni
  }
}

/** Egy átmeneti fájlt egyszerre egy lap folytathat. @param {string} token @returns {Promise<(() => void) | null>} ezzel kell elengedni; null, ha foglalt */
const hold = (token) => new Promise((resolve) => {
  if (!navigator.locks) return resolve(null);
  navigator.locks.request(`commander-upload-${token}`, { ifAvailable: true }, (lock) => {
    if (lock) return new Promise((release) => resolve(() => release(null)));
    resolve(null);
  }).catch(() => resolve(null));
});

const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");

/** Honnan folytatható a félbemaradt feltöltés; 0, ha elölről kell kezdeni. @param {string} temporary @param {Source} source @param {Patient} patient */
async function placeOf(temporary, source, patient) {
  const { exists, size } = await patient(() => remoteCall(temporary, { action: "stat", path: temporary }));
  if (!exists || !size || size > source.size) return 0;
  const start = Math.max(0, size - CHECKED);
  let at = start;
  for await (const chunk of source.chunks(start)) {
    for (let done = 0; done < chunk.length && at < size;) {
      const wanted = Math.min(chunk.length - done, size - at, CHUNK);
      const { data } = await patient(() => readPart(temporary, at, wanted));
      if (!data.length || data.some((byte, i) => byte !== chunk[done + i])) return 0;
      done += data.length;
      at += data.length;
    }
    if (at >= size) return size;
  }
  return 0;
}

/**
 * @param {Source} source @param {string} from @param {string} to @param {(bytes: number) => void} report @param {AbortSignal} signal @param {Patient} patient
 * @param {{ append?: boolean, later?: boolean }} how append: a meglévő fájl végére; later: később is folytatható
 */
export async function uploadFile(source, from, to, report, signal, patient, { append = false, later = false }) {
  const key = JSON.stringify([to, baseName(from), source.size, source.time]);
  const place = (/** @type {string} */ token) => joinPath(dirName(to), `.commander-up-${token}`);
  const known = later && source.size > CHUNK ? remembered()[key] : undefined;
  const rights = patient.rights(to);
  let token = known ?? newToken();
  let release = later ? await hold(token) : null;
  let copied = 0;
  if (known !== undefined) {
    copied = release ? await placeOf(place(token), source, patient) : 0;
    if (!copied) {
      if (release) void remoteCall(to, { action: "uploadabort", path: to, token }).catch(() => {});
      release?.();
      token = newToken();
      release = await hold(token);
    }
  }
  const lasting = later && source.size > CHUNK && release !== null;
  if (lasting) remember(key, token, true);
  if (copied) report(copied);

  /** @type {Uint8Array[]} */
  let buffered = [];
  let bufferedSize = 0;
  const flush = async (/** @type {boolean} */ last) => {
    const body = new Uint8Array(bufferedSize);
    let at = 0;
    for (const part of buffered) {
      body.set(part, at);
      at += part.length;
    }
    const send = (/** @type {number} */ attempt) => remoteRequest(to, {
      action: "upload", path: to, token, offset: copied, mode: append ? "append" : "new", last: last ? 1 : 0, again: attempt ? 1 : 0, time: source.time || "", ...rights,
    }, signal, body);
    // A hozzáfűzés egyenesen a célfájlba megy: ott nem tudni, hogy a darab megérkezett-e, ezért nem ismételhető.
    await (append ? send(0).catch((error) => { throw error instanceof ConnectionLost ? new Error(error.message) : error; }) : patient(send));
    copied += body.length;
    buffered = [];
    bufferedSize = 0;
    report(copied);
  };
  try {
    for await (const chunk of source.chunks(copied)) {
      signal.throwIfAborted();
      buffered.push(chunk);
      bufferedSize += chunk.length;
      if (bufferedSize >= CHUNK) await flush(false);
    }
    await flush(true);
    if (lasting) remember(key, token, false);
  } catch (error) {
    if (!(lasting && error instanceof ConnectionLost)) {
      if (lasting) remember(key, token, false);
      if (!append) void remoteCall(to, { action: "uploadabort", path: to, token, ...rights }).catch(() => {});
    }
    throw error;
  } finally {
    release?.();
  }
}
