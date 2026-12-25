// @ts-check
/**
 * Az óra a jobb felső sarokban és a csillagos képernyővédő, a VC Blank eljárása szerint (VCSUB2.INC).
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ x: number, y: number, clock: number, explodes: boolean }} Star
 */

const CLOCK = 0x30;
/** Ennyi oszlop az óráé a felső sor végén, a kerettel együtt. */
export const CLOCK_WIDTH = 7;
const SKY = 0x0b; // az új csillag
const LIGHT = 0x0f; // a felvillanó, robbanó csillag
const STARS = ["·", "∙", "•", "♦", "☼"]; // StarTab: FA F9 07 04 0F a 866-os kódlapon
const TICK_MS = 55; // a PC időzítője: másodpercenként 18,2-szer
const STARS_PER_SCREEN = 32; // NmbStrs, 80×25-ös képernyőre

/** A VC órája: 12 órás, a kettőspont fél másodpercenként villog. @param {Screen} screen */
export function drawClock(screen) {
  const now = new Date();
  const hours = now.getHours() % 12 || 12;
  const separator = now.getMilliseconds() >= 500 ? ":" : " ";
  const text = `${String(hours).padStart(2)}${separator}${String(now.getMinutes()).padStart(2, "0")}${now.getHours() < 12 ? "a" : "p"}`;
  screen.attr(CLOCK);
  screen.printAt(screen.cols - text.length - 1, 0, text);
}

export class Saver {
  active = false;
  /** Ennyi perc tétlenség után indul; 0: soha. */
  minutes = 5;

  #stars = /** @type {Star[]} */ ([]);
  #idleTimer = 0;
  #tickTimer = 0;
  #onChange;
  #cols = 80; #rows = 25;

  /** @param {() => void} onChange */
  constructor(onChange) {
    this.#onChange = onChange;
    this.activity();
  }

  /** Billentyű vagy egérmozgás: újraindul a várakozás. @returns {boolean} a képernyővédőt kapcsolta-e ki */
  activity() {
    const woke = this.active;
    this.active = false;
    clearInterval(this.#tickTimer);
    clearTimeout(this.#idleTimer);
    if (this.minutes > 0) this.#idleTimer = setTimeout(() => this.start(), this.minutes * 60_000);
    if (woke) this.#onChange();
    return woke;
  }

  start() {
    this.active = true;
    this.#stars = [];
    clearInterval(this.#tickTimer);
    this.#tickTimer = setInterval(() => {
      this.#tick(this.#cols, this.#rows);
      this.#onChange();
    }, TICK_MS);
    this.#onChange();
  }

  /** Egy óraütés: talán születik egy csillag, a többi öregszik. @param {number} cols @param {number} rows */
  #tick(cols, rows) {
    const limit = Math.round((STARS_PER_SCREEN * cols * rows) / (80 * 25));
    // Az eredetiben két véletlenszám-próba: nagyjából minden második ütésre jut új csillag.
    const life = Math.floor(Math.random() * 256);
    if (life >= 100 && Math.random() * 256 >= 50 && this.#stars.length < limit) {
      const x = Math.floor(Math.random() * cols);
      const y = Math.floor(Math.random() * rows);
      if (!this.#stars.some((star) => star.x === x && star.y === y)) {
        this.#stars.push({ x, y, clock: life, explodes: Math.random() < 0.5 });
      }
    }
    for (const star of this.#stars) {
      star.clock--;
      if (star.clock === 9 && !star.explodes) star.clock = 0; // ez csak kialszik
    }
    this.#stars = this.#stars.filter((star) => star.clock > 0);
  }

  /** @param {Screen} screen */
  draw(screen) {
    this.#cols = screen.cols;
    this.#rows = screen.rows;
    screen.attr(0x07);
    screen.fill(0, 0, screen.cols, screen.rows, " ");
    for (const { x, y, clock } of this.#stars) {
      // 12-ig halvány pont, aztán felvillan, és ha robban: pont, rombusz, napocska.
      const phase = clock > 12 ? 0 : clock > 9 ? 1 : clock > 6 ? 2 : clock > 3 ? 3 : 4;
      screen.attr(phase ? LIGHT : SKY);
      screen.printAt(x, y, STARS[phase]);
    }
    screen.cursor(false);
  }
}
