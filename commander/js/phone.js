// @ts-check
import { closeOutside } from "./mouse.js";
import { clamp, printCentered } from "./text.js";
import { fileURL, isSingle } from "./address.js";
import { helperCall, knowsHelper, probeHelper } from "./helper.js";
import { serverCall } from "./api.js";
/**
 * Közös vágólap a telefonnal. A tartalom a segédprogram és a telefon között megy, a szerver clip/ mappáján át;
 * a Commander csak a párosítást intézi: a bejelentkezés mögül létrehozza a csatornát, és megmutatja a kódot.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ paired: boolean, server: string, paused: boolean, problem: string, sends: boolean, receives: boolean }} PhoneState
 * @typedef {{ offer: string, link: string, qr: string[] }} Offer
 */

/** A postaláda címe; a Commander mappájában van, az egyfájlos változatnak pedig a neve után, ha a webszerver azt is átadja a PHP-nak. */
let box = "";
function boxPlaces() {
  const page = document.baseURI.replace(/[?#].*$/, "");
  return isSingle() ? [`${page.replace(/\/$/, "")}/clip/`, fileURL("clip/")] : [new URL("clip/", page).href];
}

/** null: nem fut a segédprogram, "old": még nem ismeri. @returns {Promise<PhoneState | "old" | null>} */
export async function phoneState() {
  if (!knowsHelper() || !(await probeHelper())?.authorized) return null;
  try {
    return await helperCall({ action: "phonestate" });
  } catch (error) {
    if (/** @type {Error} */ (error).message === "Unknown action") return "old";
    throw error;
  }
}

/** Eléri-e a telefon a postaládát, jelszó nélkül. */
export async function boxReachable() {
  for (box of boxPlaces()) {
    const response = await fetch(`${box}box.php?a=hello`, { credentials: "omit", cache: "no-store" }).catch(() => null);
    if (response?.ok && (await response.json().catch(() => ({}))).clip === 1) return true;
  }
  return false;
}

/** Csak a boxReachable után. @returns {Promise<Offer>} */
export async function offerPhone() {
  const { channel, key, offer, blob, link, qr } = await helperCall({ action: "phonestart", server: box });
  await serverCall({ action: "clipcreate", channel, key, offer, blob });
  await helperCall({ action: "phoneconfirm" });
  return { offer, link, qr };
}

/** Vár-e még a telefonra az ajánlat. @param {string} offer @returns {Promise<boolean>} */
export const offerWaiting = async (offer) => (await serverCall({ action: "clipoffer", offer })).waiting;

/** @param {boolean} on */
export const pausePhone = (on) => helperCall({ action: "phonepause", on: on ? 1 : 0 });

export async function forgetPhone() {
  const { channel } = await helperCall({ action: "phoneforget" });
  if (channel) await serverCall({ action: "clipremove", channel });
}

const TEXT = ["Scan this code with the phone's camera,", "and open the page it finds."];
const QUIET = 4; // ennyi üres modul kell a kód köré

/** Az ablak a kóddal; maga a kód egy kép a vászon fölött, hogy éles legyen. */
export class CodeWindow {
  #qr; #place; #done;

  /**
   * @param {string[]} qr @param {() => void} done bezárás
   * @param {(x: number, y: number, cols: number, rows: number) => void} place a kép helye, karakterekben
   */
  constructor(qr, done, place) {
    this.#qr = qr;
    this.#done = done;
    this.#place = place;
  }

  get hasCursor() {
    return false;
  }

  /** @param {string} key */
  key(key) {
    if (key === "Escape" || key === "Enter" || key === "F10") this.#done();
  }

  /** A kód képe, modulonként több képponttal. */
  image() {
    const scale = 8;
    const size = this.#qr.length + 2 * QUIET;
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = size * scale;
    const context = /** @type {CanvasRenderingContext2D} */ (canvas.getContext("2d"));
    context.fillStyle = "#fff";
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#000";
    this.#qr.forEach((row, y) => [...row].forEach((bit, x) => {
      if (bit === "1") context.fillRect((x + QUIET) * scale, (y + QUIET) * scale, scale, scale);
    }));
    return canvas.toDataURL();
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = clamp(52, 20, screen.cols - 2);
    const height = clamp(30, 12, screen.rows - 2);
    const x = Math.floor((screen.cols - width) / 2);
    const y = Math.floor((screen.rows - height) / 2);
    closeOutside(screen, x, y, width, height);
    screen.attr(0x70);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 1, y, `╔${"═".repeat(width - 4)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 1, y + row, "║");
      screen.printAt(x + width - 2, y + row, "║");
    }
    screen.printAt(x + 1, y + height - 1, `╚${"═".repeat(width - 4)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y, " Phone clipboard ");
    TEXT.forEach((line, i) => printCentered(screen, x + width / 2, y + 1 + i, line));
    printCentered(screen, x + width / 2, y + height - 2, "It works once, for ten minutes.  Esc Close");
    this.#place(x + 3, y + 4, width - 6, height - 7);
  }
}
