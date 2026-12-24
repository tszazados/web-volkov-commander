// @ts-check
import { call, stream } from "./api.js";
import { Dialog } from "./dialog.js";
import { archiveOf, canLockArchive, isArchive, prefixOf, resolvePath } from "./paths.js";
import { sealWith } from "./passwords.js";
import { humanSize, shorten } from "./text.js";
/**
 * F5, F6, F7, F8: az eredeti ablakaival (VCCOPY.INC, VCF1.INC), kiegészítve az összesítő csíkkal.
 * @typedef {import("./files.js").Item} Item
 * @typedef {{ from: string, to?: string, dir: boolean, size: number, remove?: boolean }} Entry
 * @typedef {object} Ui
 * @property {(options: import("./dialog.js").Options) => Promise<import("./dialog.js").Result | null>} ask
 * @property {(options: import("./form.js").FormOptions) => Promise<import("./form.js").FormResult | null>} askForm
 * @property {(dialog: Dialog | null) => void} progress a háttérben futó művelet ablaka
 */

const WIDTH = 64;
const BATCH = 500; // ennyi tétel megy egy kérésben
const ARCHIVE_BATCH = 20000; // archívumnál több, mert minden kérés végén újra kell írni
const SHOW_MS = 150; // ennél rövidebb műveletnél nem villan fel az ablak
const OK = [" Ok "];

/** @param {number} count @param {string} one @param {string} many */
const plural = (count, one, many) => `${count} ${count === 1 ? one : many}`;

/** "2 directories and 3 files" @param {Item[]} items */
function describe(items) {
  const dirs = items.filter((item) => item.dir).length;
  const files = items.length - dirs;
  return [dirs && plural(dirs, "directory", "directories"), files && plural(files, "file", "files")].filter(Boolean).join(" and ");
}

/** @param {number} ratio */
function bar(ratio) {
  const full = Math.round(Math.min(1, ratio) * WIDTH);
  return "█".repeat(full) + "░".repeat(WIDTH - full);
}

/** @param {unknown} error */
const messageOf = (error) => /** @type {Error} */ (error).message;

/** @param {Ui} ui @param {string} title @param {string[]} text */
const fail = (ui, title, ...text) => ui.ask({ title, text: text.map((line) => shorten(line, WIDTH)), buttons: OK, error: true });

/**
 * A hosszú művelet ablaka; Esc-re megszakad.
 * @param {Ui} ui @param {string} title @param {string[]} text
 */
function openProgress(ui, title, text) {
  const controller = new AbortController();
  const dialog = new Dialog({ title, text, minWidth: WIDTH }, () => controller.abort());
  let last = text;
  // Amíg az ablak nem látszik, csak a billentyűket fogja el.
  dialog.hidden = true;
  ui.progress(dialog);
  const timer = setTimeout(() => {
    dialog.hidden = false;
    ui.progress(dialog);
  }, SHOW_MS);
  return {
    signal: controller.signal,
    /** @param {string[]} lines */
    update(lines) {
      last = lines;
      dialog.text = last.map((line) => shorten(line, WIDTH));
      ui.progress(dialog);
    },
    close() {
      clearTimeout(timer);
      ui.progress(null);
    },
  };
}

/** @param {Ui} ui @param {string} title @param {string} path @param {Item[]} items @param {string} [target] @param {boolean} [move] @returns {Promise<Entry[] | null>} */
async function scan(ui, title, path, items, target = "", move = false) {
  const progress = openProgress(ui, title, ["Scanning the directory", path]);
  try {
    const data = JSON.stringify(items.map((item) => item.fullName));
    return (await call({ action: "scan", path, data, target, move: move ? "1" : "" }, progress.signal)).items;
  } catch (error) {
    if (!progress.signal.aborted) await fail(ui, title, messageOf(error), items.length === 1 ? items[0].fullName : path);
    return null;
  } finally {
    progress.close();
  }
}

/**
 * Végigviszi a tételeket a szerveren, és a kérdéses pontokon a felhasználót kérdezi.
 * @param {Ui} ui @param {"copy" | "move" | "delete"} action @param {string} title @param {Entry[]} entries
 * @param {(entry: Entry, index: number, bytes: number) => string[]} describeProgress
 * @returns {Promise<boolean>} false, ha megszakították
 */
async function processEntries(ui, action, title, entries, describeProgress) {
  const progress = openProgress(ui, title, []);
  let mode = "ask";
  let first = "";
  let skipErrors = false;
  let index = 0;
  const size = entries.some(({ from, to }) => `${from}/${to ?? ""}`.split("/").some(isArchive)) ? ARCHIVE_BATCH : BATCH;
  try {
    while (index < entries.length) {
      const batch = entries.slice(index, index + size);
      const data = JSON.stringify(batch.map(({ from, to, remove, dir }) => ({ from, to, remove, dir })));
      let stopped = null;
      let done = false;
      for await (const message of stream({ action, data, mode, first }, progress.signal)) {
        if (message.at !== undefined) progress.update(describeProgress(batch[message.at], index + message.at, message.bytes ?? 0));
        if (message.archive) progress.update(["Updating the archive", message.archive, "", bar(message.size ? (message.bytes ?? 0) / message.size : 0)]);
        if (message.failed) throw new Error(message.failed);
        if (message.stop !== undefined) stopped = message;
        if (message.done) done = true;
      }
      first = "";
      if (!stopped) {
        if (!done) throw new Error("The connection was lost");
        index += batch.length;
        continue;
      }

      index += stopped.stop ?? 0;
      const entry = entries[index];
      if (stopped.exists) {
        const answer = await ui.ask({
          title, error: true, buttons: ["Overwrite", "All", "aPpend", "Skip"],
          text: ["The following file exists", shorten(entry.to ?? "", WIDTH), "Do you wish to write over the old file?"],
        });
        if (!answer) return false;
        if (answer.button === 0) first = "overwrite";
        else if (answer.button === 1) mode = "overwrite";
        else if (answer.button === 2) first = "append";
        else index++;
        continue;
      }

      if (!skipErrors) {
        const answer = await ui.ask({
          title, error: true, buttons: ["Skip", "skip All", "Cancel"],
          text: [`Can't ${action} the ${entry.dir ? "directory" : "file"}`, entry.from, stopped.error ?? ""].map((line) => shorten(line, WIDTH)),
        });
        if (!answer || answer.button === 2) return false;
        skipErrors = answer.button === 1;
      }
      index++;
      // Ha a mappa nem jött létre, a tartalmával sincs mit kezdeni. (Törlésnél a mappa a tartalma után jön.)
      while (entry.dir && `${entries[index]?.from}/`.startsWith(entry.from + "/")) index++;
    }
    return true;
  } catch (error) {
    if (!progress.signal.aborted) await fail(ui, title, `Can't ${action} the files`, messageOf(error));
    // A szerver a következő jelentésnél veszi észre a bontást, és akkor takarít.
    else await new Promise((resolve) => setTimeout(resolve, 300));
    return false;
  } finally {
    progress.close();
  }
}

/**
 * F5 és F6. @param {Ui} ui @param {"copy" | "move"} action @param {string} path @param {Item[]} items
 * @param {string} target a felkínált cél
 * @returns {Promise<{ done: boolean, entries: Entry[] } | null>} null, ha el sem kezdődött
 */
export async function copyOrMove(ui, action, path, items, target) {
  const move = action === "move";
  const name = move ? "Move" : "Copy";
  const title = ` ${name} `;
  const what = items.length === 1 ? `"${shorten(items[0].fullName, WIDTH - 12)}"` : describe(items);
  if (target && archiveOf(target) === target) target += "/"; // az archívumba, ne a helyére
  const answer = await ui.ask({ title, text: [`${move ? "Rename or move" : "Copy"} ${what} to`], input: { value: target, width: WIDTH }, buttons: [`[ ${name} ]`, "[ Cancel ]"] });
  if (!answer?.value || answer.button === 1) return null;
  return transfer(ui, action, title, path, items, answer.value, move ? "Renaming or moving" : "Copying");
}

/**
 * Shift+F5: a fájlok egy tömörített fájlba; ha már van ilyen, abba kerülnek bele.
 * @param {Ui} ui @param {string} path @param {Item[]} items @param {string} target a felkínált archívum
 * @param {(name: string) => boolean} possible ilyen nevűt tudunk-e készíteni
 */
export async function packFiles(ui, path, items, target, possible) {
  const title = " Pack ";
  const what = items.length === 1 ? `"${shorten(items[0].fullName, WIDTH - 12)}"` : describe(items);
  const answer = await ui.askForm({
    title,
    rows: [
      [{ type: "label", text: `Pack ${what} into the archive` }],
      [{ type: "input", name: "archive", value: target, width: WIDTH }],
      [{ type: "label", text: "(.zip, .tar, .tar.gz, .tar.xz, .tar.zst; with 7-Zip or WinRAR .7z, .rar)" }],
      [{ type: "label", text: "Password (optional; zip, 7z, rar)" }, { type: "input", name: "password", value: "", width: 28, secret: true }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Pack ]", id: "pack" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  const wanted = String(answer?.values.archive ?? "").trim();
  if (!wanted || answer?.id === "cancel") return null;
  const password = String(answer?.values.password ?? "");
  let archive = resolvePath(path, wanted.replace(/\/+$/, ""));
  if (!possible(archive)) {
    if (isArchive(archive)) {
      await fail(ui, title, "This kind of archive can only be read:", archive);
      return null;
    }
    archive += ".zip";
  }
  if (password && !canLockArchive(archive)) {
    await fail(ui, title, "Only zip, 7z and rar archives can have a password:", archive);
    return null;
  }
  const finish = sealWith(archive, password);
  try {
    return await transfer(ui, "copy", title, path, items, `${archive}/`, "Packing");
  } finally {
    finish();
  }
}

/**
 * Kérdés nélkül egy mappába (beillesztés); a meglévő fájloknál ez is kérdez.
 * @param {Ui} ui @param {"copy" | "move"} action @param {string} title @param {string} path @param {Item[]} items @param {string} folder
 */
export const transferInto = (ui, action, title, path, items, folder) =>
  transfer(ui, action, title, path, items, prefixOf(folder), action === "move" ? "Moving" : "Copying");

/** @param {Ui} ui @param {"copy" | "move"} action @param {string} title @param {string} path @param {Item[]} items @param {string} target @param {string} doing */
async function transfer(ui, action, title, path, items, target, doing) {
  const entries = await scan(ui, title, path, items, target, action === "move");
  if (!entries) return null;

  const before = [0]; // before[i]: ennyi bájt van az i. tétel előtt
  for (const entry of entries) before.push(before[before.length - 1] + entry.size);
  const total = before[entries.length];
  const done = await processEntries(ui, action, title, entries, (entry, index, bytes) => [
    entry.dir ? `${doing} the directory` : `${doing} the file`,
    entry.from,
    "to",
    entry.to ?? "",
    bar(entry.size ? bytes / entry.size : 0),
    `Total: ${index + 1} of ${entries.length}, ${humanSize(before[index] + bytes)} of ${humanSize(total)}`,
    bar(total ? (before[index] + bytes) / total : index / entries.length),
  ]);
  return { done, entries };
}

/** F8, végleges törlés. @param {Ui} ui @param {string} path @param {Item[]} items @returns {Promise<boolean | null>} */
export async function deleteItems(ui, path, items) {
  const title = " Delete ";
  const buttons = [" Delete", "Cancel "];
  const [item] = items;
  const answer = await ui.ask({
    title, buttons,
    text: items.length > 1
      ? ["You have selected", describe(items)]
      : [`Do you wish to delete${item.dir ? " the directory" : ""}`, item.dir ? `"${shorten(item.fullName, WIDTH - 2)}"` : shorten(item.fullName, WIDTH)],
  });
  if (!answer || answer.button === 1) return null;
  let entries = await scan(ui, title, path, items);
  if (!entries) return null;

  // A nem üres mappákra külön rákérdezünk; a felmérésben a mappa után rögtön a tartalma jön.
  const prefix = prefixOf(path);
  for (let i = 0; i < entries.length - 1; i++) {
    const { from, dir } = entries[i];
    if (!dir || from.slice(prefix.length).includes("/") || !entries[i + 1].from.startsWith(from + "/")) continue;
    const sure = await ui.ask({
      title, error: true, buttons: [" Delete", "All", "Cancel "],
      text: ["The following subdirectory is not empty.", shorten(from, WIDTH), "Do you still wish to delete it?"],
    });
    if (!sure || sure.button === 2) return null;
    if (sure.button === 1) break;
  }

  entries = entries.reverse(); // a tartalom a mappája előtt
  const count = entries.length;
  return processEntries(ui, "delete", title, entries, (entry, index) => [
    entry.dir ? "Deleting the subdirectory" : "Deleting the file",
    entry.from,
    `Total: ${index + 1} of ${count}`,
    bar(index / count),
  ]);
}

/** F7. @param {Ui} ui @param {string} path @returns {Promise<string | null>} az új mappa teljes útvonala */
export async function makeDirectory(ui, path) {
  const title = " Make directory ";
  const answer = await ui.ask({ title, text: ["Create the directory".padEnd(WIDTH)], input: { value: "", width: WIDTH } });
  if (!answer?.value.trim()) return null;
  try {
    return (await call({ action: "mkdir", path, name: answer.value })).path;
  } catch (error) {
    await fail(ui, title, "Can't create the directory", answer.value, messageOf(error));
    return null;
  }
}
