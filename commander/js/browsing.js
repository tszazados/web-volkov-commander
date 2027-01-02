// @ts-check
import { server, stream } from "./api.js";
import { activePanel, app, ask, askForm, keyFor, messageOf, otherPanel, panels, saveState, screen, SHOW_OUTPUT_MS, showError, state, tabs, ui } from "./app.js";
import { extensionCommand, openHere, runCommand, substitute } from "./commanding.js";
import { Dialog } from "./dialog.js";
import { archiveOf, baseName, dirName, folderOf, isArchive, isHelper, isLocal, isNetwork, isRoot, joinPath, listDirectory, loadInfo, makeItem, maskToRegExp, maybeInArchive, opensOnEnter, prefixOf, quote, TEMP } from "./files.js";
import { placedPath } from "./paths.js";
import { stillOpen, withLooking } from "./permits.js";
import { quick } from "./quickview.js";
import { follow } from "./rename.js";
import { foundItems } from "./searching.js";
import { toggleSetting } from "./settings.js";
import { groupDigits, shorten } from "./text.js";
import { DirTree, TreeDialog } from "./tree.js";
import { remember } from "./visited.js";
import { measureDirectories } from "./working.js";
/*
 * A panelek tartalma: mappák, találatok, az átmeneti panel; belépés, rendezés, kijelölés, szűrés, újraolvasás.
 */
/** @typedef {import("./files.js").Sort} Sort */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {import("./panel.js").Panel} Panel */

const TREE_FOLLOW_MS = 150;
let selectMask = "*.*";
/** A Ctrl+O előtt látszott-e a másik panel is. */
let otherWasVisible = true;
let treeTimer = 0;
export const sizeRequests = new WeakMap();

// ------------------------------------------------------------------ Panelek

/** @param {Panel} panel @param {string} path @param {string} [select] @param {boolean} [passing] csak átmegyünk rajta: az előzményekbe nem kerül be @returns {Promise<boolean>} */
export async function open(panel, path, select, passing = false) {
  if (path === TEMP) return showTemporary(panel, select);
  const request = ++panel.request;
  try {
    const items = passing ? await listDirectory(path) : await openDirectory(path);
    if (!items) return false;
    if (request !== panel.request) return true; // közben már máshová léptünk
    if (!passing && (path !== panel.path || !panel.allItems.length)) remember(path); // az újraolvasás nem számít
    panel.show(path, items, select);
    saveState();
    refreshInfo();
    if (state.autoSizes) void measureDirectories(panel, panel.items.filter((item) => item.dir && item.fullName !== ".."), false);
    return true;
  } catch (error) {
    if (request === panel.request) showError("Can't open the directory", path, messageOf(error));
    return false;
  } finally {
    screen.invalidate();
  }
}

/** Egy mappa tartalma, ha kell, rendszergazdaként; null, ha a felhasználó azt elvetette. @param {string} path */
export const openDirectory = (path) => withLooking(ui, " Directory ", ["Can't open the directory", path], () => listDirectory(path));

/**
 * Keresés találatai a panelen; a neveik a keresés mappájához képest értendők.
 * @param {Panel} panel @param {string} path @param {Item[]} items a ".." nélkül
 * @param {import("./panel.js").Results} results @param {string} [select]
 */
export function showResults(panel, path, items, results, select) {
  panel.request++;
  const up = makeItem({ name: "..", dir: true, size: 0, time: 0, mode: 0 }, -1);
  panel.show(path, [up, ...items], select, results);
  saveState();
  refreshInfo();
  screen.invalidate();
}

/**
 * A találatok újraolvasása a mappáikból. Ami eltűnt, kimarad; amit átneveztek vagy odébb vittek, az új helyén marad.
 * @param {Panel} panel @param {string} [select] @param {import("./rename.js").Step[]} [steps]
 */
export async function rereadResults(panel, select, steps = []) {
  const { path, results } = panel;
  const request = ++panel.request;
  const old = panel.allItems.filter((item) => item.fullName !== "..");
  const base = prefixOf(path);
  const wanted = old.map((item) => {
    const moved = steps.length ? follow(joinPath(path, item.fullName), steps) : "";
    return { item, names: [...(moved.startsWith(base) ? [moved.slice(base.length)] : []), item.fullName] };
  });
  const folders = await listFolders(path, new Set(wanted.flatMap(({ names }) => names.map((name) => folderOf(path, name)))));
  if (request !== panel.request) return;
  const seen = new Set();
  let selected = select;
  const items = wanted.flatMap(({ item, names }) => {
    for (const name of names) {
      const listed = folders.get(folderOf(path, name));
      const found = listed === null ? item : listed?.get(baseName(name)); // a null: most nem olvasható, maradjon a régi
      if (!found || seen.has(name)) continue;
      seen.add(name);
      if (item.fullName === select) selected = name;
      if (results?.groups && (found.size !== item.size || found.date.getTime() !== item.date.getTime())) return []; // megváltozott: már nem biztos, hogy azonos
      return [makeItem({ name, dir: found.dir, size: found.size, time: found.date.getTime() / 1000, mode: found.mode, owner: found.owner, attributes: found.attributes, group: item.group }, item.order)];
    }
    return [];
  });
  /** @type {Map<number | undefined, number>} */
  const members = new Map();
  for (const { group } of items) members.set(group, (members.get(group) ?? 0) + 1);
  const kept = results?.groups ? items.filter(({ group }) => (members.get(group) ?? 0) > 1) : items; // akinek nem maradt párja, kikerül
  if (path === TEMP) return setTemporary(kept, panel, selected);
  showResults(panel, path, kept, results ?? { label: placedPath(path) }, selected);
}

// ------------------------------------------------------------------ Átmeneti panel: több helyről összegyűjtött fájlok

const TEMP_KEY = "commander-temp";
const TEMP_LIMIT = 10000; // ennyi fér el biztosan a böngésző tárolójában
/** Ahonnan a panel az átmeneti panelre lépett. @type {WeakMap<Panel, string>} */
const beforeTemporary = new WeakMap();

/** A gyűjtemény; a böngésző jegyzi meg. @returns {Item[]} */
function temporaryItems() {
  try {
    const saved = JSON.parse(localStorage.getItem(TEMP_KEY) ?? "[]");
    return saved.map((/** @type {[string, number, number, number, number, number?]} */ [name, dir, size, time, mode, attributes], /** @type {number} */ i) => makeItem({ name, dir: dir === 1, size, time, mode, attributes }, i));
  } catch {
    return [];
  }
}

/** @param {Panel} panel @param {string} [select] */
export function showTemporary(panel, select) {
  if (panel.path !== TEMP) beforeTemporary.set(panel, panel.path);
  const items = temporaryItems();
  showResults(panel, TEMP, items, { label: `Temporary panel (${groupDigits(items.length)})` }, select);
  return true;
}

/** Az új gyűjtemény, és a képe a paneleken. @param {Item[]} items @param {Panel} [panel] @param {string} [select] ezen a panelen itt álljon a kurzor */
export function setTemporary(items, panel, select) {
  localStorage.setItem(TEMP_KEY, JSON.stringify(items.slice(0, TEMP_LIMIT).map((item) => [item.fullName, item.dir ? 1 : 0, item.dir ? 0 : item.size, Math.floor(item.date.getTime() / 1000), item.mode, item.attributes])));
  for (const shown of panels) if (shown.path === TEMP) showTemporary(shown, shown === panel ? select : shown.currentItem?.fullName);
}

/** A kijelölt fájlok a gyűjteménybe: csak a helyük kerül bele, a fájlok maradnak, ahol vannak. @param {string} path @param {Item[]} items */
export async function addTemporary(path, items) {
  const old = temporaryItems();
  const known = new Set(old.map((item) => item.fullName));
  const added = items.map((item) => ({ ...item, fullName: joinPath(path, item.fullName) })).filter((item) => !known.has(item.fullName));
  if (old.length + added.length > TEMP_LIMIT) return void showError(`The temporary panel can hold ${groupDigits(TEMP_LIMIT)} files.`);
  setTemporary([...old, ...added]);
}

/** F5, F6 az átmeneti panelre, vagy a menüből: csak hozzáadás. @param {Panel} panel @param {Item[]} items */
export async function collect(panel, items) {
  if (panel.path === TEMP) return;
  await addTemporary(panel.path, items);
  for (const item of items) item.selected = false;
  panel.restoreSelection(new Set());
  screen.invalidate();
}

/** Kilépés az átmeneti panelről oda, ahonnan jöttünk. @param {Panel} panel */
const leaveTemporary = (panel) => open(panel, beforeTemporary.get(panel) ?? server.start);

/**
 * Több mappa tartalma egyszerre, név szerint kereshetően; undefined, ha a mappa már nincs meg, null, ha nem olvasható.
 * @param {string} base @param {Set<string>} folders a base-hez képest
 */
export async function listFolders(base, folders) {
  /** @type {Map<string, Map<string, Item> | null | undefined>} */
  const found = new Map();
  const queue = [...folders];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let folder = queue.shift(); folder !== undefined; folder = queue.shift()) {
      try {
        const items = await listDirectory(folder ? joinPath(base, folder) : base);
        found.set(folder, new Map(items.map((item) => [item.fullName, item])));
      } catch (error) {
        found.set(folder, /not found|not a directory/i.test(messageOf(error)) ? undefined : null);
      }
    }
  }));
  return found;
}

// ------------------------------------------------------------------ Kedvenc mappák

/** Az Info panelek mindig a másik panel mappájáról szólnak. */
export function refreshInfo() {
  for (const panel of panels) {
    if (panel.kind !== "info") continue;
    const { path } = otherPanel(panel);
    if (path === TEMP) {
      panel.info = null;
      continue;
    }
    loadInfo(path).then((info) => {
      if (otherPanel(panel).path === path) panel.info = info;
      screen.invalidate();
    }, (error) => showError("Can't read the system information", error.message));
  }
}

/** Enter: mappába lép, a futtatható fájlt vagy a kiterjesztéshez tartozó parancsot futtatja. */
export async function enter() {
  const panel = activePanel();
  const item = panel.currentItem;
  if (!item) return;
  if (panel.path === TEMP && item.fullName === "..") return void leaveTemporary(panel);
  if (panel.results && item.fullName === "..") return void open(panel, panel.path);
  if (item.dir) {
    // Visszalépéskor a kurzor azon a mappán áll meg, ahonnan jöttünk.
    open(panel, joinPath(panel.path, item.fullName), item.fullName === ".." ? baseName(panel.path) : undefined);
    return;
  }
  const full = joinPath(panel.path, item.fullName);
  const packed = archiveOf(panel.path) !== "" || (panel.results !== null && maybeInArchive(full));
  const remote = isLocal(full) || isHelper(full) || packed || panel.path === TEMP; // ezeket a szerver nem tudja futtatni
  if (isHelper(full) && !isNetwork(full) && !packed && !opensOnEnter(item.fullName)) return void openHere(full, item);
  const command = remote ? "" : await extensionCommand(item);
  if (command) runCommand(substitute(command, panel));
  else if (opensOnEnter(item.fullName)) openArchive();
  else if (!remote && item.mode & 0o111) runCommand(`./${quote(item.fullName, panel.path)}`);
}

/** Enter vagy Ctrl+PgDn egy tömörített fájlon: mappaként nyílik meg. Ctrl+PgDn a mappákba is belép. */
export function openArchive() {
  const panel = activePanel();
  const item = panel.currentItem;
  if (!item || item.fullName === "..") return;
  if (!item.dir && !isArchive(item.fullName)) return;
  if (!item.dir && isLocal(joinPath(panel.path, item.fullName))) {
    showError("Archives can't be opened in a local folder.", `Reach it through This computer (${keyFor("Alt+F1")}) instead.`);
    return;
  }
  void open(panel, joinPath(panel.path, item.fullName));
}

/** Ctrl+PgUp: a szülőmappa; a keresés találatainál a fájl mappája. */
export function parent() {
  const panel = activePanel();
  if (panel.results) {
    const path = joinPath(panel.path, panel.currentItem?.fullName ?? "..");
    if (panel.currentItem?.fullName === "..") void (panel.path === TEMP ? leaveTemporary(panel) : open(panel, panel.path));
    else void open(panel, dirName(path), baseName(path));
    return;
  }
  if (!isRoot(panel.path)) open(panel, joinPath(panel.path, ".."), baseName(panel.path));
}

/** @param {Panel} panel @param {import("./rename.js").Step[]} [steps] amit közben áthelyeztek */
export function reread(panel, steps) {
  quick.file = ""; // a fájl tartalma is változhatott
  if (panel.results) return rereadResults(panel, panel.items[panel.current]?.fullName, steps);
  return open(panel, panel.path, panel.items[panel.current]?.fullName);
}

/** @param {Panel} panel */
export function showPanel(panel) {
  panel.visible = true;
  if (!activePanel().visible && panels.includes(panel)) state.active = panels.indexOf(panel);
}

/** @param {Panel} panel */
export function togglePanel(panel) {
  if (!panel.visible) showPanel(panel);
  else {
    panel.visible = false;
    if (panel === activePanel() && otherPanel().visible) state.active = 1 - state.active;
  }
}

export function toggleBoth() {
  const panel = activePanel();
  const other = otherPanel();
  if (panel.visible) {
    otherWasVisible = other.visible;
    panel.visible = other.visible = false;
  } else {
    panel.visible = true;
    other.visible = otherWasVisible;
  }
}

export function swapPanels() {
  if (!activePanel().visible) return;
  panels.reverse();
  tabs.reverse();
  state.active = 1 - state.active;
}

/** @param {Panel} panel @param {import("./panel.js").View} view */
export function setView(panel, view) {
  panel.kind = "files";
  panel.view = view;
  showPanel(panel);
}

/** @param {Panel} panel */
export function setInfo(panel) {
  panel.kind = "info";
  showPanel(panel);
  refreshInfo();
}

/** A panel mappája; az átmeneti panelen az aktuális fájlé. @param {Panel} panel */
export const realPath = (panel) => (panel.path !== TEMP ? panel.path : panel.currentItem && panel.currentItem.fullName !== ".." ? dirName(panel.currentItem.fullName) : "/");

/** A Tree panel a másik panel mappájánál nyílik ki. @param {Panel} panel */
export async function setTree(panel) {
  panel.kind = "tree";
  panel.tree = new DirTree(state.showHidden);
  showPanel(panel);
  await panel.tree.show(realPath(otherPanel(panel)));
  screen.invalidate();
}

/** @param {Panel} panel @param {Sort} sort */
export function setSort(panel, sort) {
  panel.kind = "files";
  panel.setSort(sort);
  showPanel(panel);
}

/** Ctrl+L: Info a másik panelen, még egyszer vissza a fájlokra. */
export function toggleInfo() {
  toggleKind("info");
}

/** @param {"info" | "view"} kind */
export function toggleKind(kind) {
  if (!activePanel().visible) return;
  const panel = activePanel().kind === kind ? activePanel() : otherPanel();
  if (panel.kind === kind && panel.visible) panel.kind = "files";
  else {
    panel.kind = kind;
    showPanel(panel);
    refreshInfo();
  }
}

/** @param {"select" | "unselect" | "invert"} action */
export async function selectGroup(action) {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files") return;
  const name = action[0].toUpperCase() + action.slice(1);
  const result = await ask({ title: ` ${name} `, text: [`${name} the files`], input: { value: selectMask, width: 12 } });
  if (!result?.value) return;
  selectMask = result.value;
  if (!panel.selectGroup(action, maskToRegExp(selectMask))) {
    ask({ title: ` ${name} `, text: ["Could not find a match", `"${selectMask}"`], buttons: [" Ok "], error: true });
  }
}

/** Ctrl+F: csak a maszkra illő (vagy a futtatható) fájlok látszanak. @param {Panel} panel */
export async function chooseFilter(panel) {
  const { mode, mask } = panel.filter;
  const result = await askForm({
    title: " Filter ", colors: "config",
    rows: [
      [{ type: "radio", name: "mode", text: "All files", value: "all", checked: mode === "all" }],
      [{ type: "radio", name: "mode", text: "Executable files", value: "exec", checked: mode === "exec" }],
      [{ type: "radio", name: "mode", text: "Custom:", value: "custom", checked: mode === "custom" },
        { type: "input", name: "mask", value: mask, width: 24 }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Ok ]", id: "ok" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  const typed = String(result.values.mask).trim() || "*.*";
  const chosen = /** @type {"all" | "exec" | "custom"} */ (result.values.mode);
  // Ha a maszkot átírták, nyilván azt kérik, akkor is, ha a rádiógomb nem arra áll.
  panel.filter = { mode: typed !== mask ? "custom" : chosen, mask: typed };
  if (panel.filter.mode === "custom" && typed === "*.*") panel.filter.mode = "all";
  panel.kind = "files";
  showPanel(panel);
  panel.refilter();
  saveState();
}

/** A meghajtóválasztóból: a panel a választott helyre, fájllistaként. @param {Panel} panel @param {string} path @returns {Promise<boolean>} sikerült-e */
export async function goTo(panel, path) {
  if (!(await open(panel, path))) return false;
  panel.kind = "files";
  showPanel(panel);
  saveState();
  return true;
}

/** Alt+F10: mappaválasztó fa; a választott mappa az aktív panelbe kerül. */
export async function chooseDirectory() {
  const panel = activePanel();
  const tree = new DirTree(state.showHidden);
  try {
    await tree.show(realPath(panel));
  } catch (error) {
    return showError("Can't read the directory tree", messageOf(error));
  }
  const path = await new Promise((resolve) => {
    app.overlay = new TreeDialog(tree, (chosen) => {
      app.overlay = null;
      resolve(chosen);
    });
    screen.invalidate();
  });
  if (!path) return;
  if (panel.kind !== "files") panel.kind = "files";
  showPanel(panel);
  await open(panel, path);
}

/** A Tree panelen mozogva a másik panel követi. @param {Panel} panel */
export function followTree(panel) {
  clearTimeout(treeTimer);
  if (!state.autoTree || !panel.tree) return;
  const path = panel.tree.path;
  treeTimer = setTimeout(() => {
    const other = otherPanel(panel);
    if (other.path !== path) {
      other.kind = other.kind === "tree" ? "files" : other.kind;
      open(other, path, undefined, true);
    }
  }, TREE_FOLLOW_MS);
}

// ------------------------------------------------------------------ Fájlműveletek

/** Az aktív fájlpanel és a művelet tételei. */
export function operation(one = false) {
  const panel = activePanel();
  const operands = panel.visible && panel.kind === "files" ? panel.operands : [];
  const current = panel.currentItem;
  const items = !one ? operands : operands.length && current && current.fullName !== ".." ? [current] : [];
  const names = new Set(items.map((item) => item.fullName));
  return { panel, items, names, marks: new Set(operands.filter((item) => item.selected).map((item) => item.fullName)) };
}

/**
 * Újraolvassa mindkét panelt. @param {Panel} panel @param {string | undefined} select
 * @param {Set<string>} [marks] megszakítás után ezek maradjanak kijelölve @param {string} [otherPath]
 * @param {import("./rename.js").Step[]} [steps] amit áthelyeztek: a keresés találatai követik
 */
export async function refresh(panel, select, marks, otherPath, steps) {
  const other = otherPanel(panel);
  await Promise.all([
    panel.results ? rereadResults(panel, select, steps) : open(panel, panel.path, select),
    otherPath ? open(other, otherPath) : reread(other, steps),
  ]);
  if (marks) panel.restoreSelection(marks);
  quick.file = "";
  screen.invalidate();
}

/**
 * Mindkét panel újraolvasása úgy, hogy a kurzor és a kijelölés marad, ahova közben került.
 * @param {import("./rename.js").Step[]} [moved] @param {boolean} [followed] a panel is menjen az áthelyezett mappával
 */
export async function refreshQuietly(moved = [], followed = false) {
  quick.file = "";
  await Promise.all(panels.map(async (panel) => {
    const now = followed ? follow(panel.path, moved) : panel.path;
    if (now !== panel.path && !panel.results) return void (await open(panel, now));
    const selected = () => new Set(panel.items.filter((item) => item.selected).map((item) => item.fullName));
    if (panel.results) {
      const marks = selected();
      await rereadResults(panel, panel.currentItem?.fullName, moved);
      return panel.restoreSelection(marks);
    }
    const { path, request } = panel;
    const items = await listDirectory(path).catch(() => null);
    if (!items || panel.path !== path || panel.request !== request) return; // közben úgyis újraolvasták, vagy máshol jár
    const marks = selected();
    panel.show(path, items, panel.currentItem?.fullName);
    panel.restoreSelection(marks);
    if (state.autoSizes) void measureDirectories(panel, panel.items.filter((item) => item.dir && item.fullName !== ".."), false);
  }));
  refreshInfo();
  screen.invalidate();
}

/** A kurzor új helye, ha ezek eltűnnek: a következő megmaradó fájl, ha nincs, az előző. @param {Panel} panel @param {Set<string>} names */
export function survivor(panel, names) {
  const stays = (/** @type {Item} */ item) => !names.has(item.fullName);
  return (panel.items.slice(panel.current).find(stays) ?? panel.items.slice(0, panel.current).findLast(stays))?.fullName;
}

/** A keresés találatai közé nem lehet tenni semmit. */
export const showResultsOnly = () => showError("This panel shows the files found.", `Go to a directory first (${keyFor("Ctrl+PageUp")}).`);

// ------------------------------------------------------------------ Kereső

/** Ctrl+B: a mappa és az almappái összes fájlja egy panelen; még egyszer: vissza. @param {Panel} panel */
export async function branchView(panel) {
  if (panel.path === TEMP) return void showResultsOnly();
  if (panel.results?.reload) return void open(panel, panel.path);
  await showBranch(panel);
}

/** @param {Panel} panel */
async function showBranch(panel) {
  const { path } = panel;
  if (!(await stillOpen(ui, " All files below ", path))) return;
  const request = ++panel.request;
  const controller = new AbortController();
  /** @type {import("./finder.js").Found[]} */
  const found = [];
  let limited = false;
  let scanning = path;
  const box = new Dialog({ title: " All files below ", text: [shorten(path, 60), ""], minWidth: 60 }, () => controller.abort());
  box.hidden = true; // addig is elfogja a billentyűket
  ui.progress(box);
  const timer = setTimeout(() => {
    box.hidden = false;
    screen.invalidate();
  }, SHOW_OUTPUT_MS);
  try {
    for await (const message of stream({ action: "findfiles", path, mask: "*.*", text: "", options: JSON.stringify({ bulk: true }) }, controller.signal)) {
      // A régi segédprogram a bulkot nem ismeri: egyenként küldi, a mappákat is.
      for (const file of message.found ? [/** @type {import("./api.js").FoundFile} */ (message)] : message.list ?? []) {
        if (!file.dir) found.push({ path: file.found, dir: false, size: file.size, time: file.time, mode: file.mode, owner: file.owner });
      }
      if (message.limit) limited = true;
      if (message.scan) scanning = message.scan;
      box.text = [shorten(scanning, 60), `${groupDigits(found.length)} files`];
      screen.invalidate();
    }
  } catch (error) {
    if (!controller.signal.aborted) return void showError("Can't list the files", path, messageOf(error));
  } finally {
    clearTimeout(timer);
    ui.progress(null);
  }
  if (controller.signal.aborted || request !== panel.request) return;
  const select = panel.items[panel.current]?.fullName;
  const label = `All files in ${placedPath(path)}${limited ? ` (the first ${groupDigits(found.length)})` : ""}`;
  showResults(panel, path, foundItems(path, found), { label, reload: () => void showBranch(panel) }, select);
  if (found.some((item) => item.time === undefined)) await rereadResults(panel, select);
}

/** Ctrl+R; az almappák nézetét elölről. @param {Panel} panel */
export function rereadNow(panel) {
  if (panel.results?.reload) panel.results.reload();
  else reread(panel);
}

/** A gyorskereső. @param {string} text @param {boolean} [force] a szűrés akkor is változzon, ha nincs találat @returns {boolean} van-e találat */
export function speedSearch(text, force) {
  if (text) return activePanel().find({ text, anywhere: state.searchAnywhere }, state.searchFilters, force);
  activePanel().setNarrow(null);
  return true;
}

/** A gyorskereső ablakának kapcsolói. @param {"searchAnywhere" | "searchFilters"} key */
export function toggleSearch(key) {
  toggleSetting(key)();
  if (app.speed) speedSearch(app.speed.text, true);
}
