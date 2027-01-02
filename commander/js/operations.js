// @ts-check
import { call, stream } from "./api.js";
import { PermitNeeded } from "./connection.js";
import { Dialog } from "./dialog.js";
import { TEMP, archiveOf, baseName, canLockArchive, dirName, hasTrash, isArchive, isLocal, joinPath, outerArchive, outermost, ownerOf, prefixOf, resolvePath } from "./paths.js";
import { sealWith } from "./passwords.js";
import { ADMINISTRATOR, Permit, WAITING, withLooking, withPermit } from "./permits.js";
import { isTemporary } from "./rename.js";
import { humanSize, shorten } from "./text.js";
/**
 * F5, F6, F7, F8: az eredeti ablakaival (VCCOPY.INC, VCF1.INC), kiegészítve az összesítő csíkkal.
 * @typedef {import("./files.js").Item} Item
 * @typedef {{ from: string, to?: string, dir: boolean, size: number, remove?: boolean, unread?: boolean }} Entry unread: nem olvasható mappa
 * @typedef {{ done: boolean, entries: Entry[], moved: import("./rename.js").Step[] }} Transferred moved: ami új helyre került
 * @typedef {object} Ui
 * @property {(options: import("./dialog.js").Options) => Promise<import("./dialog.js").Result | null>} ask
 * @property {(options: import("./form.js").FormOptions) => Promise<import("./form.js").FormResult | null>} askForm
 * @property {(dialog: Dialog | null, text?: string[], ratio?: number) => void} progress a futó művelet ablaka, és külön is, hogy hol tart
 * @property {import("./tasks.js").Task} [task] ha a háttérbe is küldhető
 */

const WIDTH = 64;
const BATCH = 500; // ennyi tétel megy egy kérésben
const ARCHIVE_BATCH = 20000; // archívumnál több, mert minden kérés végén újra kell írni
const RENAME_BATCH = 100;
const SCANNERS = 6;
const SHOW_MS = 150; // ennél rövidebb műveletnél nem villan fel az ablak
const OK = [" Ok "];

/** @typedef {"copy" | "move" | "delete" | "trash" | "trashrestore" | "trashpurge"} Action */
/** A hibaüzenetekbe. @type {Partial<Record<Action, string>>} */
const VERBS = { trash: "trash", trashrestore: "restore", trashpurge: "delete" };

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
 * A hosszú művelet ablaka; Esc-re megszakad, a gombjával a háttérbe megy.
 * @param {Ui} ui @param {string} title @param {string[]} text
 */
function openProgress(ui, title, text) {
  const { task } = ui;
  const controller = task?.controller ?? new AbortController();
  const dialog = new Dialog({ title, text, minWidth: WIDTH, buttons: task && ["in Background", "Cancel"] }, (answer) => {
    if (task && answer?.button === 0) task.detach();
    else controller.abort();
  });
  // Amíg az ablak nem látszik, csak a billentyűket fogja el.
  dialog.hidden = true;
  ui.progress(dialog, text, 0);
  const timer = setTimeout(() => {
    dialog.hidden = false;
    ui.progress(dialog);
  }, SHOW_MS);
  return {
    signal: controller.signal,
    /** @param {string[]} lines @param {number} ratio az egésznek ekkora része van kész */
    update(lines, ratio) {
      dialog.text = lines.map((line) => shorten(line, WIDTH));
      ui.progress(dialog, lines, ratio);
    },
    close() {
      clearTimeout(timer);
      ui.progress(null);
    },
  };
}

/** @param {Ui} ui @param {string} title @param {string} path @param {Item[]} items @param {string} [target] @param {boolean} [move] @returns {Promise<Entry[] | null>} */
async function scan(ui, title, path, items, target = "", move = false) {
  try {
    return await withLooking(ui, title, ["Can't read the directory", path], () => scanOnce(ui, title, path, items, target, move));
  } catch (error) {
    await fail(ui, title, messageOf(error), items.length === 1 ? items[0].fullName : path);
    return null;
  }
}

/** @param {Ui} ui @param {string} title @param {string} path @param {Item[]} items @param {string} target @param {boolean} move @returns {Promise<Entry[] | null>} null, ha megszakították */
async function scanOnce(ui, title, path, items, target, move) {
  const progress = openProgress(ui, title, ["Scanning the directory", path]);
  try {
    /** @param {string} folder @param {string[]} names @param {string} to @returns {Promise<Entry[]>} */
    const ask = async (folder, names, to) =>
      (await call({ action: "scan", path: folder, data: JSON.stringify(names), target: to, move: move ? "1" : "" }, progress.signal)).items;
    if (!items.some((item) => item.fullName.includes("/"))) return await ask(path, items.map((item) => item.fullName), target);

    // A keresés találatai több mappából valók: mappánként mérjük fel. Ami egy másik találaton belül van, azzal együtt megy.
    // Törölt vagy áthelyezett archívummal a benne lévő találat is; másoláskor viszont külön is kell.
    const dirs = new Set(items.filter((item) => item.dir || move || target === "").map((item) => item.fullName));
    const covered = (/** @type {string} */ name) => {
      for (let at = name.lastIndexOf("/"); at > 0; at = name.lastIndexOf("/", at - 1)) if (dirs.has(name.slice(0, at))) return true;
      return false;
    };
    /** @type {Map<string, string[]>} */
    const folders = new Map();
    const chosen = items.map((item) => item.fullName).filter((name) => !covered(name));
    for (const name of chosen) {
      const folder = name.includes("/") ? dirName(joinPath(path, name)) : path;
      folders.set(folder, [...(folders.get(folder) ?? []), baseName(name)]);
    }
    let full = target;
    if (target !== "") {
      // Az átmeneti panelen egy fájl új neve a saját mappájában értendő.
      full = resolvePath(path === TEMP && chosen.length === 1 ? dirName(chosen[0]) : path, target);
      if ((chosen.length > 1 || target.endsWith("/")) && !full.endsWith("/")) full += "/";
    }
    // Sok mappánál egyszerre többet kérdezünk; a sorrend marad.
    const parts = [...folders];
    /** @type {Entry[][]} */
    const found = [];
    let next = 0;
    await Promise.all(Array.from({ length: SCANNERS }, async () => {
      while (next < parts.length) {
        const at = next++;
        const [folder, names] = parts[at];
        found[at] = await ask(folder, names, full);
      }
    }));
    return found.flat();
  } catch (error) {
    if (!progress.signal.aborted) throw error;
    return null;
  } finally {
    progress.close();
  }
}

/**
 * Egy nem olvasható mappa a rendszergazda szemével: a tétel helyére a mappa és a tartalma kerül.
 * @param {Ui} ui @param {string} title @param {Action} action @param {Entry[]} entries @param {number} index @param {Permit} permit @param {AbortSignal} signal
 * @returns {Promise<boolean>} false, ha mégsem kell törölni
 */
async function scanAgain(ui, title, action, entries, index, permit, signal) {
  const { from, to } = entries[index];
  /** @type {{ items: Entry[] }} */
  const { items } = await call({ action: "scan", path: dirName(from), data: JSON.stringify([baseName(from)]), target: to ?? "", move: action === "move" ? "1" : "", exact: 1, ...permit.params(from) }, signal);
  if (action === "delete" && items.length > 1) {
    const sure = await ui.ask({
      title, error: true, buttons: [" Delete", "Skip"],
      text: ["The following subdirectory is not empty.", shorten(from, WIDTH), "Do you still wish to delete it?"],
    });
    if (sure?.button !== 0) return false;
  }
  const own = entries[index + 1]?.remove && entries[index + 1].from === from ? 2 : 1; // áthelyezésnél a mappa törlése is jön vele
  entries.splice(index, own, ...(action === "delete" ? items.reverse() : items));
  return true;
}

/** Amelyik archívumon épp dolgozik egy művelet. Kettő egyszerre nem írhatja: a később végző munkája elveszne. @type {Map<string, Promise<void>>} */
const archivesInUse = new Map();

/** Megvárja, amíg az útvonalakban szereplő archívumok felszabadulnak. @param {Entry[]} entries @param {ReturnType<typeof openProgress>} progress @returns {Promise<() => void>} ezzel kell elengedni őket */
async function holdArchives(entries, progress) {
  const archives = new Set(entries.flatMap(({ from, to }) => [outerArchive(from), outerArchive(to ?? "")]).filter(Boolean));
  const aborted = new Promise((resolve) => progress.signal.addEventListener("abort", () => resolve(null)));
  for (;;) {
    const used = [...archives].find((archive) => archivesInUse.has(archive));
    if (!used || progress.signal.aborted) break;
    progress.update(["Waiting for another operation on the archive", used], 0);
    await Promise.race([archivesInUse.get(used), aborted]);
  }
  if (progress.signal.aborted) return () => {};
  let free = () => {};
  const held = new Promise((/** @type {(value: void) => void} */ resolve) => { free = resolve; });
  for (const archive of archives) archivesInUse.set(archive, held);
  return () => {
    for (const archive of archives) archivesInUse.delete(archive);
    free();
  };
}

/**
 * Végigviszi a tételeket a szerveren, és a kérdéses pontokon a felhasználót kérdezi.
 * @param {Ui} ui @param {Action} action @param {string} title @param {Entry[]} entries
 * @param {(entry: Entry, index: number, bytes: number) => [text: string[], ratio: number]} describeProgress
 * @param {"ask" | "overwrite"} [mode] mi legyen a meglévő fájlokkal
 * @param {(entry: Entry, reason: string) => void} [refused] ami nem mehet a lomtárba
 * @returns {Promise<boolean>} false, ha megszakították
 */
async function processEntries(ui, action, title, entries, describeProgress, mode = "ask", refused = () => {}) {
  const verb = VERBS[action] ?? action;
  const progress = openProgress(ui, title, entries.slice(0, 1).map(({ from }) => from));
  const release = await holdArchives(entries, progress);
  const permit = new Permit(action);
  let first = "";
  let skipErrors = false;
  let index = 0;
  const size = entries.some(({ from, to }) => `${from}/${to ?? ""}`.split("/").some(isArchive)) ? ARCHIVE_BATCH : BATCH;
  try {
    while (index < entries.length) {
      let batch = entries.slice(index, index + size);
      // Több helyről gyűjtött fájlok: egy kérés csak egy gazdáé lehet.
      const other = batch.findIndex(({ from }) => ownerOf(from) !== ownerOf(batch[0].from));
      if (other > 0) batch = batch.slice(0, other);
      const data = JSON.stringify(batch.map(({ from, to, remove, dir, unread }) => ({ from, to, remove, dir, unread })));
      let stopped = null;
      let done = false;
      try {
        for await (const message of stream({ action, data, mode, first, ...permit.params(...batch.flatMap(({ from, to }) => [from, to])) }, progress.signal)) {
          if (message.at !== undefined) {
            const [text, ratio] = describeProgress(batch[message.at], index + message.at, message.bytes ?? 0);
            progress.update(message.waiting ? [`${message.waiting}; trying again...`, ...text.slice(1)] : text, ratio);
          }
          if (message.archive) progress.update(...archiveProgress(message));
          if (message.failed) throw new Error(message.failed);
          if (message.stop !== undefined) stopped = message;
          if (message.done) done = true;
        }
      } catch (error) {
        if (error instanceof PermitNeeded) stopped = { stop: 0, error: error.message, permit: true }; // közben lejárt
        else if (action !== "trash" || messageOf(error) !== "Unknown action") throw error;
        else {
          for (const entry of batch) refused(entry, "The helper program is too old for the trash");
          done = true;
        }
      }
      const tried = stopped?.stop ? "" : first; // csak az adag első tételéről szólt
      first = "";
      if (!stopped) {
        if (!done) throw new Error("The connection was lost");
        index += batch.length;
        continue;
      }

      index += stopped.stop ?? 0;
      const entry = entries[index];
      if (stopped.notrash) {
        refused(entry, stopped.error ?? "");
        index++;
        continue;
      }
      if (stopped.exists) {
        const append = action !== "trashrestore";
        const answer = await ui.ask({
          title, error: true, buttons: ["Overwrite", "All", ...(append ? ["aPpend"] : []), "Skip"],
          text: ["The following file exists", shorten(entry.to ?? "", WIDTH), "Do you wish to write over the old file?"],
        });
        if (!answer) return false;
        if (answer.button === 0) first = "overwrite";
        else if (answer.button === 1) mode = "overwrite";
        else if (answer.button === 2 && append) first = "append";
        else index++;
        continue;
      }

      if (!skipErrors) {
        // Megszakadás után onnan folytatja, ami megvan belőle.
        const buttons = [...(stopped.lost ? ["Retry"] : []), ...(stopped.permit ? [ADMINISTRATOR] : []), "Skip", "skip All", "Cancel"];
        let reason = stopped.error ?? "";
        let chosen = "";
        while (!chosen) {
          const answer = await ui.ask({
            title, error: true, buttons,
            text: [`Can't ${verb} the ${entry.dir ? "directory" : "file"}`, entry.to && action === "trashrestore" ? entry.to : entry.from, reason].map((line) => shorten(line, WIDTH)),
          });
          chosen = answer ? buttons[answer.button] : "Cancel";
          if (chosen !== ADMINISTRATOR) break;
          progress.update(WAITING, index / entries.length);
          try {
            await permit.take(progress.signal);
          } catch (error) {
            if (progress.signal.aborted) throw error;
            reason = messageOf(error);
            chosen = "";
          }
        }
        if (chosen === "Cancel") return false;
        if (chosen === "Retry") {
          first = tried;
          continue;
        }
        if (chosen === ADMINISTRATOR) {
          first = stopped.copied ? "remove" : tried;
          if (!entry.unread || entry.remove || (await scanAgain(ui, title, action, entries, index, permit, progress.signal))) continue;
        }
        skipErrors = chosen === "skip All";
      }
      index++;
      // Ha a mappa nem jött létre, a tartalmával sincs mit kezdeni. (Törlésnél a mappa a tartalma után jön.)
      while (entry.dir && `${entries[index]?.from}/`.startsWith(entry.from + "/")) index++;
    }
    return true;
  } catch (error) {
    if (!progress.signal.aborted) await fail(ui, title, `Can't ${verb} the files`, messageOf(error));
    // A szerver a következő jelentésnél veszi észre a bontást, és akkor takarít.
    else await new Promise((resolve) => setTimeout(resolve, 300));
    return false;
  } finally {
    void permit.end();
    release();
    progress.close();
  }
}

/** @param {import("./api.js").WorkMessage} message @returns {[text: string[], ratio: number]} */
function archiveProgress({ archive = "", bytes = 0, size = 0 }) {
  const ratio = size ? bytes / size : 0;
  return [["Updating the archive", archive, "", bar(ratio)], ratio];
}

/**
 * F5 és F6. @param {Ui} ui @param {"copy" | "move"} action @param {string} path @param {Item[]} items
 * @param {string} target a felkínált cél
 * @returns {Promise<Transferred | null>} null, ha el sem kezdődött
 */
export async function copyOrMove(ui, action, path, items, target) {
  const move = action === "move";
  const name = move ? "Move" : "Copy";
  const title = ` ${name} `;
  const what = items.length === 1 ? `"${shorten(items[0].fullName, WIDTH - 12)}"` : describe(items);
  if (target && archiveOf(target) === target) target += "/"; // az archívumba, ne a helyére
  const answer = await ui.ask({
    title, text: [`${move ? "Rename or move" : "Copy"} ${what} to`], input: { value: target, width: WIDTH }, buttons: [`[ ${name} ]`, "[ in Background ]", "[ Cancel ]"], keys: ["F2"],
  });
  if (!answer?.value || answer.button === 2) return null;
  return transfer(ui, action, title, path, items, answer.value, move ? "Renaming or moving" : "Copying", answer.button === 1 || answer.key === "F2");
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
      [{ type: "button", text: "[ Pack ]", id: "pack" }, { type: "button", text: "[ in Background ]", id: "background" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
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
    return await transfer(ui, "copy", title, path, items, `${archive}/`, "Packing", answer?.id === "background");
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

/** @param {Ui} ui @param {"copy" | "move"} action @param {string} title @param {string} path @param {Item[]} items @param {string} target @param {string} doing @param {boolean} [later] a háttérben, amikor sorra kerül */
async function transfer(ui, action, title, path, items, target, doing, later = false) {
  announce(ui, title, `${title.trim()} ${nameOf(path, items)} to ${target}`);
  if (later && !(await ui.task?.queue())) return null;
  const move = action === "move";
  const entries = await scan(ui, title, path, items, target, move);
  if (!entries) return null;

  const done = await processEntries(ui, action, title, entries, transferProgress(entries, doing));
  return { done, entries, moved: move ? entries.flatMap(({ from, to, dir, remove }) => (to === undefined || remove ? [] : [{ from, to, dir }])) : [] };
}

/** @param {string} path @param {Item[]} items */
const nameOf = (path, items) => (items.length === 1 ? joinPath(path, items[0].fullName) : `${describe(items)} from ${path}`);

/** Ahogy a háttérben futók között szerepel. @param {Ui} ui @param {string} title @param {string} label */
function announce({ task }, title, label) {
  if (task) Object.assign(task, { title: title.trim(), label });
}

/** @param {Entry[]} entries @param {string} doing @returns {(entry: Entry, index: number, bytes: number) => [text: string[], ratio: number]} */
function transferProgress(entries, doing) {
  let before = [0]; // before[i]: ennyi bájt van az i. tétel előtt
  return (entry, index, bytes) => {
    if (before.length !== entries.length + 1) { // menet közben is bővülhet (scanAgain)
      before = [0];
      for (const { size } of entries) before.push(before[before.length - 1] + size);
    }
    const total = before[entries.length];
    const ratio = total ? (before[index] + bytes) / total : index / entries.length;
    return [[
      entry.dir ? `${doing} the directory` : `${doing} the file`,
      entry.from,
      "to",
      entry.to ?? "",
      bar(entry.size ? bytes / entry.size : 0),
      `Total: ${index + 1} of ${entries.length}, ${humanSize(before[index] + bytes)} of ${humanSize(total)}`,
      bar(ratio),
    ], ratio];
  };
}

/** @param {Entry[]} entries @param {(entry: Entry) => string[]} say @returns {(entry: Entry, index: number) => [text: string[], ratio: number]} */
const countProgress = (entries, say) => (entry, index) => [[...say(entry), `Total: ${index + 1} of ${entries.length}`, bar(index / entries.length)], index / entries.length];

/** @param {Entry[]} entries */
const deleteProgress = (entries) => countProgress(entries, ({ from, dir }) => [dir ? "Deleting the subdirectory" : "Deleting the file", from]);

const DELETE_LINES = 12;

/**
 * A szinkronizálás lépései, a felülírás és a törlés előtt megerősítéssel. A törlés jön utoljára.
 * @param {Ui} ui @param {{ right: import("./sync.js").Work, left: import("./sync.js").Work }} plan
 * @returns {Promise<boolean | null>} null, ha el sem kezdődött; false, ha megszakadt
 */
export async function syncFiles(ui, { right, left }) {
  const title = " Synchronize ";
  const files = (/** @type {Entry[]} */ list) => list.filter(({ dir }) => !dir);
  const line = (/** @type {string} */ to, /** @type {import("./sync.js").Work} */ { copies, replaces }) => {
    const all = files([...copies, ...replaces]);
    const parts = [plural(all.length, "file", "files"), humanSize(all.reduce((sum, { size }) => sum + size, 0)), ...(replaces.length ? [`${replaces.length} overwritten`] : [])];
    return copies.length + replaces.length ? [`Copy to the ${to}: ${all.length ? parts.join(", ") : plural(copies.length, "directory", "directories")}`] : [];
  };
  const text = [...line("right", right), ...line("left", left)];
  const deletes = [...right.deletes, ...left.deletes];
  if (!text.length && !deletes.length) {
    await ui.ask({ title, text: ["There is nothing to do."], buttons: OK });
    return null;
  }
  if (text.length) {
    const answer = await ui.ask({ title, text: [...text, ...(deletes.length ? [`Delete: ${deletes.length} (you will see the list)`] : [])], buttons: ["[ Start ]", "[ Cancel ]"] });
    if (answer?.button !== 0) return null;
  }
  if (deletes.length) {
    const sides = [right.deletes.length && "right", left.deletes.length && "left"].filter(Boolean).join(" and ");
    const names = deletes.map(({ from, dir }) => from + (dir ? "/" : ""));
    const answer = await ui.ask({
      title, error: true, buttons: ["Cancel", "Delete them"],
      text: [`${plural(deletes.length, "item", "items")} will be permanently deleted from the ${sides}:`, "",
        ...names.slice(0, DELETE_LINES).map((name) => shorten(name, WIDTH)), ...(names.length > DELETE_LINES ? [`and ${names.length - DELETE_LINES} more`] : [])],
    });
    if (answer?.button !== 1) return null;
  }
  announce(ui, title, text.join("; ") || "Synchronize");
  for (const { copies, replaces } of [right, left]) {
    // Új helyre másolva, ha ott mégis van valami (közben került oda, vagy rejtve maradt), a program kérdez.
    for (const [list, mode] of /** @type {const} */ ([[copies, "ask"], [replaces, "overwrite"]])) {
      if (list.length && !(await processEntries(ui, "copy", title, list, transferProgress(list, "Copying"), mode))) return false;
    }
  }
  for (const list of [right.deletes, left.deletes]) {
    if (list.length && !(await processEntries(ui, "delete", title, list, deleteProgress(list)))) return false;
  }
  return true;
}

/**
 * F8. @param {Ui} ui @param {string} path @param {Item[]} items @param {boolean} trash a lomtárba, ha ott, ahol a fájlok vannak, van ilyen
 * @returns {Promise<boolean | null>} null, ha el sem kezdődött; false, ha megszakadt
 */
export async function deleteItems(ui, path, items, trash) {
  const title = " Delete ";
  const possible = trash && items.some((item) => hasTrash(joinPath(path, item.fullName)));
  const buttons = possible ? ["move to Trash", "Delete permanently", "Cancel"] : [" Delete", "Cancel "];
  const [item] = items;
  const answer = await ui.ask({
    title, buttons,
    text: items.length > 1
      ? ["You have selected", describe(items)]
      : [`Do you wish to delete${item.dir ? " the directory" : ""}`, item.dir ? `"${shorten(item.fullName, WIDTH - 2)}"` : shorten(item.fullName, WIDTH)],
  });
  if (!answer || answer.button === buttons.length - 1) return null;
  announce(ui, title, `Delete ${nameOf(path, items)}`);
  return possible && answer.button === 0 ? trashItems(ui, title, path, items) : deleteForever(ui, title, path, items);
}

/** A lomtárba; ami oda nem mehet, arra a végén rákérdez. @param {Ui} ui @param {string} title @param {string} path @param {Item[]} items */
async function trashItems(ui, title, path, items) {
  const byPath = new Map(items.map((item) => [joinPath(path, item.fullName), item]));
  const chosen = outermost([...byPath.keys()]);
  /** @type {Item[]} */
  const left = [];
  let reason = "There is no trash in archives, local folders and network connections";
  const refuse = (/** @type {string} */ from) => left.push(/** @type {Item} */ (byPath.get(from)));
  const entries = chosen.filter(hasTrash).map((from) => ({ from, dir: byPath.get(from)?.dir === true, size: 0 }));
  for (const from of chosen) if (!hasTrash(from)) refuse(from);
  const done = await processEntries(ui, "trash", title, entries, countProgress(entries, ({ from }) => ["Moving to the trash", from]), "ask", (entry, why) => {
    refuse(entry.from);
    reason = why;
  });
  if (!done || !left.length) return done;
  const answer = await ui.ask({
    title, error: true, buttons: ["Cancel", "Delete permanently"],
    text: [left.length === 1 ? "This can't go to the trash:" : `${describe(left)} can't go to the trash:`, ...(left.length === 1 ? [shorten(left[0].fullName, WIDTH)] : []), shorten(reason, WIDTH)],
  });
  return answer?.button === 1 ? (await deleteForever(ui, title, path, left)) === true : false;
}

/**
 * A lomtár tételei vissza a helyükre, vagy végleg törölve; az entries from-ja a mostani helyük, a to a régi.
 * @param {Ui} ui @param {"trashrestore" | "trashpurge"} action @param {Entry[]} entries
 */
export const trashWork = (ui, action, entries) =>
  processEntries(ui, action, " Trash ", entries, countProgress(entries, ({ from, to }) => [action === "trashrestore" ? "Restoring" : "Deleting permanently", to ?? from]));

/** @param {Ui} ui @param {string} title @param {string} path @param {Item[]} items @returns {Promise<boolean | null>} */
async function deleteForever(ui, title, path, items) {
  let entries = await scan(ui, title, path, items);
  if (!entries) return null;

  // A nem üres mappákra külön rákérdezünk; a felmérésben a mappa után rögtön a tartalma jön.
  const chosen = new Set(items.map((item) => joinPath(path, item.fullName)));
  for (let i = 0; i < entries.length - 1; i++) {
    const { from, dir } = entries[i];
    if (!dir || !chosen.has(from) || !entries[i + 1].from.startsWith(from + "/")) continue;
    const sure = await ui.ask({
      title, error: true, buttons: [" Delete", "All", "Cancel "],
      text: ["The following subdirectory is not empty.", shorten(from, WIDTH), "Do you still wish to delete it?"],
    });
    if (!sure || sure.button === 2) return null;
    if (sure.button === 1) break;
  }

  entries = entries.reverse(); // a tartalom a mappája előtt
  return processEntries(ui, "delete", title, entries, deleteProgress(entries));
}

/**
 * A csoportos átnevezés lépései. Meglévő fájlt sosem ír felül. Esc-re a megkezdett adag után áll meg, így mindig
 * pontosan tudjuk, mi történt meg.
 * @param {Ui} ui @param {string} title @param {import("./rename.js").Step[]} steps
 * @returns {Promise<import("./rename.js").Step[]>} a megtörtént lépések
 */
export async function renameSteps(ui, title, steps) {
  const progress = openProgress(ui, title, []);
  const permit = new Permit("move");
  let denied = false; // rendszergazdaként még menne
  /** @type {import("./rename.js").Step[]} */
  const done = [];
  const lost = new Set(); // átmeneti nevek, amik végül nem jöttek létre
  let skipErrors = false;
  const inArchive = steps.some(({ from }) => from.split("/").some(isArchive));

  /** Egy adag. @param {import("./rename.js").Step[]} batch @param {number} index @returns {Promise<string>} a hiba, vagy "" */
  const run = async (batch, index) => {
    const [first] = batch;
    // A böngésző helyi mappáiban a mappa csak a tartalmával együtt, tételenként nevezhető át.
    const whole = first.dir && isLocal(first.from);
    const entries = whole
      ? (await call({ action: "scan", path: joinPath(first.from, ".."), data: JSON.stringify([baseName(first.from)]), target: first.to, move: "1" })).items
      : batch;
    let at = 0;
    let finished = false;
    let error = "";
    denied = false;
    try {
      for await (const message of stream({ action: "move", data: JSON.stringify(entries), mode: "ask", first: "", ...permit.params(first.from) })) {
        if (message.at !== undefined) {
          at = message.at;
          const step = whole ? first : batch[at];
          const ratio = (index + (whole ? 0 : at)) / steps.length;
          progress.update(["Renaming", step.from, "to", baseName(step.to), bar(ratio)], ratio);
        }
        if (message.archive) progress.update(...archiveProgress(message));
        if (message.failed) return message.failed;
        if (message.stop !== undefined) {
          at = message.stop;
          denied = message.permit === true;
          error = message.exists ? "A file with this name already exists" : message.error ?? "Unknown error";
        }
        if (message.done) finished = true;
      }
      if (!finished && !error) error = "The connection was lost";
    } catch (problem) {
      error = messageOf(problem);
      denied = problem instanceof PermitNeeded;
    }
    if (whole) {
      if (!error) done.push(first);
    } else done.push(...(error ? batch.slice(0, at) : batch));
    return error;
  };

  try {
    let index = 0;
    while (index < steps.length && !progress.signal.aborted) {
      if (lost.has(steps[index].from)) {
        index++;
        continue;
      }
      let size = 1;
      const single = (/** @type {import("./rename.js").Step} */ step) => (step.dir && isLocal(step.from)) || lost.has(step.from);
      const most = inArchive ? ARCHIVE_BATCH : RENAME_BATCH;
      const owner = ownerOf(steps[index].from);
      while (!single(steps[index]) && size < most && index + size < steps.length && !single(steps[index + size]) && ownerOf(steps[index + size].from) === owner) size++;
      const before = done.length;
      const error = await run(steps.slice(index, index + size), index);
      if (!error) {
        index += size;
        continue;
      }
      index += done.length - before;
      const step = steps[index];
      if (!step) break;
      if (!skipErrors) {
        const buttons = [...(denied ? [ADMINISTRATOR] : []), "Skip", "skip All", "Cancel"];
        const text = ["Can't rename the " + (step.dir ? "directory" : "file"), step.from, `to ${baseName(step.to)}`];
        let reason = error;
        let chosen = "";
        while (!chosen) {
          const answer = await ui.ask({ title, error: true, buttons, text: [...text, reason].map((line) => shorten(line, WIDTH)) });
          chosen = answer ? buttons[answer.button] : "Cancel";
          if (chosen !== ADMINISTRATOR) break;
          progress.update(WAITING, index / steps.length);
          try {
            await permit.take(progress.signal);
          } catch (problem) {
            reason = messageOf(problem);
            chosen = progress.signal.aborted ? "Cancel" : "";
          }
        }
        if (chosen === ADMINISTRATOR) continue;
        if (chosen === "Cancel") break;
        skipErrors = chosen === "skip All";
      }
      if (isTemporary(step.to)) lost.add(step.to);
      index++;
    }
    // Ami félúton maradt (megszakítás vagy hiba), visszakapja a régi nevét.
    const left = done.filter(({ to }) => isTemporary(to) && !done.some(({ from }) => from === to));
    for (const { from, to, dir } of left) {
      const error = await run([{ from: to, to: from, dir }], steps.length - 1);
      if (error) await fail(ui, title, "This file got a temporary name, rename it by hand:", to, error);
    }
  } finally {
    void permit.end();
    progress.close();
  }
  return done;
}

/** F7. @param {Ui} ui @param {string} path @returns {Promise<string | null>} az új mappa teljes útvonala */
export async function makeDirectory(ui, path) {
  const title = " Make directory ";
  const answer = await ui.ask({ title, text: ["Create the directory".padEnd(WIDTH)], input: { value: "", width: WIDTH } });
  if (!answer?.value.trim()) return null;
  const permit = new Permit("mkdir");
  const problem = ["Can't create the directory", answer.value];
  try {
    const made = await withPermit(ui, title, permit, problem, () => call({ action: "mkdir", path, name: answer.value, ...permit.params(resolvePath(path, answer.value)) }));
    return made?.path ?? null;
  } catch (error) {
    await fail(ui, title, ...problem, messageOf(error));
    return null;
  } finally {
    void permit.end();
  }
}
