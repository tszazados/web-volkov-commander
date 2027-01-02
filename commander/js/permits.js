// @ts-check
import { PermitNeeded } from "./connection.js";
import { Dialog } from "./dialog.js";
import { helperCall, helperRequest } from "./helper.js";
import { ownerOf } from "./paths.js";
import { shorten } from "./text.js";
/*
 * Ami a saját gépen jogosultság miatt nem megy, azt a segédprogram rendszergazdaként is meg tudja csinálni. Ehhez minden
 * művelet előtt a gép maga kér jelszót vagy engedélyt, a saját ablakában; ez az oldal a jelszót sosem látja.
 *
 * A nézelődés (look) egyetlen művelet: amit a felhasználó nem olvashat, azt az oldal addig a rendszergazda szemével olvassa, amíg
 * az engedély le nem jár. Írni ezzel nem lehet.
 */
/** @typedef {"look" | "copy" | "move" | "delete" | "mkdir" | "attributes" | "edit"} Kind */

/** A hibaablak gombja. */
export const ADMINISTRATOR = "as aDministrator";
/** Amíg a gép ablaka a válaszra vár. */
export const WAITING = ["Waiting for the permission of an administrator.", "This computer asks for it in its own window. If you", "don't see that, look for it on the taskbar."];
const WIDTH = 64;

/** A rendszergazda engedélye egyetlen művelethez. */
export class Permit {
  #kind;
  #id = "";

  /** @param {string} kind a segédprogram csak a Kind-beliekhez kér engedélyt */
  constructor(kind) {
    this.#kind = kind;
  }

  /** A segédprogram szerint már nem érvényes. */
  forget() {
    this.#id = "";
  }

  /** A kérés paramétere, ha van engedély, és a kérés a saját gép fájljairól szól. @param {(string | undefined)[]} paths @returns {Record<string, string>} */
  params(...paths) {
    return this.#id && paths.some((path) => path && ownerOf(path) === "helper") ? { permit: this.#id } : {};
  }

  /** A gép megkérdezi a felhasználót; hiba, ha nem kapta meg. @param {AbortSignal} signal */
  async take(signal) {
    await this.end();
    this.#id = (await helperCall({ action: "permit", for: this.#kind }, signal)).permit;
  }

  /** Vége a műveletnek. */
  async end() {
    const id = this.#id;
    this.#id = "";
    if (id) await helperCall({ action: "permitend", permit: id }).catch(() => {}); // magától is lejár
  }
}

/**
 * Egy rövid művelet; ha jogosultság miatt nem megy, rendszergazdaként is felajánlja.
 * @template T @param {{ ask: import("./operations.js").Ui["ask"], progress?: import("./operations.js").Ui["progress"] }} ui @param {string} title
 * @param {Permit} permit @param {string[]} text mi nem sikerült @param {() => Promise<T>} work a permit.params-szal kérdez
 * @returns {Promise<T | null>} null, ha a felhasználó elvetette; minden más hiba a hívóé
 */
export async function withPermit(ui, title, permit, text, work) {
  for (;;) {
    let reason = "";
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof PermitNeeded)) throw error;
      reason = error.message;
    }
    for (let given = false; !given;) {
      const answer = await ui.ask({ title, error: true, buttons: [ADMINISTRATOR, "Cancel"], text: [...text, reason].map((line) => shorten(line, WIDTH)) });
      if (answer?.button !== 0) return null;
      const controller = new AbortController();
      ui.progress?.(new Dialog({ title, text: WAITING, buttons: ["Cancel"] }, () => controller.abort()));
      try {
        await permit.take(controller.signal);
        given = true;
      } catch (error) {
        if (controller.signal.aborted) return null;
        reason = /** @type {Error} */ (error).message;
      } finally {
        ui.progress?.(null);
      }
    }
  }
}

// ------------------------------------------------------------------ Nézelődés

/** Ezek csak olvasnak (a helper/admin.go look-ja). */
const READS = new Set(["list", "info", "stat", "scan", "read", "find", "text", "image", "media", "download", "load", "bulk",
  "sizes", "tree", "digests", "checksums", "duplicates", "findfiles"]);
/** Ezek nem hibáznak, ha valamit nem olvashatnak, csak kihagyják. */
const SILENT = new Set(["sizes", "digests", "checksums", "duplicates", "findfiles"]);
const looking = new Permit("look");
/** Amihez eddig kellett az engedély: fájlok, és mappák a tartalmukkal együtt. @type {Set<string>} */
const closed = new Set();

/** @param {string} path */
const isClosed = (path) => [...closed].some((place) => path === place || path.startsWith(place.endsWith("/") ? place : `${place}/`));

/** Miről szól a kérés. @param {Record<string, string | number>} params */
const subject = ({ path, data }) => String(path ?? JSON.parse(String(data ?? "[]"))[0] ?? "");

/**
 * A segédprogram kérései. Mindent a felhasználó jogaival kérdezünk, és csak ami úgy nem megy, azt a nézelődés engedélyével, ha van.
 * @param {Record<string, string | number>} params @param {AbortSignal} [signal] @param {Uint8Array} [body]
 */
export async function lookingRequest(params, signal, body) {
  const action = String(params.action);
  if (params.permit || !READS.has(action)) return helperRequest(params, signal, body);
  const path = subject(params);
  const known = isClosed(path) || (action === "scan" && isClosed(String(params.target ?? "")));
  const permit = looking.params(path);
  /** @type {unknown} */
  let refused = null;
  if (!known || !permit.permit) {
    if (known && SILENT.has(action)) throw new PermitNeeded("The permission of the administrator is over");
    try {
      const response = await helperRequest(params, signal, body);
      if (action === "list") closed.delete(path); // azóta megnyílt
      return response;
    } catch (error) {
      if (!(error instanceof PermitNeeded) || !permit.permit) throw error;
      refused = error;
    }
  }
  try {
    const response = await helperRequest({ ...params, ...permit }, signal, body);
    if (!known && action !== "scan") closed.add(path); // a felmérésnél a célon is múlhatott
    return response;
  } catch (error) {
    if (!(error instanceof PermitNeeded)) throw error; // a rendszergazdának sem megy
    if (looking.params(path).permit === permit.permit) looking.forget();
    throw refused ?? error;
  }
}

/** Egyszerre egy ablak: a két panel ne kérdezze kétszer ugyanazt. */
let asking = Promise.resolve();

/**
 * Valaminek az olvasása; ha nincs hozzá jog, felajánlja, hogy rendszergazdaként. Az engedély utána minden olvasásra jó.
 * @template T @param {Parameters<typeof withPermit>[0]} ui @param {string} title @param {string[]} text mi nem sikerült
 * @param {() => Promise<T>} work @returns {Promise<T | null>} null, ha a felhasználó elvetette; minden más hiba a hívóé
 */
export async function withLooking(ui, title, text, work) {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof PermitNeeded)) throw error;
  }
  const before = asking;
  let finish = () => {};
  asking = new Promise((/** @type {(value: void) => void} */ resolve) => { finish = resolve; });
  await before;
  try {
    return await withPermit(ui, title, looking, text, work);
  } finally {
    finish();
  }
}

/**
 * Egy mappán olyan művelet előtt, amelyik szó nélkül kihagyná, amit nem olvashat: ha az engedély közben lejárt, újra kéri.
 * @param {Parameters<typeof withPermit>[0]} ui @param {string} title @param {string} path @returns {Promise<boolean>} false, ha a felhasználó elvetette
 */
export async function stillOpen(ui, title, path) {
  if (!isClosed(path)) return true;
  try {
    return (await withLooking(ui, title, ["Can't read the directory", path], () => lookingRequest({ action: "list", path }))) !== null;
  } catch {
    return true; // a művelet majd elmondja, mi a baj
  }
}
