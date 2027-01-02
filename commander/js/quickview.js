// @ts-check
import { loadText, stream } from "./api.js";
import { app, messageOf, otherPanel, panels, saver, screen, state } from "./app.js";
import { baseName, isLocal, joinPath } from "./files.js";
import { menu } from "./menus.js";
import { pdfOverlay } from "./paging.js";
import { createViewer, DOCUMENT, fetchImage, IMAGE, mediaOverlay, PDF } from "./viewing.js";
/*
 * Ctrl+Q: a gyorsnézet, és a kép, amelyik a karakterek fölött látszik.
 */

const QUICK_VIEW_MS = 80;
export const DOCUMENT_WAIT_MS = 300;
export const picture = document.createElement("img");
picture.id = "picture";
picture.hidden = true;
document.body.append(picture);
/**
 * Ctrl+Q: a gyorsnézet, és a fájl, amelyikhez tartozik.
 * A turn egy PDF-ben lapoz: a nézőke billentyűivel, vagy a kerékkel. Hamis, ha ez a billentyű nem az övé.
 * @type {import("./panel.js").Quick & { file: string, timer: number, controller: AbortController | null, url: string, turn?: (key: string, wheel?: boolean) => boolean }}
 */
export let quick = { viewer: null, error: "", summary: null, image: null, file: "", timer: 0, controller: null, url: "" };

// ------------------------------------------------------------------ PDF

/** A gyorsnézet követi a másik panel kurzorát; kis késéssel, hogy lapozáskor ne töltsön be mindent. */
export function updateQuickView() {
  const panel = panels.find((candidate) => candidate.visible && candidate.kind === "view");
  const source = panel && otherPanel(panel);
  const item = source?.kind === "files" ? source.currentItem : undefined;
  const file = source && item ? joinPath(source.path, item.fullName) + (item.dir ? "/" : "") : "";
  if (file === quick.file) return;
  clearTimeout(quick.timer);
  quick.controller?.abort();
  if (quick.url) URL.revokeObjectURL(quick.url);
  quick = { viewer: null, error: "", summary: null, image: null, file, timer: 0, controller: null, url: "" };
  if (!file || !item) return;
  const request = quick;
  const controller = new AbortController();
  request.controller = controller;
  quick.timer = setTimeout(async () => {
    try {
      if (item.dir) await quickSummary(request, file.slice(0, -1), controller.signal);
      else if (state.viewImages && IMAGE.test(item.fullName)) await quickImage(request, file, controller.signal);
      else if (state.viewImages && PDF.test(item.fullName)) await quickPdf(request, file, controller.signal);
      else {
        const next = createViewer(file, state.viewImages && DOCUMENT.test(item.fullName) && !isLocal(file) ? await loadText(file, controller.signal) : undefined);
        await next.open();
        request.viewer = next;
      }
    } catch (error) {
      if (!controller.signal.aborted) request.error = messageOf(error);
    }
    screen.invalidate();
  }, QUICK_VIEW_MS);
}

/** @param {typeof quick} request @param {string} path @param {AbortSignal} signal */
async function quickSummary(request, path, signal) {
  if (baseName(path) === "..") return;
  request.summary = { files: 0, dirs: 0, bytes: 0, denied: 0, done: false };
  for await (const message of stream({ action: "sizes", data: JSON.stringify([path]) }, signal)) {
    const counts = message.sizes?.[0] ?? message;
    if (counts.files !== undefined) {
      request.summary = { files: counts.files, dirs: counts.dirs ?? 0, bytes: counts.bytes ?? 0, denied: counts.denied ?? 0, done: Boolean(message.sizes) };
    }
    screen.invalidate();
  }
}

/** @param {typeof quick} request @param {string} path @param {AbortSignal} signal */
async function quickImage(request, path, signal) {
  const { url, width, height } = await fetchImage(path, signal);
  if (signal.aborted) return URL.revokeObjectURL(url);
  request.url = url;
  request.image = { width, height };
  if (!app.shownImage) picture.src = url;
}

/** @param {typeof quick} request @param {string} path @param {AbortSignal} signal */
async function quickPdf(request, path, signal) {
  const { openPages } = await import("./pdf.js");
  const { pages, paint } = await openPages(path, signal);
  let wanted = 1;
  let busy = false;
  const show = async () => {
    if (busy) return;
    busy = true;
    try {
      while (!signal.aborted && request.image?.page !== wanted) { // amin közben túllapoztak, az kimarad
        const page = wanted;
        const box = screen.cellBox(0, 1, screen.cols / 2 - 2, screen.rows - 6);
        const { blob, width, height } = await paint(page, box.width * devicePixelRatio, box.height * devicePixelRatio);
        if (signal.aborted) return;
        const before = request.url;
        request.url = URL.createObjectURL(blob);
        request.image = { width, height, pages, page };
        if (!app.shownImage) picture.src = request.url;
        if (before) URL.revokeObjectURL(before);
      }
    } finally {
      busy = false;
    }
  };
  request.turn = (key, wheel = false) => {
    const step = { PageDown: 1, " ": 1, ArrowDown: 1, ArrowRight: 1, PageUp: -1, Backspace: -1, ArrowUp: -1, ArrowLeft: -1, Home: -pages, End: pages }[key];
    if (!step) return false;
    if (wheel && busy) return true; // egy érintőpad sok aprót gurít: ne szaladjon végig rajta
    wanted = Math.max(1, Math.min(pages, wanted + step));
    show().catch((error) => {
      if (!signal.aborted) request.error = messageOf(error);
    }).finally(() => screen.invalidate());
    return true;
  };
  await show();
}

/**
 * A kép a Quick view panel belsejében, vagy F3 után az egész képernyőn: ha nagyobb, arányosan kicsinyítve, ha kisebb, eredeti méretben középen.
 * @param {number} panelHeight
 */
export function placePicture(panelHeight) {
  app.shownMedia?.place(screen.cellBox(0, 1, screen.cols, screen.rows - 3), app.overlay === mediaOverlay && !app.dialog && !saver.active && !app.quitted);
  app.shownPdf?.place(screen.cellBox(0, 1, screen.cols, screen.rows - 2), app.overlay === pdfOverlay && !app.dialog && !saver.active && !app.quitted);
  if (app.shownImage) {
    if (!app.shownImage.url || app.dialog || saver.active || app.quitted) picture.hidden = true;
    else fitPicture(app.shownImage, screen.cellBox(0, 1, screen.cols, screen.rows - 2));
    return;
  }
  const index = panels.findIndex((panel) => panel.visible && panel.kind === "view");
  const covered = app.dialog || app.overlay || app.progress || menu.active || app.viewer || app.editor || saver.active || app.quitted || (app.running?.visible ?? false);
  if (index < 0 || !quick.image || !quick.url || covered) {
    picture.hidden = true;
    return;
  }
  const width = screen.cols / 2;
  fitPicture(quick.image, screen.cellBox(index * width + 1, 1, width - 2, panelHeight - 4));
}

/** @param {{ width: number, height: number }} image @param {{ left: number, top: number, width: number, height: number }} box */
function fitPicture(image, box) {
  const scale = Math.min(1, box.width / image.width, box.height / image.height);
  const shownWidth = image.width * scale;
  const shownHeight = image.height * scale;
  Object.assign(picture.style, {
    left: `${box.left + (box.width - shownWidth) / 2}px`, top: `${box.top + (box.height - shownHeight) / 2}px`,
    width: `${shownWidth}px`, height: `${shownHeight}px`,
  });
  picture.hidden = false;
}
