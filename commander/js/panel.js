// @ts-check
import { ARCHIVE, HIDDEN, maskToRegExp, READONLY, sortItems, SYSTEM, isHidden } from "./files.js";
import { LOCK } from "./glyphs.js";
import { highlight, toneOf } from "./highlight.js";
import { baseName, isLocal, placedPath, placeOf } from "./paths.js";
import { NAME, VERSION } from "./version.js";
import { clamp, groupDigits, humanSize, printCentered, shorten } from "./text.js";
/**
 * @typedef {{ mode: "all" | "exec" | "custom", mask: string }} Filter
 * @typedef {{ text: string, anywhere: boolean }} Search a gyorskereső szövege; anywhere: a név belsejében is, nem csak az elején
 * @typedef {{ label: string, tab?: string, groups?: boolean, reload?: () => void }} Results tab: a fül neve
 * @typedef {import("./tabs.js").Tab} Tab
 * @typedef {{ files: number, dirs: number, bytes: number, denied: number, done: boolean }} Summary
 * @typedef {{ viewer: import("./viewer.js").Viewer | null, error: string, summary: Summary | null, image: { width: number, height: number, pages?: number, page?: number } | null }} Quick
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {import("./files.js").Item} Item
 * @typedef {import("./files.js").Info} Info
 * @typedef {import("./files.js").Sort} Sort
 * @typedef {"brief" | "medium" | "full" | "rights"} View brief: három, medium: két névoszlop; a rights a jogokat és a tulajdonost mutatja
 */

/** @type {View[]} */
export const VIEWS = ["brief", "medium", "full", "rights"];

// A Volkov Commander színbájtjai (VC.ASM, Palets).
const NORMAL = 0x1b;
const CURSOR = 0x30;
const SELECTED = 0x1e;
const CURSOR_SELECTED = 0x3e;
const TITLE = 0x1e;
const OTHER_GROUP = 0x17; // minden második csoport
/** A lakat a címben: piros, a cím hátterén. @type {Record<number, number>} */
const LOCKED = { [CURSOR]: 0x34, [NORMAL]: 0x1c, [TITLE]: 0x1c };

/** Hol van a névben a keresett szöveg; -1, ha sehol, vagy nem ott, ahol kellene. @param {Item} item @param {Search} search */
function matchPlace(item, { text, anywhere }) {
  if (item.fullName === "..") return -1;
  const place = baseName(item.fullName).toLocaleLowerCase().indexOf(text.toLocaleLowerCase());
  return anywhere || place === 0 ? place : -1;
}

export class Panel {
  path = "/";
  kind = /** @type {"files" | "info" | "view" | "tree"} */ ("files");
  /** @type {import("./tree.js").DirTree | null} */
  tree = null;
  /** @type {Filter} */
  filter = { mode: "all", mask: "*.*" };
  /** A gyorskereső szűrése: amíg él, csak a neki megfelelő nevek látszanak. @type {Search | null} */
  narrow = null;
  showHidden = true;
  view = /** @type {View} */ ("full");
  /** Csak olvasható helyen áll: lakat van a címében. */
  locked = false;
  visible = true;
  sort = /** @type {Sort} */ ("name");
  items = /** @type {Item[]} */ ([]);
  current = 0;
  top = 0;
  info = /** @type {Info | null} */ (null);
  /** A legutóbbi művelet előtti kijelölés (reStore selection). @type {Set<string>} */
  previousSelection = new Set();
  /**
   * Keresés találatai: a path a keresés mappája, a nevek ahhoz képest értendők ("alma/körte.txt"). A label a panel címe.
   * groups: azonos fájlok csoportjai, a sorrendjük kötött; reload: Ctrl+R-re ez fut (Ctrl+B nézet).
   * @type {Results | null}
   */
  results = null;
  /** A legutóbb indított betöltés sorszáma; a régebbi válaszokat eldobjuk. */
  request = 0;

  #starts = /** @type {number[]} */ ([]); // az oszlopok kezdete az utolsó rajzoláskor
  #widths = /** @type {number[]} */ ([]); // a szélességük
  #columns = /** @type {Column[]} */ ([]); // és hogy mik azok
  #rows = 1; // egy oszlop magassága az utolsó rajzoláskor
  /** Nem ezen a panelen állunk, és a kerékkel elgörgették: amíg a kurzor ezen a tételen marad, nem kell látszania. -1: nincs ilyen. */
  #parked = -1;
  #all = /** @type {Item[]} */ ([]); // a szűrés előtt
  #files = { count: 0, bytes: 0 };
  #selected = { count: 0, bytes: 0 };

  get currentItem() {
    return this.kind === "files" ? this.items[this.current] : undefined;
  }

  /** Minden tétel, a szűrő által rejtettek is. */
  get allItems() {
    return this.#all;
  }

  /**
   * @param {string} path @param {Item[]} items @param {string} [select] erre a névre áll a kurzor, ha megvan
   * @param {Results | null} [results] ha nem egy mappa tartalma, hanem keresés eredménye
   */
  show(path, items, select, results = null) {
    const same = path === this.path && Boolean(results) === Boolean(this.results);
    if (!same || results?.label !== this.results?.label) this.narrow = null;
    this.results = results;
    if (same) {
      const marks = this.items.filter((item) => item.selected).map((item) => item.fullName);
      if (marks.length) this.previousSelection = new Set(marks);
    } else {
      this.previousSelection = new Set();
      this.top = 0;
      this.#parked = -1;
    }
    // Ha a fájl eltűnt, a kurzor ott marad, ahol volt.
    const fallback = same && select !== undefined ? this.current : 0;
    this.path = path;
    this.#all = items;
    this.items = this.#filtered();
    if (this.narrow && select !== undefined && !this.items.some(({ fullName }) => fullName === select)) {
      this.narrow = null; // pl. az átnevezett vagy most létrehozott fájl ne tűnjön el
      this.items = this.#filtered();
    }
    this.#files = sum(this.items.filter((item) => !item.dir));
    this.#selected = { count: 0, bytes: 0 };
    this.#sortItems();
    this.#goTo(select, fallback);
  }

  /** A szűrő és a rejtett fájlok beállítása szerint; a mappák ezektől mindig látszanak. A gyorskereső szűrése a mappákra is hat. */
  #filtered() {
    const narrow = this.narrow;
    const mask = this.filter.mode === "custom" ? maskToRegExp(this.filter.mask) : null;
    return this.#all.filter((item) => item.fullName === ".." || (
      (this.showHidden || !isHidden(item)) && (!narrow || matchPlace(item, narrow) >= 0) &&
      (item.dir || (this.filter.mode === "exec" ? (item.mode & 0o111) !== 0 : !mask || mask.test(baseName(item.fullName))))));
  }

  /** Új szűrő vagy rejtettfájl-beállítás után; a kijelölés és a kurzor megmarad, ha lehet. */
  refilter() {
    const name = this.items[this.current]?.fullName;
    this.items = this.#filtered();
    this.#files = sum(this.items.filter((item) => !item.dir));
    this.#sortItems();
    this.#selectionChanged();
    this.#goTo(name);
  }

  /** A gyorskereső szűrése be vagy ki; a kurzor a fájlján marad. @param {Search | null} narrow */
  setNarrow(narrow) {
    if (!narrow && !this.narrow) return;
    this.narrow = narrow;
    this.refilter();
  }

  /**
   * Gyorskeresés: a kurzor az első névre áll, ami így kezdődik, vagy ha nincs ilyen, amelyikben benne van.
   * @param {Search} search @param {boolean} filter a többi név el is tűnik-e @param {boolean} [force] akkor is szűr, ha nincs találat
   * @returns {boolean} volt-e találat; ha nem, minden a régiben marad
   */
  find(search, filter, force = false) {
    const before = this.narrow;
    this.setNarrow(filter ? search : null);
    const places = this.items.map((item) => matchPlace(item, search));
    const first = places.indexOf(0);
    const index = first >= 0 ? first : places.findIndex((place) => place > 0);
    if (index >= 0) this.move(index - this.current);
    else if (!force) this.setNarrow(before);
    return index >= 0;
  }

  /** A következő (1) vagy az előző (-1) találat; ha nincs több, a kurzor marad. @param {Search} search @param {1 | -1} step */
  findNext(search, step) {
    let index = this.current + step;
    while (this.items[index] && matchPlace(this.items[index], search) < 0) index += step;
    if (this.items[index]) this.move(index - this.current);
  }

  /** Alt+F6 után: a mappák mérete a méretoszlopba kerül. @param {Map<string, number>} sizes */
  setSizes(sizes) {
    for (const item of this.items) {
      const size = sizes.get(item.fullName);
      if (size === undefined) continue;
      item.size = size;
      item.sized = true;
    }
    this.#selectionChanged();
  }

  /** Hány oszlopban állnak a nevek. */
  get nameColumns() {
    return this.view === "brief" ? 3 : this.view === "medium" ? 2 : 1;
  }

  /** Az utolsó rajzolás szerint a hely tétele, vagy -1. @param {number} x @param {number} y */
  indexAt(x, y) {
    const row = y - 2;
    if (this.kind !== "files" || row < 0 || row >= this.#rows) return -1;
    const column = this.nameColumns > 1 ? this.#starts.findLastIndex((start) => x >= start) : 0;
    const index = this.top + Math.max(0, column) * this.#rows + row;
    return index < this.items.length ? index : -1;
  }

  /** Az utolsó rajzolás szerint hol áll a kurzor alatti név. @returns {import("./namefield.js").Place} */
  get namePlace() {
    const at = this.current - this.top;
    const column = this.nameColumns > 1 ? Math.floor(at / this.#rows) : 0;
    const last = this.#starts.length - 1;
    return { x: this.#starts[column], y: 2 + (at % this.#rows), width: this.#widths[column], left: this.#starts[0], right: this.#starts[last] + this.#widths[last] };
  }

  /** Ami szerint az itt lévő oszlopcím rendez; null, ha semmi szerint. @param {number} x @returns {Sort | null} */
  sortAt(x) {
    if (this.nameColumns > 1) return null;
    const column = this.#columns[Math.max(0, this.#starts.findLastIndex((start) => x >= start))];
    return column ? SORT_OF[column] ?? null : null;
  }

  /**
   * Egérkerék: a lista mozog, a kurzor csak annyit, hogy látszódjon. A másik panelen a kurzor nem is látszik: ott csak a lista
   * mozog, az aktuális fájl marad. @param {number} rows @param {boolean} active
   */
  scrollBy(rows, active) {
    if (active && this.items.length <= this.#page) return this.move(rows);
    this.top = clamp(this.top + rows * this.nameColumns, 0, Math.max(0, this.items.length - this.#page));
    if (active) this.current = clamp(this.current, this.top, this.top + this.#page - 1);
    else this.#parked = this.current;
    this.#scroll();
  }

  /** @param {number} index @param {boolean} selected */
  mark(index, selected) {
    const item = this.items[index];
    if (!item || item.fullName === "..") return;
    item.selected = selected;
    this.#selectionChanged();
  }

  /** @param {Sort} sort */
  setSort(sort) {
    const name = this.items[this.current]?.fullName;
    this.sort = sort;
    this.#sortItems();
    this.#goTo(name);
  }

  #sortItems() {
    sortItems(this.items, this.results?.groups ? "unsorted" : this.sort);
  }

  /**
   * Azonos fájloknál: csoportonként egy kivételével mindet kijelöli.
   * @param {(a: Item, b: Item) => number} better negatív, ha inkább az első maradjon
   */
  markCopies(better) {
    /** @type {Map<number | undefined, Item>} */
    const kept = new Map();
    for (const item of this.items) {
      if (item.group === undefined) continue;
      const best = kept.get(item.group);
      if (!best || better(item, best) < 0) kept.set(item.group, item);
    }
    for (const item of this.items) item.selected = item.group !== undefined && kept.get(item.group) !== item;
    this.#selectionChanged();
  }

  /** Hány csoportból lenne kijelölve minden példány. @param {Item[]} chosen */
  wholeGroups(chosen) {
    /** @type {Map<number, number>} */
    const left = new Map();
    for (const { group } of this.#all) if (group !== undefined) left.set(group, (left.get(group) ?? 0) + 1);
    for (const { group } of chosen) if (group !== undefined) left.set(group, (left.get(group) ?? 0) - 1);
    return [...left.values()].filter((count) => count <= 0).length;
  }

  /** @param {string | undefined} name @param {number} [fallback] */
  #goTo(name, fallback = 0) {
    const index = this.items.findIndex((item) => item.fullName === name);
    this.current = index < 0 ? fallback : index;
    this.#scroll();
  }

  // ------------------------------------------------------------- Kijelölés

  /** Insert: átbillenti az aktuálisat, és lejjebb lép. */
  toggleCurrent() {
    const item = this.currentItem;
    if (!item) return;
    if (item.fullName !== "..") item.selected = !item.selected;
    this.#selectionChanged();
    this.move(1);
  }

  /**
   * Mint a VC-ben: kijelölni és megfordítani csak fájlokat lehet maszkkal, törölni mappákról is.
   * @param {"select" | "unselect" | "invert"} mode @param {RegExp} mask @returns {boolean} volt-e találat
   */
  selectGroup(mode, mask) {
    let found = false;
    for (const item of this.items) {
      if (item.fullName === ".." || (item.dir && mode !== "unselect") || !mask.test(baseName(item.fullName))) continue;
      found = true;
      item.selected = mode === "select" || (mode === "invert" && !item.selected);
    }
    this.#selectionChanged();
    return found;
  }

  restoreSelection(names = this.previousSelection) {
    for (const item of this.items) if (names.has(item.fullName)) item.selected = true;
    this.#selectionChanged();
  }

  /** Semmi sem marad kijelölve; a visszaállítás visszahozza. */
  clearSelection() {
    const marks = this.items.filter((item) => item.selected);
    if (marks.length) this.previousSelection = new Set(marks.map((item) => item.fullName));
    for (const item of marks) item.selected = false;
    this.#selectionChanged();
  }

  #selectionChanged() {
    this.#selected = sum(this.items.filter((item) => item.selected && (!item.dir || item.sized)));
  }

  /** A kijelöltek, ha nincs, akkor a kurzor alatti. */
  get operands() {
    const selected = this.items.filter((item) => item.selected);
    if (selected.length) return selected;
    const item = this.currentItem;
    return item && item.fullName !== ".." ? [item] : [];
  }

  // --------------------------------------------------------------- Mozgás

  get #page() {
    return this.#rows * this.nameColumns;
  }

  #scroll() {
    this.current = clamp(this.current, 0, Math.max(0, this.items.length - 1));
    if (this.current !== this.#parked) {
      this.#parked = -1;
      this.top = clamp(this.top, this.current - this.#page + 1, this.current);
    }
    this.top = clamp(this.top, 0, Math.max(0, this.items.length - this.#page));
  }

  /** @param {number} delta */
  move(delta) {
    this.current += delta;
    this.#scroll();
  }

  home() {
    this.current = this.top = 0;
  }

  end() {
    this.current = this.items.length - 1;
    this.#scroll();
  }

  pageUp() {
    if (this.top === 0) return this.home();
    const step = this.#page - 1;
    this.top = Math.max(0, this.top - step);
    this.current = Math.min(this.current, this.top + step);
    this.#scroll();
  }

  pageDown() {
    const before = this.top;
    this.top = clamp(this.top + this.#page - 1, 0, Math.max(0, this.items.length - this.#page));
    if (this.top <= before) return this.end();
    this.current = Math.max(this.current, this.top);
    this.#scroll();
  }

  /** Ha több névoszlop van, eggyel balra. */
  left() {
    if (this.nameColumns < 2) return;
    if (this.current - this.top < this.#rows) {
      if (this.top < this.#rows) return this.home();
      this.top -= this.#rows;
    }
    this.move(-this.#rows);
  }

  /** Ha több névoszlop van, eggyel jobbra. */
  right() {
    if (this.nameColumns < 2) return;
    if (this.current - this.top >= (this.nameColumns - 1) * this.#rows) this.top += this.#rows;
    this.move(this.#rows);
  }

  // ------------------------------------------------------------- Rajzolás

  /**
   * @param {Screen} screen @param {number} x @param {number} width @param {number} height
   * @param {{ active: boolean, miniStatus: boolean, other: Panel, quick: Quick, tabs?: Tab[], current?: number }} options tabs: ha több fül van, a cím helyén; a current van nyitva
   */
  draw(screen, x, width, height, { active, miniStatus, other, quick, tabs = [], current }) {
    screen.attr(NORMAL);
    screen.printAt(x, 0, `╔${"═".repeat(width - 2)}╗`);
    for (let y = 1; y < height - 1; y++) screen.printAt(x, y, `║${" ".repeat(width - 2)}║`);
    screen.printAt(x, height - 1, `╚${"═".repeat(width - 2)}╝`);

    if (this.kind === "info") this.#drawInfo(screen, x, width, height, other);
    else if (this.kind === "view") this.#drawView(screen, x, width, height, other, quick);
    else if (this.kind === "tree") this.tree?.draw(screen, x + 2, 1, width - 4, height - 2, { normal: NORMAL, cursor: CURSOR }, active);
    else this.#drawFiles(screen, x, width, height, active, miniStatus);

    const lock = (/** @type {number} */ attr, /** @type {number} */ from, /** @type {string} */ text) => {
      if (!text.includes(LOCK)) return;
      screen.attr(LOCKED[attr]);
      screen.printAt(from + text.indexOf(LOCK), 0, LOCK);
    };
    for (const { index, x: at, text } of tabs) {
      const attr = index !== current ? NORMAL : active ? CURSOR : TITLE;
      screen.attr(attr);
      screen.printAt(x + 1 + at, 0, text);
      lock(attr, x + 1 + at, text);
    }
    if (tabs.length) return;
    const title = this.kind === "info" ? " Info " : this.kind === "view" ? " Quick view "
      : this.kind === "tree" ? ` ${shorten(`Tree ${placeOf(this.tree?.path ?? this.path)}`.trim(), width - 4)} ` : ` ${this.title(width - 4)} `;
    screen.attr(active ? CURSOR : NORMAL);
    printCentered(screen, x + width / 2, 0, title);
    lock(active ? CURSOR : NORMAL, x + width / 2 - Math.floor((title.length + 1) / 2), title);
  }

  /** A lakat, a szűrők és a mappa. @param {number} room ennyi hely van rá */
  title(room) {
    const masks = [
      ...(this.filter.mode !== "all" ? [this.filter.mode === "exec" ? "*" : this.filter.mask] : []),
      ...(this.narrow ? [`${this.narrow.anywhere ? "*" : ""}${shorten(this.narrow.text, 12)}*`] : []),
    ];
    const filtered = (this.locked ? `${LOCK} ` : "") + masks.map((mask) => `${mask}  `).join("");
    const left = Math.max(1, room - filtered.length);
    return shorten(filtered + (this.results ? shorten(this.results.label, left) : placedPath(this.path, left)), room);
  }

  /** @param {Screen} screen @param {number} x @param {number} width @param {number} height @param {boolean} active @param {boolean} miniStatus */
  #drawFiles(screen, x, width, height, active, miniStatus) {
    const names = this.nameColumns;
    const full = fullColumns(width);
    const [columns, widths] = names > 1 ? nameColumns(width, names) : this.view === "rights" ? rightsColumns(width) : [FULL, full];
    const starts = columnStarts(x, widths);
    this.#columns = columns;
    this.#starts = starts;
    this.#widths = widths;
    this.#rows = height - (miniStatus ? 5 : 3);
    if (active) this.#parked = -1;
    this.#scroll();

    for (const start of starts.slice(1)) {
      screen.printAt(start - 1, 0, "╤");
      for (let y = 1; y < this.#rows + 2; y++) screen.printAt(start - 1, y, "│");
    }
    const bottom = this.#rows + 2;
    if (miniStatus) screen.printAt(x, bottom, `╟${"─".repeat(width - 2)}╢`);
    for (const start of starts.slice(1)) screen.printAt(start - 1, bottom, miniStatus ? "┴" : "╧");

    screen.attr(TITLE);
    columns.forEach((title, i) => screen.printAt(starts[i] + Math.ceil((widths[i] - title.length) / 2), 1, title));

    for (let i = 0; i < this.#page; i++) {
      const item = this.items[this.top + i];
      if (!item) break;
      const column = Math.floor(i / this.#rows);
      const y = 2 + (i % this.#rows);
      const cursor = active && this.top + i === this.current;
      screen.attr(cursor ? (item.selected ? CURSOR_SELECTED : CURSOR) : item.selected ? SELECTED : (item.group ?? 0) % 2 ? OTHER_GROUP : NORMAL);
      screen.printAt(starts[column], y, nameCell(item, widths[column]));
      if (this.view === "rights") this.#printRights(screen, starts, widths, y, item);
      else if (names < 2) printDetails(screen, starts, full, y, item);
      screen.colorize(starts[column], y, names > 1 ? widths[column] : width - 2);
      const tone = highlight.on && !cursor && !item.selected && item.group === undefined ? toneOf(item) : 0; // a csoportoknak saját színük van
      if (!tone) continue;
      screen.attr(tone);
      screen.colorize(starts[column], y, widths[column]);
    }

    if (miniStatus) this.#drawStatus(screen, x, width, height - 2, full);
  }

  /** A méret (ha elfér), a jogok és a tulajdonos. @param {Screen} screen @param {number[]} starts @param {number[]} widths @param {number} y @param {Item} item */
  #printRights(screen, starts, widths, y, item) {
    // A böngésző a helyi mappák fájljainak jogait nem árulja el, a pótlásukra írt számot ne higgye el senki.
    const unknown = isLocal(this.path) || isLocal(item.fullName) || (!item.mode && !item.owner && item.attributes === undefined);
    const texts = { Size: sizeCell(item, widths[1]), Rights: unknown ? "" : rightsText(item), Owner: item.owner ?? "" };
    this.#columns.forEach((column, i) => {
      if (column in texts) screen.printAt(starts[i], y, shorten(texts[/** @type {keyof typeof texts} */ (column)], widths[i]).padEnd(widths[i]));
    });
  }

  /** @param {Screen} screen @param {number} x @param {number} width @param {number} y @param {number[]} full */
  #drawStatus(screen, x, width, y, full) {
    const { count, bytes } = this.#selected;
    if (count) {
      screen.attr(SELECTED);
      const text = `${groupDigits(bytes)} byte${bytes === 1 ? "" : "s"} in ${count} selected file${count === 1 ? "" : "s"}`;
      printCentered(screen, x + width / 2, y, shorten(text, width - 4));
      return;
    }
    const item = this.currentItem;
    if (!item) return;
    screen.attr(NORMAL);
    screen.printAt(x + 1, y, shorten(item.fullName, full[0]));
    printDetails(screen, columnStarts(x, full), full, y, item);
  }

  /** Ctrl+Q: a másik panel aktuális fájlja, képe, vagy mappájának összesítése. @param {Screen} screen @param {number} x @param {number} width @param {number} height @param {Panel} other @param {Quick} quick */
  #drawView(screen, x, width, height, other, quick) {
    quick.viewer?.draw(screen, x + 1, 1, width - 2, height - 4);
    screen.attr(NORMAL);
    screen.printAt(x, height - 3, `╟${"─".repeat(width - 2)}╢`);
    const center = x + width / 2;
    if (quick.error) {
      printCentered(screen, center, 3, "Can't read the file");
      screen.attr(TITLE);
      printCentered(screen, center, 4, shorten(quick.error, width - 4));
      screen.attr(NORMAL);
    }
    if (quick.image) {
      const { width: w, height: h, pages, page } = quick.image;
      const size = pages ? ` Page ${page} of ${pages} ` : ` ${w} × ${h} `;
      printCentered(screen, center, height - 3, size);
    }
    const item = other.currentItem;
    if (!item) return;
    if (item.dir) this.#drawSummary(screen, center, width, item.fullName === ".." ? "" : item.fullName, quick.summary);
    const full = fullColumns(width);
    screen.printAt(x + 1, height - 2, shorten(item.fullName, full[0]));
    printDetails(screen, columnStarts(x, full), full, height - 2, item);
  }

  /** Egy mappa tartalmának összesítése. @param {Screen} screen @param {number} center @param {number} width @param {string} name @param {Summary | null} summary */
  #drawSummary(screen, center, width, name, summary) {
    printCentered(screen, center, 2, name ? "Directory" : "Parent directory");
    screen.attr(TITLE);
    if (name) printCentered(screen, center, 3, shorten(name, width - 4));
    if (!summary) return;
    const rows = [
      ["Files", groupDigits(summary.files)],
      ["Directories", groupDigits(summary.dirs)],
      ["Bytes", groupDigits(summary.bytes)],
      ["", humanSize(summary.bytes)],
    ];
    rows.forEach(([label, value], i) => {
      screen.attr(NORMAL);
      screen.printAt(center - 16, 5 + i, label);
      screen.attr(TITLE);
      screen.printAt(center + 16 - value.length, 5 + i, value);
    });
    screen.attr(NORMAL);
    if (!summary.done) printCentered(screen, center, 10, "Scanning…");
    else if (summary.denied) printCentered(screen, center, 10, `${summary.denied} director${summary.denied === 1 ? "y" : "ies"} could not be read`);
  }

  /** @param {Screen} screen @param {number} x @param {number} width @param {number} height @param {Panel} other */
  #drawInfo(screen, x, width, height, other) {
    const center = x + width / 2;
    const separator = `╟${"─".repeat(width - 2)}╢`;
    printCentered(screen, center, 1, `${NAME} ${VERSION}`);
    screen.printAt(x, 2, separator);
    screen.printAt(x, 10, separator);
    const info = this.info;
    if (!info) return;

    /** A páros indexű darabok sárgák. @param {number} y @param {string[]} parts */
    const line = (y, ...parts) => {
      let column = center - Math.floor((parts.join("").length + 1) / 2);
      parts.forEach((part, i) => {
        screen.attr(i % 2 ? NORMAL : TITLE);
        screen.printAt(column, y, part);
        column += part.length;
      });
    };
    if (info.network) {
      line(3, "", info.device === "ADB" ? "Android phone " : "Network connection ", shorten(info.mount.replace(/^net:/, ""), width - 24));
      line(4, "", shorten(info.network, width - 4));
    } else {
      line(3, groupDigits(info.memory), " Bytes Memory");
      line(4, groupDigits(info.memoryFree), " Bytes Free");
    }
    if (info.helper) line(2, "", "This computer: ", shorten(info.helper, width - 20));
    if (info.network && !info.total) {
      line(6, "", "The server doesn't tell the free space");
    } else if (info.local) {
      // A böngésző nem árulja el a helyi lemez méretét.
      line(5, "", "Local folder ", shorten(info.mount, width - 20));
      line(6, "", "on the computer running this browser");
    } else {
      if (!info.network) line(5, "", "Volume in drive ", shorten(info.mount, width - 34), ...(info.device ? [" is ", shorten(info.device, Math.max(12, width - 22 - info.mount.length))] : [" has no label"]));
      line(6, groupDigits(info.total), " total bytes on drive ", shorten(info.mount, width - 40));
      line(7, groupDigits(info.free), " bytes free on drive ", shorten(info.mount, width - 40));
    }
    if (other.kind === "files") {
      const { count, bytes } = other.#files;
      line(8, groupDigits(count), count === 1 ? " file uses " : " files use ", groupDigits(bytes), bytes === 1 ? " byte in" : " bytes in");
      line(9, "", placedPath(other.path, width - 4));
    }
    screen.attr(NORMAL);
    if (info.dirinfo === null) printCentered(screen, center, 12, "No `dirinfo' file in this directory");
    else info.dirinfo.split(/\r?\n/).slice(0, Math.max(0, height - 12)).forEach((text, i) =>
      screen.printAt(x + 2, 11 + i, text.replaceAll("\t", "    ").slice(0, width - 4)));
  }
}

/** @typedef {"Name" | "Size" | "Date" | "Time" | "Rights" | "Owner"} Column */

/** @type {Column[]} */
const FULL = ["Name", "Size", "Date", "Time"];
/** Az oszlop címére kattintva ez lesz a rendezés. @type {Partial<Record<Column, Sort>>} */
const SORT_OF = { Name: "name", Size: "size", Date: "time", Time: "time" };

/** @param {Item[]} items */
const sum = (items) => ({ count: items.length, bytes: items.reduce((total, item) => total + item.size, 0) });

/** A DOS-os 40 szélesnél 12/9/8/6, mint az eredetiben; szélesebb panelen a hely a névé. @param {number} width */
function fullColumns(width) {
  const size = width < 60 ? 9 : 12;
  return [width - 5 - size - 8 - 6, size, 8, 6];
}

/** Csupa név; 40 szélesnél 12/12/12 vagy 18/19. @param {number} width @param {number} count @returns {[Column[], number[]]} */
function nameColumns(width, count) {
  const room = width - 1 - count;
  const base = Math.floor(room / count);
  return [Array(count).fill("Name"), [...Array(count - 1).fill(base), room - (count - 1) * base]];
}

/** Keskeny panelen a méret csak az állapotsorban látszik. @param {number} width @returns {[Column[], number[]]} */
function rightsColumns(width) {
  if (width < 60) return [["Name", "Rights", "Owner"], [width - 4 - 9 - 13, 9, 13]];
  return [["Name", "Size", "Rights", "Owner"], [width - 5 - 12 - 9 - 17, 12, 9, 17]];
}

/** Mint az ls-ben: rwxr-xr-x; Windowson, ahol ilyen nincs, az attribútumok betűi. @param {Item} item */
export function rightsText({ mode, attributes }) {
  if (attributes !== undefined) return /** @type {const} */ ([[READONLY, "R"], [HIDDEN, "H"], [SYSTEM, "S"], [ARCHIVE, "A"]]).map(([bit, letter]) => (attributes & bit ? letter : "-")).join("");
  return [6, 3, 0].map((shift, i) => {
    const special = mode & (0o4000 >> i);
    const run = mode & (1 << shift);
    const mark = i < 2 ? "s" : "t";
    return `${mode & (4 << shift) ? "r" : "-"}${mode & (2 << shift) ? "w" : "-"}${special ? (run ? mark : mark.toUpperCase()) : run ? "x" : "-"}`;
  }).join("");
}

/** @param {number} x @param {number[]} widths */
const columnStarts = (x, widths) => widths.map((_, i) => x + 1 + i + widths.slice(0, i).reduce((a, b) => a + b, 0));

/** A legfeljebb 3 betűs kiterjesztés külön oszlopba kerül, a hosszabb a névvel együtt marad. @param {Item} item @param {number} width */
function nameCell(item, width) {
  if (item.ext && item.ext.length <= 3) return `${shorten(item.name, width - 4).padEnd(width - 4)} ${item.ext.padEnd(3)}`;
  return shorten(item.fullName, width).padEnd(width);
}

/** Méret, dátum, idő. @param {Screen} screen @param {number[]} starts @param {number[]} widths @param {number} y @param {Item} item */
function printDetails(screen, starts, widths, y, item) {
  screen.printAt(starts[1], y, sizeCell(item, widths[1]));
  // A helyi mappáknak nincs ideje; az üres marad.
  const known = item.date.getTime() !== 0;
  screen.printAt(starts[2], y, known ? formatDate(item.date) : " ".repeat(8));
  screen.printAt(starts[3], y, (known ? formatTime(item.date) : "").padStart(widths[3]));
}

/** @param {Item} item @param {number} width */
const sizeCell = (item, width) =>
  (item.dir && !item.sized ? (item.fullName === ".." ? "▶UP--DIR◀" : "▶SUB-DIR◀") : formatSize(item.size, width)).padStart(width);

/** @param {number} size @param {number} width */
function formatSize(size, width) {
  let text = String(size);
  for (const unit of ["K", "M", "G", "T"]) {
    if (text.length <= width) break;
    size = Math.floor(size / 1024);
    text = size + unit;
  }
  return text;
}

/** @param {Date} d */
const formatDate = (d) => [d.getFullYear() % 100, d.getMonth() + 1, d.getDate()].map((n) => String(n).padStart(2, "0")).join("-");

/** @param {Date} d */
const formatTime = (d) =>
  `${d.getHours() % 12 || 12}:${String(d.getMinutes()).padStart(2, "0")}${d.getHours() < 12 ? "a" : "p"}`;
