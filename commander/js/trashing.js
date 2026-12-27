// @ts-check
import { call, stream } from "./api.js";
import { activePanel, app, ask, messageOf, screen, state, ui, withProgress } from "./app.js";
import { operation, refresh, setTemporary, survivor } from "./browsing.js";
import { TEMP } from "./files.js";
import { knowsHelper, probeHelper } from "./helper.js";
import { deleteItems, trashWork } from "./operations.js";
import { ownerOf } from "./paths.js";
import { groupDigits, shorten } from "./text.js";
import { newestFirst, TrashWindow } from "./trash.js";
import { perform } from "./working.js";
/*
 * F8 és a lomtár.
 */

export async function remove(one = false) {
  const { panel, items, names, marks } = operation(one);
  if (!items.length) return;
  if (panel.path === TEMP) {
    const answer = await ask({
      title: " Temporary panel ", buttons: ["Remove from the list", "Delete the files", "Cancel"],
      text: [items.length === 1 ? shorten(items[0].fullName, 64) : `${items.length} files are selected`, "Removing them from the list doesn't touch the files."],
    });
    if (!answer || answer.button === 2) return;
    if (answer.button === 0) return setTemporary(panel.allItems.filter((item) => item.fullName !== ".." && !names.has(item.fullName)), panel, survivor(panel, names));
  }
  const whole = panel.wholeGroups(items);
  if (whole) {
    const answer = await ask({
      title: " Delete ", error: true, buttons: ["Cancel", "Continue"],
      text: [`In ${whole} ${whole === 1 ? "group" : "groups"} every copy is selected.`, "Nothing would remain of those files."],
    });
    if (answer?.button !== 1) return;
  }
  const select = survivor(panel, names);
  const current = panel.currentItem;
  const result = await perform(panel, !one, (hooks) => deleteItems(hooks, panel.path, items, state.trash));
  if (result !== null) await refresh(panel, result ? select : current?.fullName, result && !one ? undefined : marks);
}

/** A szerver és a segédprogram gépének lomtára egyben. @returns {Promise<{ items: import("./trash.js").Trashed[], note: string }>} */
async function readTrash() {
  const places = ["/", ...(knowsHelper() && (await probeHelper())?.authorized ? ["pc:/"] : [])];
  /** @type {string[]} */
  const notes = [];
  const lists = await Promise.all(places.map(async (path) => {
    try {
      return /** @type {import("./trash.js").Trashed[]} */ ((await call({ action: "trashlist", path })).items);
    } catch (error) {
      const problem = messageOf(error);
      notes.push(path === "/" ? `The server: ${problem}` : problem === "Unknown action" ? "The helper program is too old for the trash" : `This computer: ${problem}`);
      return [];
    }
  }));
  return { items: newestFirst(lists.flat()), note: notes.join(". ") };
}

/** Shift+F8: a lomtár; innen lehet visszahozni, vagy végleg törölni, ami benne van. */
export async function trash() {
  /** @type {Map<string, number>} */
  const sizes = new Map();
  const controller = new AbortController();
  let current = 0;
  let changed = false;
  for (;;) {
    const found = await withProgress(" Trash ", async (say) => {
      say("Reading the trash");
      return readTrash();
    });
    if (!found) break;
    const { items, note } = found;
    void measureTrash(items.filter((/** @type {import("./trash.js").Trashed} */ { id, dir }) => dir && !sizes.has(id)), sizes, controller.signal);
    const choice = await new Promise((/** @type {(choice: import("./trash.js").Choice | null) => void} */ resolve) => {
      const window = new TrashWindow(items, sizes, note, current, (chosen) => {
        ({ current } = window);
        resolve(chosen);
      });
      app.overlay = window;
      screen.invalidate();
    });
    app.overlay = null;
    screen.invalidate();
    if (!choice) break;
    if (choice.action === "trashpurge") {
      const many = choice.items.length > 1;
      const answer = await ask({
        title: " Trash ", error: true, buttons: ["Cancel", "Delete permanently"],
        text: choice.all ? ["Do you wish to empty the trash?", `${groupDigits(items.length)} ${many ? "items" : "item"} will be gone for good.`]
          : ["This will be gone for good:", many ? `${choice.items.length} items` : shorten(choice.items[0].path, 64)],
      });
      if (answer?.button !== 1) continue;
    }
    changed = true;
    await trashWork(ui, choice.action, choice.items.map(({ id, path, dir }) => ({ from: id, to: path, dir, size: 0 })));
  }
  controller.abort();
  if (changed) await refresh(activePanel(), activePanel().currentItem?.fullName);
}

/** A lomtárba tett mappák mérete, a háttérben. @param {import("./trash.js").Trashed[]} folders @param {Map<string, number>} sizes @param {AbortSignal} signal */
async function measureTrash(folders, sizes, signal) {
  await Promise.all(["server", "helper"].map(async (owner) => {
    const own = folders.filter(({ id }) => ownerOf(id) === owner).map(({ id }) => id);
    if (!own.length) return;
    try {
      for await (const message of stream({ action: "sizes", data: JSON.stringify(own) }, signal)) {
        message.sizes?.forEach(({ bytes }, i) => sizes.set(own[i], bytes));
      }
    } catch {
      // a méret csak tájékoztató
    }
    screen.invalidate();
  }));
}
