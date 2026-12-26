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

/**
 * ask: megkérdezi a jelszót; null, ha elvetette. Amíg nincs beállítva (induláskor), nem kérdezünk.
 * apart: a kérés a háttérben fut, a kérdése sokáig várhat a válaszra.
 */
export const passwordHooks = {
  ask: /** @type {((archive: string, wrong: boolean, signal?: AbortSignal) => Promise<string | null>) | null} */ (null),
  apart: (/** @type {AbortSignal | undefined} */ _) => false,
};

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

/** Egyszerre egy kérdés: a két panel is kérheti. Ami a háttérben vár, az a többit nem tartja fel. @type {WeakMap<object, Promise<unknown>>} */
const queues = new WeakMap();

/** @param {PasswordNeeded} problem @param {string | undefined} tried ezzel a jelszóval nem ment @param {AbortSignal} [signal] */
function obtain(problem, tried, signal) {
  const queue = signal && passwordHooks.apart(signal) ? signal : known;
  const asked = (queues.get(queue) ?? Promise.resolve()).then(async () => {
    const now = known.get(problem.archive);
    if (now !== undefined && now !== tried) return true; // közben egy másik kérés már megtudta
    const answer = await passwordHooks.ask?.(problem.archive, problem.wrong, signal);
    if (!answer) return false;
    known.set(problem.archive, answer);
    return true;
  });
  queues.set(queue, asked.catch(() => {}));
  return asked;
}

/** Egy kérés, amit a jó jelszóval megismétlünk. @template T @param {() => Promise<T>} send @param {AbortSignal} [signal] @returns {Promise<T>} */
export async function withPasswords(send, signal) {
  for (;;) {
    const before = new Map(known);
    try {
      return await send();
    } catch (error) {
      if (!(error instanceof PasswordNeeded) || signal?.aborted || !(await obtain(error, before.get(error.archive), signal))) throw error;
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
