// @ts-check
import { activePanel, app, canvas, commandLine, keys, messageOf, otherPanel, panels, saver, saveState, screen, showError, state, statsBox, tabs, tasks, terminal } from "./app.js";
import { branchView, chooseDirectory, chooseFilter, collect, enter, followTree, goTo, open, openArchive, parent, rereadNow, selectGroup, showPanel, speedSearch, swapPanels, toggleBoth, toggleInfo, toggleKind, togglePanel, toggleSearch } from "./browsing.js";
import { copiedId, pastedFiles } from "./clipboard.js";
import { editConfigFile, execute, EXTENSION_TEMPLATE, history, insertFileName, memoryInfo, MENU_TEMPLATE, runOnEach, stop, userMenu, volumeLabel } from "./commanding.js";
import { compareTwo } from "./comparing.js";
import { promptRow } from "./drawing.js";
import { chooseDrive, downloadHelper } from "./drives.js";
import { edit, editNamed, editorActions } from "./editing.js";
import { TEMP } from "./files.js";
import { KeyboardWindow } from "./keyboard.js";
import { DOUBLE_SHIFT } from "./keys.js";
import { shareLink } from "./linking.js";
import { menu, palette } from "./menus.js";
import { carriesFiles, copyByKey, copyFiles, copyForExplorer, copyNames, dropFiles, pasteByKey, pasteText, phoneClipboard } from "./pasting.js";
import { closeTab, favorites, newTab, recentDirectories, showTab, stepTab } from "./places.js";
import { quick } from "./quickview.js";
import { multiRename, renameHere } from "./renaming.js";
import { findDuplicates, findFile, markCopies } from "./searching.js";
import { browserFullScreen, chooseColors, configuration, keyboard, nextDensity, nextMode, quit, saveSetup, showHelp, toggleSetting } from "./settings.js";
import { checksums } from "./summing.js";
import { synchronize } from "./synchronizing.js";
import { remove, trash } from "./trashing.js";
import { view, viewerActions } from "./viewing.js";
import { attributes, backgroundJobs, compareDirectories, copy, createDirectory, directorySizes, measureItem, move, pack } from "./working.js";
/*
 * A billentyűk parancsai, és hogy melyik ablak kapja meg a leütést.
 */
/** @typedef {import("./panel.js").Panel} Panel */

/** Csak látható fájlpanelen fut le. @param {(panel: Panel) => void} action */
const onPanel = (action) => () => {
  const panel = activePanel();
  if (panel.visible && panel.kind === "files") action(panel);
};

/** Amíg legalább egy panel látszik, azé a billentyű, különben a kimeneté és a parancssoré. @param {(panel: Panel) => void} onFiles @param {() => void} otherwise */
const panelOr = (onFiles, otherwise) => () => {
  if (activePanel().visible && activePanel().kind === "view") return; // azt a nézőke kezeli
  if (panels.some((panel) => panel.visible)) onPanel(onFiles)();
  else otherwise();
};

/** Balra-jobbra: a több névoszlopos nézetekben a panelé, máskor a parancssoré. @param {-1 | 1} step */
const sideways = (step) => () => {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files" || panel.nameColumns < 2) commandLine.move(step);
  else if (step < 0) panel.left();
  else panel.right();
};

/** @type {Record<string, (() => void) | undefined>} */
export const actions = {
  "Ctrl+F5": () => void copy(true),
  "Ctrl+F8": () => void remove(true),
  "#browser": () => void browserFullScreen(),
  "ArrowDown": panelOr((panel) => panel.move(1), () => commandLine.recall(1)),
  "ArrowUp": panelOr((panel) => panel.move(-1), () => commandLine.recall(-1)),
  "ArrowLeft": sideways(-1),
  "ArrowRight": sideways(1),
  "PageDown": panelOr((panel) => panel.pageDown(), () => terminal.scrollBy(1 - promptRow(), promptRow())),
  "PageUp": panelOr((panel) => panel.pageUp(), () => terminal.scrollBy(promptRow() - 1, promptRow())),
  "Home": panelOr((panel) => panel.home(), () => commandLine.move(-Infinity)),
  "End": panelOr((panel) => panel.end(), () => commandLine.move(Infinity)),
  "Enter": () => (commandLine.text.trim() ? execute() : onPanel(() => void enter())()),
  "Ctrl+Enter": insertFileName,
  "Ctrl+ArrowUp": onPanel((panel) => void newTab(panel)),
  "Ctrl+ArrowDown": onPanel(closeTab),
  "Ctrl+ArrowLeft": onPanel((panel) => stepTab(panel, -1)),
  "Ctrl+ArrowRight": onPanel((panel) => stepTab(panel, 1)),
  "Ctrl+PageUp": onPanel(parent),
  "Ctrl+PageDown": onPanel(openArchive),
  "Backspace": () => commandLine.backspace(),
  "Delete": () => commandLine.delete(),
  "Escape": () => {
    if (commandLine.text) commandLine.text = "";
    else activePanel().setNarrow(null);
  },
  "Ctrl+y": () => { commandLine.text = ""; },
  "Ctrl+s": () => commandLine.move(-1),
  "Ctrl+d": () => (commandLine.text && !/F\d+$/.test(app.clipboardKey) ? commandLine.move(1) : void favorites()), // funkcióbillentyűről mindig a kedvencek
  "Ctrl+e": () => commandLine.recall(-1),
  "Ctrl+x": () => commandLine.recall(1),
  "Insert": onPanel((panel) => {
    if (state.insertDown) panel.toggleCurrent();
    else {
      panel.toggleCurrent();
      panel.move(-1);
    }
  }),
  "NumpadAdd": () => selectGroup("select"),
  "NumpadSubtract": () => selectGroup("unselect"),
  "NumpadMultiply": () => selectGroup("invert"),
  "NumpadDivide": () => onPanel((panel) => panel.restoreSelection())(),
  "Ctrl+m": onPanel(() => void multiRename()),
  "Ctrl+a": () => void attributes(),
  "Ctrl+g": onPanel(() => void runOnEach()),
  "Ctrl+f": () => { if (activePanel().visible) void chooseFilter(activePanel()); },
  "F1": () => void showHelp(),
  "F2": () => void userMenu(),
  "F3": () => void view(),
  "F4": edit,
  "Shift+F4": () => void editNamed(),
  "F5": () => void copy(),
  "Shift+F5": () => void pack(),
  "F6": () => void move(),
  "Ctrl+F6": () => void move(true),
  "Shift+F6": onPanel(() => void renameHere()),
  "F7": () => void createDirectory(),
  "F8": () => void remove(),
  "F10": () => void quit(),
  "Shift+F9": () => void saveSetup(),
  "Ctrl+q": () => toggleKind("view"),
  "Tab": () => { if (otherPanel().visible) state.active = 1 - state.active; },
  "F9": () => menu.open(state.active === 1 && activePanel().visible ? 4 : 0),
  "Ctrl+F1": () => togglePanel(panels[0]),
  "Ctrl+F2": () => togglePanel(panels[1]),
  "Ctrl+o": toggleBoth,
  "Ctrl+p": () => { if (activePanel().visible) togglePanel(otherPanel()); },
  "Ctrl+u": swapPanels,
  "Ctrl+r": () => rereadNow(activePanel()),
  "Ctrl+l": toggleInfo,
  "Ctrl+b": onPanel((panel) => void branchView(panel)),
  "Alt+F1": () => void chooseDrive(0),
  "Alt+F2": () => void chooseDrive(1),
  "Alt+F5": () => void memoryInfo(),
  "Alt+F6": directorySizes,
  "Alt+F7": () => void findFile(),
  "Alt+F8": () => void history(),
  "Alt+F9": nextMode,
  "Alt+F10": () => void chooseDirectory(),
  "Alt+F12": () => void recentDirectories(),
  "Shift+F1": () => { statsBox.hidden = !statsBox.hidden; },
  "#palette": () => void palette(),
  "#compare": () => void compareDirectories(),
  "#sync": () => void synchronize(),
  "#trash": () => void trash(),
  "#diff": () => void compareTwo(),
  "#jobs": () => void backgroundJobs(),
  "#share": () => void shareLink(),
  "#checksums": onPanel(() => void checksums()),
  "#temp": () => void goTo(activePanel(), TEMP),
  "#toTemp": onPanel((panel) => void collect(panel, panel.operands)),
  "#duplicates": onPanel(() => void findDuplicates()),
  "#copies": onPanel(() => void markCopies()),
  "#fullNames": onPanel(() => void copyNames(true)),
  "#explorer": onPanel(() => void copyForExplorer()),
  "#phone": () => void phoneClipboard(),
  "#label": () => void volumeLabel(),
  "#helper": () => void downloadHelper(),
  "#menuFile": () => void editConfigFile("vc.mnu", MENU_TEMPLATE),
  "#extensions": () => void editConfigFile("vc.ext", EXTENSION_TEMPLATE),
  "#configuration": () => void configuration(),
  "#keys": () => void keyboard(),
  "#colors": () => void chooseColors(),
  "#dense": nextDensity,
  "#keyBar": toggleSetting("keyBar"),
  "#fullScreen": toggleSetting("fullScreen"),
  "#hidden": toggleSetting("showHidden"),
  "#highlight": toggleSetting("highlight"),
  "#tabs": toggleSetting("tabs"),
};

/** @param {KeyboardEvent} event */
function updateModifier(event) {
  const now = event.altKey ? "alt" : event.ctrlKey ? "ctrl" : event.shiftKey ? "shift" : "plain";
  if (now === app.modifier) return;
  app.modifier = now;
  screen.invalidate();
}

/** A billentyű neve módosítókkal, pl. "Ctrl+Shift+z", "Shift+ArrowLeft", "Alt+F7". @param {KeyboardEvent} event */
function keyName(event) {
  const letter = event.key.length === 1;
  const modified = event.ctrlKey || event.altKey;
  const key = modified && letter ? event.key.toLowerCase() : event.key;
  const shift = event.shiftKey && (!letter || modified) ? "Shift+" : "";
  return (event.ctrlKey ? "Ctrl+" : "") + (event.altKey ? "Alt+" : "") + shift + key;
}

/** Ennyi ideje van egy leütésnek, és utána a következőnek. */
const TAP_MS = 400;
/** A magában lenyomott Shift: mikor nyomták le, és mikor engedték fel az előzőt; 0, ha közben más történt. */
const tap = { down: 0, last: 0 };
addEventListener("keydown", (event) => {
  const alone = event.key === "Shift" && !event.ctrlKey && !event.altKey && !event.metaKey && !saver.active;
  if (!alone) tap.down = tap.last = 0;
  else if (!event.repeat) tap.down = event.timeStamp;
});
addEventListener("mousedown", () => { tap.down = tap.last = 0; });
addEventListener("blur", () => { tap.down = tap.last = 0; });
addEventListener("keyup", (event) => {
  if (event.key !== "Shift" || !tap.down) return;
  const quick = event.timeStamp - tap.down < TAP_MS;
  const second = quick && tap.last > 0 && tap.down - tap.last < TAP_MS;
  tap.down = 0;
  tap.last = quick && !second ? event.timeStamp : 0;
  const asked = app.overlay instanceof KeyboardWindow && app.overlay.waiting; // épp ezt állítják be
  if (!second || app.dialog || app.progress || (app.overlay && !asked)) return; // egy ablakban semmit se zavarjon
  dispatchEvent(new KeyboardEvent("keydown", { key: DOUBLE_SHIFT, cancelable: true }));
});

/** Az egymás után érkező billentyűk sorban futnak, ha egy ablak lassan (a szerverre várva) dolgozza fel őket. */
let modalQueue = Promise.resolve();

addEventListener("keydown", (event) => {
  updateModifier(event);
  if (event.key === "Alt") event.preventDefault(); // a böngésző menüje ne vigye el a fókuszt
  if (saver.activity() || app.quitted) { // az ébresztő billentyű nem csinál mást
    event.preventDefault();
    if (app.quitted && !["Alt", "Control", "Shift"].includes(event.key)) {
      app.quitted = false;
      terminal.reset();
    }
    screen.invalidate();
    return;
  }
  if (event.metaKey || ["Alt", "Control", "Shift", "Dead"].includes(event.key)) return;
  const functionKey = /^F([1-9]|1[0-2])$/.test(event.key);
  const altGraph = event.getModifierState("AltGraph");
  const typed = altGraph || !(event.ctrlKey || event.altKey);
  const gray = typed && /^Numpad(Add|Subtract|Multiply|Divide)$/.test(event.code);
  const pressed = gray && !app.editor && !app.viewer ? event.code : altGraph ? event.key : keyName(event);
  if (app.overlay instanceof KeyboardWindow && app.overlay.waiting && !app.dialog) { // most bármi lehet
    event.preventDefault();
    void app.overlay.take(gray ? event.code : pressed).then(() => screen.invalidate());
    screen.invalidate();
    return;
  }
  const context = app.editor ? "editor" : app.viewer ? "viewer" : "panel";
  const custom = keys.isCustom(context, pressed);
  if (event.ctrlKey && event.shiftKey && !app.editor && !custom) return;
  if (context === "panel" ? keys.lookup("panel", pressed) === "#browser" : pressed === "F11" && !custom) {
    if (event.isTrusted && pressed === "F11") return; // a böngésző sajátja jobb: abból az Esc nem lép ki
    event.preventDefault();
    void browserFullScreen();
    return;
  }
  if (context === "panel" ? keys.lookup("panel", pressed) === "#dense" : pressed === "Shift+F11" && !custom) { // ez is bárhol működik
    event.preventDefault();
    nextDensity();
    return;
  }

  const modal = app.dialog ?? app.overlay ?? app.progress ?? (menu.active ? menu : null);
  app.clipboardKey = pressed;
  if (modal === menu && keys.lookup("panel", pressed) === "#palette") { // aki a menüben nem találja
    event.preventDefault();
    void palette();
    return;
  }
  if (app.running && !app.dialog) {
    if (event.ctrlKey && event.key.toLowerCase() === "c") stop();
    else if (!typed && !functionKey) return;
    event.preventDefault();
    return;
  }
  if (modal) {
    if (!typed && !functionKey) return;
    event.preventDefault();
    const key = event.shiftKey && event.key === "Tab" ? "Shift+Tab" : event.key;
    const target = modal;
    modalQueue = modalQueue.then(() => target.key(key)).catch((error) => void showError(messageOf(error))).then(() => screen.invalidate());
    screen.invalidate();
    return;
  }
  if (app.editor) {
    const name = keys.lookup("editor", pressed);
    if (["Ctrl+c", "Ctrl+x", "Ctrl+v"].includes(name)) {
      if (!custom) return; // a vágólap a böngésző copy/cut/paste eseményein át megy, ezeket nem szabad elnyelni
      event.preventDefault();
      if (name === "Ctrl+v") void pasteByKey(name);
      else copyByKey(name);
      return;
    }
    const action = editorActions[name];
    const used = action ? (action(), true) : !name || (custom || typed || event.ctrlKey || name.startsWith("Alt+Shift+") ? app.editor.key(name) : false);
    if (used || functionKey) event.preventDefault();
    screen.invalidate();
    return;
  }
  if (app.viewer) {
    const name = keys.lookup("viewer", pressed);
    const viewerName = name === pressed ? (event.ctrlKey ? "Ctrl+" : "") + (event.shiftKey && functionKey ? "Shift+" : "") + event.key : name;
    const action = viewerActions[viewerName];
    action?.();
    if (action || !name || app.viewer?.key(viewerName) || functionKey) event.preventDefault();
    screen.invalidate();
    return;
  }

  // Gyorskeresés: Alt+betű kezdi, utána a sima betűk is folytatják.
  const filesPanel = activePanel().visible && activePanel().kind === "files";
  const char = [...event.key].length === 1 ? event.key : "";
  if (filesPanel && char && !custom && ((event.altKey && !event.ctrlKey && !altGraph) || (app.speed && typed))) {
    event.preventDefault();
    if (!app.speed) activePanel().setNarrow(null); // új keresés: a régi szűrés véget ér
    const text = (app.speed?.text ?? "") + char;
    if (speedSearch(text)) app.speed = { text };
    else app.speed ??= { text: "" };
    screen.invalidate();
    return;
  }
  if (app.speed) {
    if (event.key === "Backspace") {
      event.preventDefault();
      app.speed = { text: app.speed.text.slice(0, -1) };
      speedSearch(app.speed.text, true);
      screen.invalidate();
      return;
    }
    const toggled = { "Ctrl+a": /** @type {const} */ ("searchAnywhere"), "Ctrl+s": /** @type {const} */ ("searchFilters") }[pressed];
    const step = { ArrowDown: /** @type {const} */ (1), ArrowUp: /** @type {const} */ (-1) }[event.key];
    if (toggled || (step && app.speed.text && !event.ctrlKey && !event.shiftKey)) {
      event.preventDefault();
      if (toggled) toggleSearch(toggled);
      else if (step) activePanel().findNext({ text: app.speed.text, anywhere: state.searchAnywhere }, step);
      screen.invalidate();
      return;
    }
    app.speed = null; // a szűrés megmarad: a parancs a leszűrt fájlokra vonatkozik
    if (event.key === "Escape") {
      activePanel().setNarrow(null);
      event.preventDefault();
      screen.invalidate();
      return;
    }
  }

  // A Tree panel a saját billentyűit kezeli, és a másik panel követi.
  const panel = activePanel();
  if (panel.visible && panel.kind === "tree" && panel.tree && !commandLine.text && pressed !== DOUBLE_SHIFT) {
    if (event.key === "Enter") {
      event.preventDefault();
      const other = otherPanel(panel);
      if (other.kind === "tree") other.kind = "files";
      showPanel(other);
      void open(other, panel.tree.path).then(() => { if (panels.includes(other)) state.active = panels.indexOf(other); });
      return;
    }
    if (!event.ctrlKey && !event.altKey && !functionKey && event.key !== "Tab" && event.key !== "Escape") {
      const tree = panel.tree;
      event.preventDefault();
      void tree.key(event.key).then((used) => {
        if (!used && typed && char) commandLine.insert(char);
        followTree(panel);
        screen.invalidate();
      });
      return;
    }
  }

  const inQuickView = activePanel().visible && activePanel().kind === "view" && !commandLine.text;
  const viewName = (event.ctrlKey ? "Ctrl+" : "") + event.key;
  if (inQuickView && !event.altKey && (quick.viewer ? quick.viewer.key(viewName) : quick.turn?.(viewName))) {
    event.preventDefault();
    return;
  }
  // A paneleken a vágólap a böngésző copy, cut és paste eseményein át megy. A Ctrl+X, ha a parancssorban van valami, a következő parancs.
  const name = keys.lookup("panel", pressed);
  if (["Ctrl+c", "Ctrl+Insert", "Ctrl+v", "Shift+Insert"].includes(name) || (name === "Ctrl+x" && filesPanel && !commandLine.text)) {
    if (!custom) return;
    event.preventDefault();
    if (["Ctrl+v", "Shift+Insert"].includes(name)) void pasteByKey(name);
    else copyByKey(name);
    return;
  }
  const under = panel.currentItem;
  if (pressed === " " && filesPanel && !commandLine.text) { // üres parancssorba szóköz sem kell: ott észrevétlenül elvenné a következő Space-t
    event.preventDefault();
    if (!under?.dir || under.fullName === "..") return;
    void measureItem(panel, under);
    panel.move(1);
    saveState();
    screen.invalidate();
    return;
  }
  const numbered = filesPanel && state.tabs && tabs[state.active].length > 1 ? tabs[state.active][Number(/^Ctrl\+([1-9])$/.exec(name)?.[1]) - 1] : undefined;
  if (numbered) { // egyetlen fülnél a böngészőé marad
    event.preventDefault();
    showTab(state.active, numbered);
    return;
  }
  const action = actions[name];
  if (action || functionKey || !name) event.preventDefault(); // a még nem működő F-gombok se a böngészőt vezéreljék
  const insert = !action && typed && char;
  if (insert) {
    event.preventDefault();
    commandLine.insert(char);
  } else if (!action) return;
  action?.(); // csak az állapot változik; a rajzolás a következő képkockában jön
  saveState();
  screen.invalidate();
});
addEventListener("paste", (event) => {
  if (pasteText(event.clipboardData?.getData("text") ?? "", copiedId(event), pastedFiles(event))) event.preventDefault();
});
for (const type of /** @type {const} */ (["copy", "cut"])) {
  addEventListener(type, (event) => {
    const cut = type === "cut" || ["Ctrl+x", "Shift+Delete"].includes(app.clipboardKey);
    if (!app.editor && !busy() && !app.speed) return copyFiles(event, cut);
    if (!app.editor || app.dialog || app.overlay) return;
    const text = cut ? app.editor.cut() : app.editor.copy();
    if (!text) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", text);
    screen.invalidate();
  });
}
export const busy = () => Boolean(app.running || app.dialog || app.overlay || app.progress || app.viewer || app.editor || menu.active);

addEventListener("dragover", (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (event.dataTransfer) event.dataTransfer.dropEffect = busy() ? "none" : "copy";
});
addEventListener("drop", (event) => {
  if (!carriesFiles(event)) return;
  event.preventDefault();
  if (busy()) return;
  // A kezelőket még az eseményen belül kell elkérni; utána a lista kiürül.
  const items = [...(event.dataTransfer?.items ?? [])].filter((item) => item.kind === "file");
  if (!items.length) return;
  if (typeof (/** @type {any} */ (items[0])).getAsFileSystemHandle !== "function") {
    void showError("Dropping files needs Chrome or Edge.");
    return;
  }
  const handles = Promise.all(items.map((item) => /** @type {any} */ (item).getAsFileSystemHandle()));
  const rect = canvas.getBoundingClientRect();
  const [left, right] = panels;
  const side = !right.visible ? left : !left.visible ? right : event.clientX < rect.left + rect.width / 2 ? left : right;
  const panel = side.visible && side.kind === "files" ? side : activePanel();
  void dropFiles(panel, handles);
});

addEventListener("beforeunload", (event) => {
  // Az oldal bezárása a futó parancsot és másolást is leállítja, a szerkesztett szöveg pedig elveszne.
  if (app.running || app.progress || tasks.active || app.editor?.modified || [0, 1].some((side) => app.shownDiff?.view.modified(side))) event.preventDefault();
});
addEventListener("keyup", updateModifier);
