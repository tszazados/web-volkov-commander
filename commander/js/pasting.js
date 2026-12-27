// @ts-check
import { activePanel, app, ask, commandLine, keyFor, messageOf, panels, saver, screen, showError, state, ui } from "./app.js";
import { addTemporary, operation, refresh, rereadResults, showResultsOnly } from "./browsing.js";
import { canShareFiles, copiedAs, copiedFiles, forgetCopied, onThisComputer, pathList, rememberFiles, shareFiles, shareFolder } from "./clipboard.js";
import { offerNewHelper } from "./drives.js";
import { baseName, TEMP } from "./files.js";
import { forgetDropped, setDropped } from "./local.js";
import { menu } from "./menus.js";
import { copyOrMove, transferInto } from "./operations.js";
import { boxReachable, CodeWindow, forgetPhone, offerPhone, offerWaiting, pausePhone, phoneState } from "./phone.js";
import { busy } from "./typing.js";
import { perform } from "./working.js";
/*
 * Vágólap: fájlok és nevek másolása, beillesztése, a Windows Intézője, a telefon, és az egérrel ideejtett fájlok.
 */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {import("./panel.js").Panel} Panel */

// ------------------------------------------------------------------ Kedvenc mappák

/** A párosítás kódja a képernyőn; akkor zárul be, ha a telefon elvitte, vagy Escre. @param {import("./phone.js").Offer} offer */
async function showPhoneCode(offer) {
  let open = true;
  const code = document.createElement("img");
  code.id = "code";
  code.alt = offer.link;
  const closed = new Promise((resolve) => {
    const window = new CodeWindow(offer.qr, () => {
      open = false;
      app.overlay = null;
      code.remove();
      resolve(null);
      screen.invalidate();
    }, (x, y, cols, rows) => {
      const box = screen.cellBox(x, y, cols, rows);
      const size = Math.min(box.width, box.height);
      Object.assign(code.style, { left: `${box.left + (box.width - size) / 2}px`, top: `${box.top + (box.height - size) / 2}px`, width: `${size}px`, height: `${size}px` });
      code.hidden = Boolean(app.dialog || saver.active);
    });
    code.src = window.image();
    document.body.append(code);
    app.overlay = window;
    screen.invalidate();
    void (async () => {
      while (open) {
        await new Promise((next) => setTimeout(next, 1500));
        if (open && !(await offerWaiting(offer.offer).catch(() => true))) {
          window.key("Escape");
          await ask({ title: " Phone clipboard ", text: ["The phone has received the connection.", "Allow it in the app on the phone."], buttons: [" Ok "] });
        }
      }
    })();
  });
  await closed;
}

/** Közös vágólap a telefonnal: párosítás, szünet, bontás. */
export async function phoneClipboard() {
  const title = " Phone clipboard ";
  try {
    const phone = await phoneState();
    if (phone === "old") return void (await offerNewHelper(title));
    if (!phone) return void (await showError("This needs the helper program running on this computer.", `Choose This computer in the drive list (${keyFor("Alt+F1")}).`));
    if (!phone.paired) {
      const answer = await ask({
        title, buttons: ["Connect a phone", "Cancel"],
        text: [
          "What you copy on the phone can be pasted on this computer.",
          phone.sends ? "What you copy on this computer appears on the phone by itself." : "From this computer to the phone it works only on Windows.",
          "It goes encrypted, through the Commander's server.",
          ...(phone.receives ? [] : ["Install wl-clipboard or xclip on this computer first."]),
        ],
      });
      if (answer?.button !== 0) return;
    } else {
      const answer = await ask({
        title, buttons: ["Close", "Add a phone", phone.paused ? "Resume" : "Pause", "Disconnect"],
        text: [phone.paused ? "It is paused." : phone.problem ? `Problem: ${phone.problem}` : "It is on.", phone.server],
      });
      if (!answer || answer.button === 0) return;
      if (answer.button === 2) return void (await pausePhone(!phone.paused));
      if (answer.button === 3) {
        const sure = await ask({ title, text: ["Disconnect every phone from this computer?"], buttons: ["Disconnect", "Cancel"] });
        if (sure?.button === 0) await forgetPhone();
        return;
      }
    }
    if (!(await boxReachable())) {
      await showError("The phone can't reach the server's clip folder without a password.", "The README of the program tells what to set in the web server.");
      return;
    }
    await showPhoneCode(await offerPhone());
  } catch (error) {
    await showError("Phone clipboard", messageOf(error));
  }
}

// ------------------------------------------------------------------ Fájlműveletek

/** A fájlok neve, vagy a teljes útvonala a vágólapra, soronként egy. @param {boolean} full */
export async function copyNames(full) {
  const { panel, items } = operation();
  if (!items.length) return;
  try {
    if (!navigator.clipboard) throw new Error(`The browser allows this only over HTTPS; ${keyFor("Ctrl+Insert")} copies the names.`);
    await navigator.clipboard.writeText(full ? pathList(panel.path, items) : items.map((item) => baseName(item.fullName)).join("\n"));
  } catch (error) {
    await showError("Can't use the clipboard", messageOf(error));
  }
}

/** Ennyit a Ctrl+C magától letölt, hogy az Intézőbe is be lehessen illeszteni; többet csak a menüből. */
const SHARE_LIMIT = 20 << 20;

/**
 * Windowson a fájlok a rendszer vágólapjára is; ami nem ezen a gépen van, előbb egy átmeneti mappába.
 * @param {import("./clipboard.js").Copied} record @param {Item[]} items @param {boolean} asked kérték-e külön
 */
async function shareWithExplorer(record, items, asked) {
  if (!(await canShareFiles())) {
    if (asked) await showError("Only the Windows helper program can do this.", `Choose This computer in the drive list (${keyFor("Alt+F1")}).`);
    return;
  }
  if (onThisComputer(record.path)) return shareFiles(record, record.path);
  const small = items.every((item) => !item.dir) && items.reduce((sum, item) => sum + item.size, 0) <= SHARE_LIMIT;
  if (!asked && (!small || record.cut)) return;
  const folder = await shareFolder();
  const result = await transferInto(ui, "copy", " Copy ", record.path, items, folder);
  const flat = record.items.map((item) => ({ ...item, fullName: baseName(item.fullName) }));
  if (result?.done) await shareFiles({ ...record, cut: false, items: flat }, folder);
}

/** A menüből: a kijelölt fájlok az Intézőnek, mérettől függetlenül. */
export async function copyForExplorer() {
  const { panel, items } = operation();
  if (!items.length) return;
  const record = rememberFiles(new ClipboardEvent("copy"), panel.path, items, false);
  try {
    await shareWithExplorer(record, items, true);
  } catch (error) {
    await showError("Can't put the files on the clipboard", messageOf(error));
  }
}

/** A Ctrl+C és Ctrl+X eseménye a panelen. @param {ClipboardEvent} event @param {boolean} cut */
export function copyFiles(event, cut) {
  const { panel, items } = operation();
  if (!items.length) return;
  event.preventDefault();
  if (app.clipboardKey === "Ctrl+Insert") {
    event.clipboardData?.setData("text/plain", items.map((item) => baseName(item.fullName)).join("\n"));
    return;
  }
  const record = rememberFiles(event, panel.path, items, cut);
  // A böngésző az esemény után írja a vágólapot; a segédprogramé legyen az utolsó szó. Ha nem megy, a Commanderen belül akkor is jó.
  setTimeout(() => shareWithExplorer(record, items, false).catch(() => {}), 100);
}

/**
 * Ctrl+V a panelen: a Commanderben vagy máshol másolt fájlok a panel mappájába.
 * @param {Panel} panel @param {string} id @param {FileSystemHandle[]} files @param {string} text ha nem fájlok, a parancssorba
 */
async function pasteFiles(panel, id, files, text) {
  try {
    const record = await copiedFiles(id);
    if (busy()) return;
    if (!record && !files.length) {
      commandLine.insert(text);
      screen.invalidate();
      return;
    }
    if (panel.path === TEMP && record) {
      await addTemporary(record.path, /** @type {any[]} */ (record.items).map((item) => ({ size: 0, date: new Date(0), mode: 0, ...item })));
      return void (await rereadResults(panel));
    }
    if (panel.results) return void showResultsOnly();
    let result;
    let select = "";
    if (record) {
      const items = /** @type {Item[]} */ (record.items);
      const action = record.cut ? "move" : "copy";
      select = baseName(items[0].fullName);
      if (record.path === panel.path && !items.some((item) => item.fullName.includes("/"))) { // ugyanoda: másolatot csak új néven lehet
        if (record.cut || items.length > 1) return void showError("The files are already in this directory.");
        result = await perform(panel, false, (hooks) => copyOrMove(hooks, "copy", panel.path, items, copyName(select, items[0].dir)));
        if (result?.entries[0]?.to) select = baseName(result.entries[0].to);
      } else {
        result = await perform(panel, false, async (hooks) => {
          const moved = await transferInto(hooks, action, record.cut ? " Move " : " Copy ", record.path, items, panel.path);
          if (record.cut && moved?.done) forgetCopied();
          return moved;
        });
      }
    } else {
      const { path, found } = await setDropped(files);
      const items = droppedItems(found);
      select = items[0].fullName;
      result = await perform(panel, false, (hooks) => transferInto(hooks, "copy", " Copy ", path, items, panel.path).finally(() => forgetDropped(path)));
    }
    if (result) await refresh(panel, result.done ? select : panel.currentItem?.fullName);
  } catch (error) {
    await showError("Can't paste the files", messageOf(error));
  }
}

/** "kép.png" → "kép (2).png" @param {string} name @param {boolean} dir */
function copyName(name, dir) {
  const dot = dir ? -1 : name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (2)${name.slice(dot)}` : `${name} (2)`;
}

/** @param {{ name: string, dir: boolean, size: number }[]} found @returns {Item[]} */
const droppedItems = (found) =>
  found.map(({ name, dir, size }, order) => ({ fullName: name, name, ext: "", dir, size, date: new Date(0), order, selected: false, mode: 0 }));

// ------------------------------------------------------------------ Billentyűk

/** Más billentyűre tett másolás és kivágás: a böngésző így is a copy eseményt indítja. @param {string} id */
export function copyByKey(id) {
  app.clipboardKey = id;
  if (!document.execCommand("copy")) void showError("The browser did not allow the copy.");
}

/** Más billentyűre tett beillesztés: a szöveget el lehet kérni, a más programban másolt fájlokat nem. @param {string} id */
export async function pasteByKey(id) {
  try {
    if (!navigator.clipboard?.readText) throw new Error("The browser allows this only over HTTPS.");
    const raw = await navigator.clipboard.readText();
    if (!raw && !app.editor) throw new Error("Files copied in other programs can be pasted only with Ctrl+V.");
    app.clipboardKey = id;
    pasteText(raw, copiedAs(raw), []);
  } catch (error) {
    await showError("Can't use the clipboard", messageOf(error));
  }
}

/** @param {string} raw @param {string} id a Commanderben másolt fájloké @param {FileSystemHandle[]} files @returns {boolean} a miénk volt-e */
export function pasteText(raw, id, files) {
  if (app.editor && !app.dialog && !app.overlay) {
    app.editor.insert(raw);
    screen.invalidate();
    return true;
  }
  const text = raw.trim().replace(/\s*[\r\n]+\s*/g, " ");
  let used = false;
  if (app.running || menu.active || app.progress || (app.viewer && !app.dialog)) return false;
  if (app.dialog) for (const char of text) app.dialog.key(char);
  else if (app.overlay?.paste) app.overlay.paste(text);
  else if (!app.overlay) {
    const panel = activePanel();
    // Shift+Ins, vagy ha már van valami a parancssorban: szöveg kell.
    if (panel.visible && panel.kind === "files" && !commandLine.text && app.clipboardKey !== "Shift+Insert") {
      used = true;
      void pasteFiles(panel, id, files, text);
    } else commandLine.insert(text);
  }
  screen.invalidate();
  return used;
}
// Fájlok behúzása a gépről: a panelbe, amelyik fölött elengedték, a szokásos másolással.
/** @param {DragEvent} event */
export const carriesFiles = (event) => Boolean(event.dataTransfer?.types.includes("Files"));

/** @param {Panel} panel @param {Promise<(FileSystemHandle | null)[]>} handles */
export async function dropFiles(panel, handles) {
  if (panel.path === TEMP) return void showResultsOnly();
  try {
    const { path, found } = await setDropped(/** @type {FileSystemHandle[]} */ ((await handles).filter(Boolean)));
    if (!found.length) return;
    const items = droppedItems(found);
    state.active = panels.indexOf(panel);
    screen.invalidate();
    const result = await perform(panel, false, (hooks) => copyOrMove(hooks, "copy", path, items, panel.path).finally(() => forgetDropped(path)));
    if (result) await refresh(panel, result.done ? baseName(items[0].fullName) : panel.currentItem?.fullName);
  } catch (error) {
    await showError("Can't copy the dropped files", messageOf(error));
  }
}
