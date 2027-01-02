// @ts-check
import { call, loadFile, saveFile, server, stream } from "./api.js";
import { ask, messageOf, screen, showError, showReadOnly, ui, withProgress } from "./app.js";
import { operation, refresh } from "./browsing.js";
import { formatSums, isSumList, listedPath, parseSums, verdict } from "./checksums.js";
import { baseName, dirName, joinPath, prefixOf, resolvePath, TEMP } from "./files.js";
import { stat as statPath } from "./local.js";
import { outermost, ownerOf } from "./paths.js";
import { stillOpen } from "./permits.js";
import { DIGEST_BATCH } from "./synchronizing.js";
import { humanSize, shorten } from "./text.js";
/*
 * SHA-256 összegek: kiszámolás, mentés, ellenőrzés egy lista szerint.
 */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {import("./panel.js").Panel} Panel */

/** Egy fájl, és a mappa, amelyikhez a neve mérve van; unread: egy mappa, amelyikbe nem lehet belenézni. @typedef {{ base: string, name: string, size: number, unread?: boolean }} Summed */
/** @typedef {{ sum?: string, error?: string } | undefined} SumResult */

/** A kijelölt fájlok, a mappákban lévőkkel együtt; a végén, amelyik mappa nem olvasható. @param {Panel} panel @param {Item[]} items @param {AbortSignal} signal */
async function filesToSum(panel, items, signal) {
  const chosen = new Set(outermost(items.map((item) => joinPath(panel.path, item.fullName))));
  /** @type {Summed[]} */
  const files = [];
  for (const item of items) {
    const full = joinPath(panel.path, item.fullName);
    if (!chosen.has(full)) continue;
    const base = panel.path === TEMP ? dirName(full) : panel.path;
    const found = item.dir ? (await call({ action: "scan", path: dirName(full), data: JSON.stringify([baseName(full)]), target: "", move: "" }, signal)).items : [{ from: full, dir: false, size: item.size }];
    for (const { from, dir, size, unread } of found) {
      const name = from.slice(prefixOf(base).length);
      if (!dir) files.push({ base, name, size });
      else if (unread) files.push({ base, name: `${name}/`, size, unread });
    }
  }
  return [...files.filter(({ unread }) => !unread), ...files.filter(({ unread }) => unread)];
}

/** A fájlok SHA-256 összege, a sorrendjükben. @param {Summed[]} files @param {AbortSignal} signal @param {(...text: string[]) => void} say @returns {Promise<SumResult[]>} */
async function readSums(files, signal, say) {
  const sizeOf = (/** @type {Summed[]} */ some) => some.reduce((sum, { size }) => sum + size, 0);
  const total = sizeOf(files);
  /** @type {SumResult[]} */
  const found = new Array(files.length).fill(undefined);
  let read = 0;
  for (let at = 0, end = 0; at < files.length; at = end) {
    const { base } = files[at];
    while (end < files.length && end - at < DIGEST_BATCH && files[end].base === base) end++;
    const names = files.slice(at, end).map(({ name }) => name);
    const before = read;
    let done = false;
    try {
      for await (const message of stream({ action: "checksums", path: base, data: JSON.stringify(names) }, signal)) {
        if (message.at !== undefined) found[at + message.at] = { sum: message.sum, error: message.error };
        if (message.bytes !== undefined) read = before + message.bytes;
        if (message.done) done = true;
        if (message.scan) say(message.scan, `${humanSize(read)}${total ? ` of ${humanSize(total)}` : ""}`);
      }
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(messageOf(error) === "Unknown action" ? "The helper program is too old for this, update it" : messageOf(error));
    }
    if (!done) throw new Error("The connection was lost");
    if (total) read = sizeOf(files.slice(0, end));
  }
  return found;
}

/** A kijelölt fájlok összegei; egy összegeket tartalmazó fájlon állva viszont az abban felsoroltak ellenőrzése. */
export async function checksums() {
  const { panel, items, marks } = operation();
  if (!items.length || !(await stillOpen(ui, " Checksums ", panel.path))) return;
  const [first] = items;
  if (items.length === 1 && !first.dir && isSumList(baseName(first.fullName))) return verifySums(joinPath(panel.path, first.fullName));
  try {
    const made = await withProgress(" Checksums ", async (say, signal) => {
      say("Scanning the directory", panel.path === TEMP ? "" : panel.path);
      const files = await filesToSum(panel, items, signal);
      const sums = await readSums(files.filter(({ unread }) => !unread), signal, say);
      const rows = files.map((file, i) => ({ file, sum: file.unread ? { error: "This directory can't be read" } : sums[i] }));
      rows.sort((a, b) => Number(!a.sum?.sum) - Number(!b.sum?.sum)); // ami nem olvasható, a végére
      return { files: rows.map(({ file }) => file), sums: rows.map(({ sum }) => sum) };
    });
    if (!made) return;
    if (!made.files.length) return void (await showError("There are no files in it"));
    const saved = await showSums(panel, made.files, made.sums);
    if (saved) await refresh(panel, panel.currentItem?.fullName, marks);
  } catch (error) {
    await showError("Can't compute the checksums", messageOf(error));
  }
}

/** Az elkészült összegek ablaka. @param {Panel} panel @param {Summed[]} files @param {SumResult[]} sums @returns {Promise<boolean>} mentett-e */
async function showSums(panel, files, sums) {
  const title = " SHA-256 checksums ";
  const count = (/** @type {number} */ some, /** @type {string} */ one, /** @type {string} */ more) => `${some} ${some === 1 ? one : more}`;
  const closed = files.filter(({ unread }) => unread).length;
  const failed = sums.filter((result) => !result?.sum).length - closed;
  const missing = [...(failed ? [count(failed, "file", "files")] : []), ...(closed ? [count(closed, "directory", "directories")] : [])].join(" and ");
  const copy = async (/** @type {string} */ text, /** @type {string} */ what) =>
    (await navigator.clipboard?.writeText(text).then(() => true, () => false) ? `${what} on the clipboard.` : "The browser didn't let it on the clipboard.");
  let at = 0;
  let note = missing && files.length > 1 ? `${missing} can't be read, see the end of the list.` : "";
  for (;;) {
    if (files.length === 1) {
      const [{ name }] = files;
      const sum = sums[0]?.sum;
      if (!sum) throw new Error(sums[0]?.error ?? "The file can't be read");
      const answer = await ask({ title, text: [shorten(name, 64), sum, ...(note ? ["", note] : [])], buttons: ["Copy", "Save...", "Close"] });
      if (answer?.button === 1) {
        if (await saveSums(panel, files, sums)) return true;
      } else if (answer?.button !== 0) return false;
      else note = await copy(sum, "It is");
      continue;
    }
    const width = screen.cols >= 120 ? 64 : 20; // keskeny képernyőn az összegnek csak az eleje fér ki
    const room = Math.max(12, Math.min(Math.max(...files.map(({ name }) => name.length)), screen.cols - width - 18));
    const result = await ask({
      title, text: ["Enter Copy the checksum   Ins Copy all   F2 Save all", note || count(files.length, "file", "files")], selected: at, keys: ["Insert", "F2"],
      list: files.map(({ name }, i) => `${i < 9 ? i + 1 : " "}  ${shorten(name, room).padEnd(room)}  ${shorten(sums[i]?.sum ?? sums[i]?.error ?? "can't be read", width).padEnd(width)}`),
    });
    if (!result) return false;
    at = result.button;
    if (result.key === "F2") {
      if (await saveSums(panel, files, sums)) return true;
    } else if (result.key) note = await copy(formatSums(files.flatMap(({ name }, i) => (sums[i]?.sum ? [{ name, sum: String(sums[i]?.sum) }] : []))), missing ? "The readable ones are" : "All are");
    else if (sums[at]?.sum) note = await copy(String(sums[at]?.sum), `That of ${shorten(files[at].name, 30)} is`);
  }
}

/** Az összegek egy sha256sum-listába. @param {Panel} panel @param {Summed[]} files @param {SumResult[]} sums */
async function saveSums(panel, files, sums) {
  const own = files.length === 1 ? `${files[0].name}.sha256` : "SHA256SUMS";
  const answer = await ask({ title: " Save the checksums ", text: ["Save them into the file".padEnd(50)], input: { value: panel.path === TEMP ? joinPath(files[0].base, own) : own, width: 50 } });
  const typed = answer?.value.trim();
  if (!typed) return false;
  try {
    const target = resolvePath(panel.path, typed);
    if (server.readOnly && ownerOf(target) === "server") {
      showReadOnly();
      return false;
    }
    const start = prefixOf(dirName(target));
    const listed = files.flatMap(({ base, name }, i) => {
      const full = joinPath(base, name);
      const sum = sums[i]?.sum;
      return sum && full !== target ? [{ full, sum }] : []; // egy korábbi lista a saját összegét ne tartalmazza
    });
    if (listed.some(({ full }) => !full.startsWith(start))) throw new Error("The list has to be in the directory of the files, or above it.");
    const { exists, dir } = await statPath(target);
    if (dir) throw new Error("There is a directory with this name.");
    if (exists && (await ask({ title: " Save the checksums ", error: true, text: [shorten(typed, 60), "exists already."], buttons: ["Overwrite", "Cancel"] }))?.button !== 0) return false;
    await saveFile(target, new TextEncoder().encode(formatSums(listed.map(({ full, sum }) => ({ name: full.slice(start.length), sum })))), "", "", true);
    return true;
  } catch (error) {
    await showError("Can't save the checksums", messageOf(error));
    return false;
  }
}

/** Épek-e a listában felsorolt fájlok. @param {string} path a lista */
async function verifySums(path) {
  const folder = dirName(path);
  const start = prefixOf(folder);
  try {
    const listed = parseSums(new TextDecoder().decode((await loadFile(path)).data), baseName(path));
    if (!listed.length) return void (await showError("There are no SHA-256 checksums in", path));
    const files = listed.map(({ name }) => {
      const full = listedPath(folder, name);
      return full.startsWith(start) ? { base: folder, name: full.slice(start.length), size: 0 } : { base: dirName(full), name: baseName(full), size: 0 };
    });
    const sums = await withProgress(" Checking the files ", (say, signal) => readSums(files, signal, say));
    if (!sums) return;
    const wrong = listed.flatMap(({ name, sum }, i) => {
      const problem = verdict(sum, sums[i]);
      return problem ? [{ name, problem }] : [];
    });
    const count = `${listed.length} ${listed.length === 1 ? "file" : "files"}`;
    if (!wrong.length) return void (await ask({ title: " Checksums ", text: listed.length === 1 ? [shorten(listed[0].name, 60), "is intact, its checksum is the same."] : [`All ${count} are intact, their checksums are the same.`], buttons: [" Ok "] }));
    const room = Math.max(12, Math.min(Math.max(...wrong.map(({ name }) => name.length)), screen.cols - 34));
    await ask({
      title: " Checksums ", error: true, text: [`${wrong.length} of ${count} ${wrong.length === 1 ? "is" : "are"} not as in the list:`],
      list: wrong.map(({ name, problem }) => `${problem.padEnd(13)}  ${shorten(name, room).padEnd(room)}`),
    });
  } catch (error) {
    await showError("Can't check the files", messageOf(error));
  }
}
