// @ts-check
import { fileURL, isSingle } from "./address.js";
import { server } from "./api.js";
import { activePanel, app, keys, panels, saveState, screen, state, tabs, tasks } from "./app.js";
import { branchView, chooseDirectory, chooseFilter, collect, goTo, rereadNow, selectGroup, setInfo, setSort, setTree, setView, swapPanels, toggleBoth, togglePanel } from "./browsing.js";
import { editConfigFile, EXTENSION_TEMPLATE, history, memoryInfo, MENU_TEMPLATE, runOnEach, userMenu, volumeLabel, windowsDrive } from "./commanding.js";
import { compareTwo } from "./comparing.js";
import { chooseDrive, downloadHelper } from "./drives.js";
import { edit } from "./editing.js";
import { TEMP } from "./files.js";
import { DENSITIES } from "./grid.js";
import { COMMANDS, keyText } from "./keys.js";
import { shareLink } from "./linking.js";
import { Menu } from "./menu.js";
import { PaletteWindow } from "./palette.js";
import { copyForExplorer, copyNames, phoneClipboard } from "./pasting.js";
import { closeTab, favorites, newTab, recentDirectories } from "./places.js";
import { multiRename } from "./renaming.js";
import { findDuplicates, findFile, markCopies } from "./searching.js";
import { chooseColors, configuration, keyboard, nextDensity, nextMode, quit, saveSetup, showHelp, toggleReadOnly, toggleSetting } from "./settings.js";
import { checksums } from "./summing.js";
import { synchronize } from "./synchronizing.js";
import { remove, trash } from "./trashing.js";
import { actions } from "./typing.js";
import { view } from "./viewing.js";
import { attributes, backgroundJobs, compareDirectories, copy, createDirectory, directorySizes, move, pack } from "./working.js";
/*
 * F9: a menük tételei, és a keresés köztük.
 */
/** @typedef {import("./files.js").Sort} Sort */
/** @typedef {import("./panel.js").Panel} Panel */

export const menu = new Menu(buildMenu, saveState); // a nézet és a rendezés egy azonnali újratöltés után is megmarad

// ------------------------------------------------------------------ Menü

/** A VC 4.05 menüi; aminek nincs akciója, az most nem használható, és kikapcsoltként látszik. @returns {import("./menu.js").MenuColumn[]} */
function buildMenu() {
  /** Egy parancs tétele: a felirata, és width után a mostani billentyűje. @param {string} label @param {number} width @param {string} id */
  const item = (label, width, id) => {
    const key = keys.keyOf("panel", id);
    return { id, label, text: key ? `${label.padEnd(Math.max(width, label.length + 1))}${keyText(key, "-")}` : label };
  };
  const filesActive = activePanel().visible && activePanel().kind === "files";
  const onFiles = (/** @type {() => void} */ action) => (filesActive ? action : undefined);

  const side = (/** @type {Panel} */ panel, /** @type {number} */ n) => {
    const files = panel.visible && panel.kind === "files";
    const sortItem = (/** @type {string} */ label, /** @type {Sort} */ sort) =>
      ({ text: label, label: `${sort === "unsorted" ? "" : "sort by "}${label.trim()}`, checked: files && panel.sort === sort, action: () => setSort(panel, sort) });
    return [
      { text: " Brief", label: "Brief view", checked: files && panel.view === "brief", action: () => setView(panel, "brief") },
      { text: " mEdium", label: "mEdium view", checked: files && panel.view === "medium", action: () => setView(panel, "medium") },
      { text: " Full", label: "Full view", checked: files && panel.view === "full", action: () => setView(panel, "full") },
      { text: " Permissions", label: "Permissions view", checked: files && panel.view === "rights", action: () => setView(panel, "rights") },
      { text: " Info", label: "Info panel", checked: panel.visible && panel.kind === "info", action: () => setInfo(panel) },
      { text: " Tree", label: "Tree panel", checked: panel.visible && panel.kind === "tree", action: () => void setTree(panel) },
      { ...item(" On/Off", 14, `Ctrl+F${n}`), label: "panel On/off", checked: !panel.visible, action: () => togglePanel(panel) },
      null,
      sortItem(" Name", "name"),
      sortItem(" eXtension", "ext"),
      sortItem(" tiMe", "time"),
      sortItem(" Size", "size"),
      sortItem(" Unsorted", "unsorted"),
      null,
      { ...item(" Re-read", 14, "Ctrl+r"), action: () => rereadNow(panel) },
      { ...item(" fiLter...", 14, "Ctrl+f"), checked: panel.filter.mode !== "all", action: () => void chooseFilter(panel) },
      { ...item(" Drive...", 14, `Alt+F${n}`), action: () => void chooseDrive(n === 1 ? 0 : 1) },
      null,
      { ...item(" new tAb", 14, "Ctrl+ArrowUp"), action: state.tabs && files ? () => void newTab(panel) : undefined },
      { ...item(" Close tab", 14, "Ctrl+ArrowDown"), action: state.tabs && files && tabs[n - 1].length > 1 ? () => closeTab(panel) : undefined },
    ];
  };

  return [
    { title: "Left", items: side(panels[0], 1) },
    {
      title: "Files",
      items: [
        { ...item("Help", 18, "F1"), action: () => void showHelp() },
        { ...item("User menu", 18, "F2"), action: () => void userMenu() },
        { ...item("View", 18, "F3"), action: onFiles(view) },
        { ...item("Edit", 18, "F4"), action: onFiles(edit) },
        { ...item("Copy", 18, "F5"), action: onFiles(copy) },
        { ...item("cOpy file names", 18, "Ctrl+Insert"), action: onFiles(() => void copyNames(false)) },
        { ...item("copy full paThs", 18, "#fullNames"), action: onFiles(() => void copyNames(true)) },
        { ...item("copy files For Explorer", 18, "#explorer"), action: onFiles(() => void copyForExplorer()) },
        { ...item("add to temporarY panel", 18, "#toTemp"), action: activePanel().path === TEMP ? undefined : onFiles(() => void collect(activePanel(), activePanel().operands)) },
        { ...item("Pack files", 18, "Shift+F5"), action: onFiles(() => void pack()) },
        { ...item("Rename or move", 18, "F6"), action: onFiles(() => void move()) },
        { ...item("muLti-rename...", 18, "Ctrl+m"), action: onFiles(() => void multiRename()) },
        { ...item("Make directory", 18, "F7"), action: onFiles(createDirectory) },
        { ...item("Delete", 18, "F8"), action: onFiles(remove) },
        null,
        { ...item("file Attributes", 18, "Ctrl+a"), action: onFiles(() => void attributes()) },
        { ...item(activePanel().currentItem?.dir && activePanel().currentItem?.fullName !== ".." ? "linK for others..." : "download linK...", 18, "#share"), action: onFiles(() => void shareLink()) },
        { ...item("shoW checksums...", 18, "#checksums"), action: onFiles(() => void checksums()) },
        { ...item("eXecute on each", 18, "Ctrl+g"), action: onFiles(() => void runOnEach()) },
        null,
        { ...item("select Group", 18, "NumpadAdd"), action: onFiles(() => selectGroup("select")) },
        { ...item("uNselect group", 18, "NumpadSubtract"), action: onFiles(() => selectGroup("unselect")) },
        { ...item("Invert group", 18, "NumpadMultiply"), action: onFiles(() => selectGroup("invert")) },
        { ...item("reStore selection", 18, "NumpadDivide"), action: onFiles(() => activePanel().restoreSelection()) },
        { ...item("select Copies...", 18, "#copies"), action: activePanel().results?.groups ? onFiles(() => void markCopies()) : undefined },
        null,
        { ...item("Quit", 18, "F10"), action: () => void quit() },
      ],
    },
    {
      title: "Commands",
      items: [
        { ...item("Tree", 22, "Alt+F10"), action: () => void chooseDirectory() },
        { ...item("Volume label...", 22, "#label"), action: windowsDrive(activePanel()) ? () => void volumeLabel() : undefined }, // a VC Ctrl+F4-e itt a böngésző lapját zárná be
        { ...item("memory Info", 22, "Alt+F5"), action: () => void memoryInfo() },
        { ...item("Directory sizes", 22, "Alt+F6"), action: onFiles(directorySizes) },
        { ...item("Find file", 22, "Alt+F7"), action: () => void findFile() },
        { ...item("find dUplicates...", 22, "#duplicates"), action: onFiles(() => void findDuplicates()) },
        { ...item("all files Below", 22, "Ctrl+b"), checked: Boolean(activePanel().results?.reload), action: onFiles(() => void branchView(activePanel())) },
        { ...item("favoRites...", 22, "Ctrl+d"), action: () => void favorites() },
        { ...item("receNt directories...", 22, "Alt+F12"), action: () => void recentDirectories() },
        { ...item("History", 22, "Alt+F8"), action: () => void history() },
        { ...item("EGA lines", 22, "Alt+F9"), action: nextMode },
        { ...item("looK for a command...", 22, "#palette"), action: () => void palette() },
        null,
        { ...item("Swap panels", 22, "Ctrl+u"), action: activePanel().visible ? swapPanels : undefined },
        { ...item("panels On/off", 22, "Ctrl+o"), action: toggleBoth },
        { ...item("Compare directories", 22, "#compare"), action: () => void compareDirectories() },
        { ...item("compare tWo files", 22, "#diff"), action: () => void compareTwo() },
        { ...item("sYnchronize...", 22, "#sync"), action: () => void synchronize() },
        { ...item("trAsh...", 22, "#trash"), action: () => void trash() },
        { ...item("background Jobs...", 22, "#jobs"), checked: tasks.active, action: () => void backgroundJobs() },
        { ...item("temporary Panel", 22, "#temp"), checked: activePanel().path === TEMP, action: () => void goTo(activePanel(), TEMP) },
        { ...item("phone cLipboard...", 22, "#phone"), action: () => void phoneClipboard() },
        { ...item("download helper proGram...", 22, "#helper"), action: () => void downloadHelper() },
        null,
        { ...item("Menu file edit", 22, "#menuFile"), action: () => void editConfigFile("vc.mnu", MENU_TEMPLATE) },
      ],
    },
    {
      title: "Options",
      items: [
        { ...item(" Configuration...", 20, "#configuration"), action: () => void configuration() },
        { ...item(" keyBoard...", 20, "#keys"), action: () => void keyboard() },
        { ...item(" cOlors...", 20, "#colors"), action: () => void chooseColors() },
        { ...item(" eXtension file edit...", 20, "#extensions"), action: () => void editConfigFile("vc.ext", EXTENSION_TEMPLATE) },
        ...(isSingle() ? [{ text: " change passWord...", action: () => void (location.href = fileURL("password")) }] : []),
        null,
        { text: " Auto menus", checked: state.autoMenus, action: toggleSetting("autoMenus") },
        { text: " Path prompt", checked: state.pathPrompt, action: toggleSetting("pathPrompt") },
        { ...item(" Key bar", 20, "#keyBar"), checked: state.keyBar, action: toggleSetting("keyBar") },
        { ...item(" Full screen", 20, "#fullScreen"), checked: state.fullScreen, action: toggleSetting("fullScreen") },
        { ...item(` more characTers${state.dense ? ` ${DENSITIES[state.dense]}x` : ""}`, 20, "#dense"), checked: state.dense > 0, action: nextDensity },
        { text: " auto Directory sizes", checked: state.autoSizes, action: toggleSetting("autoSizes") },
        { text: " View images, videos...", checked: state.viewImages, action: toggleSetting("viewImages") },
        { ...item(" Highlight files", 20, "#highlight"), checked: state.highlight, action: toggleSetting("highlight") },
        { text: " miNi status", checked: state.miniStatus, action: toggleSetting("miniStatus") },
        { text: " cLock", checked: state.clock, action: toggleSetting("clock") },
        { ...item(" directorY tabs", 20, "#tabs"), checked: state.tabs, action: toggleSetting("tabs") },
        null,
        { text: " read-only serveR", checked: server.readOnly, action: server.fixed ? undefined : () => void toggleReadOnly() },
        { text: " auto save setUp", checked: state.autoSave, action: toggleSetting("autoSave") },
        { ...item(" Save setup", 20, "Shift+F9"), action: () => void saveSetup() },
      ],
    },
    { title: "Right", items: side(panels[1], 2) },
    { title: "Menu Search", items: [], action: () => void palette() }, // nincs alatta lista: maga a parancs
  ];
}

// ------------------------------------------------------------------ Parancs keresése

/** Más szavak, amelyekkel kereshetik. A kulcs a parancs azonosítója, vagy ha nincs neki, a felirata. @type {Record<string, string>} */
const OTHER_WORDS = {
  "F1": "manual about version", "F5": "upload download", "F7": "create new", "F8": "remove erase", "F10": "exit log out logout",
  "Shift+F4": "create", "Shift+F5": "zip archive compress tar 7z rar", "Ctrl+a": "permissions rights chmod readonly time", "Ctrl+m": "batch mass bulk", "Ctrl+g": "batch bulk run",
  "Ctrl+f": "mask", "Ctrl+d": "bookmarks hotlist", "Ctrl+q": "preview", "Ctrl+Insert": "clipboard", "#fullNames": "clipboard", "#explorer": "clipboard windows", "Ctrl+b": "flat branch subdirectories",
  "Alt+F1": "disk server network connection sftp ftp phone local this computer helper", "Alt+F2": "disk server network connection sftp ftp phone local this computer helper",
  "Alt+F5": "ram system", "Alt+F6": "disk usage", "Alt+F7": "search", "Alt+F8": "previous commands", "Alt+F9": "resolution font zoom columns rows", "Alt+F12": "last visited history",
  "#share": "share url upload public", "#checksums": "sha256 sum hash verify", "#duplicates": "same identical search", "#trash": "recycle bin restore undelete", "#jobs": "tasks queue running",
  "#sync": "synchronise mirror backup", "#diff": "difference", "#compare": "difference", "#phone": "android", "#label": "rename disk", "#helper": "this computer install local windows linux",
  "#colors": "theme scheme appearance dark blue", "#keys": "keys shortcuts hotkeys bindings", "#dense": "font size smaller zoom", "#browser": "maximize", "#highlight": "colors types",
  "#hidden": "dotfiles", "#extensions": "associations open with",
  "#configuration": "settings preferences setup screen blank delay saver insert moves down auto change directory search whole name filters panel highlight syntax colors trash hidden images",
};
/** Ami csak billentyűként ér valamit. */
const ONLY_KEYS = ["#palette", "F9", "Tab", "Insert", "Ctrl+e", "Ctrl+s", "Ctrl+x"];

/** Amiben keresni lehet: a menük tételei, az aktív panelé előbb; utánuk a parancsok, amelyek egyik menüben sincsenek. @returns {import("./palette.js").Entry[]} */
function commandList() {
  const [left, files, commands, options, right] = buildMenu();
  /** @param {string} [id] */
  const known = (id) => {
    const command = COMMANDS.panel.find((candidate) => candidate.id === id);
    return { keys: id ? keys.keysOf("panel", id).map((key) => keyText(key)) : [], name: command?.label ?? "" };
  };
  const listed = [files, commands, options, ...(state.active ? [right, left] : [left, right])].flatMap(({ title, items }) => items.flatMap((item) => {
    if (!item || item.id === "#palette") return [];
    const { id, action, checked } = item;
    const label = (item.label ?? item.text).trim();
    const { keys, name } = known(id);
    return [{ id, label, group: title, keys, hot: true, checked, action, words: `${name} ${OTHER_WORDS[id ?? label] ?? ""}` }];
  }));
  const rest = COMMANDS.panel.filter(({ id }) => actions[id] && !ONLY_KEYS.includes(id) && !listed.some((entry) => entry.id === id));
  return [...listed, ...rest.map(({ id, label }) => ({ id, label, group: "", keys: known(id).keys, hot: false, action: actions[id], words: OTHER_WORDS[id] ?? "" }))];
}

/** Shift kétszer, vagy Ctrl+F9: parancs keresése a neve alapján. */
export async function palette() {
  menu.active = false;
  /** @type {import("./palette.js").Entry | null} */
  const chosen = await new Promise((resolve) => {
    app.overlay = new PaletteWindow(commandList(), resolve);
    screen.invalidate();
  });
  app.overlay = null;
  chosen?.action?.();
  saveState();
  screen.invalidate();
}
