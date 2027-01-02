// @ts-check
import { loadFile, readPart, server, wholeFile } from "./api.js";
import { activePanel, app, ask, messageOf, otherPanel, panels, screen, showError, ui, withProgress } from "./app.js";
import { operation, refresh } from "./browsing.js";
import { writeText } from "./diff.js";
import { DiffView, sameBytes } from "./differ.js";
import { storeFile } from "./editor.js";
import { baseName, joinPath } from "./files.js";
import { ownerOf } from "./paths.js";
import { Permit } from "./permits.js";
import { showHelp } from "./settings.js";
import { humanSize, shorten } from "./text.js";
import { mayRead } from "./viewing.js";
/*
 * Shift+F3: két fájl összehasonlítása, és az eltérések átvétele.
 */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {import("./app.js").Overlay} Overlay */
/** @typedef {import("./panel.js").Panel} Panel */

const COMPARE_LIMIT = 32 << 20;

/** @type {Overlay} */
export const diffOverlay = {
  hasCursor: false, draw: () => {}, key: (key) => {
    if (!app.shownDiff) return;
    const { view, save } = app.shownDiff;
    const take = (/** @type {0 | 1} */ side) => {
      const refused = view.take(side);
      if (refused) void showError(refused);
    };
    if (["Escape", "F3", "F10"].includes(key)) void closeDiff();
    else if (key === "F1") void showHelp();
    else if (key === "F4") view.undo();
    else if (key === "F5") take(1);
    else if (key === "F6") take(0);
    else if (key === "F9") void save();
    else view.key(key);
  },
};

/** Az átvett eltérések mentés nélkül elvesznének. */
async function closeDiff() {
  const target = app.shownDiff;
  if (!target) return;
  if ([0, 1].some((side) => target.view.modified(side))) {
    const answer = await ask({ title: " Compare files ", buttons: ["Save", "Don't save", "Continue"], text: ["You've made changes since the last save."] });
    if (!answer || answer.button === 2) return;
    if (answer.button === 0 && !(await target.save())) return;
  }
  target.close();
}

/** A két kiválasztott fájl, a bal oldali elöl; ha nem egyértelmű, a kurzor alatti és a párja a másik panelen. @returns {[string, string] | null} */
function twoFiles() {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files") return null;
  const full = (/** @type {Panel} */ from, /** @type {Item} */ item) => joinPath(from.path, item.fullName);
  const selected = panel.operands.filter((item) => item.selected);
  if (selected.length > 1) return selected.length === 2 && !selected.some((item) => item.dir) ? [full(panel, selected[0]), full(panel, selected[1])] : null;
  const item = selected[0] ?? panel.currentItem;
  const other = otherPanel();
  if (!item || item.dir || !other.visible || other.kind !== "files") return null;
  const own = full(panel, item);
  const name = baseName(item.fullName).toLowerCase();
  const twins = other.items.filter((candidate) => !candidate.dir && full(other, candidate) !== own);
  const twin = twins.find((candidate) => baseName(candidate.fullName) === baseName(item.fullName)) ?? twins.find((candidate) => baseName(candidate.fullName).toLowerCase() === name)
    ?? twins.find((candidate) => candidate === other.currentItem);
  if (!twin) return null;
  return panel === panels[0] ? [own, full(other, twin)] : [full(other, twin), own];
}

/** Shift+F3. */
export async function compareTwo() {
  const files = twoFiles();
  if (!files) {
    return showError("Select two files in this panel, or put the cursor on one, when the other", "panel shows a file with the same name, or its cursor is on the other file.");
  }
  await compareFiles(...files);
}

/** Egy összehasonlítandó fájl; ha nem lehet beleírni, annak az okával. @param {string} path @param {AbortSignal} signal */
async function loadSide(path, signal) {
  try {
    const { data, time, size, writable } = await loadFile(path, signal);
    const locked = writable ? "" : server.readOnly && ownerOf(path) === "server" ? "The server is read-only." : `${shorten(baseName(path), 50)} is read-only.`;
    return { path, data, time, size, locked };
  } catch (error) {
    if (messageOf(error) !== "The file is too large") throw error; // csak a szerkesztőnek az
  }
  const { size } = await readPart(path, 0, 1);
  if (size > COMPARE_LIMIT) throw new Error(`${baseName(path)} is larger than ${humanSize(COMPARE_LIMIT)}`);
  return { path, data: await wholeFile(path, signal), time: "", size: "", locked: `${shorten(baseName(path), 40)} is too large to change it here.` };
}

/**
 * Akkor tér vissza, amikor bezárták. @param {string} left @param {string} right
 * @returns {Promise<{ same: boolean, saved: ({ time: string, size: string } | null)[] } | void>} ha mentett: egyforma lett-e a kettő, és a megváltozott oldalak
 */
export async function compareFiles(left, right) {
  const title = " Compare files ";
  for (const path of [left, right]) if (!(await mayRead(path))) return;
  let files;
  try {
    files = await withProgress(title, async (say, signal) => {
      say("Reading the files", left);
      const loaded = await Promise.all([left, right].map((path) => loadSide(path, signal)));
      signal.throwIfAborted();
      return loaded;
    });
  } catch (error) {
    return void (await showError("Can't compare the files", messageOf(error)));
  }
  if (!files) return;
  const names = [left, right].map((path) => shorten(path, 64));
  if (sameBytes(files[0].data, files[1].data)) return void (await ask({ title, text: ["The two files are the same:", ...names], buttons: [" Ok "] }));
  const view = new DiffView(files[0], files[1]);
  if (view.isText && !view.count) {
    return void (await ask({ title, text: ["Every line is the same, only the line ends or the encoding differ:", ...names.map((name, i) => `${shorten(name, 40)}${view.tags[i]}`)], buttons: [" Ok "] }));
  }
  view.first();
  const { marks } = operation();
  /** @type {({ time: string, size: string } | null)[]} */
  const saved = [null, null];
  let saving = false;
  const permit = new Permit("edit");
  const save = async () => {
    if (saving) return false;
    saving = true;
    try {
      for (const side of [0, 1]) {
        if (!view.modified(side)) continue;
        const { path, time, size } = files[side];
        let text = /** @type {import("./diff.js").Text} */ (view.text(side));
        if (!writeText(text)) {
          const answer = await ask({ title, error: true, buttons: ["Save as UTF-8", "Cancel"], text: ["Some characters can't be written", "in the windows-1250 encoding of", names[side]] });
          if (answer?.button !== 0) return false;
          text = { ...text, encoding: "UTF-8" };
        }
        const data = /** @type {Uint8Array} */ (writeText(text));
        const result = await storeFile(ui, title, path, data, time, size, permit);
        if (!result) return false;
        Object.assign(files[side], result, { data });
        saved[side] = result;
        view.markSaved(side, text);
        screen.invalidate();
      }
      return true;
    } finally {
      saving = false;
    }
  };
  await new Promise((resolve) => {
    app.shownDiff = { view, save, close: () => resolve(null) };
    app.overlay = diffOverlay;
    screen.invalidate();
  });
  void permit.end();
  app.shownDiff = null;
  app.overlay = null;
  screen.invalidate();
  if (!saved.some(Boolean)) return;
  await refresh(activePanel(), activePanel().currentItem?.fullName, marks);
  return { same: sameBytes(files[0].data, files[1].data), saved };
}
