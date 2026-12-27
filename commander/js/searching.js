// @ts-check
import { activePanel, app, ask, askForm, keyFor, messageOf, saveState, screen, showError, state } from "./app.js";
import { open, rereadResults, showPanel, showResults, showResultsOnly } from "./browsing.js";
import { baseName, dirName, isLocal, isNetwork, makeItem, prefixOf, TEMP } from "./files.js";
import { FindWindow } from "./finder.js";
import { shorten } from "./text.js";
/*
 * Alt+F7: keresés, és az azonos fájlok.
 */
/** @typedef {import("./files.js").Item} Item */

let findQuery = { mask: "*.*", text: "", more: false, exclude: "", depth: "", minSize: "", maxSize: "", after: "", before: "", case: false, word: false, regex: false, without: false, selected: false, archives: false };
/** A legutóbbi duplikátumkeresés. */
let duplicateQuery = { mask: "*.*", exclude: "", minSize: "", maxSize: "", depth: "", selected: false };

// ------------------------------------------------------------------ Kereső

/** "20K", "1.5M" → bájt; üres: undefined. @param {string} text */
function parseSize(text) {
  if (!text.trim()) return undefined;
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([KMGT]?)B?\s*$/i.exec(text);
  if (!match) throw new Error(`Wrong size: ${text}`);
  return Math.round(Number(match[1].replace(",", ".")) * 1024 ** " KMGT".indexOf(match[2].toUpperCase() || " "));
}

/** "2026-12-24", "2026-12-24 18:30", vagy "7d": ennyivel ezelőtt (h, d, w, m, y). Másodpercben. @param {string} text @param {boolean} end a megadott nap vége */
function parseWhen(text, end) {
  if (!text.trim()) return undefined;
  const ago = /^\s*(\d+)\s*([hdwmy])\s*$/i.exec(text);
  const date = new Date();
  if (ago) {
    const count = Number(ago[1]);
    const unit = ago[2].toLowerCase();
    if (unit === "h") date.setHours(date.getHours() - count);
    else if (unit === "m") date.setMonth(date.getMonth() - count);
    else if (unit === "y") date.setFullYear(date.getFullYear() - count);
    else date.setDate(date.getDate() - count * (unit === "w" ? 7 : 1));
    return Math.floor(date.getTime() / 1000);
  }
  const match = /^\s*(\d{4})[-.](\d\d?)[-.](\d\d?)\.?(?:\s+(\d\d?):(\d\d))?\s*$/.exec(text);
  const [year, month, day] = match?.slice(1, 4).map(Number) ?? [];
  const exact = new Date(year, month - 1, day, Number(match?.[4] ?? (end ? 23 : 0)), Number(match?.[5] ?? (end ? 59 : 0)), end ? 59 : 0);
  if (!match || exact.getMonth() !== month - 1 || exact.getDate() !== day) throw new Error(`Wrong date: ${text}`);
  return Math.floor(exact.getTime() / 1000);
}

/** A mentett keresés rövid leírása a listában. @param {Record<string, any>} query */
const describeQuery = (query) => [query.mask, query.text && `"${query.text}"`, query.more && "more options"].filter(Boolean).join("  ");

/**
 * A névvel elmentett beállítások listája: Enter a választott, Ins a mostani elmentése, Del törlés.
 * @template {Record<string, any>} T
 * @param {"find" | "rename"} kind @param {string} what @param {T} current @param {(values: T) => string} describe
 * @returns {Promise<T>} a választott beállítás, vagy ha nem választottak, a mostani
 */
export async function choosePreset(kind, what, current, describe) {
  let at = 0;
  for (;;) {
    const saved = state.presets[kind];
    const names = Object.keys(saved).sort((a, b) => a.localeCompare(b));
    const width = Math.min(24, Math.max(0, ...names.map((name) => name.length)));
    const result = await ask({
      title: ` Saved ${what} `, text: ["Enter Use   Ins Save the present one   Del Remove"],
      list: [...names.map((name) => `${shorten(name, width).padEnd(width)}  ${shorten(describe({ ...current, ...saved[name] }), 36)}`), "+  Save the present one..."],
      selected: Math.min(at, names.length), keys: ["Insert", "+", "Delete"],
    });
    if (!result) return current;
    at = result.button;
    const chosen = names[at];
    if (result.key === "Delete") {
      if (chosen === undefined) continue;
      const answer = await ask({ title: ` Saved ${what} `, text: [`Remove "${chosen}" from the list?`], buttons: ["Remove", "Cancel"] });
      if (answer?.button === 0) delete saved[chosen];
      saveState();
    } else if (result.key || chosen === undefined) {
      const typed = await ask({ title: ` Saved ${what} `, text: ["Save it under the name".padEnd(40)], input: { value: chosen ?? "", width: 40 } });
      const name = typed?.value.trim();
      if (!name) continue;
      if (Object.hasOwn(saved, name)) {
        const answer = await ask({ title: ` Saved ${what} `, text: [`"${name}" exists already.`], buttons: ["Replace", "Cancel"] });
        if (answer?.button !== 0) continue;
      }
      state.presets[kind] = { ...saved, [name]: { ...current } };
      at = Object.keys(state.presets[kind]).sort((a, b) => a.localeCompare(b)).indexOf(name);
      saveState();
    } else return sameShape(saved[chosen], current);
  }
}

/** Csak az ismert mezők, a megszokott típussal: a beállításfájl kézzel is átírható. @template {Record<string, any>} T @param {Record<string, any>} values @param {T} pattern @returns {T} */
const sameShape = (values, pattern) => /** @type {T} */ (Object.fromEntries(Object.entries(pattern).map(([name, value]) => [name, typeof values?.[name] === typeof value ? values[name] : value])));

/** A további feltételek; csak az kerül bele, amit megadtak. @param {typeof findQuery} query @param {string[]} selected @returns {import("./api.js").FindOptions} */
function findOptions(query, selected) {
  if (!query.more) return {};
  const depth = query.depth.trim();
  if (depth && !/^\d+$/.test(depth)) throw new Error(`Wrong number of levels: ${depth}`);
  const flag = (/** @type {boolean} */ on) => (on && query.text ? true : undefined);
  const all = {
    exclude: query.exclude.trim() || undefined, depth: depth ? Number(depth) : undefined,
    minSize: parseSize(query.minSize), maxSize: parseSize(query.maxSize),
    after: parseWhen(query.after, false), before: parseWhen(query.before, true),
    case: flag(query.case), word: flag(query.word), regex: flag(query.regex), without: flag(query.without),
    only: query.selected && selected.length ? selected : undefined,
    archives: query.archives || undefined,
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

/** Alt+F7: a keresés feltételei, aztán a találatok ablaka. */
export async function findFile() {
  const panel = activePanel();
  if (panel.path === TEMP) return void showResultsOnly();
  // A találatok közül választva nincs értelme: azok nem a keresés mappájában vannak.
  const selected = panel.results ? [] : panel.items.filter((item) => item.selected).map((item) => item.fullName);
  const old = findQuery;
  /** @type {(name: "mask" | "text" | "exclude" | "depth" | "minSize" | "maxSize" | "after" | "before", width: number) => import("./form.js").Field} */
  const input = (name, width) => ({ type: "input", name, value: old[name], width });
  const label = (/** @type {string} */ text) => ({ type: /** @type {const} */ ("label"), text });
  const check = (/** @type {"case" | "word" | "regex" | "without" | "selected" | "archives"} */ name, /** @type {string} */ text) =>
    ({ type: /** @type {const} */ ("check"), name, text, value: old[name] });
  const result = await askForm({
    title: " Find File ", colors: "config", minWidth: 60,
    rows: [
      [label("File name:  "), input("mask", 44)],
      [label("Containing: "), input("text", 44)],
      ...(old.more ? [
        [check("case", "match caSe"), check("word", "whole Word")],
        [check("regex", "reGular expression"), check("without", "files Not containing it")],
        [label("─")],
        [label("Leave out:  "), input("exclude", 44)],
        [label("Size from:  "), input("minSize", 10), label("to"), input("maxSize", 10), label("(20K, 5M)")],
        [label("Date from:  "), input("after", 16), label("to"), input("before", 16)],
        [label("            (2026-12-24, or 7d: 7 days ago; h d w m y)")],
        [label("Levels down:"), input("depth", 4), label("(0: only this directory)")],
        ...(isLocal(panel.path) ? [] : [[check("archives", "search in Archives too (zip, 7z, rar, tar...)")]]),
        ...(selected.length ? [[check("selected", `only in the selected Items (${selected.length})`)]] : []),
        [label("─")],
      ] : []),
      [label(`Search in:  ${shorten(panel.path, 44)}`)],
      ...(isNetwork(panel.path) ? [[label("Searching for text here is slow: every file is downloaded.")]] : []),
      [label("─")],
      [{ type: "button", text: "[ Find ]", id: "find" }, { type: "button", text: old.more ? "[ Less options ]" : "[ More options ]", id: "more" },
        { type: "button", text: "[ saVed ]", id: "saved" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  findQuery = { ...old, ...result.values };
  findQuery.mask = findQuery.mask.trim() || "*.*";
  if (result.id === "more") {
    findQuery.more = !old.more;
    return findFile();
  }
  if (result.id === "saved") {
    const { selected: _, ...conditions } = findQuery; // a kijelölés csak itt és most érvényes
    findQuery = { ...findQuery, ...(await choosePreset("find", "searches", conditions, describeQuery)) };
    return findFile();
  }
  let options;
  try {
    options = findOptions({ ...findQuery, archives: findQuery.archives && !isLocal(panel.path) }, selected);
  } catch (error) {
    await showError(messageOf(error));
    return findFile();
  }
  const { mask, text } = findQuery;
  const path = panel.path;
  const { choice, found, all } = await showFound({ action: "findfiles", title: " Find File ", path, mask, text, options });
  if (choice === "new") return findFile();
  if (choice === "quit" || !found) return;
  panel.kind = "files";
  showPanel(panel);
  if (choice === "goto") return void (await open(panel, dirName(found.path), baseName(found.path)));
  const select = found.path.slice(prefixOf(path).length);
  showResults(panel, path, foundItems(path, all), { label: `Found: ${mask}${text ? ` "${shorten(text, 20)}"` : ""} in ${path}` }, select);
  if (all.some((item) => item.time === undefined)) await rereadResults(panel, select); // régi segédprogram: a többi adat a mappákból
}

/**
 * A találatok ablaka, amíg a felhasználó nem választ.
 * @param {import("./finder.js").Query} query
 * @returns {Promise<{ choice: import("./finder.js").Choice, found: import("./finder.js").Found | undefined, all: import("./finder.js").Found[] }>}
 */
const showFound = (query) => new Promise((resolve) => {
  const window = new FindWindow(query, () => screen.invalidate(), (choice, found) => {
    app.overlay = null;
    resolve({ choice, found, all: window.found });
    screen.invalidate();
  });
  app.overlay = window;
});

/** @param {string} path a keresés mappája @param {import("./finder.js").Found[]} found */
export const foundItems = (path, found) => found.map((item, order) => makeItem({
  name: item.path.slice(prefixOf(path).length), dir: item.dir, size: item.size ?? 0, time: item.time ?? 0, mode: item.mode ?? 0, attributes: item.attributes, group: item.group,
}, order));

/** Commands / find dUplicates: azonos tartalmú fájlok a mappában és az almappáiban. */
export async function findDuplicates() {
  const panel = activePanel();
  if (panel.path === TEMP) return void showResultsOnly();
  const { path } = panel;
  const selected = panel.results ? [] : panel.items.filter((item) => item.selected).map((item) => item.fullName);
  const old = duplicateQuery;
  /** @type {(name: "mask" | "exclude" | "minSize" | "maxSize" | "depth", width: number) => import("./form.js").Field} */
  const input = (name, width) => ({ type: "input", name, value: old[name], width });
  const label = (/** @type {string} */ text) => ({ type: /** @type {const} */ ("label"), text });
  const result = await askForm({
    title: " Find duplicates ", colors: "config", minWidth: 60,
    rows: [
      [label("File name:  "), input("mask", 44)],
      [label("Leave out:  "), input("exclude", 44)],
      [label("Size from:  "), input("minSize", 10), label("to"), input("maxSize", 10), label("(20K, 5M)")],
      [label("Levels down:"), input("depth", 4), label("(0: only this directory)")],
      ...(selected.length ? [[{ type: /** @type {const} */ ("check"), name: "selected", text: `only in the selected Items (${selected.length})`, value: old.selected }]] : []),
      [label(`Search in:  ${shorten(path, 44)}`)],
      [label("Files are the same if all of their content is.")],
      ...(isNetwork(path) ? [[label("This is slow here: files of the same size are downloaded.")]] : []),
      [label("─")],
      [{ type: "button", text: "[ Find ]", id: "find" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  duplicateQuery = { ...old, ...result.values };
  duplicateQuery.mask = duplicateQuery.mask.trim() || "*.*";
  let options;
  try {
    options = findOptions({ ...findQuery, ...duplicateQuery, more: true, after: "", before: "", case: false, word: false, regex: false, without: false, archives: false }, selected);
  } catch (error) {
    await showError(messageOf(error));
    return findDuplicates();
  }
  const { choice, found, all } = await showFound({ action: "duplicates", title: " Find duplicates ", path, mask: duplicateQuery.mask, text: "", options });
  if (choice === "new") return findDuplicates();
  if (choice === "quit" || !found) return;
  panel.kind = "files";
  showPanel(panel);
  if (choice === "goto") return void (await open(panel, dirName(found.path), baseName(found.path)));
  showResults(panel, path, foundItems(path, all), { label: `Duplicates in ${path}`, groups: true }, found.path.slice(prefixOf(path).length));
  await markCopies();
}

/** Az azonos fájlok közül csoportonként egy kivételével mindet kijelöli. */
export async function markCopies() {
  const panel = activePanel();
  if (!panel.results?.groups) return void showError(`First find the duplicates (${keyFor("F9")}, Commands),`, "and put them into the panel.");
  const result = await askForm({
    title: " Select copies ", colors: "config", minWidth: 50,
    rows: [
      [{ type: "label", text: "Of each group select all but one. Keep:" }],
      ...[["newest", "the Newest"], ["oldest", "the Oldest"], ["short", "the one with the Shortest path"], ["first", "the First in the list"]].map(([value, text], i) =>
        [{ type: /** @type {const} */ ("radio"), name: "keep", text, value, checked: i === 0 }]),
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Select ]", id: "select" }, { type: "button", text: "[ Don't select ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  /** @type {Record<string, (a: Item, b: Item) => number>} */
  const better = {
    newest: (a, b) => b.date.getTime() - a.date.getTime(),
    oldest: (a, b) => a.date.getTime() - b.date.getTime(),
    short: (a, b) => a.fullName.length - b.fullName.length,
    first: () => 0,
  };
  panel.markCopies(better[String(result.values.keep)]);
  screen.invalidate();
}
