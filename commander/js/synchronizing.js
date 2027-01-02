// @ts-check
import { stream } from "./api.js";
import { activePanel, app, ask, askForm, messageOf, panels, screen, showError, ui, withProgress } from "./app.js";
import { refresh } from "./browsing.js";
import { compareFiles } from "./comparing.js";
import { isInside, isLocal, joinPath, prefixOf } from "./files.js";
import { syncFiles } from "./operations.js";
import { stillOpen } from "./permits.js";
import { decide, pairUp, plan, settle } from "./sync.js";
import { SyncWindow } from "./syncer.js";
import { groupDigits, humanSize, shorten } from "./text.js";
import { perform } from "./working.js";
/*
 * F12: a két panel mappájának szinkronizálása.
 */

/** A legutóbbi szinkronizálás beállításai. */
let syncQuery = { by: "date", way: "both", mirror: false, subdirs: true, mask: "*.*", exclude: "" };

// ------------------------------------------------------------------ Szinkronizálás

export const DIGEST_BATCH = 2000; // ennyi fájl összegét kérjük egyszerre

/** Az egyik mappa teljes listája. @param {string} path @param {AbortSignal} signal @param {(count: number, scanning: string) => void} report */
async function readTree(path, signal, report) {
  const start = prefixOf(path).length;
  const options = { exclude: syncQuery.exclude.trim() || undefined, depth: syncQuery.subdirs ? undefined : 0 };
  /** @type {import("./sync.js").Side[]} */
  const list = [];
  let done = false;
  try {
    for await (const message of stream({ action: "tree", path, mask: syncQuery.mask, text: "", options: JSON.stringify(options) }, signal)) {
      for (const { found, dir = false, size = 0, time = 0, other, unread } of message.list ?? []) {
        if (syncQuery.subdirs || !dir) list.push({ name: found.slice(start), dir, size, time, other, unread });
      }
      if (message.limit) throw new Error("There are too many files, synchronize it in parts");
      if (message.done) done = true;
      report(list.length, message.scan ?? "");
    }
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(messageOf(error) === "Unknown action" ? "The helper program is too old for this, update it" : messageOf(error));
  }
  if (!done) throw new Error("The connection was lost"); // hiányos listából ne következzen semmi
  return list;
}

/** Az egyforma méretű párok ellenőrző összegei. @param {import("./sync.js").Row[]} rows @param {[string, string]} roots @param {AbortSignal} signal @param {(...text: string[]) => void} say */
async function compareContents(rows, roots, signal, say) {
  const pairs = rows.filter(({ left, right, note }) => !note && left && right && !left.dir && left.size === right.size);
  const total = pairs.reduce((sum, { left }) => sum + (left?.size ?? 0), 0);
  const read = [0, 0];
  const sums = await Promise.all(roots.map(async (root, i) => {
    /** @type {string[]} */
    const found = [];
    const side = i ? "right" : "left";
    for (let at = 0; at < pairs.length; at += DIGEST_BATCH) {
      const names = pairs.slice(at, at + DIGEST_BATCH).map((row) => row[side]?.name ?? "");
      const before = read[i];
      for await (const message of stream({ action: "digests", path: root, data: JSON.stringify(names) }, signal)) {
        if (message.at !== undefined && message.sum !== undefined) found[at + message.at] = message.sum;
        if (message.bytes !== undefined) read[i] = before + message.bytes;
        say("Comparing the contents", `Left ${humanSize(read[0])}, right ${humanSize(read[1])} of ${humanSize(total)}`);
      }
      read[i] = pairs.slice(0, at + names.length).reduce((sum, { left }) => sum + (left?.size ?? 0), 0);
    }
    return found;
  }));
  pairs.forEach((row, i) => {
    const [left, right] = [sums[0][i], sums[1][i]];
    if (left === undefined || right === undefined) row.note = "can't be read";
    else row.sums = left === right ? "same" : "differ";
  });
}

// ------------------------------------------------------------------ Két fájl összehasonlítása

/** A két panel mappájának szinkronizálása. */
export async function synchronize() {
  const [left, right] = panels;
  if (!left.visible || !right.visible || left.kind !== "files" || right.kind !== "files" || left.results || right.results) {
    return showError("Both panels must show directories to synchronize them");
  }
  const roots = /** @type {[string, string]} */ ([left.path, right.path]);
  if (isInside(roots[0], roots[1]) || isInside(roots[1], roots[0])) return showError("The two panels must show different directories,", "and neither can be inside the other.");
  const undated = roots.some(isLocal);
  const by = undated && syncQuery.by === "date" ? "contents" : syncQuery.by;
  const radio = (/** @type {string} */ name, /** @type {string} */ now, /** @type {[string, string][]} */ list) =>
    list.map(([value, text]) => /** @type {import("./form.js").Field} */ ({ type: "radio", name, text, value, checked: now === value }));
  const form = await askForm({
    title: " Synchronize directories ", colors: "config", minWidth: 64,
    rows: [
      [{ type: "label", text: "Left:  " }, { type: "label", text: shorten(roots[0], 54), bright: true }],
      [{ type: "label", text: "Right: " }, { type: "label", text: shorten(roots[1], 54), bright: true }],
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Compare by", bright: true }],
      radio("by", by, [["date", "date and siZe"], ["contents", "Contents"], ["size", "size Only"]]),
      ...(undated ? [[{ type: /** @type {const} */ ("label"), text: "Files copied to a local folder lose their date: compare the contents." }]] : []),
      [{ type: "label", text: "Direction", bright: true }],
      radio("way", syncQuery.way, [["both", "Both ways"], ["right", "to the Right"], ["left", "to the Left"]]),
      [{ type: "check", name: "mirror", text: "Exact copy: overwrite newer files and delete the rest there", value: syncQuery.mirror }],
      [{ type: "label", text: "    (only in one direction; without it nothing is deleted)" }],
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Files  " }, { type: "input", name: "mask", value: syncQuery.mask, width: 20 }, { type: "label", text: "Except " }, { type: "input", name: "exclude", value: syncQuery.exclude, width: 20 }],
      [{ type: "check", name: "subdirs", text: "with Subdirectories", value: syncQuery.subdirs }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Compare ]", id: "compare" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!form || form.id === "cancel") return;
  for (const root of roots) if (!(await stillOpen(ui, " Synchronize ", root))) return;
  syncQuery = { ...syncQuery, ...form.values };
  syncQuery.mask = syncQuery.mask.trim() || "*.*";
  if (syncQuery.way === "both" && syncQuery.mirror) {
    syncQuery.mirror = false;
    await showError("An exact copy needs one direction: to the right or to the left.");
    return synchronize();
  }
  /** @type {import("./sync.js").Rules} */
  const rules = {
    by: /** @type {"date"} */ (syncQuery.by), way: /** @type {"both"} */ (syncQuery.way), mirror: syncQuery.mirror,
    filtered: !/^\*(\.\*)?$/.test(syncQuery.mask) || syncQuery.exclude.trim() !== "" || !syncQuery.subdirs,
  };
  let rows;
  try {
    rows = await withProgress(" Synchronize ", async (say, signal) => {
      const counts = [0, 0];
      const [one, two] = await Promise.all(roots.map((root, i) => readTree(root, signal, (count, scanning) => {
        counts[i] = count;
        say(scanning || root, `Left ${groupDigits(counts[0])}, right ${groupDigits(counts[1])} files and directories`);
      })));
      const caseless = roots.some((root) => /^pc:\/[A-Z]:/.test(root) || (isLocal(root) && /Win|Mac/.test(navigator.platform)));
      const paired = pairUp(one, two, caseless);
      if (rules.by === "contents") await compareContents(paired, roots, signal, say);
      return paired;
    });
  } catch (error) {
    return showError("Can't compare the directories", messageOf(error));
  }
  if (!rows) return;
  decide(rows, rules);
  let finish = (/** @type {"start" | "options" | "compare" | null} */ _) => {};
  const window = new SyncWindow(rows, ...roots, (choice) => finish(choice));
  for (;;) {
    const choice = await new Promise((/** @type {typeof finish} */ resolve) => {
      finish = resolve;
      app.overlay = window;
      screen.invalidate();
    });
    app.overlay = null;
    screen.invalidate();
    if (choice === "options") return synchronize();
    if (choice === "compare") {
      const { left: one, right: two } = window.current ?? {};
      const { current } = window;
      const result = one && two && await compareFiles(joinPath(roots[0], one.name), joinPath(roots[1], two.name));
      if (current && result) {
        result.saved.forEach((now, i) => {
          const side = i ? current.right : current.left;
          if (now && side) Object.assign(side, { size: Number(now.size), time: Math.floor(Number(now.time) / (isLocal(roots[i]) ? 1000 : 1)) });
        });
        settle(current, result.same, rules);
      }
      continue;
    }
    if (!choice) return;
    let asked = false; // a háttérben is null jön vissza
    const done = await perform(activePanel(), false, async (hooks) => {
      const finished = await syncFiles(hooks, plan(rows, ...roots, rules));
      asked = finished === null;
      return finished;
    });
    if (asked) continue; // még lehet rajta változtatni
    if (done === null) return;
    await refresh(activePanel(), activePanel().currentItem?.fullName);
    if (done) await ask({ title: " Synchronize ", text: ["Done."], buttons: [" Ok "] });
    return;
  }
}
