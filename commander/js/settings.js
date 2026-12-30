// @ts-check
import { fileURL, isSingle } from "./address.js";
import { call, saveFile, server } from "./api.js";
import { app, ask, askForm, BLANK_DELAYS, colorsOf, keys, messageOf, MODES, saver, saveState, screen, showError, state, STORAGE_KEY, tabs, terminal } from "./app.js";
import { SCHEMES } from "./colors.js";
import { diffOverlay } from "./comparing.js";
import { DENSITIES } from "./grid.js";
import { Help } from "./help.js";
import { highlight } from "./highlight.js";
import { KeyboardWindow } from "./keyboard.js";
import { keyText } from "./keys.js";
import { pdfOverlay } from "./paging.js";
import { syntax } from "./syntax.js";
import { NAME } from "./version.js";
import { mediaOverlay } from "./viewing.js";
/*
 * Beállítások, színek, képernyőméret, billentyűk, súgó, kilépés.
 */

/** A súgóban lévő hivatkozás fölé kerülő igazi link, hogy kattintani lehessen rá. */
export const link = document.createElement("a");
link.id = "link";
link.target = "_blank";
link.rel = "noopener noreferrer";
link.hidden = true;
document.body.append(link);

// ------------------------------------------------------------------ PDF

export function nextMode() {
  state.mode = (state.mode + 1) % MODES.length;
  screen.setMode(...MODES[state.mode], state.dense);
}

/** Shift+F11: egyszeres, másfélszeres, kétszeres, és elölről. */
export function nextDensity() {
  state.dense = (state.dense + 1) % DENSITIES.length;
  screen.setMode(...MODES[state.mode], state.dense);
  saveState();
}

/** Options / Colors: a lista a választott színeket azonnal mutatja, az Esc az előzőket adja vissza. */
export async function chooseColors() {
  const answer = await ask({
    title: " Colors ", text: [], list: SCHEMES.map(({ name }) => name), selected: Math.max(0, SCHEMES.findIndex(({ id }) => id === state.colors)),
    onMove: (index) => screen.setColors(SCHEMES[index].papers),
  });
  if (answer) state.colors = SCHEMES[answer.button].id;
  screen.setColors(colorsOf(state.colors));
  saveState();
}

// ------------------------------------------------------------------ Beállítások

export async function configuration() {
  const result = await askForm({
    title: " Configuration ", colors: "config",
    rows: [
      [{ type: "label", text: "Screen blank delay", bright: true }],
      BLANK_DELAYS.map((minutes) => /** @type {import("./form.js").Field} */ ({
        type: "radio", name: "blank", text: minutes ? `${minutes} min` : "Off", value: String(minutes), checked: state.blank === minutes,
      })),
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Panel options", bright: true }],
      [{ type: "check", name: "showHidden", text: "Show hidden files", value: state.showHidden },
        { type: "check", name: "insertDown", text: "Insert moves down", value: state.insertDown }],
      [{ type: "check", name: "autoTree", text: "Auto change directory", value: state.autoTree },
        { type: "check", name: "autoSizes", text: "auto Directory sizes", value: state.autoSizes }],
      [{ type: "check", name: "searchAnywhere", text: "seaRch in whole name", value: state.searchAnywhere },
        { type: "check", name: "searchFilters", text: "search filTers panel", value: state.searchFilters }],
      [{ type: "check", name: "highlight", text: "cOlor files by their type", value: state.highlight }],
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Screen options", bright: true }],
      [{ type: "check", name: "keyBar", text: "Key bar", value: state.keyBar },
        { type: "check", name: "miniStatus", text: "miNi status", value: state.miniStatus },
        { type: "check", name: "clock", text: "cLock", value: state.clock }],
      [{ type: "check", name: "pathPrompt", text: "Path prompt", value: state.pathPrompt },
        { type: "check", name: "fullScreen", text: "Full screen", value: state.fullScreen },
        { type: "check", name: "autoMenus", text: "Auto menus", value: state.autoMenus }],
      [{ type: "check", name: "autoSave", text: "aUto save setup", value: state.autoSave },
        { type: "check", name: "tabs", text: "directory taBs", value: state.tabs }],
      [{ type: "check", name: "trash", text: "F8 offers the trasH", value: state.trash },
        { type: "check", name: "syntax", text: "hiGhlight syntax", value: state.syntax }],
      [{ type: "check", name: "viewImages", text: "View images, videos and documents", value: state.viewImages }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Save ]", id: "save" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  const { values } = result;
  for (const key of ["showHidden", "insertDown", "autoTree", "autoSizes", "keyBar", "miniStatus", "clock", "pathPrompt", "fullScreen", "autoMenus", "autoSave", "viewImages", "searchAnywhere", "searchFilters", "tabs", "trash", "syntax", "highlight"]) {
    /** @type {Record<string, unknown>} */ (state)[key] = values[key] === true;
  }
  state.blank = Number(values.blank ?? state.blank);
  applySettings();
}

/** @param {"autoMenus" | "pathPrompt" | "keyBar" | "fullScreen" | "autoSizes" | "viewImages" | "miniStatus" | "autoSave" | "clock" | "showHidden" | "searchAnywhere" | "searchFilters" | "tabs" | "highlight"} key */
export function toggleSetting(key) {
  return () => {
    state[key] = !state[key];
    applySettings();
  };
}

/** A böngésző teljes képernyője az alsó sorra kattintva vagy más billentyűről; az F11-et maga a böngésző kezeli. */
export async function browserFullScreen() {
  try {
    if (document.fullscreenElement) return void (await document.exitFullscreen());
    if (matchMedia("(display-mode: fullscreen)").matches) return void showError("Press F11 to leave the full screen.");
    await document.documentElement.requestFullscreen();
    await /** @type {any} */ (navigator).keyboard?.lock?.(["Escape"]); // különben az Esc kilépne belőle
  } catch (error) {
    showError("The browser did not allow the full screen", messageOf(error));
  }
}

/** Options / read-only server: a szerveren lévő kapcsoló, minden böngészőre érvényes. */
export async function toggleReadOnly() {
  try {
    server.readOnly = (await call({ action: "readonly", on: server.readOnly ? 0 : 1 })).readonly;
  } catch (error) {
    showError("Can't change it", messageOf(error));
  }
  screen.invalidate();
}

/** Options / Keyboard: a billentyűk átállítása. */
export async function keyboard() {
  const confirm = async (/** @type {string[]} */ ...text) => (await ask({ title: " Keyboard ", text, buttons: ["Yes", "No"] }))?.button === 0;
  await new Promise((resolve) => {
    app.overlay = new KeyboardWindow(keys, confirm, () => resolve(null));
    screen.invalidate();
  });
  app.overlay = null;
  saveState();
  screen.invalidate();
}

function applySettings() {
  saver.minutes = state.blank;
  syntax.on = state.syntax;
  highlight.on = state.highlight;
  saver.activity();
  for (const panel of tabs.flat()) {
    if (panel.showHidden !== state.showHidden) {
      panel.showHidden = state.showHidden;
      panel.refilter();
    }
  }
  saveState();
  screen.invalidate();
}

/** Shift+F9: a beállítások a szerverre is, hogy másik böngészőben is meglegyenek. */
export async function saveSetup() {
  if (!app.configDir) return;
  saveState(true);
  try {
    await saveFile(`${app.configDir}/setup.json`, new TextEncoder().encode(localStorage.getItem(STORAGE_KEY) ?? "{}"), "", "", true);
  } catch (error) {
    showError("Can't save the setup", messageOf(error));
  }
}

/** F10. */
export async function quit() {
  if (server.demo) {
    return void (await ask({
      title: ` ${NAME} `, buttons: [" All right "],
      text: ["Quit? That makes no sense here :)", "", "This is a demo, there is no DOS to go back to.", "Have a look around, then just close the tab."],
    }));
  }
  const answer = await ask({ title: ` ${NAME} `, text: ["Do you want to quit?"], buttons: ["Yes", "No", ...(isSingle() ? ["Log out"] : [])] });
  if (answer?.button === 2) return void (location.href = fileURL("logout"));
  if (answer?.button !== 0) return;
  app.quitted = true;
  terminal.cols = screen.cols;
  terminal.rows = screen.rows;
  terminal.write(`\r\n${NAME} has finished. Press any key to start it again.\r\n`);
}

/** @param {string} url @param {number} x @param {number} y @param {number} width */
function placeLink(url, x, y, width) {
  const box = screen.cellBox(x, y, width, 1);
  link.href = url;
  Object.assign(link.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  link.hidden = false;
}

export async function showHelp() {
  await new Promise((resolve) => {
    const under = app.overlay === pdfOverlay || app.overlay === mediaOverlay || app.overlay === diffOverlay ? app.overlay : null;
    app.overlay = new Help(() => {
      app.overlay = under;
      resolve(null);
    }, placeLink, keys.changes.map(({ context, label, keys: own }) => ({ context, label, key: own.map((key) => keyText(key)).join(", ") || "-" })));
    screen.invalidate();
  });
}
