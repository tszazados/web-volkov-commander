// @ts-check
import { PermitNeeded } from "./connection.js";
import { Dialog } from "./dialog.js";
import { helperCall } from "./helper.js";
import { ownerOf } from "./paths.js";
import { shorten } from "./text.js";
/*
 * Ami a saját gépen jogosultság miatt nem megy, azt a segédprogram rendszergazdaként is meg tudja csinálni. Ehhez minden
 * művelet előtt a gép maga kér jelszót vagy engedélyt, a saját ablakában; ez az oldal a jelszót sosem látja.
 */
/** @typedef {"copy" | "move" | "delete" | "mkdir" | "attributes" | "edit"} Kind */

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
