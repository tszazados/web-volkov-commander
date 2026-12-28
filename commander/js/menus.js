// @ts-check
import { fileURL, isSingle } from "./address.js";
import { server } from "./api.js";
import { activePanel, keys, panels, state, tabs, tasks } from "./app.js";
import { branchView, chooseDirectory, chooseFilter, collect, goTo, rereadNow, selectGroup, setInfo, setSort, setTree, setView, swapPanels, toggleBoth, togglePanel } from "./browsing.js";
import { editConfigFile, EXTENSION_TEMPLATE, history, memoryInfo, MENU_TEMPLATE, runOnEach, userMenu, volumeLabel, windowsDrive } from "./commanding.js";
import { compareTwo } from "./comparing.js";
import { chooseDrive } from "./drives.js";
import { edit } from "./editing.js";
import { TEMP } from "./files.js";
import { DENSITIES } from "./grid.js";
import { keyText } from "./keys.js";
import { shareLink } from "./linking.js";
import { Menu } from "./menu.js";
import { copyForExplorer, copyNames, phoneClipboard } from "./pasting.js";
import { closeTab, favorites, newTab, recentDirectories } from "./places.js";
import { multiRename } from "./renaming.js";
import { findDuplicates, findFile, markCopies } from "./searching.js";
import { chooseColors, configuration, keyboard, nextDensity, nextMode, quit, saveSetup, showHelp, toggleReadOnly, toggleSetting } from "./settings.js";
import { checksums } from "./summing.js";
import { synchronize } from "./synchronizing.js";
import { remove, trash } from "./trashing.js";
import { view } from "./viewing.js";
import { attributes, backgroundJobs, compareDirectories, copy, createDirectory, directorySizes, move, pack } from "./working.js";
/*
 * F9: a menük tételei.
 */
/** @typedef {import("./files.js").Sort} Sort */
/** @typedef {import("./panel.js").Panel} Panel */

export const menu = new Menu(buildMenu);

// ------------------------------------------------------------------ Menü

/** A VC 4.05 menüi; aminek nincs akciója, az most nem használható, és kikapcsoltként látszik. @returns {import("./menu.js").MenuColumn[]} */
function buildMenu() {
  /** A tétel felirata, és width után a parancs mostani billentyűje. @param {string} label @param {number} width @param {string} id */
  const text = (label, width, id) => {
    const key = keys.keyOf("panel", id);
    return key ? `${label.padEnd(Math.max(width, label.length + 1))}${keyText(key, "-")}` : label;
  };
  const filesActive = activePanel().visible && activePanel().kind === "files";
  const onFiles = (/** @type {() => void} */ action) => (filesActive ? action : undefined);

  const side = (/** @type {Panel} */ panel, /** @type {number} */ n) => {
    const files = panel.visible && panel.kind === "files";
    const sortItem = (/** @type {string} */ label, /** @type {Sort} */ sort) =>
      ({ text: label, checked: files && panel.sort === sort, action: () => setSort(panel, sort) });
    return [
      { text: " Brief", checked: files && panel.brief, action: () => setView(panel, true) },
      { text: " Full", checked: files && !panel.brief, action: () => setView(panel, false) },
      { text: " Info", checked: panel.visible && panel.kind === "info", action: () => setInfo(panel) },
      { text: " Tree", checked: panel.visible && panel.kind === "tree", action: () => void setTree(panel) },
      { text: text(" On/Off", 14, `Ctrl+F${n}`), checked: !panel.visible, action: () => togglePanel(panel) },
      null,
      sortItem(" Name", "name"),
      sortItem(" eXtension", "ext"),
      sortItem(" tiMe", "time"),
      sortItem(" Size", "size"),
      sortItem(" Unsorted", "unsorted"),
      null,
      { text: text(" Re-read", 14, "Ctrl+r"), action: () => rereadNow(panel) },
      { text: text(" fiLter...", 14, "Ctrl+f"), checked: panel.filter.mode !== "all", action: () => void chooseFilter(panel) },
      { text: text(" Drive...", 14, `Alt+F${n}`), action: () => void chooseDrive(n === 1 ? 0 : 1) },
      null,
      { text: text(" new tAb", 14, "Ctrl+ArrowUp"), action: state.tabs && files ? () => void newTab(panel) : undefined },
      { text: text(" Close tab", 14, "Ctrl+ArrowDown"), action: state.tabs && files && tabs[n - 1].length > 1 ? () => closeTab(panel) : undefined },
    ];
  };

  return [
    { title: "Left", items: side(panels[0], 1) },
    {
      title: "Files",
      items: [
        { text: text("Help", 18, "F1"), action: () => void showHelp() },
        { text: text("User menu", 18, "F2"), action: () => void userMenu() },
        { text: text("View", 18, "F3"), action: onFiles(view) },
        { text: text("Edit", 18, "F4"), action: onFiles(edit) },
        { text: text("Copy", 18, "F5"), action: onFiles(copy) },
        { text: text("cOpy file names", 18, "Ctrl+Insert"), action: onFiles(() => void copyNames(false)) },
        { text: text("copy full paThs", 18, "#fullNames"), action: onFiles(() => void copyNames(true)) },
        { text: text("copy files For Explorer", 18, "#explorer"), action: onFiles(() => void copyForExplorer()) },
        { text: text("add to temporarY panel", 18, "#toTemp"), action: activePanel().path === TEMP ? undefined : onFiles(() => void collect(activePanel(), activePanel().operands)) },
        { text: text("Pack files", 18, "Shift+F5"), action: onFiles(() => void pack()) },
        { text: text("Rename or move", 18, "F6"), action: onFiles(() => void move()) },
        { text: text("muLti-rename...", 18, "Ctrl+m"), action: onFiles(() => void multiRename()) },
        { text: text("Make directory", 18, "F7"), action: onFiles(createDirectory) },
        { text: text("Delete", 18, "F8"), action: onFiles(remove) },
        null,
        { text: text("file Attributes", 18, "Ctrl+a"), action: onFiles(() => void attributes()) },
        { text: text(activePanel().currentItem?.dir && activePanel().currentItem?.fullName !== ".." ? "linK for others..." : "download linK...", 18, "#share"), action: onFiles(() => void shareLink()) },
        { text: text("shoW checksums...", 18, "#checksums"), action: onFiles(() => void checksums()) },
        { text: text("eXecute on each", 18, "Ctrl+g"), action: onFiles(() => void runOnEach()) },
        null,
        { text: text("select Group", 18, "NumpadAdd"), action: onFiles(() => selectGroup("select")) },
        { text: text("uNselect group", 18, "NumpadSubtract"), action: onFiles(() => selectGroup("unselect")) },
        { text: text("Invert group", 18, "NumpadMultiply"), action: onFiles(() => selectGroup("invert")) },
        { text: text("reStore selection", 18, "NumpadDivide"), action: onFiles(() => activePanel().restoreSelection()) },
        { text: text("select Copies...", 18, "#copies"), action: activePanel().results?.groups ? onFiles(() => void markCopies()) : undefined },
        null,
        { text: text("Quit", 18, "F10"), action: () => void quit() },
      ],
    },
    {
      title: "Commands",
      items: [
        { text: text("Tree", 22, "Alt+F10"), action: () => void chooseDirectory() },
        { text: text("Volume label...", 22, "#label"), action: windowsDrive(activePanel()) ? () => void volumeLabel() : undefined }, // a VC Ctrl+F4-e itt a böngésző lapját zárná be
        { text: text("memory Info", 22, "Alt+F5"), action: () => void memoryInfo() },
        { text: text("Directory sizes", 22, "Alt+F6"), action: onFiles(directorySizes) },
        { text: text("Find file", 22, "Alt+F7"), action: () => void findFile() },
        { text: text("find dUplicates...", 22, "#duplicates"), action: onFiles(() => void findDuplicates()) },
        { text: text("all files Below", 22, "Ctrl+b"), checked: Boolean(activePanel().results?.reload), action: onFiles(() => void branchView(activePanel())) },
        { text: text("favoRites...", 22, "Ctrl+d"), action: () => void favorites() },
        { text: text("receNt directories...", 22, "Alt+F12"), action: () => void recentDirectories() },
        { text: text("History", 22, "Alt+F8"), action: () => void history() },
        { text: text("EGA lines", 22, "Alt+F9"), action: nextMode },
        null,
        { text: text("Swap panels", 22, "Ctrl+u"), action: activePanel().visible ? swapPanels : undefined },
        { text: text("panels On/off", 22, "Ctrl+o"), action: toggleBoth },
        { text: text("Compare directories", 22, "#compare"), action: () => void compareDirectories() },
        { text: text("compare tWo files", 22, "#diff"), action: () => void compareTwo() },
        { text: text("sYnchronize...", 22, "#sync"), action: () => void synchronize() },
        { text: text("trAsh...", 22, "#trash"), action: () => void trash() },
        { text: text("background Jobs...", 22, "#jobs"), checked: tasks.active, action: () => void backgroundJobs() },
        { text: text("temporary Panel", 22, "#temp"), checked: activePanel().path === TEMP, action: () => void goTo(activePanel(), TEMP) },
        { text: text("phone cLipboard...", 22, "#phone"), action: () => void phoneClipboard() },
        null,
        { text: text("Menu file edit", 22, "#menuFile"), action: () => void editConfigFile("vc.mnu", MENU_TEMPLATE) },
      ],
    },
    {
      title: "Options",
      items: [
        { text: text(" Configuration...", 20, "#configuration"), action: () => void configuration() },
        { text: text(" keyBoard...", 20, "#keys"), action: () => void keyboard() },
        { text: text(" cOlors...", 20, "#colors"), action: () => void chooseColors() },
        { text: text(" eXtension file edit...", 20, "#extensions"), action: () => void editConfigFile("vc.ext", EXTENSION_TEMPLATE) },
        ...(isSingle() ? [{ text: " change passWord...", action: () => void (location.href = fileURL("password")) }] : []),
        null,
        { text: " Auto menus", checked: state.autoMenus, action: toggleSetting("autoMenus") },
        { text: " Path prompt", checked: state.pathPrompt, action: toggleSetting("pathPrompt") },
        { text: text(" Key bar", 20, "#keyBar"), checked: state.keyBar, action: toggleSetting("keyBar") },
        { text: text(" Full screen", 20, "#fullScreen"), checked: state.fullScreen, action: toggleSetting("fullScreen") },
        { text: text(` more characTers${state.dense ? ` ${DENSITIES[state.dense]}x` : ""}`, 20, "#dense"), checked: state.dense > 0, action: nextDensity },
        { text: " auto Directory sizes", checked: state.autoSizes, action: toggleSetting("autoSizes") },
        { text: " View images, videos...", checked: state.viewImages, action: toggleSetting("viewImages") },
        { text: text(" Highlight files", 20, "#highlight"), checked: state.highlight, action: toggleSetting("highlight") },
        { text: " miNi status", checked: state.miniStatus, action: toggleSetting("miniStatus") },
        { text: " cLock", checked: state.clock, action: toggleSetting("clock") },
        { text: text(" directorY tabs", 20, "#tabs"), checked: state.tabs, action: toggleSetting("tabs") },
        null,
        { text: " read-only serveR", checked: server.readOnly, action: server.fixed ? undefined : () => void toggleReadOnly() },
        { text: " auto save setUp", checked: state.autoSave, action: toggleSetting("autoSave") },
        { text: text(" Save setup", 20, "Shift+F9"), action: () => void saveSetup() },
      ],
    },
    { title: "Right", items: side(panels[1], 2) },
  ];
}
