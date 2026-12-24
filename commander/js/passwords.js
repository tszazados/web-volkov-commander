// @ts-check
import { isHelper } from "./paths.js";
/*
 * A jelszavas archívumok jelszavai. Csak ennek a lapnak a memóriájában vannak, az oldal bezárásáig: se a
 * böngésző tárolójába, se a szerverre nem kerülnek. Minden kéréssel újra elküldjük őket, de csak annak,
 * akinél az archívum van: a gépen lévőkét a segédprogramnak, a többit a szervernek.
 */

/** @type {Map<string, string>} */
const known = new Map();
/** Ezzel kezdődik annak a kulcsa, amelyikkel új archívumot kell készíteni. */
const NEW = "new:";

/** Megkérdezi a jelszót; null, ha elvetette. Amíg nincs beállítva (induláskor), nem kérdezünk. */
export const passwordHooks = { ask: /** @type {((archive: string, wrong: boolean) => Promise<string | null>) | null} */ (null) };

class PasswordNeeded extends Error {
  /** @param {string} message @param {string} archive @param {boolean} wrong */
  constructor(message, archive, wrong) {
    super(message);
    this.archive = archive;
    this.wrong = wrong;
  }
}

/** A hibaválasz, ha jelszó kellene. @param {number} status @param {{ error?: string, password?: string, wrong?: boolean }} data */
export function checkPasswordNeeded(status, data) {
  if (status === 428 && data.password) throw new PasswordNeeded(data.error ?? "A password is needed", data.password, Boolean(data.wrong));
}

/** @param {boolean} helper kinek szól a kérés @returns {Record<string, string>} */
export function passwordHeaders(helper) {
  const own = [...known].filter(([key]) => isHelper(key.startsWith(NEW) ? key.slice(NEW.length) : key) === helper);
  if (!own.length) return {};
  const bytes = new TextEncoder().encode(JSON.stringify(Object.fromEntries(own)));
  return { "X-Commander-Passwords": btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join("")) };
}

/** Egyszerre egy kérdés: a két panel is kérheti. @type {Promise<unknown>} */
let queue = Promise.resolve();

/** @param {PasswordNeeded} problem @param {string | undefined} tried ezzel a jelszóval nem ment */
function obtain(problem, tried) {
  const asked = queue.then(async () => {
    const now = known.get(problem.archive);
    if (now !== undefined && now !== tried) return true; // közben egy másik kérés már megtudta
    const answer = await passwordHooks.ask?.(problem.archive, problem.wrong);
    if (!answer) return false;
    known.set(problem.archive, answer);
    return true;
  });
  queue = asked.catch(() => {});
  return asked;
}

/** Egy kérés, amit a jó jelszóval megismétlünk. @template T @param {() => Promise<T>} send @param {AbortSignal} [signal] @returns {Promise<T>} */
export async function withPasswords(send, signal) {
  for (;;) {
    const before = new Map(known);
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof PasswordNeeded) || signal?.aborted || !(await obtain(error, before.get(error.archive)))) throw error;
    }
  }
}

/**
 * Becsomagolás előtt: ezzel a jelszóval készüljön (üresen: jelszó nélkül). A visszaadott függvényt a végén kell hívni.
 * @param {string} archive @param {string} password
 */
export function sealWith(archive, password) {
  if (password) {
    known.set(archive, password);
    known.set(NEW + archive, password);
  } else known.delete(archive);
  return () => void known.delete(NEW + archive);
}
