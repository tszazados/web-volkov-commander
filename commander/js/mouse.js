// @ts-check
import { isClick } from "./screen.js";
/**
 * Az ablakok közös egérkezelése.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./screen.js").Mouse} Mouse
 */

/** A feliratokban szereplő billentyűk. @type {Record<string, string>} */
const KEYS = { Enter: "Enter", Esc: "Escape", Space: " ", Del: "Delete", Backspace: "Backspace", Tab: "Tab", F3: "F3", F8: "F8", "=": "=", O: "o", Ins: "Insert", E: "e" };

/**
 * Egy ablak: mellé kattintva bezárul, a belsejében az üres hely nem csinál semmit.
 * @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {number} height
 */
export function closeOutside(screen, x, y, width, height) {
  screen.zone(0, 0, screen.cols, screen.rows, (mouse) => (isClick(mouse) ? "Escape" : ""));
  screen.zone(x, y, width, height, () => "");
}

/**
 * Egy lista: kattintásra a kurzor odaáll, két kattintásra a double billentyű; a kerék a kurzort viszi.
 * @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {number} height a látható sorok
 * @param {{ top: number, count: number, current: number, set: (index: number) => void, double?: string }} list
 */
export function listZone(screen, x, y, width, height, { top, count, current, set, double = "Enter" }) {
  screen.zone(x, y, width, height, (mouse) => {
    if (!count) return "";
    if (mouse.kind === "wheel") set(Math.max(0, Math.min(count - 1, current + mouse.wheel)));
    else if (isClick(mouse) || (mouse.kind === "drag" && mouse.button === 0)) {
      const index = Math.max(0, top + mouse.y - y);
      if (index >= count) return "";
      set(index);
      if (mouse.kind === "down" && mouse.double) return double;
    }
    return "";
  });
}

/** Az ablakok alján lévő "Billentyű: mit csinál   Másik: ..." sor kattintható részei. @param {Screen} screen @param {number} x @param {number} y @param {string} line */
export function hintZones(screen, x, y, line) {
  for (const { 0: text, index } of line.matchAll(/\S+: \S+(?: \S+)*/g)) {
    const key = KEYS[text.slice(0, text.indexOf(":"))];
    if (key) screen.zone(x + index, y, text.length, 1, (mouse) => (isClick(mouse) ? key : ""));
  }
}
