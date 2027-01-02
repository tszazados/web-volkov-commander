// @ts-check
import { loadImage, loadText, readPart } from "./api.js";
import { activePanel, app, ask, messageOf, saver, screen, showError, state, ui } from "./app.js";
import { openWithProgram } from "./commanding.js";
import { PermitNeeded } from "./connection.js";
import { Dialog } from "./dialog.js";
import { drawKeyBar, KEY_LABELS } from "./drawing.js";
import { archiveOf, isHelper, isLocal, isNetwork, joinPath } from "./files.js";
import { isMedia, MediaView } from "./media.js";
import { showPdf } from "./paging.js";
import { outerArchive, ownerOf } from "./paths.js";
import { withLooking } from "./permits.js";
import { DOCUMENT_WAIT_MS, picture, quick } from "./quickview.js";
import { showHelp } from "./settings.js";
import { shorten } from "./text.js";
import { Viewer } from "./viewer.js";
/*
 * F3: a nézőke, a képek, a videók, a dokumentumok.
 */
/** @typedef {import("./app.js").Overlay} Overlay */

export const PDF = /\.pdf$/i;
/** Ezeknek a szövegét a segédprogram olvassa ki (helper/document.go). */
export const DOCUMENT = /\.(docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|ppsx|odt|ott|ods|odp)$/i;
export const IMAGE = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i;

// ------------------------------------------------------------------ Nézőke

/** @param {string} path @param {Uint8Array} [text] */
export function createViewer(path, text) {
  return new Viewer(path, () => screen.invalidate(), (error) => {
    if (error instanceof PermitNeeded) void mayRead(path); // a rendszergazda engedélye járt le
    else void showError("Can't read the file", path, error.message);
  }, text);
}

/** Olvasható-e egy fájl; ha csak rendszergazdaként az, felajánlja. A többi hibát majd a nézőke mondja el. @param {string} path */
export async function mayRead(path) {
  if (ownerOf(path) !== "helper") return true;
  const file = outerArchive(path) || path; // egy tömörített fájlban lévőt ne bontsuk ki kétszer
  try {
    return (await withLooking(ui, " View ", ["Can't open the file", path], () => readPart(file, 0, 1))) !== null;
  } catch {
    return true;
  }
}

/** F4: a szöveg helyett hexában; egy dokumentumon a fájl maga. */
function viewRaw() {
  if (app.viewer?.document) void openText(app.viewer.path);
  else app.viewer?.toggleHex();
}

/** Egy kép letöltése és kibontása. @param {string} path @param {AbortSignal} signal */
export async function fetchImage(path, signal) {
  const url = URL.createObjectURL(await loadImage(path, signal));
  const image = new Image();
  image.src = url;
  try {
    await image.decode();
  } catch {
    URL.revokeObjectURL(url);
    throw new Error("The image can't be displayed");
  }
  return { url, width: image.naturalWidth, height: image.naturalHeight };
}

/** @param {string} path */
function showImage(path) {
  closeImage();
  const shown = { path, url: "", width: 0, height: 0, error: "", controller: new AbortController() };
  app.shownImage = shown;
  app.overlay = { hasCursor: false, draw: () => {}, key: imageKey };
  fetchImage(path, shown.controller.signal).then((image) => {
    if (app.shownImage !== shown) return URL.revokeObjectURL(image.url);
    Object.assign(shown, image);
    picture.src = image.url;
  }).catch((error) => {
    if (app.shownImage === shown) shown.error = messageOf(error);
  }).finally(() => screen.invalidate());
  screen.invalidate();
}

function closeImage() {
  if (!app.shownImage) return;
  app.shownImage.controller.abort();
  if (app.shownImage.url) URL.revokeObjectURL(app.shownImage.url);
  app.shownImage = null;
  app.overlay = null;
  if (quick.url) picture.src = quick.url; // a gyorsnézet képe újra a helyére kerül
}

/** @param {string} key */
function imageKey(key) {
  const path = app.shownImage?.path ?? "";
  if (["Escape", "F3", "F10", "Enter"].includes(key)) closeImage();
  else if (key === "F4") {
    closeImage();
    void openText(path);
  } else {
    const step = ["ArrowRight", "ArrowDown", "PageDown", " "].includes(key) ? 1 : ["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(key) ? -1 : 0;
    const next = step ? neighbour(path, step, (name) => IMAGE.test(name)) : "";
    if (next) showImage(next);
  }
}

/**
 * A panelen a következő vagy az előző ugyanilyen fájl; a kurzor is odamegy. Csak ha a nézett fájlt a panelről nyitottuk meg.
 * @param {string} path @param {number} step @param {(name: string) => boolean} same
 */
function neighbour(path, step, same) {
  const panel = activePanel();
  if (!panel.currentItem || joinPath(panel.path, panel.currentItem.fullName) !== path) return "";
  for (let i = panel.current + step; panel.items[i]; i += step) {
    if (panel.items[i].dir || !same(panel.items[i].fullName)) continue;
    panel.current = i;
    return joinPath(panel.path, panel.items[i].fullName);
  }
  return "";
}

export function drawImageView() {
  if (!app.shownImage) return;
  const { path, url, width, height, error } = app.shownImage;
  const size = url ? `${width} × ${height}` : "";
  screen.attr(0x30);
  screen.fill(0, 0, screen.cols, 1, " ");
  screen.printAt(0, 0, `View: ${shorten(path, screen.cols - 10 - size.length)}`);
  screen.printAt(screen.cols - size.length - 1, 0, size);
  screen.attr(0x07);
  if (!url) screen.printAt(2, 2, error ? `${error}. F4 shows it as text.` : "Loading...");
  drawKeyBar(KEY_LABELS.image);
}

// ------------------------------------------------------------------ Videó és hang

/** @type {Overlay} */
export const mediaOverlay = { hasCursor: false, draw: () => {}, key: (key) => mediaKey(key) };

/** @param {string} path */
function showMedia(path) {
  app.shownMedia?.close();
  app.overlay = mediaOverlay;
  app.shownMedia = new MediaView(path, () => screen.invalidate(), (message) => {
    closeMedia();
    void offerAsItIs(path, message);
  }, () => saver.activity());
  screen.invalidate();
}

function closeMedia() {
  app.shownMedia?.close();
  app.shownMedia = null;
  app.overlay = null;
}

/** @param {string} key */
function mediaKey(key) {
  const shown = app.shownMedia;
  if (!shown) return;
  const step = key === "PageDown" ? 1 : key === "PageUp" ? -1 : 0;
  if (["Escape", "F3", "F10", "Enter"].includes(key)) closeMedia();
  else if (key === "F4") {
    closeMedia();
    void openText(shown.path);
  } else if (key === "F1") void showHelp();
  else if (step) {
    const next = neighbour(shown.path, step, isMedia);
    if (next) showMedia(next);
  } else shown.key(key);
}

/** Amit a nézőke nem tud szépen megmutatni: a saját programjával, vagy a fájl bájtjai. @param {string} path @param {string} message */
async function offerAsItIs(path, message) {
  const own = isHelper(path) && !isNetwork(path) && !archiveOf(path);
  const buttons = [...(own ? [" Open with its program "] : []), " View as text ", " Cancel "];
  const answer = await ask({ title: " View ", text: [message, shorten(path, 70)], buttons });
  const choice = buttons[answer?.button ?? buttons.length - 1];
  if (choice === " View as text ") await openText(path);
  else if (choice !== " Cancel ") await openWithProgram(path);
}

// ------------------------------------------------------------------ Dokumentumok

/** Docx, xlsx, odt és társaik: a szövegük a szokásos nézőkében. @param {string} path */
async function showDocument(path) {
  const controller = new AbortController();
  const waiting = setTimeout(() => {
    ui.progress(new Dialog({ title: " View ", text: ["Reading the document", shorten(path, 60)] }, () => controller.abort()));
  }, DOCUMENT_WAIT_MS);
  let text, problem = "";
  try {
    text = await loadText(path, controller.signal);
  } catch (error) {
    problem = messageOf(error) === "Unknown action" ? "The helper program is too old to read documents" : messageOf(error);
  }
  clearTimeout(waiting);
  ui.progress(null);
  if (controller.signal.aborted || app.overlay || app.dialog || app.viewer || app.editor) return; // közben már mást csinálunk
  if (text) await openText(path, text);
  else await offerAsItIs(path, problem);
}

// ------------------------------------------------------------------ PDF

export async function view() {
  const panel = activePanel();
  const item = panel.currentItem;
  if (!panel.visible || !item || item.dir) return;
  await openViewer(joinPath(panel.path, item.fullName));
}

/** @param {string} path */
export async function openViewer(path) {
  if (!(await mayRead(path))) return;
  if (state.viewImages && PDF.test(path) && !app.viewer) return showPdf(path);
  if (state.viewImages && IMAGE.test(path) && !app.viewer) return showImage(path);
  if (state.viewImages && isMedia(path) && !app.viewer) return showMedia(path);
  if (state.viewImages && DOCUMENT.test(path) && !isLocal(path) && !app.viewer) return showDocument(path); // a böngésző mappáiból nincs, aki kiolvassa
  await openText(path);
}

/** @param {string} path @param {Uint8Array} [text] egy dokumentum szövege */
export async function openText(path, text) {
  if (!text && !(await mayRead(path))) return;
  const next = createViewer(path, text);
  try {
    await next.open();
    app.viewer = next;
  } catch (error) {
    showError("Can't open the file", path, messageOf(error));
  }
  screen.invalidate();
}

/** F7 és Shift+F7 a nézőkében. @param {boolean} next */
async function search(next) {
  const target = app.viewer;
  if (!target) return;
  if (!next || !app.searchText) {
    const result = await ask({ title: " View ", text: ["Search for the string".padEnd(64)], input: { value: app.searchText, width: 64 } });
    if (!result?.value) return;
    app.searchText = result.value;
  }
  if (!target.document && !(await mayRead(target.path))) return;
  try {
    if (!(await target.search(app.searchText, next))) {
      ask({ title: " View ", text: ["Could not find the string", `"${app.searchText}"`], buttons: [" Ok "], error: true });
    }
  } catch (error) {
    showError("Can't read the file", messageOf(error));
  }
}

/** @type {Record<string, (() => void) | undefined>} */
export const viewerActions = {
  "Escape": () => { app.viewer = null; },
  "F3": () => { app.viewer = null; },
  "F2": () => app.viewer?.toggleWrap(),
  "F4": viewRaw,
  "Enter": viewRaw,
  "F7": () => void search(false),
  "Shift+F7": () => void search(true),
  "F1": () => void showHelp(),
};
