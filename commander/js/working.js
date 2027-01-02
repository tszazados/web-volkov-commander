// @ts-check
import { call, server, stream } from "./api.js";
import { activePanel, app, ask, askForm, messageOf, otherPanel, panels, screen, showError, showReadOnly, tasks, ui } from "./app.js";
import { collect, operation, realPath, refresh, refreshQuietly, showResultsOnly, sizeRequests, survivor } from "./browsing.js";
import { PermitNeeded } from "./connection.js";
import { Dialog } from "./dialog.js";
import { ARCHIVE, archiveOf, baseName, canCreateArchive, dirName, HIDDEN, isInside, isLocal, joinPath, prefixOf, READONLY, SYSTEM, TEMP } from "./files.js";
import { copyOrMove, makeDirectory, packFiles } from "./operations.js";
import { ownerOf } from "./paths.js";
import { Permit, stillOpen, withPermit } from "./permits.js";
import { TasksWindow } from "./tasks.js";
import { groupDigits, shorten } from "./text.js";
/*
 * Fájlműveletek: másolás, áthelyezés, tömörítés, új mappa, jellemzők, méretek, és a háttérben futók.
 */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {import("./panel.js").Panel} Panel */

/** Amelyik mappát épp számoljuk. */
const measuring = new Set();

// ------------------------------------------------------------------ Fájlműveletek

/**
 * Egy művelet, amit a felhasználó a háttérbe is küldhet. Ott a panelek a végén maguktól frissülnek.
 * @template {boolean | import("./operations.js").Transferred | null} T
 * @param {Panel} panel @param {boolean} unmark a háttérbe kerülve a fájlok már ne maradjanak kijelölve
 * @param {(ui: import("./operations.js").Ui) => Promise<T>} run
 * @returns {Promise<T | null>} null, ha el sem kezdődött, vagy ha a háttérben fejeződött be
 */
export async function perform(panel, unmark, run) {
  const task = tasks.begin(() => {
    if (unmark) panel.clearSelection();
  });
  try {
    const result = await run(task.ui);
    const { done, moved } = typeof result === "boolean" || !result ? { done: result === true, moved: [] } : result;
    task.finish(done);
    if (!task.background) return result;
    await refreshQuietly(moved, done);
  } catch (error) {
    task.finish(false, messageOf(error));
    if (!task.background) throw error;
    await refreshQuietly();
  }
  return null;
}

/** Shift+F2: a háttérben futó műveletek; itt lehet a kérdéseikre válaszolni, és leállítani őket. */
export async function backgroundJobs() {
  /** @type {import("./tasks.js").Task | null} */
  let current = null;
  for (;;) {
    const choice = await new Promise((/** @type {ConstructorParameters<typeof TasksWindow>[2]} */ resolve) => {
      app.overlay = new TasksWindow(tasks, current, resolve);
      screen.invalidate();
    });
    app.overlay = null;
    screen.invalidate();
    if (!choice) return tasks.tidy();
    current = choice.task;
    if (choice.action === "show") return void current.show?.();
    if (choice.action === "answer") await current.answer();
    else {
      const answer = await ask({ title: " Background jobs ", error: true, buttons: ["Stop it", "Cancel"], text: ["Do you wish to stop this?", shorten(current.label, 64)] });
      if (answer?.button === 0 && !current.finished) current.stop();
      await new Promise((resolve) => setTimeout(resolve)); // hogy a lista már az új állapotot mutassa
    }
  }
}

export async function copy(one = false) {
  const { panel, items, marks } = operation(one);
  if (!items.length) return;
  if (otherPanel(panel).path === TEMP && panel.path !== TEMP) return collect(panel, items);
  const result = await perform(panel, !one, (hooks) => copyOrMove(hooks, "copy", panel.path, items, realPath(otherPanel(panel))));
  if (result) await refresh(panel, panel.currentItem?.fullName, result.done && !one ? undefined : marks);
}

/** Shift+F5: a fájlok egy tömörített fájlba, alapból a másik panel mappájába. */
export async function pack() {
  const { panel, items, marks } = operation();
  if (!items.length) return;
  const other = otherPanel(panel);
  const folder = other.visible && other.path !== TEMP && !isLocal(other.path) && !archiveOf(other.path) ? other.path : realPath(panel);
  const name = items.length === 1 ? baseName(items[0].dir ? items[0].fullName : items[0].name) : (panel.path !== TEMP && baseName(panel.path)) || "files";
  const result = await perform(panel, true, (hooks) => packFiles(hooks, panel.path, items, joinPath(folder, `${name}.zip`), canCreateArchive));
  if (result) await refresh(panel, panel.currentItem?.fullName, result.done ? undefined : marks);
}

/** F6; Ctrl+F6-ra csak a kurzor alatti fájl, a saját nevét felkínálva. @param {boolean} [rename] */
export async function move(rename = false) {
  const { panel, items: operands, names, marks } = operation();
  const current = panel.currentItem;
  const items = rename && operands.length && current && current.fullName !== ".." ? [current] : rename ? [] : operands;
  if (!items.length) return;
  const other = otherPanel(panel);
  if (!rename && other.path === TEMP && panel.path !== TEMP) return collect(panel, items);
  if (server.readOnly && items.some((item) => ownerOf(joinPath(panel.path, item.fullName)) === "server")) return void showReadOnly(); // a másolás után derülne ki
  const result = await perform(panel, !rename, (hooks) => copyOrMove(hooks, "move", panel.path, items, rename ? items[0].fullName : realPath(other)));
  if (!result) return;

  // Ha helyben kapott új nevet, a kurzor vele megy.
  const { done, entries: [first] } = result;
  const renamed = items.length === 1 && first.to === joinPath(panel.path, baseName(first.to ?? ""));
  const select = !done || panel.results ? current?.fullName : renamed ? baseName(first.to ?? "") : survivor(panel, rename ? new Set([items[0].fullName]) : names);
  // Ha a másik panel az áthelyezett mappában állt, kövesse.
  const around = done ? result.entries.find((entry) => entry.dir && entry.to && isInside(other.path, entry.from)) : undefined;
  await refresh(panel, select, done ? undefined : marks, around && around.to + other.path.slice(around.from.length), result.moved);
}

export async function createDirectory() {
  const panel = activePanel();
  if (panel.kind !== "files") return;
  if (panel.results) return void showResultsOnly();
  const path = await makeDirectory(ui, panel.path);
  if (!path) return;
  const base = prefixOf(panel.path);
  const name = path.startsWith(base) ? path.slice(base.length).split("/")[0] : panel.currentItem?.fullName;
  await refresh(panel, name);
}

/** Ctrl+A: jogok (Windowson a négy attribútum) és módosítási idő; ami a fájlokon eltérő, és nem nyúlnak hozzá, marad. */
export async function attributes() {
  const { panel, items, marks } = operation();
  if (!items.length) return;
  if (items.some((item) => isLocal(joinPath(panel.path, item.fullName)))) return showError("Attributes can't be changed on a local drive");
  const first = items[0];
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const date = `${first.date.getFullYear()}-${pad(first.date.getMonth() + 1)}-${pad(first.date.getDate())}`;
  const time = `${pad(first.date.getHours())}:${pad(first.date.getMinutes())}:${pad(first.date.getSeconds())}`;
  const windows = first.attributes !== undefined;
  if (items.some((item) => (item.attributes !== undefined) !== windows)) return showError("These files have different kinds of attributes.", "Select only the ones on Windows, or only the others.");
  const bitsOf = (/** @type {Item} */ item) => (windows ? item.attributes ?? 0 : item.mode);
  const check = (/** @type {number} */ mask, /** @type {string} */ text) => {
    const value = (bitsOf(first) & mask) !== 0;
    return { type: /** @type {const} */ ("check"), name: `bit${mask}`, text, value, mixed: items.some((item) => ((bitsOf(item) & mask) !== 0) !== value) };
  };
  /** @param {string} who @param {number} shift @returns {import("./form.js").Field[]} */
  const row = (who, shift) => [
    { type: "label", text: who.padEnd(8) },
    check(4 << shift, "Read"), check(2 << shift, "Write"), check(1 << shift, items.length === 1 && first.dir ? "Enter" : "Execute"),
  ];
  const what = items.length === 1 ? shorten(first.fullName, 50) : `${items.length} files`;
  const result = await askForm({
    title: " Attributes ",
    rows: [
      [{ type: "label", text: `Change the attributes of ${what}` }],
      [{ type: "label", text: "─" }],
      ...(windows
        ? [[check(READONLY, "Read-only"), check(HIDDEN, "Hidden")], [check(ARCHIVE, "Archive"), check(SYSTEM, "System")]]
        : [row("Owner", 6), row("Group", 3), row("Others", 0)]),
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Date" }, { type: "input", name: "date", value: date, width: 10 },
        { type: "label", text: "Time" }, { type: "input", name: "time", value: time, width: 8 }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Set ]", id: "set" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  let set = 0;
  let clear = 0;
  for (const mask of windows ? [READONLY, HIDDEN, SYSTEM, ARCHIVE] : [256, 128, 64, 32, 16, 8, 4, 2, 1]) {
    const value = result.values[`bit${mask}`];
    if (value) set |= mask;
    else if (value === false) clear |= mask;
  }
  let stamp = "";
  if (result.values.date !== date || result.values.time !== time) {
    const parsed = new Date(`${result.values.date}T${result.values.time}`);
    if (Number.isNaN(parsed.getTime())) return showError("Can't set the attributes.", "Illegal date or time.");
    stamp = String(Math.floor(parsed.getTime() / 1000));
  }
  const permit = new Permit("attributes");
  try {
    /** @type {Map<string, string[]>} a találatoknál mappánként egy kérés */
    const folders = new Map();
    for (const { fullName } of items) {
      const folder = fullName.includes("/") ? dirName(joinPath(panel.path, fullName)) : panel.path;
      folders.set(folder, [...(folders.get(folder) ?? []), baseName(fullName)]);
    }
    const errors = await withPermit(ui, " Attributes ", permit, ["Can't set attributes"], async () => {
      /** @type {string[]} */
      const found = [];
      let denied = false;
      for (const [path, names] of folders) {
        const answer = await call({ action: "attributes", path, data: JSON.stringify(names), ...(windows ? { set: 0, clear: 0, fileset: set, fileclear: clear } : { set, clear }), time: stamp, ...permit.params(path) });
        found.push(...answer.errors);
        denied ||= answer.permit === true;
      }
      if (denied) throw new PermitNeeded(found[0] + (found.length > 1 ? ` (and ${found.length - 1} more)` : ""));
      return found;
    });
    if (errors?.length) await showError("Can't set attributes", ...errors.slice(0, 8));
  } catch (error) {
    await showError("Can't set attributes", messageOf(error));
  } finally {
    void permit.end();
  }
  await refresh(panel, panel.currentItem?.fullName, marks);
}

/** Szóköz: a kurzor alatti mappa mérete a "SUB-DIR" helyére, menet közben is nő. @param {Panel} panel @param {Item} item */
export async function measureItem(panel, item) {
  const { path } = panel;
  const full = joinPath(path, item.fullName);
  if (measuring.has(full) || !(await stillOpen(ui, " Directory sizes ", path))) return;
  measuring.add(full);
  const controller = new AbortController();
  const wasSized = item.sized ? item.size : -1;
  const show = (/** @type {number} */ bytes) => {
    panel.setSizes(new Map([[item.fullName, bytes]]));
    screen.invalidate();
  };
  try {
    show(0);
    for await (const { bytes, sizes } of stream({ action: "sizes", data: JSON.stringify([full]) }, controller.signal)) {
      if (panel.path !== path) controller.abort(); // elmentek innen
      else if (sizes) show(sizes[0].bytes);
      else if (bytes !== undefined) show(bytes);
    }
  } catch (error) {
    if (panel.path !== path) return;
    const now = panel.items.find(({ fullName }) => fullName === item.fullName);
    if (now) {
      now.sized = wasSized >= 0;
      now.size = Math.max(0, wasSized);
    }
    showError("Can't count the directory's size", messageOf(error));
  } finally {
    measuring.delete(full);
  }
}

/**
 * Alt+F6: a mappák teljes mérete a méretoszlopba. A kijelölt mappák, ha nincs, az összes.
 * @param {Panel} panel @param {Item[]} dirs @param {boolean} visible ablakkal, megszakíthatóan
 */
export async function measureDirectories(panel, dirs, visible) {
  if (!dirs.length) return;
  sizeRequests.get(panel)?.abort();
  const controller = new AbortController();
  sizeRequests.set(panel, controller);
  const path = panel.path;
  const window = visible ? new Dialog({ title: " Directory sizes ", text: ["Scanning the directory", "", ""], minWidth: 64 }, () => controller.abort()) : null;
  if (window) ui.progress(window);
  try {
    for (const part of path === TEMP ? dirs.map((item) => [item]) : [dirs]) { // a gyűjteményben mindnek más lehet a gazdája
      const data = JSON.stringify(part.map((item) => joinPath(path, item.fullName)));
      for await (const message of stream({ action: "sizes", data }, controller.signal)) {
        if (window && message.at !== undefined) {
          window.text = ["Scanning the directory", shorten(joinPath(path, part[message.at].fullName), 64), `${groupDigits(message.bytes ?? 0)} bytes`];
          screen.invalidate();
        }
        const { sizes } = message;
        if (sizes && panel.path === path) {
          panel.setSizes(new Map(part.map((item, i) => [item.fullName, sizes[i].bytes])));
          screen.invalidate();
        }
      }
    }
  } catch (error) {
    if (visible && !controller.signal.aborted) showError("Can't count the directory sizes", messageOf(error));
  } finally {
    if (window) ui.progress(null);
  }
}

export async function directorySizes() {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files" || !(await stillOpen(ui, " Directory sizes ", panel.path))) return;
  const selected = panel.items.filter((item) => item.dir && item.selected);
  void measureDirectories(panel, selected.length ? selected : panel.items.filter((item) => item.dir && item.fullName !== ".."), true);
}

/** Ctrl+C: mindkét panelen kijelöli, ami a másikból hiányzik, vagy újabb. */
export function compareDirectories() {
  const [left, right] = panels;
  if (!left.visible || !right.visible || left.kind !== "files" || right.kind !== "files" || left.results || right.results) {
    return showError("Both panels must show directories to compare them");
  }
  let differences = 0;
  for (const [panel, other] of [[left, right], [right, left]]) {
    const files = new Map(other.items.filter((item) => !item.dir).map((item) => [item.fullName, item]));
    for (const item of panel.items) {
      if (item.dir) continue;
      const pair = files.get(item.fullName);
      item.selected = !pair || item.date.getTime() > pair.date.getTime() || (item.date.getTime() === pair.date.getTime() && item.size !== pair.size);
      if (item.selected) differences++;
    }
    panel.restoreSelection(new Set());
  }
  if (!differences) ask({ title: " Compare ", text: ["The directories are identical"], buttons: [" Ok "] });
}
