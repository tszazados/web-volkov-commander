// @ts-check
import { closeOutside, hintZones, listZone } from "./mouse.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * A háttérbe küldött másolások és társaik. A sorba tettek egymás után mennek, mert építhetnek egymásra: amíg az
 * előző kérdésre vár, a következő sem indul el. Kérdés magától sosem ugrik fel, mert a közben másnak szánt
 * billentyű válaszolna rá: a képernyő alján látszik, és a feladatok ablakában lehet rá felelni.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./operations.js").Ui} Ui
 * @typedef {"front" | "queued" | "running" | "question" | "done" | "stopped" | "failed"} State front: még a saját ablakában fut
 */

const DONE_MS = 10000; // ennyi ideig látszik alul, hogy egy művelet elkészült

export class Task {
  /** @type {State} */
  state = "front";
  title = ""; // Copy, Move, Pack...
  label = ""; // mit és hová
  text = /** @type {string[]} */ ([]); // ami a folyamat ablakában állna
  ratio = 0;
  /** A sor mellett fut, mint a keresések: nem vár a többire, és azok sem rá. Százaléka nincs, helyette a note áll. */
  aside = false;
  note = "";
  /** Enterre ez hozza elő az ablakát. @type {(() => void) | null} */
  show = null;
  /** A végén is a listában marad, amíg meg nem nézik. */
  keep = false;
  controller = new AbortController();
  /** @type {{ text: string[], show: () => Promise<any>, resolve: (answer: any) => void } | null} */
  question = null;
  /** Amíg a sorára vár: ezzel indul, vagy marad el. @type {((go: boolean) => void) | null} */
  start = null;
  #tasks; #front; #leave;

  /** @param {Tasks} tasks @param {Ui} front a rendes ablakok @param {() => void} leave a háttérbe kerülésekor */
  constructor(tasks, front, leave) {
    this.#tasks = tasks;
    this.#front = front;
    this.#leave = leave;
    /** Ezt kapja a művelet a rendes ablakok helyett. @type {Ui} */
    this.ui = {
      task: this,
      ask: (options) => this.hold(options.text, () => front.ask(options)),
      askForm: front.askForm,
      progress: (dialog, text = this.text, ratio = this.ratio) => {
        this.text = text;
        this.ratio = ratio;
        if (this.background) tasks.changed();
        else front.progress(dialog);
      },
    };
  }

  get background() {
    return this.state !== "front";
  }

  get finished() {
    return ["done", "stopped", "failed"].includes(this.state);
  }

  /** Egy kérdés: elöl rögtön megjelenik, a háttérben megvárja, hogy odamenjenek hozzá. @template T @param {string[]} text @param {() => Promise<T | null>} show @returns {Promise<T | null>} */
  hold(text, show) {
    if (!this.background) return show();
    return new Promise((resolve) => {
      this.question = { text, show, resolve };
      this.state = "question";
      this.#tasks.changed();
    });
  }

  /** A várakozó kérdés; Esc-re várakozik tovább. */
  async answer() {
    const { question } = this;
    const answer = await question?.show();
    if (question && question === this.question && answer !== null) this.#settle(answer);
  }

  /** @param {any} answer */
  #settle(answer) {
    const { question } = this;
    this.question = null;
    this.state = "running";
    question?.resolve(answer);
    this.#tasks.changed();
  }

  /** A már futó művelet a háttérben megy tovább. */
  detach() {
    if (this.background) return;
    this.state = "running";
    this.#tasks.list.push(this);
    this.#front.progress(null);
    this.#leave();
    this.#tasks.changed();
  }

  /** A sor végére. @returns {Promise<boolean>} amikor sorra került; false, ha addig leállították */
  queue() {
    this.state = "queued";
    this.#tasks.list.push(this);
    this.#leave();
    return new Promise((resolve) => {
      this.start = resolve;
      this.#tasks.next();
    });
  }

  stop() {
    this.controller.abort();
    const { start } = this;
    this.start = null;
    start?.(false);
    if (this.question) this.#settle(null);
    this.#tasks.changed();
  }

  /** @param {boolean} done @param {string} [error] */
  finish(done, error) {
    if (this.background) {
      this.state = this.controller.signal.aborted ? "stopped" : done ? "done" : error ? "failed" : "stopped";
      if (error) this.text = [error];
    }
    this.#tasks.ended(this);
  }
}

export class Tasks {
  /** A háttérbe kerültek, a befejezettekkel együtt. @type {Task[]} */
  list = [];
  #front; #onChange;
  /** @type {Set<Task>} */
  #all = new Set();
  /** @type {Task | null} */
  #last = null; // ami az imént lett kész
  #timer = 0;

  /** @param {Ui} front @param {() => void} onChange */
  constructor(front, onChange) {
    this.#front = front;
    this.#onChange = onChange;
  }

  /** @param {() => void} [leave] */
  begin(leave = () => {}) {
    const task = new Task(this, this.#front, leave);
    this.#all.add(task);
    return task;
  }

  /** Amelyik művelethez a kérés tartozik. @param {AbortSignal} [signal] */
  of(signal) {
    return [...this.#all].find(({ controller }) => controller.signal === signal);
  }

  get active() {
    return this.list.some((task) => !task.finished);
  }

  changed() {
    this.#onChange();
  }

  /** Ha nem fut semmi, jöhet a sorban a következő. */
  next() {
    const first = this.list.find(({ start }) => start);
    if (first?.start && !this.list.some(({ state, aside }) => !aside && (state === "running" || state === "question"))) {
      const { start } = first;
      first.start = null;
      first.state = "running";
      start(true);
    }
    this.changed();
  }

  /** @param {Task} task */
  ended(task) {
    this.#all.delete(task);
    if (!task.background) return;
    this.#last = task;
    clearTimeout(this.#timer);
    this.#timer = Number(setTimeout(() => {
      this.#last = null;
      this.changed();
    }, DONE_MS));
    this.next();
  }

  /** A befejezettek nélkül; ami még megnézésre vár, az marad. */
  tidy() {
    this.list = this.list.filter((task) => !task.finished || task.keep);
    this.#last = null;
    this.changed();
  }

  /** Ami a képernyő alján látszik. @returns {{ text: string, alert: boolean } | null} */
  get status() {
    const asking = this.list.find(({ state }) => state === "question");
    if (asking) return { text: `${asking.title} is waiting for your answer`, alert: true };
    const all = this.list.filter(({ state }) => state === "running");
    const running = all.find(({ aside }) => !aside) ?? all[0];
    const others = this.list.filter((task) => task !== running && !task.finished).length;
    if (running) return { text: `${running.title}${running.aside ? `: ${running.note}` : ` ${percent(running)}`}${others ? ` +${others}` : ""}`, alert: false };
    const last = this.#last ?? this.list.find(({ keep }) => keep);
    if (!last) return null;
    return { text: last.aside && last.state === "done" ? `${last.title}: ${last.note}` : `${last.title} ${STATES[last.state]}`, alert: last.state === "failed" };
  }
}

/** @param {Task} task */
const percent = ({ ratio }) => `${Math.floor(clamp(ratio, 0, 1) * 100)}%`;

/** @type {Record<State, string>} */
const STATES = { front: "", queued: "waiting", running: "", question: "question", done: "done", stopped: "stopped", failed: "failed" };

const NORMAL = 0x3f;
const BRIGHT = 0x3e;
const CURSOR = 0x0f;
const ALERT = 0x4f;
const STATE = 10;
const DETAILS = 7; // a folyamat ablakának sorai

export class TasksWindow {
  #tasks; #finish;
  /** @type {Task | undefined} */
  #current;
  #top = 0; #height = 10;

  /** @param {Tasks} tasks @param {Task | null} current @param {(choice: { action: "answer" | "show" | "stop", task: Task } | null) => void} finish */
  constructor(tasks, current, finish) {
    this.#tasks = tasks;
    this.#current = current ?? tasks.list.find(({ state }) => state === "question") ?? tasks.list.find((task) => !task.finished);
    this.#finish = finish;
  }

  get hasCursor() {
    return false;
  }

  get #index() {
    return Math.max(0, this.#tasks.list.findIndex((task) => task === this.#current));
  }

  /** @param {string} key */
  key(key) {
    const { list } = this.#tasks;
    const task = list[this.#index];
    const page = Math.max(1, this.#height - 1);
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (key in moves) this.#current = list[clamp(this.#index + moves[key], 0, Math.max(0, list.length - 1))];
    else if (key === "Escape" || key === "F10") this.#finish(null);
    else if (key === "Enter") this.#finish(task?.question ? { action: "answer", task } : task?.show ? { action: "show", task } : null);
    else if ((key === "Delete" || key === "F8") && task && !task.finished) this.#finish({ action: "stop", task });
  }

  /** @param {Screen} screen */
  draw(screen) {
    const { list } = this.#tasks;
    const width = Math.min(screen.cols - 4, 100);
    const height = Math.min(screen.rows - 4, Math.max(16, list.length + DETAILS + 4));
    const x = Math.floor((screen.cols - width) / 2);
    const y = 1;
    const inner = width - 6;
    const index = this.#index;
    this.#height = height - DETAILS - 4;
    if (index < this.#top) this.#top = index;
    if (index >= this.#top + this.#height) this.#top = index - this.#height + 1;

    closeOutside(screen, x, y, width, height);
    screen.attr(NORMAL);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 1, y, `╔${"═".repeat(width - 4)}╗`);
    for (let row = 1; row < height - 1; row++) {
      screen.printAt(x + 1, y + row, "║");
      screen.printAt(x + width - 2, y + row, "║");
    }
    const middle = y + 1 + this.#height;
    screen.printAt(x + 1, middle, `╟${"─".repeat(width - 4)}╢`);
    screen.printAt(x + 1, y + height - 1, `╚${"═".repeat(width - 4)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y, " Background jobs ");

    listZone(screen, x + 3, y + 1, inner, this.#height, { top: this.#top, count: list.length, current: index, set: (at) => { this.#current = list[at]; } });
    list.slice(this.#top, this.#top + this.#height).forEach((task, i) => {
      screen.attr(this.#top + i === index ? CURSOR : task.state === "question" || task.state === "failed" ? ALERT : task.finished ? NORMAL : BRIGHT);
      const state = task.state !== "running" ? STATES[task.state] : task.controller.signal.aborted ? "stopping" : task.aside ? "running" : percent(task);
      screen.printAt(x + 3, y + 1 + i, `${state.padEnd(STATE)}${shorten(task.label || task.title, inner - STATE)}`.padEnd(inner));
    });
    const task = list[index];
    screen.attr(NORMAL);
    if (!task) printCentered(screen, x + width / 2, y + 3, "Nothing is running in the background");
    else if (task.aside || (task.state !== "done" && task.state !== "stopped")) {
      const lines = task.question ? task.question.text : task.state === "queued" ? ["It starts when the ones before it are ready."] : task.text;
      lines.slice(0, DETAILS).forEach((line, i) => printCentered(screen, x + width / 2, middle + 1 + i, shorten(line, inner)));
    }
    const hints = [...(task?.question ? ["Enter: answer the question"] : task?.show ? ["Enter: show it"] : []), ...(task && !task.finished ? ["Del: stop it"] : []), "Esc: close"].join("   ");
    screen.printAt(x + 3, y + height - 2, hints);
    hintZones(screen, x + 3, y + height - 2, hints);
  }
}
