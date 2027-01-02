// @ts-check
import { server } from "./api.js";
import { activePanel, app, ask, otherPanel, screen, showError, showReadOnly, ui } from "./app.js";
import { listFolders, operation, refresh } from "./browsing.js";
import { Editor } from "./editor.js";
import { archiveOf, baseName, isLocal, isNetwork, joinPath, TEMP } from "./files.js";
import { NameField } from "./namefield.js";
import { renameSteps } from "./operations.js";
import { ownerOf } from "./paths.js";
import { checkNames, follow, isTemporary, PLAIN, planSteps, reversed, sourceOf } from "./rename.js";
import { RenameWindow } from "./renamer.js";
import { choosePreset } from "./searching.js";
import { shorten } from "./text.js";
/*
 * Ctrl+M: több fájl átnevezése egyszerre, és a visszavonása. Shift+F6: egyé, helyben.
 */
/** @typedef {import("./panel.js").Panel} Panel */

/** Az utolsó csoportos átnevezés lépései, a visszavonáshoz. */
const RENAMED_KEY = "commander-renamed";
/** @returns {import("./rename.js").Step[]} */
function lastRenamed() {
  try {
    return JSON.parse(localStorage.getItem(RENAMED_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/** Ctrl+M: csoportos átnevezés, a Total Commander mintájára. */
export async function multiRename() {
  const { panel, items } = operation();
  const undo = lastRenamed();
  if (!items.length) return;
  const base = panel.path;
  const sources = items.map((item) => sourceOf(item, base));
  const system = systemOf(base, items);
  const { windows } = system;
  const existing = listFolders(base, new Set(sources.map(({ folder }) => folder))).then((folders) => new Map([...folders].map(([folder, listed]) => {
    if (!listed) throw new Error("Can't read the directory");
    return [folder, [...listed.keys()].filter((name) => name !== "..")];
  })));
  existing.catch(() => {});
  let current = { ...PLAIN, digits: String(items.length).length };
  /** @type {string[] | null} */
  let edited = null;
  for (;;) {
    /** @type {RenameWindow} */
    let window;
    const choice = await new Promise((resolve) => {
      window = new RenameWindow(sources, current, {
        windows, undo: undo.length, existing, rows: () => screen.rows, pathOf: ({ item }) => joinPath(base, item.fullName),
      }, () => screen.invalidate(), (chosen) => {
        app.overlay = null;
        resolve(chosen);
        screen.invalidate();
      });
      if (edited) window.setEdited(edited);
      app.overlay = window;
      screen.invalidate();
    });
    // @ts-ignore a Promise törzse azonnal lefut
    const { rows, rules } = window;
    current = rules;
    if (choice === null) return;
    if (choice === "undo") {
      if (await undoRename(panel, undo)) return;
      continue;
    }
    if (choice === "saved") {
      current = await choosePreset("rename", "templates", current, (values) => `${values.name}.${values.ext}${values.find ? `  ${values.find} → ${values.replace}` : ""}`);
      edited = null;
      continue;
    }
    if (choice === "text") {
      edited = (await editNames(rows.map((row) => row.to))) ?? edited;
      continue;
    }
    const steps = planSteps(base, sources, rows, system);
    return void (await runRename(panel, " Multi-rename ", steps));
  }
}

/** Milyen nevek lehetnek ott. @param {string} base @param {import("./files.js").Item[]} items */
function systemOf(base, items) {
  const places = base === TEMP ? items.map((item) => item.fullName) : [base];
  return { windows: places.some((path) => /^pc:\/[A-Z]:/.test(path) && !archiveOf(path)), recase: places.some((path) => isLocal(path) || isNetwork(path)) };
}

/** Shift+F6: a kurzor alatti fájl neve a panelben írható át; ha több fájl van kijelölve, a csoportos átnevezés jön. */
export async function renameHere() {
  const panel = activePanel();
  if (panel.items.filter((item) => item.selected).length > 1) return multiRename();
  const item = panel.currentItem;
  if (!item || item.fullName === "..") return;
  const base = panel.path;
  if (server.readOnly && ownerOf(joinPath(base, item.fullName)) === "server") return void showReadOnly();
  const source = sourceOf(item, base);
  const from = baseName(item.fullName);
  const system = systemOf(base, [item]);
  // A keresés találatai több mappából valók: ott csak az átnevezés maga derítheti ki, hogy van-e már ilyen.
  const existing = new Map(panel.results ? [] : [[source.folder, panel.allItems.map(({ fullName }) => fullName)]]);
  let name = from;
  let marked = [...source.name].length; // a kiterjesztés nélkül
  for (;;) {
    const typed = /** @type {string | null} */ (await new Promise((resolve) => {
      app.overlay = new NameField(name, marked, () => panel.namePlace, resolve);
      screen.invalidate();
    }));
    app.overlay = null;
    screen.invalidate();
    if (!typed || typed === from) return;
    const row = { from, to: typed, note: "", bad: false };
    checkNames([source], [row], existing, system);
    if (!row.bad) return void (await runRename(panel, " Rename ", planSteps(base, [source], [row], system), false));
    await showError("Can't rename the file to", shorten(typed, 64), row.note);
    name = typed;
    marked = 0;
  }
}

/**
 * Végrehajtja, és megjegyzi a visszavonáshoz.
 * @param {Panel} panel @param {string} title @param {import("./rename.js").Step[]} steps @param {boolean} [undo] false: a visszavonás az előzőé marad
 */
async function runRename(panel, title, steps, undo = true) {
  const done = await renameSteps(ui, title, steps);
  if (undo && done.length) localStorage.setItem(RENAMED_KEY, JSON.stringify(reversed(done)));
  const current = panel.currentItem?.fullName;
  const now = current && current !== ".." ? follow(joinPath(panel.path, current), done) : "";
  const other = otherPanel(panel);
  const otherPath = follow(other.path, done); // ha a másik panel egy átnevezett mappában áll
  await refresh(panel, panel.results || !now ? current : baseName(now), undefined, otherPath !== other.path ? otherPath : undefined, done);
}

/** @param {Panel} panel @param {import("./rename.js").Step[]} steps @returns {Promise<boolean>} */
async function undoRename(panel, steps) {
  const names = steps.filter(({ from }) => !isTemporary(from));
  const answer = await ask({
    title: " Undo rename ", buttons: [" Undo ", "Cancel"],
    text: [`Rename ${names.length} ${names.length === 1 ? "file" : "files"} back?`,
      ...names.slice(0, 5).map(({ from, to }) => shorten(isTemporary(to) ? from : `${from} → ${baseName(to)}`, 70)), ...(names.length > 5 ? ["..."] : [])],
  });
  if (answer?.button !== 0) return false;
  await runRename(panel, " Undo rename ", steps);
  return true;
}

/** Az új nevek a szerkesztőben, soronként egy. @param {string[]} names @returns {Promise<string[] | null>} null, ha nem mentették */
async function editNames(names) {
  let text = names;
  for (;;) {
    const saved = /** @type {string[] | null} */ (await new Promise((resolve) => {
      let lines = /** @type {string[] | null} */ (null);
      const next = new Editor("New names, one in each line (F2 or F10 keeps them)", { ask });
      next.lines = [...text];
      next.owner = { save: (kept) => { lines = kept; }, close: () => resolve(lines) };
      app.editor = next;
      screen.invalidate();
    }));
    if (!saved) return null;
    while (saved.length > names.length && saved[saved.length - 1] === "") saved.pop();
    if (saved.length === names.length) return saved;
    text = saved;
    const answer = await ask({
      title: " Multi-rename ", error: true, buttons: ["Continue editing", "Cancel"],
      text: [`There are ${saved.length} lines for ${names.length} files.`, "Every file needs exactly one line."],
    });
    if (answer?.button !== 0) return null;
  }
}
