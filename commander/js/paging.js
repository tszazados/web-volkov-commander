// @ts-check
import { app, ask, askForm, messageOf, screen, showError } from "./app.js";
import { drawKeyBar, KEY_LABELS } from "./drawing.js";
import { showHelp } from "./settings.js";
import { shorten } from "./text.js";
import { openText } from "./viewing.js";
/*
 * F3 egy PDF-en.
 */
/** @typedef {import("./app.js").Overlay} Overlay */

/** @type {Overlay} */
export const pdfOverlay = { hasCursor: false, stays: true, draw: () => {}, key: (key) => pdfKey(key) };

/** @param {string} path */
export async function showPdf(path) {
  let next;
  try {
    const { PdfView } = await import("./pdf.js");
    if (app.overlay || app.dialog || app.viewer || app.editor) return; // közben már mást csinálunk
    next = new PdfView(path, (wrong) => askPdfPassword(path, wrong), () => screen.invalidate());
  } catch (error) {
    return showError("Can't open the file", path, messageOf(error));
  }
  app.shownPdf = next;
  app.overlay = pdfOverlay;
  screen.invalidate();
}

/** @param {string} path @param {boolean} wrong @returns {Promise<string | null>} */
async function askPdfPassword(path, wrong) {
  const form = await askForm({
    title: " Password ",
    rows: [
      ...(wrong ? [[{ type: /** @type {const} */ ("label"), text: "Wrong password, try again.", bright: true }]] : []),
      [{ type: "label", text: "The password of the file" }],
      [{ type: "label", text: shorten(path, 60), bright: true }],
      [{ type: "input", name: "password", value: "", width: 40, secret: true }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Ok ]", id: "ok" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  return form && form.id !== "cancel" ? String(form.values.password ?? "") : null;
}

function closePdf() {
  app.shownPdf?.close();
  app.shownPdf = null;
  app.overlay = null;
}

/** @param {string} key */
function pdfKey(key) {
  const shown = app.shownPdf;
  if (!shown) return;
  if (["Escape", "F3", "F10", "Enter"].includes(key)) closePdf();
  else if (key === "F4") {
    closePdf();
    void openText(shown.path);
  } else if (key === "F1") void showHelp();
  else if (key === "F5") void gotoPage(shown);
  else if (key === "F7" || key === "Shift+F7") void searchPdf(shown, key !== "F7");
  else shown.key(key);
}

/** @param {import("./pdf.js").PdfView} shown */
async function gotoPage(shown) {
  if (!shown.pages) return;
  const result = await ask({ title: " View ", text: [`Go to page (1-${shown.pages})`], input: { value: String(shown.page), width: 8 } });
  if (result && /^\s*\d+\s*$/.test(result.value ?? "")) shown.goto(Number(result.value));
}

/** @param {import("./pdf.js").PdfView} shown @param {boolean} next */
async function searchPdf(shown, next) {
  if (!next || !app.searchText) {
    const result = await ask({ title: " View ", text: ["Search for the string".padEnd(64)], input: { value: app.searchText, width: 64 } });
    if (!result?.value) return;
    app.searchText = result.value;
  }
  try {
    if (!(await shown.search(app.searchText, next))) {
      ask({ title: " View ", text: ["Could not find the string", `"${app.searchText}"`], buttons: [" Ok "], error: true });
    }
  } catch (error) {
    showError("Can't read the file", messageOf(error));
  }
}

export function drawPdfView() {
  if (!app.shownPdf) return;
  const { path, page, pages, zoom, busy, error } = app.shownPdf;
  const place = pages ? `${typeof zoom === "number" ? `${Math.round(zoom * 100)}%  ` : ""}Page ${page} of ${pages}` : "";
  screen.attr(0x30);
  screen.fill(0, 0, screen.cols, 1, " ");
  screen.printAt(0, 0, `View: ${shorten(path, screen.cols - 10 - place.length)}`);
  screen.printAt(screen.cols - place.length - 1, 0, place);
  screen.attr(0x07);
  if (error) screen.printAt(2, 2, `${shorten(error, screen.cols - 30)}. F4 shows it as text.`);
  else if (busy && !pages) screen.printAt(2, 2, "Loading...");
  drawKeyBar(zoom === "page" ? KEY_LABELS.pdf : KEY_LABELS.pdf.with(1, "Whole"));
}
