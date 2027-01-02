// @ts-check
import { activePanel, app, ask, messageOf, panels, saveState, screen, showError, state, tabs } from "./app.js";
import { goTo, open, openDirectory, refreshInfo, showTemporary } from "./browsing.js";
import { baseName, joinPath, makeItem, TEMP } from "./files.js";
import { Panel } from "./panel.js";
import { shownPath } from "./paths.js";
import { quick } from "./quickview.js";
import { CLOCK_WIDTH } from "./saver.js";
import { MAX_TABS, tabName, tabStrip } from "./tabs.js";
import { shorten } from "./text.js";
import { forget, visited } from "./visited.js";
/*
 * A panelek fülei, a kedvenc és a legutóbbi mappák.
 */

/** A kedvenc mappák gyorsbillentyűi a listában. */
const FAVORITE_KEYS = "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// ------------------------------------------------------------------ Fülek

/** A panel oldala, akkor is, ha épp egy másik fül van előtte. @param {Panel} panel */
export const sideOf = (panel) => tabs.findIndex((list) => list.includes(panel));

/** @param {number} side @param {Panel} panel az oldal egyik füle */
export function showTab(side, panel) {
  if (panels[side] === panel) return;
  panel.visible = panels[side].visible;
  panels[side] = panel;
  app.speed = null;
  quick.file = "";
  refreshInfo();
  saveState();
  screen.invalidate();
  void renew(panel);
}

/** Az elővett fülön a régi lista azonnal látszik, közben újraolvassuk; a kurzor, a kijelölés és a megszámolt méretek maradnak. @param {Panel} panel */
async function renew(panel) {
  if (panel.path === TEMP) return void showTemporary(panel, panel.currentItem?.fullName);
  if (panel.results) return;
  const { path, previousSelection } = panel;
  const request = ++panel.request;
  let items;
  try {
    items = await openDirectory(path);
  } catch (error) {
    if (request === panel.request) void showError("Can't open the directory", path, messageOf(error));
  }
  if (request !== panel.request) return;
  if (!items) {
    // Amit még nem láttunk, abból ki lehessen lépni; a fül helye megmarad, Ctrl+R újra próbálja.
    if (!panel.items.length) panel.show(path, [makeItem({ name: "..", dir: true, size: 0, time: 0, mode: 0 }, 0)]);
    return screen.invalidate();
  }
  const before = panel.allItems;
  const marks = new Set(before.filter((item) => item.selected).map((item) => item.fullName));
  const sizes = new Map(before.filter((item) => item.dir && item.sized).map((item) => [item.fullName, item.size]));
  panel.show(path, items, panel.items[panel.current]?.fullName);
  if (sizes.size) panel.setSizes(sizes);
  panel.restoreSelection(marks);
  panel.previousSelection = previousSelection;
  screen.invalidate();
}

/** Üres fül az oldal végére, keresés találatainak; null, ha nincs neki hely. @param {number} side */
export function resultsTab(side) {
  if (!state.tabs || tabs[side].length >= MAX_TABS) return null;
  const next = new Panel();
  Object.assign(next, { view: panels[side].view, sort: panels[side].sort, showHidden: panels[side].showHidden });
  tabs[side].push(next);
  return next;
}

/** Új fül: a kurzor alatti mappa, ha nem mappán áll, ugyanez a mappa még egyszer. @param {Panel} panel */
export async function newTab(panel) {
  if (!state.tabs) return;
  if (tabs[sideOf(panel)].length >= MAX_TABS) return void showError(`A panel can have ${MAX_TABS} tabs.`);
  const item = panel.currentItem;
  const inside = item?.dir && item.fullName !== "..";
  const next = new Panel();
  Object.assign(next, { view: panel.view, sort: panel.sort, showHidden: panel.showHidden, filter: { ...panel.filter } });
  if (!(await open(next, inside ? joinPath(panel.path, item.fullName) : panel.path, inside ? undefined : item?.fullName))) return;
  const side = sideOf(panel); // közben felcserélhették vagy be is zárhatták
  if (side < 0 || tabs[side].length >= MAX_TABS) return;
  tabs[side].splice(tabs[side].indexOf(panel) + 1, 0, next);
  if (panels[side] === panel) showTab(side, next);
}

/** Az utolsó fül nem zárható be. @param {Panel} panel */
export function closeTab(panel) {
  const side = sideOf(panel);
  const list = tabs[side];
  if (!state.tabs || list.length < 2) return;
  const at = list.indexOf(panel);
  panel.request++; // ami most töltődik bele, már ne érkezzen meg
  list.splice(at, 1);
  if (panels[side] === panel) showTab(side, list[Math.min(at, list.length - 1)]);
  saveState();
}

/** @param {Panel} panel @param {-1 | 1} step */
export function stepTab(panel, step) {
  const side = sideOf(panel);
  const list = tabs[side];
  if (state.tabs) showTab(side, list[(list.indexOf(panel) + step + list.length) % list.length]);
}

/** A fülek a panel keretén; egyetlen fülnél, vagy ha ki vannak kapcsolva, üres. @param {number} side @param {number} width */
export function tabsShown(side, width) {
  const panel = panels[side];
  if (!state.tabs || tabs[side].length < 2 || panel.kind !== "files") return [];
  const clock = side === 1 && state.clock ? CLOCK_WIDTH : 0;
  return tabStrip(width - 2 - clock, tabs[side].map(tabName), tabs[side].indexOf(panel), (room) => panel.title(room));
}

// ------------------------------------------------------------------ Kedvenc mappák

/** Ctrl+D: a kedvenc mappák; az első kilencre egy számjegy is odavisz. */
export async function favorites() {
  const { path } = activePanel();
  const list = state.favorites;
  let at = Math.max(0, list.findIndex((favorite) => favorite.path === path));
  for (;;) {
    const width = Math.min(24, Math.max(0, ...list.map(({ name }) => name.length)));
    const room = Math.max(12, Math.min(48, screen.cols - 22 - width));
    const result = await ask({
      title: " Favorite directories ", text: ["Enter Go   Ins Add this one   Del Remove   F4 Rename   F6 Up"],
      list: [...list.map(({ name, path }, i) => `${FAVORITE_KEYS[i] ?? " "}  ${shorten(name, width).padEnd(width)}  ${shorten(shownPath(path), room)}`), `+  Add ${shorten(shownPath(path), room)}`],
      selected: Math.min(at, list.length), keys: ["Insert", "+", "Delete", "F4", "F6"],
    });
    if (!result) return;
    at = result.button;
    const chosen = list[at];
    if (result.key === "Delete") {
      if (!chosen) continue;
      const answer = await ask({ title: " Favorite directories ", text: [`Remove "${shorten(chosen.name, 40)}" from the list?`, "The directory itself stays."], buttons: ["Remove", "Cancel"] });
      if (answer?.button === 0) list.splice(at, 1);
    } else if (result.key === "F4") {
      if (chosen) chosen.name = (await favoriteName(chosen.name)) || chosen.name;
    } else if (result.key === "F6") {
      if (!chosen || !at) continue;
      list.splice(at - 1, 2, chosen, list[at - 1]);
      at--;
    } else if (result.key || !chosen) {
      const known = list.findIndex((favorite) => favorite.path === path);
      if (known >= 0) {
        at = known; // már benne van: arra áll
        continue;
      }
      const name = await favoriteName(path === TEMP ? "Temporary panel" : baseName(path) || shownPath(path));
      if (name) at = list.push({ name, path }) - 1;
    } else return void (await goTo(activePanel(), chosen.path));
    saveState();
  }
}

/** @param {string} value */
const favoriteName = async (value) => (await ask({ title: " Favorite directories ", text: ["Its name in the list".padEnd(40)], input: { value, width: 40 } }))?.value.trim() ?? "";

// ------------------------------------------------------------------ Legutóbbi mappák

/** Alt+F12: a legutóbb megnyitott mappák, a legújabb alul. A kurzor az előzőn áll, így az Alt+F12, Enter visszavisz oda. */
export async function recentDirectories() {
  const title = " Recent directories ";
  let at = visited().findLastIndex((path) => path !== activePanel().path);
  for (;;) {
    const list = visited();
    if (!list.length) return void (await ask({ title, text: ["The list is empty"], buttons: [" Ok "] }));
    const result = await ask({
      title, text: ["Enter Go   Del Remove from the list"], list: list.map((path) => shorten(shownPath(path), Math.min(100, screen.cols - 20))),
      selected: Math.max(0, Math.min(at, list.length - 1)), keys: ["Delete"], hotkeys: false, minWidth: 40,
    });
    if (!result) return;
    at = result.button;
    if (result.key === "Delete") forget(list[at]);
    else if (await goTo(activePanel(), list[at])) return; // ha már nincs meg, a listából ki lehet venni
  }
}
