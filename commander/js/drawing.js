// @ts-check
import { server } from "./api.js";
import { activePanel, app, commandLine, keys, panels, saver, screen, state, statsBox, tabs, tasks, terminal } from "./app.js";
import { toggleSearch } from "./browsing.js";
import { TEMP } from "./files.js";
import { Form } from "./form.js";
import { Help } from "./help.js";
import { COMMANDS } from "./keys.js";
import { menu } from "./menus.js";
import { drawPdfView } from "./paging.js";
import { ownerOf, shownPath } from "./paths.js";
import { tabsShown } from "./places.js";
import { panelMouse, tabMouse } from "./pointing.js";
import { placePicture, quick, updateQuickView } from "./quickview.js";
import { drawClock } from "./saver.js";
import { isClick } from "./screen.js";
import { link } from "./settings.js";
import { actions } from "./typing.js";
import { drawImageView } from "./viewing.js";
import { backgroundJobs } from "./working.js";
/*
 * Egy képkocka kirajzolása.
 */
/** @typedef {import("./screen.js").Screen} Screen */

// Az alsó sor feliratai, ahogy a VC-ben: lenyomott módosítóval mások.
export const KEY_LABELS = {
  plain: ["Help", "Menu", "View", "Edit", "Copy", "RenMov", "Mkdir", "Delete", "PullDn", "Quit"],
  shift: ["", "Main", "View", "Edit", "Pack", "Rename", "Mkdir", "Delete", "SavSet", "PullDn"],
  ctrl: ["Left", "Right", "", "Label", "Copy", "RenMov", "", "Delete", "", ""],
  alt: ["Left", "Right", "View..", "Edit..", "Memory", "DirSiz", "Find", "Histry", "EGA Ln", "Tree"],
  // A nézőkében: tördelve, tördelés nélkül, hexában.
  wrap: ["Help", "Unwrap", "Quit", "Hex", "", "", "Search", "", "", "Quit"],
  unwrap: ["Help", "Wrap", "Quit", "Hex", "", "", "Search", "", "", "Quit"],
  hex: ["Help", "", "Quit", "ASCII", "", "", "Search", "", "", "Quit"],
  viewShift: ["", "", "", "", "", "", "Search", "", "", ""],
  edit: ["Help", "Save", "", "", "", "", "Search", "", "", "Quit"],
  editShift: ["", "Save..", "", "", "", "", "Search", "", "", "Q&Save"],
  modal: ["Help", "", "", "", "", "", "", "", "", "Quit"],
  image: ["", "", "Quit", "Text", "", "", "", "", "", "Quit"],
  pdf: ["Help", "Width", "Quit", "Text", "Page", "", "Search", "", "", "Quit"],
  diff: ["Help", "Spaces", "Quit", "Undo", "Copy ►", "◄ Copy", "Prev", "Next", "Save", "Quit"],
  media: ["Help", "Pause", "Quit", "Text", "", "", "", "", "", "Quit"],
};

// ------------------------------------------------------------------ Nézőke

/** Egy ablak; amíg látszik, ami alatta van, nem kattintható. @param {{ draw: (screen: Screen) => void } | null} window */
function drawModal(window) {
  if (!window) return;
  screen.zone(0, 0, screen.cols, screen.rows, () => "");
  window.draw(screen);
}

// ------------------------------------------------------------------ Képernyő

export const promptRow = () => screen.rows - (state.keyBar ? 2 : 1);
/** Teljes képernyőn a panelek a parancssorig érnek, különben csak a felső részig. */
const panelHeight = () => (state.fullScreen ? promptRow() : Math.max(10, Math.ceil(promptRow() / 2) + 1));

screen.onFrame = () => {
  const width = screen.cols / 2;
  const promptY = promptRow();
  const height = panelHeight();

  placePicture(height);
  link.hidden = true;
  if (saver.active) return saver.draw(screen);
  screen.attr(0x07);
  screen.fill(0, 0, screen.cols, screen.rows, " ");
  if (app.quitted) {
    terminal.draw(screen, screen.rows);
    screen.cursor(false);
    return;
  }
  if (app.running?.visible) {
    terminal.draw(screen, screen.rows);
    drawModal(app.dialog);
    screen.cursor(!app.dialog || app.dialog.hasCursor);
    return;
  }
  if (app.shownMedia) {
    screen.zone(0, 0, screen.cols, screen.rows, () => "");
    app.shownMedia.draw(screen);
    drawKeyBar(app.shownMedia.element.paused ? KEY_LABELS.media.with(1, "Play") : KEY_LABELS.media);
    if (app.overlay instanceof Help) drawModal(app.overlay);
    drawModal(app.dialog);
    screen.cursor(Boolean(app.dialog?.hasCursor));
    return;
  }
  if (app.shownDiff) {
    screen.zone(0, 0, screen.cols, screen.rows, () => "");
    app.shownDiff.view.draw(screen);
    const { view } = app.shownDiff;
    const usable = [true, view.isText, true, view.canUndo, view.canTake(1), view.canTake(0), true, true, view.modified(0) || view.modified(1), true];
    drawKeyBar(KEY_LABELS.diff.map((label, i) => (!usable[i] ? "" : i === 1 && view.ignoreSpace ? "ShowSp" : label)));
    if (app.overlay instanceof Help) drawModal(app.overlay);
    drawModal(app.dialog);
    screen.cursor(Boolean(app.dialog?.hasCursor));
    return;
  }
  if (app.shownImage || app.shownPdf) {
    screen.zone(0, 0, screen.cols, screen.rows, (mouse) => (mouse.kind === "wheel" && app.shownPdf ? (mouse.wheel > 0 ? "ArrowDown" : "ArrowUp") : ""));
    if (app.shownPdf) drawPdfView();
    else drawImageView();
    if (app.overlay instanceof Form || app.overlay instanceof Help) drawModal(app.overlay);
    drawModal(app.dialog);
    screen.cursor(app.dialog ? app.dialog.hasCursor : Boolean(app.overlay?.hasCursor));
    return;
  }
  if (app.editor) {
    app.editor.drawStatus(screen);
    app.editor.draw(screen, 0, 1, screen.cols, screen.rows - 2);
    drawKeyBar(app.dialog || app.overlay ? KEY_LABELS.modal : barLabels("editor", { plain: KEY_LABELS.edit, shift: KEY_LABELS.editShift }));
    drawModal(app.overlay);
    drawModal(app.dialog);
    screen.cursor(app.dialog ? app.dialog.hasCursor : app.overlay ? app.overlay.hasCursor : true);
    return;
  }
  if (app.viewer) {
    app.viewer.drawStatus(screen);
    app.viewer.draw(screen, 0, 1, screen.cols, screen.rows - 2);
    const text = app.viewer.wrap ? KEY_LABELS.wrap : KEY_LABELS.unwrap;
    const labels = app.viewer.hex ? KEY_LABELS.hex : app.viewer.document ? text.with(3, "Raw") : text;
    drawKeyBar(app.dialog || app.overlay ? KEY_LABELS.modal : barLabels("viewer", { plain: labels, shift: KEY_LABELS.viewShift }));
    drawModal(app.overlay);
    drawModal(app.dialog);
    screen.cursor(Boolean(app.dialog?.hasCursor));
    return;
  }
  terminal.draw(screen, promptY);
  screen.zone(0, 0, screen.cols, promptY, (mouse) => {
    if (mouse.kind === "wheel") terminal.scrollBy(-mouse.wheel, promptY);
    return "";
  });
  updateQuickView();
  for (const panel of panels) panel.locked = server.readOnly && panel.path !== TEMP && ownerOf(panel.path) === "server";
  const strips = panels.map((_, i) => tabsShown(i, width));
  panels.forEach((panel, i) => {
    if (!panel.visible) return;
    screen.zone(i * width, 0, width, height, (mouse) => panelMouse(panel, mouse));
    panel.draw(screen, i * width, width, height, {
      active: i === state.active, miniStatus: state.miniStatus, other: panels[1 - i], quick, tabs: strips[i], current: tabs[i].indexOf(panel),
    });
  });

  commandLine.draw(screen, promptY, state.pathPrompt ? shownPath(activePanel().path) : "");
  if (state.keyBar) drawKeyBar(app.dialog || app.overlay || app.progress || menu.active ? KEY_LABELS.modal : barLabels("panel", KEY_LABELS));
  drawTasks(promptY);
  if (app.speed) drawSpeedSearch(width, height);
  if (state.clock) drawClock(screen);

  screen.zone(0, 0, screen.cols, 1, (mouse) => {
    if (isClick(mouse) && panels.some((panel) => panel.visible)) {
      app.speed = null;
      menu.openAt(mouse.x, mouse.x < width ? 0 : 4);
    }
    return "";
  });
  strips.forEach((strip, i) => {
    if (panels[i].visible) for (const { index, x, text } of strip) screen.zone(i * width + 1 + x, 0, text.length, 1, (mouse) => tabMouse(i, tabs[i][index], mouse));
  });
  if (menu.active) menu.draw(screen);
  drawModal(app.progress);
  drawModal(app.overlay);
  drawModal(app.dialog);
  screen.cursor(app.dialog ? app.dialog.hasCursor : app.overlay ? app.overlay.hasCursor : app.speed ? true : !app.progress && !menu.active);
};

/** A parancssor végén, hol tart, ami a háttérben fut. @param {number} y */
function drawTasks(y) {
  const { status } = tasks;
  if (!status) return;
  const text = ` ${status.text} `;
  screen.attr(status.alert ? 0x4f : 0x30);
  screen.printAt(screen.cols - text.length, y, text);
  screen.zone(screen.cols - text.length, y, text.length, 1, (mouse) => {
    if (isClick(mouse)) void backgroundJobs();
    return "";
  });
}

/** A VC gyorskeresője: kis ablak az aktív panel alján, két kapcsolóval. @param {number} width @param {number} height */
function drawSpeedSearch(width, height) {
  if (!app.speed) return;
  const x = state.active * width + 8;
  const y = Math.min(height - 2, screen.rows - 5);
  const checks = /** @type {const} */ ([["searchAnywhere", "^A anywhere"], ["searchFilters", "^S filter panel"]]);
  screen.attr(0x70);
  screen.printAt(x, y, `╔${"═".repeat(22)}╗`);
  screen.printAt(x, y + 1, `║ Search: ${" ".repeat(13)}║`);
  screen.zone(x, y, 24, 5, () => "");
  checks.forEach(([key, text], i) => {
    screen.printAt(x, y + 2 + i, `║ [${state[key] ? "x" : " "}] ${text.padEnd(17)}║`);
    screen.zone(x + 1, y + 2 + i, 22, 1, (mouse) => {
      if (isClick(mouse)) toggleSearch(key);
      return "";
    });
  });
  screen.printAt(x, y + 4, `╚${"═".repeat(22)}╝`);
  screen.attr(0x30);
  const shown = app.speed.text.slice(-12);
  screen.printAt(x + 10, y + 1, shown.padEnd(12));
  screen.goto(x + 10 + shown.length, y + 1);
}

/**
 * Az alsó sor a mostani kiosztás szerint: az eredeti parancs a VC feliratával, az odatett a sajátjával.
 * @param {import("./keys.js").Context} context
 * @param {{ plain: string[], shift: string[], ctrl?: string[], alt?: string[] }} sets
 */
function barLabels(context, sets) {
  const set = sets[app.modifier] ? app.modifier : "plain";
  const prefix = { plain: "", shift: "Shift+", ctrl: "Ctrl+", alt: "Alt+" }[set];
  return Array.from({ length: 12 }, (_, i) => {
    const key = `${prefix}F${i + 1}`;
    const id = keys.lookup(context, key);
    if (id === key && context === "panel" && !(key in actions)) return ""; // a VC-ben volt, itt nincs
    if (id === key) return sets[set]?.[i] ?? "";
    return COMMANDS[context].find((command) => command.id === id)?.short ?? "";
  });
}

/** @param {string[]} labels */
export function drawKeyBar(labels) {
  const count = screen.cols < 100 ? 10 : 12; // 80 oszlopban a tizenkettő felirata nem férne ki
  const y = screen.rows - 1;
  if (!labels[10] && app.modifier === "plain" && keys.ownerOf("panel", "F11")?.id === "#browser") labels = Object.assign([...labels], { 10: "FulScr" });
  Array.from({ length: count }, (_, i) => labels[i] ?? "").forEach((label, i) => {
    const x = Math.floor((i * screen.cols) / count);
    const width = Math.floor(((i + 1) * screen.cols) / count) - x;
    const number = String(i + 1);
    const last = i === count - 1;
    screen.attr(0x07);
    screen.printAt(x, y, number);
    screen.attr(0x30);
    screen.printAt(x + number.length, y, label.padEnd(width - number.length - (last ? 0 : 1)));
    const prefix = { plain: "", shift: "Shift+", ctrl: "Ctrl+", alt: "Alt+" }[app.modifier];
    screen.zone(x, y, width, 1, (mouse) => (isClick(mouse) ? `${prefix}F${i + 1}` : ""));
  });
}

screen.onDrawn = () => {
  const { cells, ms } = screen.stats;
  if (cells < 2) return; // a kurzorvillogás ne írja felül az utolsó érdemi mérést
  statsBox.textContent =
    `${screen.cols}×${screen.rows}, cella ${screen.cellW}×${screen.cellH} px\nutolsó képkocka: ${cells} cella, ${ms.toFixed(1)} ms`;
};

// Az óra kettőspontja fél másodpercenként villog.
setInterval(() => {
  if (state.clock && !saver.active) screen.invalidate();
}, 500);
