// @ts-check
import { isClick, Screen } from "./screen.js";
import { Panel } from "./panel.js";
import { Menu } from "./menu.js";
import { Dialog } from "./dialog.js";
import { Form } from "./form.js";
import { Terminal } from "./terminal.js";
import { CommandLine } from "./commandline.js";
import { Viewer } from "./viewer.js";
import { MediaView, isMedia } from "./media.js";
import { Editor, storeFile } from "./editor.js";
import { Help } from "./help.js";
import { SCHEMES } from "./colors.js";
import { writeText } from "./diff.js";
import { DiffView, sameBytes } from "./differ.js";
import { DENSITIES } from "./grid.js";
import { DirTree, TreeDialog } from "./tree.js";
import { FindWindow } from "./finder.js";
import { CLOCK_WIDTH, Saver, drawClock } from "./saver.js";
import { copyOrMove, deleteItems, makeDirectory, packFiles, renameSteps, syncFiles, transferInto, trashWork } from "./operations.js";
import { call, loadFile, loadImage, loadText, readPart, saveFile, server, stream, wholeFile } from "./api.js";
import { canShareFiles, copiedAs, copiedFiles, copiedId, forgetCopied, onThisComputer, pastedFiles, pathList, rememberFiles, shareFiles, shareFolder } from "./clipboard.js";
import { groupDigits, humanSize, shorten, stamp } from "./text.js";
import { ARCHIVE, HIDDEN, READONLY, SYSTEM, TEMP, archiveOf, baseName, canCreateArchive, dirName, folderOf, isWindows, nativePath, quote, isArchive, isHelper, isInside, isLocal, isNetwork, isRoot, joinPath, listDirectory, maybeInArchive, loadDrives, loadInfo, makeItem, maskToRegExp, networkName, opensOnEnter, prefixOf, resolvePath } from "./files.js";
import { outermost, ownerOf, shownPath } from "./paths.js";
import { addLocalDrive, forgetDropped, hooks as localHooks, localDrives, removeLocalDrive, setDropped, stat as statPath } from "./local.js";
import { formatSums, isSumList, listedPath, parseSums, verdict } from "./checksums.js";
import { CodeWindow, boxReachable, forgetPhone, offerPhone, offerWaiting, pausePhone, phoneState } from "./phone.js";
import { PLAIN, follow, isTemporary, planSteps, reversed, sourceOf } from "./rename.js";
import { RenameWindow } from "./renamer.js";
import { COMMANDS, KeyMap, keyText } from "./keys.js";
import { NAME } from "./version.js";
import { KeyboardWindow } from "./keyboard.js";
import { decide, pairUp, plan, settle } from "./sync.js";
import { SyncWindow } from "./syncer.js";
import { Tasks, TasksWindow } from "./tasks.js";
import { TrashWindow, newestFirst } from "./trash.js";
import { MAX_TABS, tabName, tabStrip } from "./tabs.js";
import { fileURL, isSingle } from "./address.js";
import { passwordHooks } from "./passwords.js";
import { DOWNLOADS, HelperTooOld, confirmPairing, handOverUpdate, helperBlocked, installUpdate, knowsHelper, networkCall, networkHooks, newerHelper, probeHelper, startPairing } from "./helper.js";
/** @typedef {import("./files.js").Sort} Sort */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {{ pid: number, stops: number, visible: boolean, path: string }} Job */
/** @typedef {{ key: (key: string) => void | Promise<void>, draw: (screen: Screen) => void, hasCursor: boolean, paste?: (text: string) => void }} Overlay */

const FONT = '"Victor Mono"';
const STORAGE_KEY = "commander";
const HELPER_SKIP_KEY = "commander-helper-skip"; // az elhalasztott frissítés
const SHOW_OUTPUT_MS = 150;
const QUICK_VIEW_MS = 80;
const DOCUMENT_WAIT_MS = 300;
const TREE_FOLLOW_MS = 150;
const PDF = /\.pdf$/i;
/** Ezeknek a szövegét a segédprogram olvassa ki (helper/document.go). */
const DOCUMENT = /\.(docx|docm|dotx|xlsx|xlsm|xltx|pptx|pptm|ppsx|odt|ott|ods|odp)$/i;
const IMAGE = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif)$/i;
/** @type {[number, number | "auto"][]} */
const MODES = [[160, "auto"], [80, 25], [160, 25]];
/** @type {Sort[]} */
const SORTS = ["name", "ext", "time", "size", "unsorted"];
const BLANK_DELAYS = [0, 1, 5, 10, 30];
/** A kedvenc mappák gyorsbillentyűi a listában. */
const FAVORITE_KEYS = "123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";

// Az alsó sor feliratai, ahogy a VC-ben: lenyomott módosítóval mások.
const KEY_LABELS = {
  plain: ["Help", "Menu", "View", "Edit", "Copy", "RenMov", "Mkdir", "Delete", "PullDn", "Quit"],
  shift: ["", "Main", "View", "Edit", "Pack", "RenMov", "Mkdir", "Delete", "SavSet", "PullDn"],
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

const MENU_TEMPLATE = `' User menu. A line "key: Label" starts an entry, the indented lines under it
' are its commands. !.! is the file name, ! the name without extension,
' !\\ the current directory, !@ the selected files.
D: Disk usage of the current directory
   du -sh !\\
F: File type
   file !.!
L: Line count of the selected files
   wc -l !@
`;

const EXTENSION_TEMPLATE = `' Extension file: Enter on a file runs the command of its extension.
' !.! is the file name, ! the name without extension.
sh: bash !.!
php: php !.!
py: python3 !.!
`;

// A betűknek a karakterképek elkészítése előtt be kell töltődniük (latin, ő, cirill, görög).
await document.fonts.load(`100 16px ${FONT}`, "aőжα");

const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("screen"));
const statsBox = /** @type {HTMLElement} */ (document.getElementById("stats"));
const picture = document.createElement("img");
picture.id = "picture";
picture.hidden = true;
document.body.append(picture);
/** A súgóban lévő hivatkozás fölé kerülő igazi link, hogy kattintani lehessen rá. */
const link = document.createElement("a");
link.id = "link";
link.target = "_blank";
link.rel = "noopener noreferrer";
link.hidden = true;
document.body.append(link);

const panels = [new Panel(), new Panel()];
/** A két oldal fülei; amelyik látszik (panels[i]), mindig köztük van. */
const tabs = [[panels[0]], [panels[1]]];
const keys = new KeyMap();
const state = loadState();
const screen = new Screen(canvas, {
  cols: MODES[state.mode][0], rows: MODES[state.mode][1], step: state.dense, fontFamily: `${FONT}, monospace`, fontWeight: 100,
});
screen.setColors(colorsOf(state.colors));
const menu = new Menu(buildMenu);
const terminal = new Terminal();
const commandLine = new CommandLine();
const saver = new Saver(() => screen.invalidate());
saver.minutes = state.blank;
saver.activity(); // a konstruktor még az alapértelmezett idővel indította
/** A futó parancs. Csak kis késéssel tűnnek el a panelek, hogy egy gyors cd-től ne villanjon a képernyő. */
let running = /** @type {Job | null} */ (null);
let dialog = /** @type {Dialog | null} */ (null);
/** Több mezős ablak, súgó, fa, keresés: amíg látszik, minden billentyű az övé. */
let overlay = /** @type {Overlay | null} */ (null);
/** A futó másolás vagy törlés ablaka. */
let progress = /** @type {Dialog | null} */ (null);
/** F3: a teljes képernyős nézőke. */
let viewer = /** @type {Viewer | null} */ (null);
/** F4: a szerkesztő. */
let editor = /** @type {Editor | null} */ (null);
/**
 * Ctrl+Q: a gyorsnézet, és a fájl, amelyikhez tartozik.
 * @type {import("./panel.js").Quick & { file: string, timer: number, controller: AbortController | null, url: string }}
 */
let quick = { viewer: null, error: "", summary: null, image: null, file: "", timer: 0, controller: null, url: "" };
/**
 * F3 egy képen: a kép az egész képernyőn. Közben ez az overlay.
 * @type {{ path: string, url: string, width: number, height: number, error: string, controller: AbortController } | null}
 */
let shownImage = null;
/** F3 egy PDF-en: az egész képernyőn; közben ez az overlay. A modul csak akkor töltődik be, ha kell. @type {import("./pdf.js").PdfView | null} */
let shownPdf = null;
/** F3 egy videón vagy hangfájlon: a lejátszó; közben ez az overlay. @type {MediaView | null} */
let shownMedia = null;
/** Két fájl egymás mellett; közben ez az overlay. @type {{ view: DiffView, save: () => Promise<boolean>, close: () => void } | null} */
let shownDiff = null;
/** Alt+betű: gyorskeresés a panelen. */
let speed = /** @type {{ text: string } | null} */ (null);
/** F10 után: a képernyő a parancsok kimenetét mutatja, és egy billentyűre újraindul. */
let quitted = false;
let searchText = "";
let modifier = /** @type {"plain" | "shift" | "ctrl" | "alt"} */ ("plain");
let selectMask = "*.*";
let findQuery = { mask: "*.*", text: "", more: false, exclude: "", depth: "", minSize: "", maxSize: "", after: "", before: "", case: false, word: false, regex: false, without: false, selected: false, archives: false };
/** A legutóbbi duplikátumkeresés. */
let duplicateQuery = { mask: "*.*", exclude: "", minSize: "", maxSize: "", depth: "", selected: false };
/** A legutóbbi szinkronizálás beállításai. */
let syncQuery = { by: "date", way: "both", mirror: false, subdirs: true, mask: "*.*", exclude: "" };
/** Ahol a szerveren a Commander saját fájljai vannak. */
let configDir = "";
/** A Ctrl+O előtt látszott-e a másik panel is. */
let otherWasVisible = true;
let treeTimer = 0;
let setupTimer = 0;
const SETUP_SAVE_MS = 3000;
const sizeRequests = new WeakMap();
/** Amelyik mappát épp számoljuk. */
const measuring = new Set();

const activePanel = () => panels[state.active];
const otherPanel = (panel = activePanel()) => panels[0] === panel ? panels[1] : panels[0];

// ------------------------------------------------------------------ Ablakok

/** @param {import("./dialog.js").Options} options @returns {Promise<import("./dialog.js").Result | null>} */
function ask(options) {
  return new Promise((resolve) => {
    const show = () => {
      dialog = new Dialog(options, (result) => {
        dialog = null;
        waitingDialogs.shift()?.();
        resolve(result);
      });
      screen.invalidate();
    };
    if (dialog) waitingDialogs.push(show); // egy háttérben futó művelet hibája ne tüntesse el, amire épp válaszolnak
    else show();
  });
}

/** @type {(() => void)[]} */
const waitingDialogs = [];

/** @param {string[]} text */
const showError = (...text) => ask({ title: " Error ", text: text.map((line) => shorten(line, 70)), buttons: [" Ok "], error: true });

const showReadOnly = () => (server.fixed
  ? showError("This copy of the Commander only reads the server's files:", "it has no password of its own. commander.php can do everything.")
  : showError("The server is read-only.", 'It can be turned off in the menu: Options, "read-only server".'));

/** @param {unknown} error */
const messageOf = (error) => /** @type {Error} */ (error).message;

/** @param {import("./form.js").FormOptions} options @returns {Promise<import("./form.js").FormResult | null>} */
function askForm(options) {
  return new Promise((resolve) => {
    const under = overlay === pdfOverlay ? pdfOverlay : null; // a PDF jelszavát fölötte kérjük
    overlay = new Form(options, (result) => {
      overlay = under;
      resolve(result);
      screen.invalidate();
    });
    screen.invalidate();
  });
}

/** @type {import("./operations.js").Ui} */
const ui = {
  ask,
  askForm,
  progress(next) {
    progress = next;
    screen.invalidate();
  },
};

/** A háttérbe küldött műveletek. */
const tasks = new Tasks(ui, () => screen.invalidate());

// ------------------------------------------------------------------ Panelek

/** @param {Panel} panel @param {string} path @param {string} [select] @returns {Promise<boolean>} */
async function open(panel, path, select) {
  if (path === TEMP) return showTemporary(panel, select);
  const request = ++panel.request;
  try {
    const items = await listDirectory(path);
    if (request !== panel.request) return true; // közben már máshová léptünk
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

/**
 * Keresés találatai a panelen; a neveik a keresés mappájához képest értendők.
 * @param {Panel} panel @param {string} path @param {Item[]} items a ".." nélkül
 * @param {import("./panel.js").Results} results @param {string} [select]
 */
function showResults(panel, path, items, results, select) {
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
async function rereadResults(panel, select, steps = []) {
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
      return [makeItem({ name, dir: found.dir, size: found.size, time: found.date.getTime() / 1000, mode: found.mode, attributes: found.attributes, group: item.group }, item.order)];
    }
    return [];
  });
  /** @type {Map<number | undefined, number>} */
  const members = new Map();
  for (const { group } of items) members.set(group, (members.get(group) ?? 0) + 1);
  const kept = results?.groups ? items.filter(({ group }) => (members.get(group) ?? 0) > 1) : items; // akinek nem maradt párja, kikerül
  if (path === TEMP) return setTemporary(kept, panel, selected);
  showResults(panel, path, kept, results ?? { label: path }, selected);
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
function showTemporary(panel, select) {
  if (panel.path !== TEMP) beforeTemporary.set(panel, panel.path);
  const items = temporaryItems();
  showResults(panel, TEMP, items, { label: `Temporary panel (${groupDigits(items.length)})` }, select);
  return true;
}

/** Az új gyűjtemény, és a képe a paneleken. @param {Item[]} items @param {Panel} [panel] @param {string} [select] ezen a panelen itt álljon a kurzor */
function setTemporary(items, panel, select) {
  localStorage.setItem(TEMP_KEY, JSON.stringify(items.slice(0, TEMP_LIMIT).map((item) => [item.fullName, item.dir ? 1 : 0, item.dir ? 0 : item.size, Math.floor(item.date.getTime() / 1000), item.mode, item.attributes])));
  for (const shown of panels) if (shown.path === TEMP) showTemporary(shown, shown === panel ? select : shown.currentItem?.fullName);
}

/** A kijelölt fájlok a gyűjteménybe: csak a helyük kerül bele, a fájlok maradnak, ahol vannak. @param {string} path @param {Item[]} items */
async function addTemporary(path, items) {
  const old = temporaryItems();
  const known = new Set(old.map((item) => item.fullName));
  const added = items.map((item) => ({ ...item, fullName: joinPath(path, item.fullName) })).filter((item) => !known.has(item.fullName));
  if (old.length + added.length > TEMP_LIMIT) return void showError(`The temporary panel can hold ${groupDigits(TEMP_LIMIT)} files.`);
  setTemporary([...old, ...added]);
}

/** F5, F6 az átmeneti panelre, vagy a menüből: csak hozzáadás. @param {Panel} panel @param {Item[]} items */
async function collect(panel, items) {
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
async function listFolders(base, folders) {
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

// ------------------------------------------------------------------ Fülek

/** A panel oldala, akkor is, ha épp egy másik fül van előtte. @param {Panel} panel */
const sideOf = (panel) => tabs.findIndex((list) => list.includes(panel));

/** @param {number} side @param {Panel} panel az oldal egyik füle */
function showTab(side, panel) {
  if (panels[side] === panel) return;
  panel.visible = panels[side].visible;
  panels[side] = panel;
  speed = null;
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
    items = await listDirectory(path);
  } catch (error) {
    if (request !== panel.request) return;
    // Amit még nem láttunk, abból ki lehessen lépni; a fül helye megmarad, Ctrl+R újra próbálja.
    if (!panel.items.length) panel.show(path, [makeItem({ name: "..", dir: true, size: 0, time: 0, mode: 0 }, 0)]);
    return void showError("Can't open the directory", path, messageOf(error));
  }
  if (request !== panel.request) return;
  const before = panel.allItems;
  const marks = new Set(before.filter((item) => item.selected).map((item) => item.fullName));
  const sizes = new Map(before.filter((item) => item.dir && item.sized).map((item) => [item.fullName, item.size]));
  panel.show(path, items, panel.items[panel.current]?.fullName);
  if (sizes.size) panel.setSizes(sizes);
  panel.restoreSelection(marks);
  panel.previousSelection = previousSelection;
  screen.invalidate();
}

/** Új fül: a kurzor alatti mappa, ha nem mappán áll, ugyanez a mappa még egyszer. @param {Panel} panel */
async function newTab(panel) {
  if (!state.tabs) return;
  if (tabs[sideOf(panel)].length >= MAX_TABS) return void showError(`A panel can have ${MAX_TABS} tabs.`);
  const item = panel.currentItem;
  const inside = item?.dir && item.fullName !== "..";
  const next = new Panel();
  Object.assign(next, { brief: panel.brief, sort: panel.sort, showHidden: panel.showHidden, filter: { ...panel.filter } });
  if (!(await open(next, inside ? joinPath(panel.path, item.fullName) : panel.path, inside ? undefined : item?.fullName))) return;
  const side = sideOf(panel); // közben felcserélhették vagy be is zárhatták
  if (side < 0 || tabs[side].length >= MAX_TABS) return;
  tabs[side].splice(tabs[side].indexOf(panel) + 1, 0, next);
  if (panels[side] === panel) showTab(side, next);
}

/** Az utolsó fül nem zárható be. @param {Panel} panel */
function closeTab(panel) {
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
function stepTab(panel, step) {
  const side = sideOf(panel);
  const list = tabs[side];
  if (state.tabs) showTab(side, list[(list.indexOf(panel) + step + list.length) % list.length]);
}

/** A fülek a panel keretén; egyetlen fülnél, vagy ha ki vannak kapcsolva, üres. @param {number} side @param {number} width */
function tabsShown(side, width) {
  const panel = panels[side];
  if (!state.tabs || tabs[side].length < 2 || panel.kind !== "files") return [];
  const clock = side === 1 && state.clock ? CLOCK_WIDTH : 0;
  return tabStrip(width - 2 - clock, tabs[side].map(tabName), tabs[side].indexOf(panel), (room) => panel.title(room));
}

// ------------------------------------------------------------------ Kedvenc mappák

/** Ctrl+D: a kedvenc mappák; az első kilencre egy számjegy is odavisz. */
async function favorites() {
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

/** Az Info panelek mindig a másik panel mappájáról szólnak. */
function refreshInfo() {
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
async function enter() {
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
function openArchive() {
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
function parent() {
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
function reread(panel, steps) {
  quick.file = ""; // a fájl tartalma is változhatott
  if (panel.results) return rereadResults(panel, panel.items[panel.current]?.fullName, steps);
  return open(panel, panel.path, panel.items[panel.current]?.fullName);
}

/** @param {Panel} panel */
function showPanel(panel) {
  panel.visible = true;
  if (!activePanel().visible && panels.includes(panel)) state.active = panels.indexOf(panel);
}

/** @param {Panel} panel */
function togglePanel(panel) {
  if (!panel.visible) showPanel(panel);
  else {
    panel.visible = false;
    if (panel === activePanel() && otherPanel().visible) state.active = 1 - state.active;
  }
}

function toggleBoth() {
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

function swapPanels() {
  if (!activePanel().visible) return;
  panels.reverse();
  tabs.reverse();
  state.active = 1 - state.active;
}

/** @param {Panel} panel @param {boolean} brief */
function setView(panel, brief) {
  panel.kind = "files";
  panel.brief = brief;
  showPanel(panel);
}

/** @param {Panel} panel */
function setInfo(panel) {
  panel.kind = "info";
  showPanel(panel);
  refreshInfo();
}

/** A panel mappája; az átmeneti panelen az aktuális fájlé. @param {Panel} panel */
const realPath = (panel) => (panel.path !== TEMP ? panel.path : panel.currentItem && panel.currentItem.fullName !== ".." ? dirName(panel.currentItem.fullName) : "/");

/** A Tree panel a másik panel mappájánál nyílik ki. @param {Panel} panel */
async function setTree(panel) {
  panel.kind = "tree";
  panel.tree = new DirTree(state.showHidden);
  showPanel(panel);
  await panel.tree.show(realPath(otherPanel(panel)));
  screen.invalidate();
}

/** @param {Panel} panel @param {Sort} sort */
function setSort(panel, sort) {
  panel.kind = "files";
  panel.setSort(sort);
  showPanel(panel);
}

/** Ctrl+L: Info a másik panelen, még egyszer vissza a fájlokra. */
const toggleInfo = () => toggleKind("info");

/** @param {"info" | "view"} kind */
function toggleKind(kind) {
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
async function selectGroup(action) {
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
async function chooseFilter(panel) {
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

/** A szerver meghajtói legutóbb; így az Alt+F1 azonnal nyílik, és a gyorsan leütött betű sem a parancssorba megy. */
let driveCache = /** @type {import("./files.js").Drive[] | null} */ (null);
const fetchDrives = async () => (driveCache = await loadDrives());

/**
 * Alt+F1, Alt+F2: meghajtóválasztó. Elöl a szerver meghajtói 0-tól számozva, utánuk a böngésző gépének
 * felvett helyi mappái (L:, M:, …), a végén egy új helyi mappa felvétele. Del: a helyi mappa kivétele a listából.
 * @param {0 | 1} side @returns {Promise<unknown>}
 */
async function chooseDrive(side) {
  const panel = panels[side];
  let drives;
  let locals;
  let own; // a segédprogram meghajtói; null, ha nem fut vagy nincs párosítva
  try {
    const cached = driveCache;
    [drives, locals, own] = await Promise.all([cached ?? fetchDrives(), localDrives().catch(() => []), helperDrives()]);
    if (cached) fetchDrives().catch(() => {}); // a szabad hely a következő megnyitásra frissül
  } catch (error) {
    return showError("Can't read the drive list", messageOf(error));
  }
  if (dialog || overlay || progress || menu.active || running) return; // közben már mást csinálunk
  drives = drives.slice(0, Math.max(1, Math.min(10, screen.rows - 13 - locals.length - (own?.length ?? 0))));
  const helpers = withLetters(own ?? [], locals.map((drive) => drive.letter));
  const width = Math.max(...helpers.map((drive) => drive.name.length), ...drives.map((drive) => drive.path.length), ...locals.map((drive) => drive.name.length));
  const name = side ? "right" : "left";
  const list = [
    ...drives.map(({ path, type, free, total }, i) =>
      `${i}  ${path.padEnd(width)}  ${type.padEnd(5)} ${humanSize(free).padStart(5)} free of ${humanSize(total).padStart(4)}`),
    ...locals.map((drive) => `${drive.letter}  ${drive.name.padEnd(width)}  local folder`),
    ...helpers.map(({ letter, name, type, free, total }) =>
      `${letter}  ${name.padEnd(width)}  ${type.padEnd(5)} ${humanSize(free).padStart(5)} free of ${humanSize(total).padStart(4)}, this computer`),
    ...(own ? [] : ["*  This computer..."]),
    "@  Network connections...",
    "+  Add local folder...",
    "=  Temporary panel",
  ];
  const adding = list.length - 2;
  const networkIndex = adding - 1;
  const thisComputer = own ? -1 : adding - 2;
  const helperStart = drives.length + locals.length;
  const helperIndex = helpers.findLastIndex((drive) => isInside(panel.path, drive.path));
  const localIndex = locals.findIndex((drive) => panel.path.startsWith(`${drive.letter}:`));
  // A legmélyebb csatolási pont az, amin most állunk; a lista útvonal szerint rendezett.
  const selected = panel.path === TEMP ? adding + 1 : isNetwork(panel.path) ? networkIndex : isHelper(panel.path) ? (helperIndex >= 0 ? helperStart + helperIndex : own ? adding : thisComputer) : localIndex >= 0 ? drives.length + localIndex : Math.max(0, drives.findLastIndex((drive) => isInside(panel.path, drive.path)));
  const result = await ask({
    title: " Drive letter ",
    text: [`Choose ${name} drive:`],
    bright: name,
    list,
    selected,
    keys: ["Delete", "Insert", "+", "*", "@", "="],
    centerX: Math.floor(screen.cols * (side ? 0.75 : 0.25)),
  });
  if (!result) return;
  const index = result.button;
  const chosenLocal = index >= drives.length && index < helperStart ? locals[index - drives.length] : null;
  if (server.demo && (result.key ? result.key !== "=" : index >= drives.length && index <= adding)) {
    return void (await ask({ title: " Demo ", text: ["The demo can't leave this page.", "The installed Commander can."], buttons: [" Ok "] }));
  }

  if (result.key === "Delete") {
    if (!chosenLocal) return chooseDrive(side);
    const answer = await ask({
      title: " Local folder ", buttons: ["Remove", "Cancel"],
      text: [`Remove ${chosenLocal.letter}: (${shorten(chosenLocal.name, 40)}) from the drive list?`, "The folder itself stays untouched."],
    });
    if (answer?.button === 0) {
      try {
        await removeLocalDrive(chosenLocal.letter);
      } catch (error) {
        return showError("Can't remove the local folder", messageOf(error));
      }
      for (const other of tabs.flat()) if (other.path.startsWith(`${chosenLocal.letter}:`)) await open(other, server.start);
    }
    return chooseDrive(side);
  }

  if (!own && (result.key === "*" || (!result.key && index === thisComputer))) {
    return (await connectHelper()) ? chooseDrive(side) : undefined;
  }
  if (result.key === "@" || (!result.key && index === networkIndex)) return chooseSite(side);
  if (result.key === "=" || (!result.key && index === adding + 1)) return goTo(panel, TEMP);
  let path;
  if (result.key === "Insert" || result.key === "+" || index === adding) {
    let added;
    try {
      added = await addLocalDrive();
    } catch (error) {
      return showError("Can't add a local folder", messageOf(error));
    }
    if (!added) return; // a mappaválasztót bezárták
    path = `${added.letter}:/`;
  } else {
    path = chosenLocal ? `${chosenLocal.letter}:/` : (helpers[index - helperStart] ?? drives[index]).path;
  }
  await goTo(panel, path);
}

/** A meghajtóválasztóból: a panel a választott helyre, fájllistaként. @param {Panel} panel @param {string} path */
async function goTo(panel, path) {
  if (await open(panel, path)) {
    panel.kind = "files";
    showPanel(panel);
    saveState();
  }
}

/**
 * @typedef {{ name: string, protocol?: string, host: string, port: number, user: string, key: string, path: string, saved: boolean, connected: boolean }} Site
 */

/** A szerkesztőben beírt jelszó; save: "1", ha meg kell jegyezni. @typedef {{ password: string, save: string }} Login */

/** A protokollok szokásos portja. @type {Record<string, number>} */
const PROTOCOL_PORTS = { sftp: 22, ftps: 21, ftp: 21 };
const KNOWN_PORTS = ["22", "21", "990"]; // a 990 a régi fajta (azonnal titkosító) FTPS

/** user@gép, a nem szokásos port és az FTP is. @param {Site} site */
const siteAddress = (site) => `${site.user}@${site.host}${site.port === PROTOCOL_PORTS[site.protocol || "sftp"] ? "" : `:${site.port}`}${site.protocol ? `  ${site.protocol.toUpperCase()}` : ""}`;

/** Ha nincs még segédprogram, előbb azt; true, ha elérhető. */
async function ensureHelper() {
  if (knowsHelper() && (await probeHelper())?.authorized) return true;
  return connectHelper();
}

/**
 * Hálózati kapcsolatok (SFTP, FTPS, FTP) a segédprogramon át: a jelszó a böngészőből csak a segédprogramhoz megy.
 * Enter: csatlakozás, Ins: új, F4: szerkesztés, Del: törlés, -: bontás.
 * @param {0 | 1} side @param {string} [chosen] ezen álljon a kurzor @returns {Promise<unknown>}
 */
async function chooseSite(side, chosen) {
  if (!(await ensureHelper())) return;
  /** @type {Site[]} */
  let sites;
  let ftp = false; // a v0.3.0 előtti segédprogram csak az SFTP-t ismeri
  try {
    const answer = await networkCall({ action: "sites" });
    sites = answer.sites;
    ftp = answer.protocols?.includes("ftp") ?? false;
  } catch (error) {
    if (error instanceof HelperTooOld) return offerNewHelper();
    return showError("Can't read the network connections", messageOf(error));
  }
  const panel = panels[side];
  const width = Math.max(4, ...sites.map((site) => site.name.length));
  const list = [
    ...sites.map((site, i) => `${i < 9 ? i + 1 : " "}  ${site.name.padEnd(width)}  ${siteAddress(site)}${site.connected ? "  (connected)" : ""}`),
    "+  New connection...",
  ];
  const current = sites.findIndex((site) => site.name === (chosen ?? networkName(panel.path)));
  const result = await ask({
    title: " Network connections ",
    text: ["Enter Connect   Ins New   F4 Edit   Del Remove   - Disconnect"],
    list,
    selected: current >= 0 ? current : sites.length ? 0 : sites.length,
    keys: ["Insert", "+", "F4", "Delete", "-"],
    centerX: Math.floor(screen.cols * (side ? 0.75 : 0.25)),
  });
  if (!result) return;
  const site = sites[result.button];
  /** @param {string} name @param {Login} [login] */
  const enter = async (name, login) => {
    const path = await connectSite(name, login);
    if (path) await goTo(panel, isNetwork(panel.path) && networkName(panel.path) === name ? panel.path : path);
    return path !== null;
  };
  // A szerkesztőben beírt jelszóval rögtön csatlakozunk: így derül ki, jó-e, és csak a jót jegyezzük meg.
  const enterEdited = async (/** @type {{ name: string, login?: Login } | null} */ edited, /** @type {string} */ before = "") => {
    if (edited?.login && (await enter(edited.name, edited.login))) return;
    return chooseSite(side, (edited?.name ?? before) || undefined);
  };
  if (result.key === "Insert" || result.key === "+" || (!result.key && !site)) {
    return enterEdited(await editSite(null, ftp));
  }
  if (!site) return chooseSite(side);
  if (result.key === "F4") {
    return enterEdited(await editSite(site, ftp), site.name);
  }
  if (result.key === "Delete" || result.key === "-") {
    const removing = result.key === "Delete";
    if (removing) {
      const answer = await ask({
        title: " Network connections ", buttons: ["Remove", "Cancel"],
        text: [`Remove ${site.name} (${siteAddress(site)})?`, "Its saved password and the server's key are forgotten too.", "Nothing changes on the server."],
      });
      if (answer?.button !== 0) return chooseSite(side, site.name);
    }
    try {
      await networkCall({ action: removing ? "siteremove" : "disconnect", name: site.name });
    } catch (error) {
      await showError(`Can't ${removing ? "remove" : "disconnect"} ${site.name}`, messageOf(error));
    }
    for (const other of tabs.flat()) if (networkName(other.path) === site.name && isNetwork(other.path)) await open(other, server.start);
    return chooseSite(side);
  }
  await enter(site.name);
}

/** Új kapcsolat (site: null), vagy egy meglévő módosítása; a mentett nevet adja vissza, és a jelszót, ha beírták. @param {Site | null} site @param {boolean} ftp tud-e a segédprogram FTP-t @returns {Promise<{ name: string, login?: Login } | null>} */
async function editSite(site, ftp) {
  const values = { name: site?.name ?? "", host: site?.host ?? "", port: String(site?.port ?? 22), user: site?.user ?? "", key: site?.key ?? "", path: site?.path ?? "" };
  let password = "";
  let remember = site?.saved ?? false;
  let protocol = site?.protocol || "sftp";
  for (;;) {
    const label = (/** @type {string} */ text) => /** @type {import("./form.js").Field} */ ({ type: "label", text: text.padEnd(11) });
    const input = (/** @type {keyof typeof values} */ name, width = 44) => /** @type {import("./form.js").Field} */ ({ type: "input", name, value: values[name], width });
    const result = await askForm({
      title: site ? " Edit connection " : " New connection ",
      onChoose: (radio, field) => {
        const portField = field("port");
        if (portField && KNOWN_PORTS.includes(portField.value.trim())) portField.value = String(PROTOCOL_PORTS[radio.value]);
      },
      rows: [
        [label("Protocol"), ...["sftp", "ftps", "ftp"].map((value) => /** @type {import("./form.js").Field} */ ({ type: "radio", name: "protocol", text: value.toUpperCase(), value, checked: value === protocol }))],
        [{ type: "label", text: "           FTPS is FTP with encryption" }],
        [label("Server"), input("host", 30), { type: "label", text: "Port" }, input("port", 5)],
        [label("User"), input("user")],
        [label("Password"), { type: "input", name: "password", value: password, width: 44, secret: true }],
        [{ type: "label", text: site?.saved ? "           Empty: keeps what is saved" : "           Empty: asks when connecting" }],
        [label(""), { type: "check", name: "remember", text: "Remember the password on this computer", value: remember }],
        [label("Key file"), input("key")],
        [{ type: "label", text: "           Only for SFTP key login, like ~/.ssh/id_ed25519" }],
        [label("Directory"), input("path")],
        [{ type: "label", text: "           Empty: the home directory" }],
        [label("Name"), input("name")],
        [{ type: "label", text: "           Shown in the list and in the paths (net:name/...)" }],
        [{ type: "label", text: "─" }],
        [{ type: "button", text: "[ Save ]", id: "save" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
      ],
    });
    if (!result || result.id === "cancel") return null;
    for (const name of /** @type {(keyof typeof values)[]} */ (Object.keys(values))) values[name] = String(result.values[name] ?? "").trim();
    password = String(result.values.password ?? "");
    remember = result.values.remember === true;
    protocol = String(result.values.protocol ?? "sftp");
    const forget = site?.saved === true && !remember;
    if (!ftp && (protocol !== "sftp" || forget)) { // a régi szó nélkül SFTP-nek venné, a jelszót pedig megtartaná
      await offerNewHelper();
      return null;
    }
    if (protocol === "ftp" && site?.protocol !== "ftp") {
      const answer = await ask({
        title: " Plain FTP ", error: true, buttons: ["Use FTP", "Back"], selected: 1,
        text: ["Plain FTP sends the password and the files unencrypted:", "anyone on the way can read them. If the server knows", "FTPS or SFTP, choose that instead."],
      });
      if (!answer) return null;
      if (answer.button !== 0) continue;
    }
    const port = Number(values.port);
    try {
      const data = JSON.stringify({ name: values.name, protocol, host: values.host, port: Number.isInteger(port) ? port : 0, user: values.user, key: values.key, path: values.path });
      const { name } = await networkCall({ action: "sitesave", data, old: site?.name ?? "", forget: forget ? "1" : "0" });
      return password ? { name, login: { password, save: remember ? "1" : "0" } } : { name };
    } catch (error) {
      if (error instanceof HelperTooOld) {
        await offerNewHelper();
        return null;
      }
      await showError("Can't save the connection", messageOf(error));
    }
  }
}

/**
 * Csatlakozás; ha a segédprogram kérdez (a kiszolgáló kulcsa, jelszó, a kulcsfájl jelmondata), itt válaszolunk.
 * @param {string} name @param {Login} [login] a már beírt jelszó @returns {Promise<string | null>} a kezdőmappa, vagy null
 */
async function connectSite(name, login) {
  /** @type {Record<string, string>} */
  let params = { action: "connect", name, ...login };
  for (;;) {
    let answer;
    try {
      answer = await networkCall(params);
    } catch (error) {
      if (error instanceof HelperTooOld) await offerNewHelper();
      else await showError(`Can't connect to ${name}`, messageOf(error));
      return null;
    }
    if (answer.connected) return answer.path;
    if (answer.needs === "hostkey") {
      const key = answer.hostKey;
      const certificate = key.type === "certificate";
      const what = certificate ? "certificate" : "key";
      const choice = await ask(key.changed
        ? {
          title: ` The server's ${what} has changed! `, error: true, buttons: ["Connect anyway", "Cancel"], selected: 1,
          text: [`${name} shows another ${what} than before. Someone may be`, "listening in between. Connect only if you know that the", `server was reinstalled or its ${what} was replaced.`, "", `Before: ${key.known}`, `Now:    ${key.fingerprint}`],
        }
        : {
          title: ` ${name} `, buttons: ["Connect", "Cancel"],
          text: certificate
            ? ["This computer can't verify the server's certificate.", key.reason, "Many servers use their own certificate; its fingerprint:", key.fingerprint, "If you can, compare it with what the server's owner says."]
            : ["This server is new to this computer. Its key:", key.fingerprint, `(${key.type})`, "If you can, compare it with what the server's owner says."],
        });
      if (choice?.button !== 0) return null;
      params = { ...params, accept: key.fingerprint };
      continue;
    }
    const passphrase = answer.needs === "passphrase";
    const form = await askForm({
      title: ` ${name} `,
      rows: [
        [{ type: "label", text: answer.message, bright: true }],
        [{ type: "label", text: passphrase ? "Passphrase of the key file:" : "Password:" }],
        [{ type: "input", name: "secret", value: "", width: 40, secret: true }],
        [{ type: "check", name: "save", text: passphrase ? "Save the passphrase on this computer" : "Save the password on this computer", value: params.save === "1" }],
        [{ type: "label", text: "─" }],
        [{ type: "button", text: "[ Connect ]", id: "connect" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
      ],
    });
    if (!form || form.id === "cancel") return null;
    const secret = String(form.values.secret ?? "");
    if (!secret) continue;
    params = { ...params, [passphrase ? "passphrase" : "password"]: secret, save: form.values.save ? "1" : "0" };
  }
}

/** A párosítás kódja a képernyőn; akkor zárul be, ha a telefon elvitte, vagy Escre. @param {import("./phone.js").Offer} offer */
async function showPhoneCode(offer) {
  let open = true;
  const code = document.createElement("img");
  code.id = "code";
  code.alt = offer.link;
  const closed = new Promise((resolve) => {
    const window = new CodeWindow(offer.qr, () => {
      open = false;
      overlay = null;
      code.remove();
      resolve(null);
      screen.invalidate();
    }, (x, y, cols, rows) => {
      const box = screen.cellBox(x, y, cols, rows);
      const size = Math.min(box.width, box.height);
      Object.assign(code.style, { left: `${box.left + (box.width - size) / 2}px`, top: `${box.top + (box.height - size) / 2}px`, width: `${size}px`, height: `${size}px` });
      code.hidden = Boolean(dialog || saver.active);
    });
    code.src = window.image();
    document.body.append(code);
    overlay = window;
    screen.invalidate();
    void (async () => {
      while (open) {
        await new Promise((next) => setTimeout(next, 1500));
        if (open && !(await offerWaiting(offer.offer).catch(() => true))) {
          window.key("Escape");
          await ask({ title: " Phone clipboard ", text: ["The phone has received the connection.", "Allow it in the app on the phone."], buttons: [" Ok "] });
        }
      }
    })();
  });
  await closed;
}

/** Közös vágólap a telefonnal: párosítás, szünet, bontás. */
async function phoneClipboard() {
  const title = " Phone clipboard ";
  try {
    const phone = await phoneState();
    if (phone === "old") return void (await offerNewHelper(title));
    if (!phone) return void (await showError("This needs the helper program running on this computer.", `Choose This computer in the drive list (${keyFor("Alt+F1")}).`));
    if (!phone.paired) {
      const answer = await ask({
        title, buttons: ["Connect a phone", "Cancel"],
        text: [
          "What you copy on the phone can be pasted on this computer.",
          phone.sends ? "What you copy on this computer appears on the phone by itself." : "From this computer to the phone it works only on Windows.",
          "It goes encrypted, through the Commander's server.",
          ...(phone.receives ? [] : ["Install wl-clipboard or xclip on this computer first."]),
        ],
      });
      if (answer?.button !== 0) return;
    } else {
      const answer = await ask({
        title, buttons: ["Close", "Add a phone", phone.paused ? "Resume" : "Pause", "Disconnect"],
        text: [phone.paused ? "It is paused." : phone.problem ? `Problem: ${phone.problem}` : "It is on.", phone.server],
      });
      if (!answer || answer.button === 0) return;
      if (answer.button === 2) return void (await pausePhone(!phone.paused));
      if (answer.button === 3) {
        const sure = await ask({ title, text: ["Disconnect every phone from this computer?"], buttons: ["Disconnect", "Cancel"] });
        if (sure?.button === 0) await forgetPhone();
        return;
      }
    }
    if (!(await boxReachable())) {
      await showError("The phone can't reach the server's clip folder without a password.", "The README of the program tells what to set in the web server.");
      return;
    }
    await showPhoneCode(await offerPhone());
  } catch (error) {
    await showError("Phone clipboard", messageOf(error));
  }
}

/** A régi segédprogram ezt még nem ismeri. */
async function offerNewHelper(title = " Network connections ") {
  const answer = await ask({
    title, buttons: ["Download", "Cancel"],
    text: ["The helper program on this computer is too old", "for this. Download the new version,", "close the running one, and start the new one."],
  });
  if (answer?.button === 0) await downloadHelper(title);
}

/** Induláskor: ha a szerveren újabb segédprogram van, mint ami fut, szól; ugyanarról a változatról elhalasztás után nem kérdez újra. */
async function offerHelperUpdate() {
  const version = await newerHelper();
  if (!version) return;
  const ready = await handOverUpdate().catch(() => false); // a tálcaikon menüjéből is telepíthető, ha itt elhalasztja
  if (localStorage.getItem(HELPER_SKIP_KEY) === version) return;
  if (dialog || overlay || progress || menu.active || viewer || editor || quitted) return; // majd legközelebb
  const title = " This computer ";
  if (ready) {
    const chosen = await ask({
      title, buttons: ["Upgrade", "Later"],
      text: [`A new version of the helper program is ready: ${version}`, "It restarts itself; pairings and connections are kept.", "Later you find it in the menu of its tray icon."],
    });
    if (chosen?.button !== 0) return localStorage.setItem(HELPER_SKIP_KEY, version);
    try {
      await installUpdate(version);
    } catch (error) {
      return void (await showError(/** @type {Error} */ (error).message));
    }
    return void (await ask({ title, buttons: ["OK"], text: [`The helper program is version ${version} now.`] }));
  }
  const answer = await ask({
    title, buttons: ["Download", "Later"],
    text: [`A new version of the helper program is available: ${version}`, "Download it, exit the running one (right click on its icon),", "and start the new one. Pairings and connections are kept."],
  });
  if (answer?.button === 0) await downloadHelper(title);
  else localStorage.setItem(HELPER_SKIP_KEY, version);
}

/** A segédprogram letöltése; false, ha nem sikerült, vagy meggondolta magát. @param {string} title */
async function downloadHelper(title) {
  const chosen = await ask({ title, text: ["Download the helper program for"], list: DOWNLOADS.map(({ label }, i) => `${i + 1}  ${label}`) });
  const download = chosen && DOWNLOADS[chosen.button];
  if (!download) return false;
  // Előbb megnézzük, hogy fent van-e: a hiányzó fájl helyett a böngésző egy hibaoldalt mentene.
  const response = await fetch(fileURL(`helper/${download.file}`), { method: "HEAD" }).catch(() => null);
  if (!response?.ok) {
    await showError("The helper program is not installed on this server.");
    return false;
  }
  const link = document.createElement("a");
  link.href = fileURL(`helper/${download.file}`);
  link.download = download.file;
  link.click();
  await ask({
    title, buttons: ["Started"],
    text: download.file.endsWith(".exe") ? ["Start the downloaded program.", "It stays in the system tray, as an icon."] : ["Unpack the download, and run ./start.sh in a terminal.", "It stays in the tray, or in the terminal if there is no tray."],
  });
  return true;
}

/** A böngésző gépének meghajtói, ha a segédprogram fut, és ez a böngésző párosítva van vele. */
async function helperDrives() {
  if (!knowsHelper() || !(await probeHelper())?.authorized) return null;
  try {
    return /** @type {import("./files.js").Drive[]} */ ((await call({ action: "drives", path: "pc:/" })).drives);
  } catch {
    return null;
  }
}

/** Betűk a segédprogram meghajtóihoz: Windowson a sajátjuk, ha szabad, különben a következő szabad. @param {import("./files.js").Drive[]} drives @param {string[]} taken */
function withLetters(drives, taken) {
  const used = new Set(taken);
  const own = drives.map(({ path }) => {
    const letter = /^pc:\/([A-Z]):$/.exec(path)?.[1] ?? "";
    if (!letter || used.has(letter)) return "";
    used.add(letter);
    return letter;
  });
  return drives.map((drive, i) => {
    const letter = own[i] || [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((candidate) => !used.has(candidate)) || " ";
    used.add(letter);
    return { ...drive, letter, name: drive.path.replace(/^pc:(\/(?=[A-Z]:))?/, "") };
  });
}

/** A segédprogram letöltése vagy párosítása. @returns {Promise<boolean>} true, ha a meghajtói már használhatók */
async function connectHelper() {
  const title = " This computer ";
  // Az első kérésnél a Chrome engedélyt kérhet, arra idő kell.
  let found = await probeHelper(30000);
  while (!found) {
    const answer = await ask({
      title, buttons: ["Try again", "Download", "Cancel"],
      text: (await helperBlocked())
        ? ["The browser doesn't let this page reach programs on this computer.", "Click the icon to the left of the address, allow access to", "apps on this device (or the local network), then try again."]
        : ["The helper program isn't running on this computer.", "Start it, or download it. If the browser asks, allow access", "to apps on this device (the local network)."],
    });
    if (!answer || answer.button === 2) return false;
    if (answer.button === 1 && !(await downloadHelper(title))) return false;
    found = await probeHelper(30000);
  }
  if (found.authorized) return true;
  try {
    await startPairing();
    for (;;) {
      const answer = await ask({ title, text: ["Type the code from the helper program's notification.", "Missed it? Click the program's icon in the system tray."], input: { value: "", width: 12 }, buttons: ["Connect", "Cancel"] });
      if (!answer || answer.button === 1) return false;
      try {
        await confirmPairing(answer.value);
        return true;
      } catch (error) {
        await showError("Can't connect to the helper program", messageOf(error));
        if (messageOf(error) !== "Wrong code") return false;
      }
    }
  } catch (error) {
    await showError("Can't connect to the helper program", messageOf(error));
    return false;
  }
}

// Ha a böngésző újra engedélyt kér egy helyi mappához (pl. újratöltés után), előbb mi kérdezünk:
// a válasz billentyűje után már megnyílhat a böngésző engedélyablaka.
localHooks.askPermission = async (drive) => {
  const answer = await ask({
    title: " Local folder ", buttons: ["Allow", "Cancel"],
    text: ["The browser asks again for your permission", `to use ${drive.letter}: (${shorten(drive.name, 40)}).`],
  });
  return answer?.button === 0;
};

/** Alt+F10: mappaválasztó fa; a választott mappa az aktív panelbe kerül. */
async function chooseDirectory() {
  const panel = activePanel();
  const tree = new DirTree(state.showHidden);
  try {
    await tree.show(realPath(panel));
  } catch (error) {
    return showError("Can't read the directory tree", messageOf(error));
  }
  const path = await new Promise((resolve) => {
    overlay = new TreeDialog(tree, (chosen) => {
      overlay = null;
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
function followTree(panel) {
  clearTimeout(treeTimer);
  if (!state.autoTree || !panel.tree) return;
  const path = panel.tree.path;
  treeTimer = setTimeout(() => {
    const other = otherPanel(panel);
    if (other.path !== path) {
      other.kind = other.kind === "tree" ? "files" : other.kind;
      open(other, path);
    }
  }, TREE_FOLLOW_MS);
}

// ------------------------------------------------------------------ Fájlműveletek

/** Az aktív fájlpanel és a művelet tételei. */
function operation(one = false) {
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
async function refresh(panel, select, marks, otherPath, steps) {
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
 * Egy művelet, amit a felhasználó a háttérbe is küldhet. Ott a panelek a végén maguktól frissülnek.
 * @template {boolean | import("./operations.js").Transferred | null} T
 * @param {Panel} panel @param {boolean} unmark a háttérbe kerülve a fájlok már ne maradjanak kijelölve
 * @param {(ui: import("./operations.js").Ui) => Promise<T>} run
 * @returns {Promise<T | null>} null, ha el sem kezdődött, vagy ha a háttérben fejeződött be
 */
async function perform(panel, unmark, run) {
  const task = tasks.begin(() => {
    if (unmark) panel.clearSelection();
  });
  try {
    const result = await run(task.ui);
    const { done, moved } = typeof result === "boolean" || !result ? { done: result === true, moved: [] } : result;
    task.finish(done);
    if (!task.background) return result;
    await refreshQuietly(moved, done);
  } catch (error) {
    task.finish(false, messageOf(error));
    if (!task.background) throw error;
    await refreshQuietly();
  }
  return null;
}

/**
 * Mindkét panel újraolvasása úgy, hogy a kurzor és a kijelölés marad, ahova közben került.
 * @param {import("./rename.js").Step[]} [moved] @param {boolean} [followed] a panel is menjen az áthelyezett mappával
 */
async function refreshQuietly(moved = [], followed = false) {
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

/** Shift+F2: a háttérben futó műveletek; itt lehet a kérdéseikre válaszolni, és leállítani őket. */
async function backgroundJobs() {
  /** @type {import("./tasks.js").Task | null} */
  let current = null;
  for (;;) {
    const choice = await new Promise((/** @type {ConstructorParameters<typeof TasksWindow>[2]} */ resolve) => {
      overlay = new TasksWindow(tasks, current, resolve);
      screen.invalidate();
    });
    overlay = null;
    screen.invalidate();
    if (!choice) return tasks.tidy();
    current = choice.task;
    if (choice.action === "answer") await current.answer();
    else {
      const answer = await ask({ title: " Background jobs ", error: true, buttons: ["Stop it", "Cancel"], text: ["Do you wish to stop this?", shorten(current.label, 64)] });
      if (answer?.button === 0 && !current.finished) current.stop();
      await new Promise((resolve) => setTimeout(resolve)); // hogy a lista már az új állapotot mutassa
    }
  }
}

/** A kurzor új helye, ha ezek eltűnnek: a következő megmaradó fájl, ha nincs, az előző. @param {Panel} panel @param {Set<string>} names */
function survivor(panel, names) {
  const stays = (/** @type {Item} */ item) => !names.has(item.fullName);
  return (panel.items.slice(panel.current).find(stays) ?? panel.items.slice(0, panel.current).findLast(stays))?.fullName;
}

async function copy(one = false) {
  const { panel, items, marks } = operation(one);
  if (!items.length) return;
  if (otherPanel(panel).path === TEMP && panel.path !== TEMP) return collect(panel, items);
  const result = await perform(panel, !one, (hooks) => copyOrMove(hooks, "copy", panel.path, items, realPath(otherPanel(panel))));
  if (result) await refresh(panel, panel.currentItem?.fullName, result.done && !one ? undefined : marks);
}

/** Shift+F5: a fájlok egy tömörített fájlba, alapból a másik panel mappájába. */
async function pack() {
  const { panel, items, marks } = operation();
  if (!items.length) return;
  const other = otherPanel(panel);
  const folder = other.visible && other.path !== TEMP && !isLocal(other.path) && !archiveOf(other.path) ? other.path : realPath(panel);
  const name = items.length === 1 ? baseName(items[0].dir ? items[0].fullName : items[0].name) : (panel.path !== TEMP && baseName(panel.path)) || "files";
  const result = await perform(panel, true, (hooks) => packFiles(hooks, panel.path, items, joinPath(folder, `${name}.zip`), canCreateArchive));
  if (result) await refresh(panel, panel.currentItem?.fullName, result.done ? undefined : marks);
}

/** A fájlok neve, vagy a teljes útvonala a vágólapra, soronként egy. @param {boolean} full */
async function copyNames(full) {
  const { panel, items } = operation();
  if (!items.length) return;
  try {
    if (!navigator.clipboard) throw new Error(`The browser allows this only over HTTPS; ${keyFor("Ctrl+Insert")} copies the names.`);
    await navigator.clipboard.writeText(full ? pathList(panel.path, items) : items.map((item) => baseName(item.fullName)).join("\n"));
  } catch (error) {
    await showError("Can't use the clipboard", messageOf(error));
  }
}

/** Ennyit a Ctrl+C magától letölt, hogy az Intézőbe is be lehessen illeszteni; többet csak a menüből. */
const SHARE_LIMIT = 20 << 20;

/**
 * Windowson a fájlok a rendszer vágólapjára is; ami nem ezen a gépen van, előbb egy átmeneti mappába.
 * @param {import("./clipboard.js").Copied} record @param {Item[]} items @param {boolean} asked kérték-e külön
 */
async function shareWithExplorer(record, items, asked) {
  if (!(await canShareFiles())) {
    if (asked) await showError("Only the Windows helper program can do this.", `Choose This computer in the drive list (${keyFor("Alt+F1")}).`);
    return;
  }
  if (onThisComputer(record.path)) return shareFiles(record, record.path);
  const small = items.every((item) => !item.dir) && items.reduce((sum, item) => sum + item.size, 0) <= SHARE_LIMIT;
  if (!asked && (!small || record.cut)) return;
  const folder = await shareFolder();
  const result = await transferInto(ui, "copy", " Copy ", record.path, items, folder);
  const flat = record.items.map((item) => ({ ...item, fullName: baseName(item.fullName) }));
  if (result?.done) await shareFiles({ ...record, cut: false, items: flat }, folder);
}

/** A menüből: a kijelölt fájlok az Intézőnek, mérettől függetlenül. */
async function copyForExplorer() {
  const { panel, items } = operation();
  if (!items.length) return;
  const record = rememberFiles(new ClipboardEvent("copy"), panel.path, items, false);
  try {
    await shareWithExplorer(record, items, true);
  } catch (error) {
    await showError("Can't put the files on the clipboard", messageOf(error));
  }
}

/** A Ctrl+C és Ctrl+X eseménye a panelen. @param {ClipboardEvent} event @param {boolean} cut */
function copyFiles(event, cut) {
  const { panel, items } = operation();
  if (!items.length) return;
  event.preventDefault();
  if (clipboardKey === "Ctrl+Insert") {
    event.clipboardData?.setData("text/plain", items.map((item) => baseName(item.fullName)).join("\n"));
    return;
  }
  const record = rememberFiles(event, panel.path, items, cut);
  // A böngésző az esemény után írja a vágólapot; a segédprogramé legyen az utolsó szó. Ha nem megy, a Commanderen belül akkor is jó.
  setTimeout(() => shareWithExplorer(record, items, false).catch(() => {}), 100);
}

/**
 * Ctrl+V a panelen: a Commanderben vagy máshol másolt fájlok a panel mappájába.
 * @param {Panel} panel @param {string} id @param {FileSystemHandle[]} files @param {string} text ha nem fájlok, a parancssorba
 */
async function pasteFiles(panel, id, files, text) {
  try {
    const record = await copiedFiles(id);
    if (busy()) return;
    if (!record && !files.length) {
      commandLine.insert(text);
      screen.invalidate();
      return;
    }
    if (panel.path === TEMP && record) {
      await addTemporary(record.path, /** @type {any[]} */ (record.items).map((item) => ({ size: 0, date: new Date(0), mode: 0, ...item })));
      return void (await rereadResults(panel));
    }
    if (panel.results) return void showResultsOnly();
    let result;
    let select = "";
    if (record) {
      const items = /** @type {Item[]} */ (record.items);
      const action = record.cut ? "move" : "copy";
      select = baseName(items[0].fullName);
      if (record.path === panel.path && !items.some((item) => item.fullName.includes("/"))) { // ugyanoda: másolatot csak új néven lehet
        if (record.cut || items.length > 1) return void showError("The files are already in this directory.");
        result = await perform(panel, false, (hooks) => copyOrMove(hooks, "copy", panel.path, items, copyName(select, items[0].dir)));
        if (result?.entries[0]?.to) select = baseName(result.entries[0].to);
      } else {
        result = await perform(panel, false, async (hooks) => {
          const moved = await transferInto(hooks, action, record.cut ? " Move " : " Copy ", record.path, items, panel.path);
          if (record.cut && moved?.done) forgetCopied();
          return moved;
        });
      }
    } else {
      const { path, found } = await setDropped(files);
      const items = droppedItems(found);
      select = items[0].fullName;
      result = await perform(panel, false, (hooks) => transferInto(hooks, "copy", " Copy ", path, items, panel.path).finally(() => forgetDropped(path)));
    }
    if (result) await refresh(panel, result.done ? select : panel.currentItem?.fullName);
  } catch (error) {
    await showError("Can't paste the files", messageOf(error));
  }
}

/** "kép.png" → "kép (2).png" @param {string} name @param {boolean} dir */
function copyName(name, dir) {
  const dot = dir ? -1 : name.lastIndexOf(".");
  return dot > 0 ? `${name.slice(0, dot)} (2)${name.slice(dot)}` : `${name} (2)`;
}

/** @param {{ name: string, dir: boolean, size: number }[]} found @returns {Item[]} */
const droppedItems = (found) =>
  found.map(({ name, dir, size }, order) => ({ fullName: name, name, ext: "", dir, size, date: new Date(0), order, selected: false, mode: 0 }));

/** F6; Ctrl+F6-ra csak a kurzor alatti fájl, a saját nevét felkínálva. @param {boolean} [rename] */
async function move(rename = false) {
  const { panel, items: operands, names, marks } = operation();
  const current = panel.currentItem;
  const items = rename && operands.length && current && current.fullName !== ".." ? [current] : rename ? [] : operands;
  if (!items.length) return;
  const other = otherPanel(panel);
  if (!rename && other.path === TEMP && panel.path !== TEMP) return collect(panel, items);
  if (server.readOnly && items.some((item) => ownerOf(joinPath(panel.path, item.fullName)) === "server")) return void showReadOnly(); // a másolás után derülne ki
  const result = await perform(panel, !rename, (hooks) => copyOrMove(hooks, "move", panel.path, items, rename ? items[0].fullName : realPath(other)));
  if (!result) return;

  // Ha helyben kapott új nevet, a kurzor vele megy.
  const { done, entries: [first] } = result;
  const renamed = items.length === 1 && first.to === joinPath(panel.path, baseName(first.to ?? ""));
  const select = !done || panel.results ? current?.fullName : renamed ? baseName(first.to ?? "") : survivor(panel, rename ? new Set([items[0].fullName]) : names);
  // Ha a másik panel az áthelyezett mappában állt, kövesse.
  const around = done ? result.entries.find((entry) => entry.dir && entry.to && isInside(other.path, entry.from)) : undefined;
  await refresh(panel, select, done ? undefined : marks, around && around.to + other.path.slice(around.from.length), result.moved);
}

/** A keresés találatai közé nem lehet tenni semmit. */
const showResultsOnly = () => showError("This panel shows the files found.", `Go to a directory first (${keyFor("Ctrl+PageUp")}).`);

/** Az utolsó csoportos átnevezés lépései, a visszavonáshoz. */
const RENAMED_KEY = "commander-renamed";
/** @returns {import("./rename.js").Step[]} */
function lastRenamed() {
  try {
    return JSON.parse(localStorage.getItem(RENAMED_KEY) ?? "[]");
  } catch {
    return [];
  }
}

/** Ctrl+M: csoportos átnevezés, a Total Commander mintájára. */
async function multiRename() {
  const { panel, items } = operation();
  const undo = lastRenamed();
  if (!items.length) return;
  const base = panel.path;
  const sources = items.map((item) => sourceOf(item, base));
  const places = base === TEMP ? items.map((item) => item.fullName) : [base];
  const windows = places.some((path) => /^pc:\/[A-Z]:/.test(path) && !archiveOf(path));
  const existing = listFolders(base, new Set(sources.map(({ folder }) => folder))).then((folders) => new Map([...folders].map(([folder, listed]) => {
    if (!listed) throw new Error("Can't read the directory");
    return [folder, [...listed.keys()].filter((name) => name !== "..")];
  })));
  existing.catch(() => {});
  let current = { ...PLAIN, digits: String(items.length).length };
  /** @type {string[] | null} */
  let edited = null;
  for (;;) {
    /** @type {RenameWindow} */
    let window;
    const choice = await new Promise((resolve) => {
      window = new RenameWindow(sources, current, {
        windows, undo: undo.length, existing, rows: () => screen.rows, pathOf: ({ item }) => joinPath(base, item.fullName),
      }, () => screen.invalidate(), (chosen) => {
        overlay = null;
        resolve(chosen);
        screen.invalidate();
      });
      if (edited) window.setEdited(edited);
      overlay = window;
      screen.invalidate();
    });
    // @ts-ignore a Promise törzse azonnal lefut
    const { rows, rules } = window;
    current = rules;
    if (choice === null) return;
    if (choice === "undo") {
      if (await undoRename(panel, undo)) return;
      continue;
    }
    if (choice === "saved") {
      current = await choosePreset("rename", "templates", current, (values) => `${values.name}.${values.ext}${values.find ? `  ${values.find} → ${values.replace}` : ""}`);
      edited = null;
      continue;
    }
    if (choice === "text") {
      edited = (await editNames(rows.map((row) => row.to))) ?? edited;
      continue;
    }
    const steps = planSteps(base, sources, rows, { windows, recase: places.some((path) => isLocal(path) || isNetwork(path)) });
    return void (await runRename(panel, " Multi-rename ", steps));
  }
}

/** Végrehajtja, és megjegyzi a visszavonáshoz. @param {Panel} panel @param {string} title @param {import("./rename.js").Step[]} steps */
async function runRename(panel, title, steps) {
  const done = await renameSteps(ui, title, steps);
  if (done.length) localStorage.setItem(RENAMED_KEY, JSON.stringify(reversed(done)));
  const current = panel.currentItem?.fullName;
  const now = current && current !== ".." ? follow(joinPath(panel.path, current), done) : "";
  const other = otherPanel(panel);
  const otherPath = follow(other.path, done); // ha a másik panel egy átnevezett mappában áll
  await refresh(panel, panel.results || !now ? current : baseName(now), undefined, otherPath !== other.path ? otherPath : undefined, done);
}

/** @param {Panel} panel @param {import("./rename.js").Step[]} steps @returns {Promise<boolean>} */
async function undoRename(panel, steps) {
  const names = steps.filter(({ from }) => !isTemporary(from));
  const answer = await ask({
    title: " Undo rename ", buttons: [" Undo ", "Cancel"],
    text: [`Rename ${names.length} ${names.length === 1 ? "file" : "files"} back?`,
      ...names.slice(0, 5).map(({ from, to }) => shorten(isTemporary(to) ? from : `${from} → ${baseName(to)}`, 70)), ...(names.length > 5 ? ["..."] : [])],
  });
  if (answer?.button !== 0) return false;
  await runRename(panel, " Undo rename ", steps);
  return true;
}

/** Az új nevek a szerkesztőben, soronként egy. @param {string[]} names @returns {Promise<string[] | null>} null, ha nem mentették */
async function editNames(names) {
  let text = names;
  for (;;) {
    const saved = /** @type {string[] | null} */ (await new Promise((resolve) => {
      let lines = /** @type {string[] | null} */ (null);
      const next = new Editor("New names, one in each line (F2 or F10 keeps them)", { ask });
      next.lines = [...text];
      next.owner = { save: (kept) => { lines = kept; }, close: () => resolve(lines) };
      editor = next;
      screen.invalidate();
    }));
    if (!saved) return null;
    while (saved.length > names.length && saved[saved.length - 1] === "") saved.pop();
    if (saved.length === names.length) return saved;
    text = saved;
    const answer = await ask({
      title: " Multi-rename ", error: true, buttons: ["Continue editing", "Cancel"],
      text: [`There are ${saved.length} lines for ${names.length} files.`, "Every file needs exactly one line."],
    });
    if (answer?.button !== 0) return null;
  }
}

async function remove(one = false) {
  const { panel, items, names, marks } = operation(one);
  if (!items.length) return;
  if (panel.path === TEMP) {
    const answer = await ask({
      title: " Temporary panel ", buttons: ["Remove from the list", "Delete the files", "Cancel"],
      text: [items.length === 1 ? shorten(items[0].fullName, 64) : `${items.length} files are selected`, "Removing them from the list doesn't touch the files."],
    });
    if (!answer || answer.button === 2) return;
    if (answer.button === 0) return setTemporary(panel.allItems.filter((item) => item.fullName !== ".." && !names.has(item.fullName)), panel, survivor(panel, names));
  }
  const whole = panel.wholeGroups(items);
  if (whole) {
    const answer = await ask({
      title: " Delete ", error: true, buttons: ["Cancel", "Continue"],
      text: [`In ${whole} ${whole === 1 ? "group" : "groups"} every copy is selected.`, "Nothing would remain of those files."],
    });
    if (answer?.button !== 1) return;
  }
  const select = survivor(panel, names);
  const current = panel.currentItem;
  const result = await perform(panel, !one, (hooks) => deleteItems(hooks, panel.path, items, state.trash));
  if (result !== null) await refresh(panel, result ? select : current?.fullName, result && !one ? undefined : marks);
}

/** A szerver és a segédprogram gépének lomtára egyben. @returns {Promise<{ items: import("./trash.js").Trashed[], note: string }>} */
async function readTrash() {
  const places = ["/", ...(knowsHelper() && (await probeHelper())?.authorized ? ["pc:/"] : [])];
  /** @type {string[]} */
  const notes = [];
  const lists = await Promise.all(places.map(async (path) => {
    try {
      return /** @type {import("./trash.js").Trashed[]} */ ((await call({ action: "trashlist", path })).items);
    } catch (error) {
      const problem = messageOf(error);
      notes.push(path === "/" ? `The server: ${problem}` : problem === "Unknown action" ? "The helper program is too old for the trash" : `This computer: ${problem}`);
      return [];
    }
  }));
  return { items: newestFirst(lists.flat()), note: notes.join(". ") };
}

/** Shift+F8: a lomtár; innen lehet visszahozni, vagy végleg törölni, ami benne van. */
async function trash() {
  /** @type {Map<string, number>} */
  const sizes = new Map();
  const controller = new AbortController();
  let current = 0;
  let changed = false;
  for (;;) {
    const found = await withProgress(" Trash ", async (say) => {
      say("Reading the trash");
      return readTrash();
    });
    if (!found) break;
    const { items, note } = found;
    void measureTrash(items.filter((/** @type {import("./trash.js").Trashed} */ { id, dir }) => dir && !sizes.has(id)), sizes, controller.signal);
    const choice = await new Promise((/** @type {(choice: import("./trash.js").Choice | null) => void} */ resolve) => {
      const window = new TrashWindow(items, sizes, note, current, (chosen) => {
        ({ current } = window);
        resolve(chosen);
      });
      overlay = window;
      screen.invalidate();
    });
    overlay = null;
    screen.invalidate();
    if (!choice) break;
    if (choice.action === "trashpurge") {
      const many = choice.items.length > 1;
      const answer = await ask({
        title: " Trash ", error: true, buttons: ["Cancel", "Delete permanently"],
        text: choice.all ? ["Do you wish to empty the trash?", `${groupDigits(items.length)} ${many ? "items" : "item"} will be gone for good.`]
          : ["This will be gone for good:", many ? `${choice.items.length} items` : shorten(choice.items[0].path, 64)],
      });
      if (answer?.button !== 1) continue;
    }
    changed = true;
    await trashWork(ui, choice.action, choice.items.map(({ id, path, dir }) => ({ from: id, to: path, dir, size: 0 })));
  }
  controller.abort();
  if (changed) await refresh(activePanel(), activePanel().currentItem?.fullName);
}

/** A lomtárba tett mappák mérete, a háttérben. @param {import("./trash.js").Trashed[]} folders @param {Map<string, number>} sizes @param {AbortSignal} signal */
async function measureTrash(folders, sizes, signal) {
  await Promise.all(["server", "helper"].map(async (owner) => {
    const own = folders.filter(({ id }) => ownerOf(id) === owner).map(({ id }) => id);
    if (!own.length) return;
    try {
      for await (const message of stream({ action: "sizes", data: JSON.stringify(own) }, signal)) {
        message.sizes?.forEach(({ bytes }, i) => sizes.set(own[i], bytes));
      }
    } catch {
      // a méret csak tájékoztató
    }
    screen.invalidate();
  }));
}

async function createDirectory() {
  const panel = activePanel();
  if (panel.kind !== "files") return;
  if (panel.results) return void showResultsOnly();
  const path = await makeDirectory(ui, panel.path);
  if (!path) return;
  const base = prefixOf(panel.path);
  const name = path.startsWith(base) ? path.slice(base.length).split("/")[0] : panel.currentItem?.fullName;
  await refresh(panel, name);
}

/** Ctrl+A: jogok (Windowson a négy attribútum) és módosítási idő; ami a fájlokon eltérő, és nem nyúlnak hozzá, marad. */
async function attributes() {
  const { panel, items, marks } = operation();
  if (!items.length) return;
  if (items.some((item) => isLocal(joinPath(panel.path, item.fullName)))) return showError("Attributes can't be changed on a local drive");
  const first = items[0];
  const pad = (/** @type {number} */ n) => String(n).padStart(2, "0");
  const date = `${first.date.getFullYear()}-${pad(first.date.getMonth() + 1)}-${pad(first.date.getDate())}`;
  const time = `${pad(first.date.getHours())}:${pad(first.date.getMinutes())}:${pad(first.date.getSeconds())}`;
  const windows = first.attributes !== undefined;
  if (items.some((item) => (item.attributes !== undefined) !== windows)) return showError("These files have different kinds of attributes.", "Select only the ones on Windows, or only the others.");
  const bitsOf = (/** @type {Item} */ item) => (windows ? item.attributes ?? 0 : item.mode);
  const check = (/** @type {number} */ mask, /** @type {string} */ text) => {
    const value = (bitsOf(first) & mask) !== 0;
    return { type: /** @type {const} */ ("check"), name: `bit${mask}`, text, value, mixed: items.some((item) => ((bitsOf(item) & mask) !== 0) !== value) };
  };
  /** @param {string} who @param {number} shift @returns {import("./form.js").Field[]} */
  const row = (who, shift) => [
    { type: "label", text: who.padEnd(8) },
    check(4 << shift, "Read"), check(2 << shift, "Write"), check(1 << shift, items.length === 1 && first.dir ? "Enter" : "Execute"),
  ];
  const what = items.length === 1 ? shorten(first.fullName, 50) : `${items.length} files`;
  const result = await askForm({
    title: " Attributes ",
    rows: [
      [{ type: "label", text: `Change the attributes of ${what}` }],
      [{ type: "label", text: "─" }],
      ...(windows
        ? [[check(READONLY, "Read-only".padEnd(11)), check(HIDDEN, "Hidden")], [check(ARCHIVE, "Archive".padEnd(11)), check(SYSTEM, "System")]]
        : [row("Owner", 6), row("Group", 3), row("Others", 0)]),
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Date" }, { type: "input", name: "date", value: date, width: 10 },
        { type: "label", text: "Time" }, { type: "input", name: "time", value: time, width: 8 }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Set ]", id: "set" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  let set = 0;
  let clear = 0;
  for (const mask of windows ? [READONLY, HIDDEN, SYSTEM, ARCHIVE] : [256, 128, 64, 32, 16, 8, 4, 2, 1]) {
    const value = result.values[`bit${mask}`];
    if (value) set |= mask;
    else if (value === false) clear |= mask;
  }
  let stamp = "";
  if (result.values.date !== date || result.values.time !== time) {
    const parsed = new Date(`${result.values.date}T${result.values.time}`);
    if (Number.isNaN(parsed.getTime())) return showError("Can't set the attributes.", "Illegal date or time.");
    stamp = String(Math.floor(parsed.getTime() / 1000));
  }
  try {
    /** @type {string[]} */
    const errors = [];
    /** @type {Map<string, string[]>} a találatoknál mappánként egy kérés */
    const folders = new Map();
    for (const { fullName } of items) {
      const folder = fullName.includes("/") ? dirName(joinPath(panel.path, fullName)) : panel.path;
      folders.set(folder, [...(folders.get(folder) ?? []), baseName(fullName)]);
    }
    for (const [path, names] of folders) {
      errors.push(...(await call({ action: "attributes", path, data: JSON.stringify(names), ...(windows ? { set: 0, clear: 0, fileset: set, fileclear: clear } : { set, clear }), time: stamp })).errors);
    }
    if (errors.length) await showError("Can't set attributes", ...errors.slice(0, 8));
  } catch (error) {
    await showError("Can't set attributes", messageOf(error));
  }
  await refresh(panel, panel.currentItem?.fullName, marks);
}

/** Szóköz: a kurzor alatti mappa mérete a "SUB-DIR" helyére, menet közben is nő. @param {Panel} panel @param {Item} item */
async function measureItem(panel, item) {
  const { path } = panel;
  const full = joinPath(path, item.fullName);
  if (measuring.has(full)) return;
  measuring.add(full);
  const controller = new AbortController();
  const wasSized = item.sized ? item.size : -1;
  const show = (/** @type {number} */ bytes) => {
    panel.setSizes(new Map([[item.fullName, bytes]]));
    screen.invalidate();
  };
  try {
    show(0);
    for await (const { bytes, sizes } of stream({ action: "sizes", data: JSON.stringify([full]) }, controller.signal)) {
      if (panel.path !== path) controller.abort(); // elmentek innen
      else if (sizes) show(sizes[0].bytes);
      else if (bytes !== undefined) show(bytes);
    }
  } catch (error) {
    if (panel.path !== path) return;
    const now = panel.items.find(({ fullName }) => fullName === item.fullName);
    if (now) {
      now.sized = wasSized >= 0;
      now.size = Math.max(0, wasSized);
    }
    showError("Can't count the directory's size", messageOf(error));
  } finally {
    measuring.delete(full);
  }
}

/**
 * Alt+F6: a mappák teljes mérete a méretoszlopba. A kijelölt mappák, ha nincs, az összes.
 * @param {Panel} panel @param {Item[]} dirs @param {boolean} visible ablakkal, megszakíthatóan
 */
async function measureDirectories(panel, dirs, visible) {
  if (!dirs.length) return;
  sizeRequests.get(panel)?.abort();
  const controller = new AbortController();
  sizeRequests.set(panel, controller);
  const path = panel.path;
  const window = visible ? new Dialog({ title: " Directory sizes ", text: ["Scanning the directory", "", ""], minWidth: 64 }, () => controller.abort()) : null;
  if (window) ui.progress(window);
  try {
    for (const part of path === TEMP ? dirs.map((item) => [item]) : [dirs]) { // a gyűjteményben mindnek más lehet a gazdája
      const data = JSON.stringify(part.map((item) => joinPath(path, item.fullName)));
      for await (const message of stream({ action: "sizes", data }, controller.signal)) {
        if (window && message.at !== undefined) {
          window.text = ["Scanning the directory", shorten(joinPath(path, part[message.at].fullName), 64), `${groupDigits(message.bytes ?? 0)} bytes`];
          screen.invalidate();
        }
        const { sizes } = message;
        if (sizes && panel.path === path) {
          panel.setSizes(new Map(part.map((item, i) => [item.fullName, sizes[i].bytes])));
          screen.invalidate();
        }
      }
    }
  } catch (error) {
    if (visible && !controller.signal.aborted) showError("Can't count the directory sizes", messageOf(error));
  } finally {
    if (window) ui.progress(null);
  }
}

function directorySizes() {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files") return;
  const selected = panel.items.filter((item) => item.dir && item.selected);
  void measureDirectories(panel, selected.length ? selected : panel.items.filter((item) => item.dir && item.fullName !== ".."), true);
}

/** Ctrl+C: mindkét panelen kijelöli, ami a másikból hiányzik, vagy újabb. */
function compareDirectories() {
  const [left, right] = panels;
  if (!left.visible || !right.visible || left.kind !== "files" || right.kind !== "files" || left.results || right.results) {
    return showError("Both panels must show directories to compare them");
  }
  let differences = 0;
  for (const [panel, other] of [[left, right], [right, left]]) {
    const files = new Map(other.items.filter((item) => !item.dir).map((item) => [item.fullName, item]));
    for (const item of panel.items) {
      if (item.dir) continue;
      const pair = files.get(item.fullName);
      item.selected = !pair || item.date.getTime() > pair.date.getTime() || (item.date.getTime() === pair.date.getTime() && item.size !== pair.size);
      if (item.selected) differences++;
    }
    panel.restoreSelection(new Set());
  }
  if (!differences) ask({ title: " Compare ", text: ["The directories are identical"], buttons: [" Ok "] });
}

// ------------------------------------------------------------------ Szinkronizálás

const DIGEST_BATCH = 2000; // ennyi fájl összegét kérjük egyszerre

/**
 * Hosszabb munka egy Esc-re megszakítható ablakkal. @template T @param {string} title
 * @param {(say: (...text: string[]) => void, signal: AbortSignal) => Promise<T>} work @returns {Promise<T | null>} null, ha megszakították
 */
async function withProgress(title, work) {
  const controller = new AbortController();
  const box = new Dialog({ title, text: ["", ""], minWidth: 60 }, () => controller.abort());
  box.hidden = true; // addig is elfogja a billentyűket
  ui.progress(box);
  const timer = setTimeout(() => {
    box.hidden = false;
    screen.invalidate();
  }, SHOW_OUTPUT_MS);
  try {
    return await work((...text) => {
      box.text = text.map((line) => shorten(line, 60));
      screen.invalidate();
    }, controller.signal);
  } catch (error) {
    if (controller.signal.aborted) return null;
    throw error;
  } finally {
    controller.abort(); // ha az egyik oldal hibázott, a másik se fusson tovább
    clearTimeout(timer);
    ui.progress(null);
  }
}

/** Az egyik mappa teljes listája. @param {string} path @param {AbortSignal} signal @param {(count: number, scanning: string) => void} report */
async function readTree(path, signal, report) {
  const start = prefixOf(path).length;
  const options = { exclude: syncQuery.exclude.trim() || undefined, depth: syncQuery.subdirs ? undefined : 0 };
  /** @type {import("./sync.js").Side[]} */
  const list = [];
  let done = false;
  try {
    for await (const message of stream({ action: "tree", path, mask: syncQuery.mask, text: "", options: JSON.stringify(options) }, signal)) {
      for (const { found, dir = false, size = 0, time = 0, other, unread } of message.list ?? []) {
        if (syncQuery.subdirs || !dir) list.push({ name: found.slice(start), dir, size, time, other, unread });
      }
      if (message.limit) throw new Error("There are too many files, synchronize it in parts");
      if (message.done) done = true;
      report(list.length, message.scan ?? "");
    }
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(messageOf(error) === "Unknown action" ? "The helper program is too old for this, update it" : messageOf(error));
  }
  if (!done) throw new Error("The connection was lost"); // hiányos listából ne következzen semmi
  return list;
}

/** Az egyforma méretű párok ellenőrző összegei. @param {import("./sync.js").Row[]} rows @param {[string, string]} roots @param {AbortSignal} signal @param {(...text: string[]) => void} say */
async function compareContents(rows, roots, signal, say) {
  const pairs = rows.filter(({ left, right, note }) => !note && left && right && !left.dir && left.size === right.size);
  const total = pairs.reduce((sum, { left }) => sum + (left?.size ?? 0), 0);
  const read = [0, 0];
  const sums = await Promise.all(roots.map(async (root, i) => {
    /** @type {string[]} */
    const found = [];
    const side = i ? "right" : "left";
    for (let at = 0; at < pairs.length; at += DIGEST_BATCH) {
      const names = pairs.slice(at, at + DIGEST_BATCH).map((row) => row[side]?.name ?? "");
      const before = read[i];
      for await (const message of stream({ action: "digests", path: root, data: JSON.stringify(names) }, signal)) {
        if (message.at !== undefined && message.sum !== undefined) found[at + message.at] = message.sum;
        if (message.bytes !== undefined) read[i] = before + message.bytes;
        say("Comparing the contents", `Left ${humanSize(read[0])}, right ${humanSize(read[1])} of ${humanSize(total)}`);
      }
      read[i] = pairs.slice(0, at + names.length).reduce((sum, { left }) => sum + (left?.size ?? 0), 0);
    }
    return found;
  }));
  pairs.forEach((row, i) => {
    const [left, right] = [sums[0][i], sums[1][i]];
    if (left === undefined || right === undefined) row.note = "can't be read";
    else row.sums = left === right ? "same" : "differ";
  });
}

// ------------------------------------------------------------------ Ideiglenes linkek másoknak

/** @typedef {{ id: string, kind: "download" | "upload", path: string, expires: number, count: number, bytes?: number, limit?: number, missing?: boolean }} SharedLink */
/** @type {[hours: string, text: string][]} */
const LINK_TIMES = [["1", "1 Hour"], ["24", "1 Day"], ["168", "1 Week"], ["720", "30 days (Month)"]];
/** @type {[megabytes: string, text: string][]} */
const LINK_SIZES = [["100", "100 MB"], ["1024", "1 GB"], ["10240", "10 GB"], ["102400", "100 GB"]];
let linkHours = "24";
let linkSize = "1024";

/** @param {SharedLink} link */
const linkAddress = ({ kind, id }) => fileURL(`${kind === "upload" ? "put" : "get"}/${id}`);

/**
 * Ctrl+K: egy cím, ahonnan a kurzor alatti fájl egy ideig belépés nélkül is letölthető, vagy ahol a kurzor alatti mappába fel
 * lehet tölteni; ahol egyik sincs, ott a meglévők.
 */
async function shareLink() {
  if (server.demo) return void (await ask({ title: " Links ", text: ["The demo has no server others could reach.", "The installed Commander has."], buttons: [" Ok "] }));
  if (!isSingle()) return showError("Only commander.php can make links for others:", "these separate files have no login of their own.");
  const { panel, items: [item] } = operation(true);
  if (!item) return showLinks();
  const path = joinPath(panel.path, item.fullName);
  if (ownerOf(path) !== "server" || archiveOf(path)) return showError("Only what is on the server can have a link.", "Copy it there first.");
  const choice = (/** @type {string} */ name, /** @type {[string, string][]} */ list, /** @type {string} */ now) =>
    list.map(([value, text]) => /** @type {import("./form.js").Field} */ ({ type: "radio", name, text, value, checked: value === now }));
  const form = await askForm({
    title: item.dir ? " Upload link " : " Download link ", minWidth: 60,
    rows: [
      [{ type: "label", text: shorten(path, 60), bright: true }],
      [{ type: "label", text: item.dir ? "Whoever has the link can upload into this directory," : "Whoever has the link can download this file," }],
      [{ type: "label", text: "without a login, for" }],
      choice("hours", LINK_TIMES, linkHours),
      ...(item.dir ? [
        [{ type: /** @type {const} */ ("label"), text: "at most" }],
        choice("size", LINK_SIZES, linkSize),
        [{ type: /** @type {const} */ ("label"), text: "They don't see what is in it, and can't overwrite anything." }],
      ] : []),
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Create ]", id: "create" }, { type: "button", text: "[ Links... ]", id: "links" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!form || form.id === "cancel") return;
  linkHours = String(form.values.hours);
  if (item.dir) linkSize = String(form.values.size);
  if (form.id === "links") return showLinks();
  try {
    await giveLink(await call(item.dir ? { action: "shareupload", path, hours: linkHours, limit: Number(linkSize) * 2 ** 20 } : { action: "share", path, hours: linkHours }));
  } catch (error) {
    await showError("Can't make the link", messageOf(error));
  }
}

/** A link a vágólapra, és a képernyőre is. @param {SharedLink} link @returns {Promise<void>} */
async function giveLink(link) {
  const address = linkAddress(link);
  for (;;) {
    const copied = await navigator.clipboard?.writeText(address).then(() => true, () => false) ?? false;
    const answer = await ask({
      title: link.kind === "upload" ? " Upload link " : " Download link ", buttons: copied ? [" Ok ", "Links..."] : ["Copy", "Links...", "Close"],
      text: [...(address.match(/.{1,60}/g) ?? []), "", copied ? "It is on the clipboard." : "The browser didn't let it on the clipboard.", `Valid until ${stamp(link.expires)}`],
    });
    if (answer?.button === 1) return showLinks();
    if (copied || answer?.button !== 0) return;
  }
}

/** Az érvényes linkek; innen újra a vágólapra kerülhetnek, és meg lehet szüntetni őket. @returns {Promise<void>} */
async function showLinks() {
  let at = 0;
  for (;;) {
    /** @type {SharedLink[]} */
    let links;
    try {
      ({ links } = await call({ action: "sharelist" }));
    } catch (error) {
      return void (await showError("Can't read the links", messageOf(error)));
    }
    if (!links.length) return void (await ask({ title: " Links ", text: ["There are no links."], buttons: [" Ok "] }));
    const room = Math.max(12, Math.min(56, screen.cols - 62));
    /** ▼: letöltik, ennyiszer; ▲: feltöltenek, ennyi fájl jött. @param {SharedLink} link */
    const used = ({ kind, count, bytes = 0, missing }) => (missing ? "missing" : kind === "upload" ? `${count} ${count === 1 ? "file" : "files"}, ${humanSize(bytes)}` : `${count}x`);
    const result = await ask({
      title: " Links ", text: ["▼ others can download it   ▲ others can upload into it", "Enter Copy the link   Del End it"], selected: Math.min(at, links.length - 1), keys: ["Delete", "F8"],
      list: links.map((link, i) =>
        `${i < 9 ? i + 1 : " "}  ${link.kind === "upload" ? "▲" : "▼"} ${shorten(link.path, room).padEnd(room)}  ${used(link).padStart(16)}  until ${stamp(link.expires)}`),
    });
    if (!result) return;
    at = result.button;
    if (!result.key) return giveLink(links[at]);
    const upload = links[at].kind === "upload";
    const answer = await ask({ title: " Links ", error: true, buttons: ["End it", "Cancel"], text: [`Nobody can ${upload ? "upload" : "download"} with this link any more:`, shorten(links[at].path, 60)] });
    if (answer?.button === 0) await call({ action: "shareend", id: links[at].id }).catch((error) => showError(messageOf(error)));
  }
}

// ------------------------------------------------------------------ Ellenőrző összegek

/** Egy fájl, és a mappa, amelyikhez a neve mérve van. @typedef {{ base: string, name: string, size: number }} Summed */
/** @typedef {{ sum?: string, error?: string } | undefined} SumResult */

/** A kijelölt fájlok, a mappákban lévőkkel együtt. @param {Panel} panel @param {Item[]} items @param {AbortSignal} signal */
async function filesToSum(panel, items, signal) {
  const chosen = new Set(outermost(items.map((item) => joinPath(panel.path, item.fullName))));
  /** @type {Summed[]} */
  const files = [];
  for (const item of items) {
    const full = joinPath(panel.path, item.fullName);
    if (!chosen.has(full)) continue;
    const base = panel.path === TEMP ? dirName(full) : panel.path;
    const found = item.dir ? (await call({ action: "scan", path: dirName(full), data: JSON.stringify([baseName(full)]), target: "", move: "" }, signal)).items : [{ from: full, dir: false, size: item.size }];
    for (const { from, dir, size } of found) if (!dir) files.push({ base, name: from.slice(prefixOf(base).length), size });
  }
  return files;
}

/** A fájlok SHA-256 összege, a sorrendjükben. @param {Summed[]} files @param {AbortSignal} signal @param {(...text: string[]) => void} say @returns {Promise<SumResult[]>} */
async function readSums(files, signal, say) {
  const sizeOf = (/** @type {Summed[]} */ some) => some.reduce((sum, { size }) => sum + size, 0);
  const total = sizeOf(files);
  /** @type {SumResult[]} */
  const found = new Array(files.length).fill(undefined);
  let read = 0;
  for (let at = 0, end = 0; at < files.length; at = end) {
    const { base } = files[at];
    while (end < files.length && end - at < DIGEST_BATCH && files[end].base === base) end++;
    const names = files.slice(at, end).map(({ name }) => name);
    const before = read;
    let done = false;
    try {
      for await (const message of stream({ action: "checksums", path: base, data: JSON.stringify(names) }, signal)) {
        if (message.at !== undefined) found[at + message.at] = { sum: message.sum, error: message.error };
        if (message.bytes !== undefined) read = before + message.bytes;
        if (message.done) done = true;
        if (message.scan) say(message.scan, `${humanSize(read)}${total ? ` of ${humanSize(total)}` : ""}`);
      }
    } catch (error) {
      signal.throwIfAborted();
      throw new Error(messageOf(error) === "Unknown action" ? "The helper program is too old for this, update it" : messageOf(error));
    }
    if (!done) throw new Error("The connection was lost");
    if (total) read = sizeOf(files.slice(0, end));
  }
  return found;
}

/** A kijelölt fájlok összegei; egy összegeket tartalmazó fájlon állva viszont az abban felsoroltak ellenőrzése. */
async function checksums() {
  const { panel, items, marks } = operation();
  if (!items.length) return;
  const [first] = items;
  if (items.length === 1 && !first.dir && isSumList(baseName(first.fullName))) return verifySums(joinPath(panel.path, first.fullName));
  try {
    const made = await withProgress(" Checksums ", async (say, signal) => {
      say("Scanning the directory", panel.path === TEMP ? "" : panel.path);
      const files = await filesToSum(panel, items, signal);
      return { files, sums: await readSums(files, signal, say) };
    });
    if (!made) return;
    if (!made.files.length) return void (await showError("There are no files in it"));
    const saved = await showSums(panel, made.files, made.sums);
    if (saved) await refresh(panel, panel.currentItem?.fullName, marks);
  } catch (error) {
    await showError("Can't compute the checksums", messageOf(error));
  }
}

/** Az elkészült összegek ablaka. @param {Panel} panel @param {Summed[]} files @param {SumResult[]} sums @returns {Promise<boolean>} mentett-e */
async function showSums(panel, files, sums) {
  const title = " SHA-256 checksums ";
  const failed = sums.filter((result) => !result?.sum).length;
  const copy = async (/** @type {string} */ text, /** @type {string} */ what) =>
    (await navigator.clipboard?.writeText(text).then(() => true, () => false) ? `${what} on the clipboard.` : "The browser didn't let it on the clipboard.");
  let at = 0;
  let note = failed && files.length > 1 ? `${failed} of ${files.length} files can't be read.` : "";
  for (;;) {
    if (files.length === 1) {
      const [{ name }] = files;
      const sum = sums[0]?.sum;
      if (!sum) throw new Error(sums[0]?.error ?? "The file can't be read");
      const answer = await ask({ title, text: [shorten(name, 64), sum, ...(note ? ["", note] : [])], buttons: ["Copy", "Save...", "Close"] });
      if (answer?.button === 1) {
        if (await saveSums(panel, files, sums)) return true;
      } else if (answer?.button !== 0) return false;
      else note = await copy(sum, "It is");
      continue;
    }
    const width = screen.cols >= 120 ? 64 : 20; // keskeny képernyőn az összegnek csak az eleje fér ki
    const room = Math.max(12, Math.min(Math.max(...files.map(({ name }) => name.length)), screen.cols - width - 18));
    const result = await ask({
      title, text: ["Enter Copy the checksum   Ins Copy all   F2 Save all", note || `${files.length} files`], selected: at, keys: ["Insert", "F2"],
      list: files.map(({ name }, i) => `${i < 9 ? i + 1 : " "}  ${shorten(name, room).padEnd(room)}  ${shorten(sums[i]?.sum ?? sums[i]?.error ?? "can't be read", width).padEnd(width)}`),
    });
    if (!result) return false;
    at = result.button;
    if (result.key === "F2") {
      if (await saveSums(panel, files, sums)) return true;
    } else if (result.key) note = await copy(formatSums(files.flatMap(({ name }, i) => (sums[i]?.sum ? [{ name, sum: String(sums[i]?.sum) }] : []))), "All are");
    else if (sums[at]?.sum) note = await copy(String(sums[at]?.sum), `That of ${shorten(files[at].name, 30)} is`);
  }
}

/** Az összegek egy sha256sum-listába. @param {Panel} panel @param {Summed[]} files @param {SumResult[]} sums */
async function saveSums(panel, files, sums) {
  const own = files.length === 1 ? `${files[0].name}.sha256` : "SHA256SUMS";
  const answer = await ask({ title: " Save the checksums ", text: ["Save them into the file".padEnd(50)], input: { value: panel.path === TEMP ? joinPath(files[0].base, own) : own, width: 50 } });
  const typed = answer?.value.trim();
  if (!typed) return false;
  try {
    const target = resolvePath(panel.path, typed);
    if (server.readOnly && ownerOf(target) === "server") {
      showReadOnly();
      return false;
    }
    const start = prefixOf(dirName(target));
    const listed = files.flatMap(({ base, name }, i) => {
      const full = joinPath(base, name);
      const sum = sums[i]?.sum;
      return sum && full !== target ? [{ full, sum }] : []; // egy korábbi lista a saját összegét ne tartalmazza
    });
    if (listed.some(({ full }) => !full.startsWith(start))) throw new Error("The list has to be in the directory of the files, or above it.");
    const { exists, dir } = await statPath(target);
    if (dir) throw new Error("There is a directory with this name.");
    if (exists && (await ask({ title: " Save the checksums ", error: true, text: [shorten(typed, 60), "exists already."], buttons: ["Overwrite", "Cancel"] }))?.button !== 0) return false;
    await saveFile(target, new TextEncoder().encode(formatSums(listed.map(({ full, sum }) => ({ name: full.slice(start.length), sum })))), "", "", true);
    return true;
  } catch (error) {
    await showError("Can't save the checksums", messageOf(error));
    return false;
  }
}

/** Épek-e a listában felsorolt fájlok. @param {string} path a lista */
async function verifySums(path) {
  const folder = dirName(path);
  const start = prefixOf(folder);
  try {
    const listed = parseSums(new TextDecoder().decode((await loadFile(path)).data), baseName(path));
    if (!listed.length) return void (await showError("There are no SHA-256 checksums in", path));
    const files = listed.map(({ name }) => {
      const full = listedPath(folder, name);
      return full.startsWith(start) ? { base: folder, name: full.slice(start.length), size: 0 } : { base: dirName(full), name: baseName(full), size: 0 };
    });
    const sums = await withProgress(" Checking the files ", (say, signal) => readSums(files, signal, say));
    if (!sums) return;
    const wrong = listed.flatMap(({ name, sum }, i) => {
      const problem = verdict(sum, sums[i]);
      return problem ? [{ name, problem }] : [];
    });
    const count = `${listed.length} ${listed.length === 1 ? "file" : "files"}`;
    if (!wrong.length) return void (await ask({ title: " Checksums ", text: listed.length === 1 ? [shorten(listed[0].name, 60), "is intact, its checksum is the same."] : [`All ${count} are intact, their checksums are the same.`], buttons: [" Ok "] }));
    const room = Math.max(12, Math.min(Math.max(...wrong.map(({ name }) => name.length)), screen.cols - 34));
    await ask({
      title: " Checksums ", error: true, text: [`${wrong.length} of ${count} ${wrong.length === 1 ? "is" : "are"} not as in the list:`],
      list: wrong.map(({ name, problem }) => `${problem.padEnd(13)}  ${shorten(name, room).padEnd(room)}`),
    });
  } catch (error) {
    await showError("Can't check the files", messageOf(error));
  }
}

// ------------------------------------------------------------------ Két fájl összehasonlítása

const COMPARE_LIMIT = 32 << 20;

/** @type {Overlay} */
const diffOverlay = {
  hasCursor: false, draw: () => {}, key: (key) => {
    if (!shownDiff) return;
    const { view, save } = shownDiff;
    const take = (/** @type {0 | 1} */ side) => {
      const refused = view.take(side);
      if (refused) void showError(refused);
    };
    if (["Escape", "F3", "F10"].includes(key)) void closeDiff();
    else if (key === "F1") void showHelp();
    else if (key === "F4") view.undo();
    else if (key === "F5") take(1);
    else if (key === "F6") take(0);
    else if (key === "F9") void save();
    else view.key(key);
  },
};

/** Az átvett eltérések mentés nélkül elvesznének. */
async function closeDiff() {
  const target = shownDiff;
  if (!target) return;
  if ([0, 1].some((side) => target.view.modified(side))) {
    const answer = await ask({ title: " Compare files ", buttons: ["Save", "Don't save", "Continue"], text: ["You've made changes since the last save."] });
    if (!answer || answer.button === 2) return;
    if (answer.button === 0 && !(await target.save())) return;
  }
  target.close();
}

/** A két kiválasztott fájl, a bal oldali elöl; ha nem egyértelmű, a kurzor alatti és a párja a másik panelen. @returns {[string, string] | null} */
function twoFiles() {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files") return null;
  const full = (/** @type {Panel} */ from, /** @type {Item} */ item) => joinPath(from.path, item.fullName);
  const selected = panel.operands.filter((item) => item.selected);
  if (selected.length > 1) return selected.length === 2 && !selected.some((item) => item.dir) ? [full(panel, selected[0]), full(panel, selected[1])] : null;
  const item = selected[0] ?? panel.currentItem;
  const other = otherPanel();
  if (!item || item.dir || !other.visible || other.kind !== "files") return null;
  const own = full(panel, item);
  const name = baseName(item.fullName).toLowerCase();
  const twins = other.items.filter((candidate) => !candidate.dir && full(other, candidate) !== own);
  const twin = twins.find((candidate) => baseName(candidate.fullName) === baseName(item.fullName)) ?? twins.find((candidate) => baseName(candidate.fullName).toLowerCase() === name)
    ?? twins.find((candidate) => candidate === other.currentItem);
  if (!twin) return null;
  return panel === panels[0] ? [own, full(other, twin)] : [full(other, twin), own];
}

/** Shift+F3. */
async function compareTwo() {
  const files = twoFiles();
  if (!files) {
    return showError("Select two files in this panel, or put the cursor on one, when the other", "panel shows a file with the same name, or its cursor is on the other file.");
  }
  await compareFiles(...files);
}

/** Egy összehasonlítandó fájl; ha nem lehet beleírni, annak az okával. @param {string} path @param {AbortSignal} signal */
async function loadSide(path, signal) {
  try {
    const { data, time, size, writable } = await loadFile(path, signal);
    const locked = writable ? "" : server.readOnly && ownerOf(path) === "server" ? "The server is read-only." : `${shorten(baseName(path), 50)} is read-only.`;
    return { path, data, time, size, locked };
  } catch (error) {
    if (messageOf(error) !== "The file is too large") throw error; // csak a szerkesztőnek az
  }
  const { size } = await readPart(path, 0, 1);
  if (size > COMPARE_LIMIT) throw new Error(`${baseName(path)} is larger than ${humanSize(COMPARE_LIMIT)}`);
  return { path, data: await wholeFile(path, signal), time: "", size: "", locked: `${shorten(baseName(path), 40)} is too large to change it here.` };
}

/**
 * Akkor tér vissza, amikor bezárták. @param {string} left @param {string} right
 * @returns {Promise<{ same: boolean, saved: ({ time: string, size: string } | null)[] } | void>} ha mentett: egyforma lett-e a kettő, és a megváltozott oldalak
 */
async function compareFiles(left, right) {
  const title = " Compare files ";
  let files;
  try {
    files = await withProgress(title, async (say, signal) => {
      say("Reading the files", left);
      const loaded = await Promise.all([left, right].map((path) => loadSide(path, signal)));
      signal.throwIfAborted();
      return loaded;
    });
  } catch (error) {
    return void (await showError("Can't compare the files", messageOf(error)));
  }
  if (!files) return;
  const names = [left, right].map((path) => shorten(path, 64));
  if (sameBytes(files[0].data, files[1].data)) return void (await ask({ title, text: ["The two files are the same:", ...names], buttons: [" Ok "] }));
  const view = new DiffView(files[0], files[1]);
  if (view.isText && !view.count) {
    return void (await ask({ title, text: ["Every line is the same, only the line ends or the encoding differ:", ...names.map((name, i) => `${shorten(name, 40)}${view.tags[i]}`)], buttons: [" Ok "] }));
  }
  view.first();
  const { marks } = operation();
  /** @type {({ time: string, size: string } | null)[]} */
  const saved = [null, null];
  let saving = false;
  const save = async () => {
    if (saving) return false;
    saving = true;
    try {
      for (const side of [0, 1]) {
        if (!view.modified(side)) continue;
        const { path, time, size } = files[side];
        let text = /** @type {import("./diff.js").Text} */ (view.text(side));
        if (!writeText(text)) {
          const answer = await ask({ title, error: true, buttons: ["Save as UTF-8", "Cancel"], text: ["Some characters can't be written", "in the windows-1250 encoding of", names[side]] });
          if (answer?.button !== 0) return false;
          text = { ...text, encoding: "UTF-8" };
        }
        const data = /** @type {Uint8Array} */ (writeText(text));
        const result = await storeFile({ ask }, title, path, data, time, size);
        if (!result) return false;
        Object.assign(files[side], result, { data });
        saved[side] = result;
        view.markSaved(side, text);
        screen.invalidate();
      }
      return true;
    } finally {
      saving = false;
    }
  };
  await new Promise((resolve) => {
    shownDiff = { view, save, close: () => resolve(null) };
    overlay = diffOverlay;
    screen.invalidate();
  });
  shownDiff = null;
  overlay = null;
  screen.invalidate();
  if (!saved.some(Boolean)) return;
  await refresh(activePanel(), activePanel().currentItem?.fullName, marks);
  return { same: sameBytes(files[0].data, files[1].data), saved };
}

/** A két panel mappájának szinkronizálása. */
async function synchronize() {
  const [left, right] = panels;
  if (!left.visible || !right.visible || left.kind !== "files" || right.kind !== "files" || left.results || right.results) {
    return showError("Both panels must show directories to synchronize them");
  }
  const roots = /** @type {[string, string]} */ ([left.path, right.path]);
  if (isInside(roots[0], roots[1]) || isInside(roots[1], roots[0])) return showError("The two panels must show different directories,", "and neither can be inside the other.");
  const undated = roots.some(isLocal);
  const by = undated && syncQuery.by === "date" ? "contents" : syncQuery.by;
  const radio = (/** @type {string} */ name, /** @type {string} */ now, /** @type {[string, string][]} */ list) =>
    list.map(([value, text]) => /** @type {import("./form.js").Field} */ ({ type: "radio", name, text, value, checked: now === value }));
  const form = await askForm({
    title: " Synchronize directories ", colors: "config", minWidth: 64,
    rows: [
      [{ type: "label", text: "Left:  " }, { type: "label", text: shorten(roots[0], 54), bright: true }],
      [{ type: "label", text: "Right: " }, { type: "label", text: shorten(roots[1], 54), bright: true }],
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Compare by", bright: true }],
      radio("by", by, [["date", "date and siZe"], ["contents", "Contents"], ["size", "size Only"]]),
      ...(undated ? [[{ type: /** @type {const} */ ("label"), text: "Files copied to a local folder lose their date: compare the contents." }]] : []),
      [{ type: "label", text: "Direction", bright: true }],
      radio("way", syncQuery.way, [["both", "Both ways"], ["right", "to the Right"], ["left", "to the Left"]]),
      [{ type: "check", name: "mirror", text: "Exact copy: overwrite newer files and delete the rest there", value: syncQuery.mirror }],
      [{ type: "label", text: "    (only in one direction; without it nothing is deleted)" }],
      [{ type: "label", text: "─" }],
      [{ type: "label", text: "Files  " }, { type: "input", name: "mask", value: syncQuery.mask, width: 20 }, { type: "label", text: "Except " }, { type: "input", name: "exclude", value: syncQuery.exclude, width: 20 }],
      [{ type: "check", name: "subdirs", text: "with Subdirectories", value: syncQuery.subdirs }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Compare ]", id: "compare" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!form || form.id === "cancel") return;
  syncQuery = { ...syncQuery, ...form.values };
  syncQuery.mask = syncQuery.mask.trim() || "*.*";
  if (syncQuery.way === "both" && syncQuery.mirror) {
    syncQuery.mirror = false;
    await showError("An exact copy needs one direction: to the right or to the left.");
    return synchronize();
  }
  /** @type {import("./sync.js").Rules} */
  const rules = {
    by: /** @type {"date"} */ (syncQuery.by), way: /** @type {"both"} */ (syncQuery.way), mirror: syncQuery.mirror,
    filtered: !/^\*(\.\*)?$/.test(syncQuery.mask) || syncQuery.exclude.trim() !== "" || !syncQuery.subdirs,
  };
  let rows;
  try {
    rows = await withProgress(" Synchronize ", async (say, signal) => {
      const counts = [0, 0];
      const [one, two] = await Promise.all(roots.map((root, i) => readTree(root, signal, (count, scanning) => {
        counts[i] = count;
        say(scanning || root, `Left ${groupDigits(counts[0])}, right ${groupDigits(counts[1])} files and directories`);
      })));
      const caseless = roots.some((root) => /^pc:\/[A-Z]:/.test(root) || (isLocal(root) && /Win|Mac/.test(navigator.platform)));
      const paired = pairUp(one, two, caseless);
      if (rules.by === "contents") await compareContents(paired, roots, signal, say);
      return paired;
    });
  } catch (error) {
    return showError("Can't compare the directories", messageOf(error));
  }
  if (!rows) return;
  decide(rows, rules);
  let finish = (/** @type {"start" | "options" | "compare" | null} */ _) => {};
  const window = new SyncWindow(rows, ...roots, (choice) => finish(choice));
  for (;;) {
    const choice = await new Promise((/** @type {typeof finish} */ resolve) => {
      finish = resolve;
      overlay = window;
      screen.invalidate();
    });
    overlay = null;
    screen.invalidate();
    if (choice === "options") return synchronize();
    if (choice === "compare") {
      const { left: one, right: two } = window.current ?? {};
      const { current } = window;
      const result = one && two && await compareFiles(joinPath(roots[0], one.name), joinPath(roots[1], two.name));
      if (current && result) {
        result.saved.forEach((now, i) => {
          const side = i ? current.right : current.left;
          if (now && side) Object.assign(side, { size: Number(now.size), time: Math.floor(Number(now.time) / (isLocal(roots[i]) ? 1000 : 1)) });
        });
        settle(current, result.same, rules);
      }
      continue;
    }
    if (!choice) return;
    let asked = false; // a háttérben is null jön vissza
    const done = await perform(activePanel(), false, async (hooks) => {
      const finished = await syncFiles(hooks, plan(rows, ...roots, rules));
      asked = finished === null;
      return finished;
    });
    if (asked) continue; // még lehet rajta változtatni
    if (done === null) return;
    await refresh(activePanel(), activePanel().currentItem?.fullName);
    if (done) await ask({ title: " Synchronize ", text: ["Done."], buttons: [" Ok "] });
    return;
  }
}

// ------------------------------------------------------------------ Kereső

/** "20K", "1.5M" → bájt; üres: undefined. @param {string} text */
function parseSize(text) {
  if (!text.trim()) return undefined;
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*([KMGT]?)B?\s*$/i.exec(text);
  if (!match) throw new Error(`Wrong size: ${text}`);
  return Math.round(Number(match[1].replace(",", ".")) * 1024 ** " KMGT".indexOf(match[2].toUpperCase() || " "));
}

/** "2026-12-24", "2026-12-24 18:30", vagy "7d": ennyivel ezelőtt (h, d, w, m, y). Másodpercben. @param {string} text @param {boolean} end a megadott nap vége */
function parseWhen(text, end) {
  if (!text.trim()) return undefined;
  const ago = /^\s*(\d+)\s*([hdwmy])\s*$/i.exec(text);
  const date = new Date();
  if (ago) {
    const count = Number(ago[1]);
    const unit = ago[2].toLowerCase();
    if (unit === "h") date.setHours(date.getHours() - count);
    else if (unit === "m") date.setMonth(date.getMonth() - count);
    else if (unit === "y") date.setFullYear(date.getFullYear() - count);
    else date.setDate(date.getDate() - count * (unit === "w" ? 7 : 1));
    return Math.floor(date.getTime() / 1000);
  }
  const match = /^\s*(\d{4})[-.](\d\d?)[-.](\d\d?)\.?(?:\s+(\d\d?):(\d\d))?\s*$/.exec(text);
  const [year, month, day] = match?.slice(1, 4).map(Number) ?? [];
  const exact = new Date(year, month - 1, day, Number(match?.[4] ?? (end ? 23 : 0)), Number(match?.[5] ?? (end ? 59 : 0)), end ? 59 : 0);
  if (!match || exact.getMonth() !== month - 1 || exact.getDate() !== day) throw new Error(`Wrong date: ${text}`);
  return Math.floor(exact.getTime() / 1000);
}

/** A mentett keresés rövid leírása a listában. @param {Record<string, any>} query */
const describeQuery = (query) => [query.mask, query.text && `"${query.text}"`, query.more && "more options"].filter(Boolean).join("  ");

/**
 * A névvel elmentett beállítások listája: Enter a választott, Ins a mostani elmentése, Del törlés.
 * @template {Record<string, any>} T
 * @param {"find" | "rename"} kind @param {string} what @param {T} current @param {(values: T) => string} describe
 * @returns {Promise<T>} a választott beállítás, vagy ha nem választottak, a mostani
 */
async function choosePreset(kind, what, current, describe) {
  let at = 0;
  for (;;) {
    const saved = state.presets[kind];
    const names = Object.keys(saved).sort((a, b) => a.localeCompare(b));
    const width = Math.min(24, Math.max(0, ...names.map((name) => name.length)));
    const result = await ask({
      title: ` Saved ${what} `, text: ["Enter Use   Ins Save the present one   Del Remove"],
      list: [...names.map((name) => `${shorten(name, width).padEnd(width)}  ${shorten(describe({ ...current, ...saved[name] }), 36)}`), "+  Save the present one..."],
      selected: Math.min(at, names.length), keys: ["Insert", "+", "Delete"],
    });
    if (!result) return current;
    at = result.button;
    const chosen = names[at];
    if (result.key === "Delete") {
      if (chosen === undefined) continue;
      const answer = await ask({ title: ` Saved ${what} `, text: [`Remove "${chosen}" from the list?`], buttons: ["Remove", "Cancel"] });
      if (answer?.button === 0) delete saved[chosen];
      saveState();
    } else if (result.key || chosen === undefined) {
      const typed = await ask({ title: ` Saved ${what} `, text: ["Save it under the name".padEnd(40)], input: { value: chosen ?? "", width: 40 } });
      const name = typed?.value.trim();
      if (!name) continue;
      if (Object.hasOwn(saved, name)) {
        const answer = await ask({ title: ` Saved ${what} `, text: [`"${name}" exists already.`], buttons: ["Replace", "Cancel"] });
        if (answer?.button !== 0) continue;
      }
      state.presets[kind] = { ...saved, [name]: { ...current } };
      at = Object.keys(state.presets[kind]).sort((a, b) => a.localeCompare(b)).indexOf(name);
      saveState();
    } else return sameShape(saved[chosen], current);
  }
}

/** Csak az ismert mezők, a megszokott típussal: a beállításfájl kézzel is átírható. @template {Record<string, any>} T @param {Record<string, any>} values @param {T} pattern @returns {T} */
const sameShape = (values, pattern) => /** @type {T} */ (Object.fromEntries(Object.entries(pattern).map(([name, value]) => [name, typeof values?.[name] === typeof value ? values[name] : value])));

/** A további feltételek; csak az kerül bele, amit megadtak. @param {typeof findQuery} query @param {string[]} selected @returns {import("./api.js").FindOptions} */
function findOptions(query, selected) {
  if (!query.more) return {};
  const depth = query.depth.trim();
  if (depth && !/^\d+$/.test(depth)) throw new Error(`Wrong number of levels: ${depth}`);
  const flag = (/** @type {boolean} */ on) => (on && query.text ? true : undefined);
  const all = {
    exclude: query.exclude.trim() || undefined, depth: depth ? Number(depth) : undefined,
    minSize: parseSize(query.minSize), maxSize: parseSize(query.maxSize),
    after: parseWhen(query.after, false), before: parseWhen(query.before, true),
    case: flag(query.case), word: flag(query.word), regex: flag(query.regex), without: flag(query.without),
    only: query.selected && selected.length ? selected : undefined,
    archives: query.archives || undefined,
  };
  return Object.fromEntries(Object.entries(all).filter(([, value]) => value !== undefined));
}

/** Alt+F7: a keresés feltételei, aztán a találatok ablaka. */
async function findFile() {
  const panel = activePanel();
  if (panel.path === TEMP) return void showResultsOnly();
  // A találatok közül választva nincs értelme: azok nem a keresés mappájában vannak.
  const selected = panel.results ? [] : panel.items.filter((item) => item.selected).map((item) => item.fullName);
  const old = findQuery;
  /** @type {(name: "mask" | "text" | "exclude" | "depth" | "minSize" | "maxSize" | "after" | "before", width: number) => import("./form.js").Field} */
  const input = (name, width) => ({ type: "input", name, value: old[name], width });
  const label = (/** @type {string} */ text) => ({ type: /** @type {const} */ ("label"), text });
  const check = (/** @type {"case" | "word" | "regex" | "without" | "selected" | "archives"} */ name, /** @type {string} */ text) =>
    ({ type: /** @type {const} */ ("check"), name, text, value: old[name] });
  const result = await askForm({
    title: " Find File ", colors: "config", minWidth: 60,
    rows: [
      [label("File name:  "), input("mask", 44)],
      [label("Containing: "), input("text", 44)],
      ...(old.more ? [
        [check("case", "match caSe"), check("word", "whole Word")],
        [check("regex", "reGular expression"), check("without", "files Not containing it")],
        [label("─")],
        [label("Leave out:  "), input("exclude", 44)],
        [label("Size from:  "), input("minSize", 10), label("to"), input("maxSize", 10), label("(20K, 5M)")],
        [label("Date from:  "), input("after", 16), label("to"), input("before", 16)],
        [label("            (2026-12-24, or 7d: 7 days ago; h d w m y)")],
        [label("Levels down:"), input("depth", 4), label("(0: only this directory)")],
        ...(isLocal(panel.path) ? [] : [[check("archives", "search in Archives too (zip, 7z, rar, tar...)")]]),
        ...(selected.length ? [[check("selected", `only in the selected Items (${selected.length})`)]] : []),
        [label("─")],
      ] : []),
      [label(`Search in:  ${shorten(panel.path, 44)}`)],
      ...(isNetwork(panel.path) ? [[label("Searching for text here is slow: every file is downloaded.")]] : []),
      [label("─")],
      [{ type: "button", text: "[ Find ]", id: "find" }, { type: "button", text: old.more ? "[ Less options ]" : "[ More options ]", id: "more" },
        { type: "button", text: "[ saVed ]", id: "saved" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  findQuery = { ...old, ...result.values };
  findQuery.mask = findQuery.mask.trim() || "*.*";
  if (result.id === "more") {
    findQuery.more = !old.more;
    return findFile();
  }
  if (result.id === "saved") {
    const { selected: _, ...conditions } = findQuery; // a kijelölés csak itt és most érvényes
    findQuery = { ...findQuery, ...(await choosePreset("find", "searches", conditions, describeQuery)) };
    return findFile();
  }
  let options;
  try {
    options = findOptions({ ...findQuery, archives: findQuery.archives && !isLocal(panel.path) }, selected);
  } catch (error) {
    await showError(messageOf(error));
    return findFile();
  }
  const { mask, text } = findQuery;
  const path = panel.path;
  const { choice, found, all } = await showFound({ action: "findfiles", title: " Find File ", path, mask, text, options });
  if (choice === "new") return findFile();
  if (choice === "quit" || !found) return;
  panel.kind = "files";
  showPanel(panel);
  if (choice === "goto") return void (await open(panel, dirName(found.path), baseName(found.path)));
  const select = found.path.slice(prefixOf(path).length);
  showResults(panel, path, foundItems(path, all), { label: `Found: ${mask}${text ? ` "${shorten(text, 20)}"` : ""} in ${path}` }, select);
  if (all.some((item) => item.time === undefined)) await rereadResults(panel, select); // régi segédprogram: a többi adat a mappákból
}

/**
 * A találatok ablaka, amíg a felhasználó nem választ.
 * @param {import("./finder.js").Query} query
 * @returns {Promise<{ choice: import("./finder.js").Choice, found: import("./finder.js").Found | undefined, all: import("./finder.js").Found[] }>}
 */
const showFound = (query) => new Promise((resolve) => {
  const window = new FindWindow(query, () => screen.invalidate(), (choice, found) => {
    overlay = null;
    resolve({ choice, found, all: window.found });
    screen.invalidate();
  });
  overlay = window;
});

/** @param {string} path a keresés mappája @param {import("./finder.js").Found[]} found */
const foundItems = (path, found) => found.map((item, order) => makeItem({
  name: item.path.slice(prefixOf(path).length), dir: item.dir, size: item.size ?? 0, time: item.time ?? 0, mode: item.mode ?? 0, attributes: item.attributes, group: item.group,
}, order));

/** Commands / find dUplicates: azonos tartalmú fájlok a mappában és az almappáiban. */
async function findDuplicates() {
  const panel = activePanel();
  if (panel.path === TEMP) return void showResultsOnly();
  const { path } = panel;
  const selected = panel.results ? [] : panel.items.filter((item) => item.selected).map((item) => item.fullName);
  const old = duplicateQuery;
  /** @type {(name: "mask" | "exclude" | "minSize" | "maxSize" | "depth", width: number) => import("./form.js").Field} */
  const input = (name, width) => ({ type: "input", name, value: old[name], width });
  const label = (/** @type {string} */ text) => ({ type: /** @type {const} */ ("label"), text });
  const result = await askForm({
    title: " Find duplicates ", colors: "config", minWidth: 60,
    rows: [
      [label("File name:  "), input("mask", 44)],
      [label("Leave out:  "), input("exclude", 44)],
      [label("Size from:  "), input("minSize", 10), label("to"), input("maxSize", 10), label("(20K, 5M)")],
      [label("Levels down:"), input("depth", 4), label("(0: only this directory)")],
      ...(selected.length ? [[{ type: /** @type {const} */ ("check"), name: "selected", text: `only in the selected Items (${selected.length})`, value: old.selected }]] : []),
      [label(`Search in:  ${shorten(path, 44)}`)],
      [label("Files are the same if all of their content is.")],
      ...(isNetwork(path) ? [[label("This is slow here: files of the same size are downloaded.")]] : []),
      [label("─")],
      [{ type: "button", text: "[ Find ]", id: "find" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  duplicateQuery = { ...old, ...result.values };
  duplicateQuery.mask = duplicateQuery.mask.trim() || "*.*";
  let options;
  try {
    options = findOptions({ ...findQuery, ...duplicateQuery, more: true, after: "", before: "", case: false, word: false, regex: false, without: false, archives: false }, selected);
  } catch (error) {
    await showError(messageOf(error));
    return findDuplicates();
  }
  const { choice, found, all } = await showFound({ action: "duplicates", title: " Find duplicates ", path, mask: duplicateQuery.mask, text: "", options });
  if (choice === "new") return findDuplicates();
  if (choice === "quit" || !found) return;
  panel.kind = "files";
  showPanel(panel);
  if (choice === "goto") return void (await open(panel, dirName(found.path), baseName(found.path)));
  showResults(panel, path, foundItems(path, all), { label: `Duplicates in ${path}`, groups: true }, found.path.slice(prefixOf(path).length));
  await markCopies();
}

/** Az azonos fájlok közül csoportonként egy kivételével mindet kijelöli. */
async function markCopies() {
  const panel = activePanel();
  if (!panel.results?.groups) return void showError(`First find the duplicates (${keyFor("F9")}, Commands),`, "and put them into the panel.");
  const result = await askForm({
    title: " Select copies ", colors: "config", minWidth: 50,
    rows: [
      [{ type: "label", text: "Of each group select all but one. Keep:" }],
      ...[["newest", "the Newest"], ["oldest", "the Oldest"], ["short", "the one with the Shortest path"], ["first", "the First in the list"]].map(([value, text], i) =>
        [{ type: /** @type {const} */ ("radio"), name: "keep", text, value, checked: i === 0 }]),
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Select ]", id: "select" }, { type: "button", text: "[ Don't select ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  /** @type {Record<string, (a: Item, b: Item) => number>} */
  const better = {
    newest: (a, b) => b.date.getTime() - a.date.getTime(),
    oldest: (a, b) => a.date.getTime() - b.date.getTime(),
    short: (a, b) => a.fullName.length - b.fullName.length,
    first: () => 0,
  };
  panel.markCopies(better[String(result.values.keep)]);
  screen.invalidate();
}

/** Ctrl+B: a mappa és az almappái összes fájlja egy panelen; még egyszer: vissza. @param {Panel} panel */
async function branchView(panel) {
  if (panel.path === TEMP) return void showResultsOnly();
  if (panel.results?.reload) return void open(panel, panel.path);
  await showBranch(panel);
}

/** @param {Panel} panel */
async function showBranch(panel) {
  const { path } = panel;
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
        if (!file.dir) found.push({ path: file.found, dir: false, size: file.size, time: file.time, mode: file.mode });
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
  const label = `All files in ${path}${limited ? ` (the first ${groupDigits(found.length)})` : ""}`;
  showResults(panel, path, foundItems(path, found), { label, reload: () => void showBranch(panel) }, select);
  if (found.some((item) => item.time === undefined)) await rereadResults(panel, select);
}

/** Ctrl+R; az almappák nézetét elölről. @param {Panel} panel */
function rereadNow(panel) {
  if (panel.results?.reload) panel.results.reload();
  else reread(panel);
}

/** A gyorskereső. @param {string} text @param {boolean} [force] a szűrés akkor is változzon, ha nincs találat @returns {boolean} van-e találat */
function speedSearch(text, force) {
  if (text) return activePanel().find({ text, anywhere: state.searchAnywhere }, state.searchFilters, force);
  activePanel().setNarrow(null);
  return true;
}

/** A gyorskereső ablakának kapcsolói. @param {"searchAnywhere" | "searchFilters"} key */
function toggleSearch(key) {
  toggleSetting(key)();
  if (speed) speedSearch(speed.text, true);
}

// ------------------------------------------------------------------ Nézőke

/** @param {string} path @param {Uint8Array} [text] */
function createViewer(path, text) {
  return new Viewer(path, () => screen.invalidate(), (error) => void showError("Can't read the file", path, error.message), text);
}

/** F4: a szöveg helyett hexában; egy dokumentumon a fájl maga. */
function viewRaw() {
  if (viewer?.document) void openText(viewer.path);
  else viewer?.toggleHex();
}

/** Egy kép letöltése és kibontása. @param {string} path @param {AbortSignal} signal */
async function fetchImage(path, signal) {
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
  shownImage = shown;
  overlay = { hasCursor: false, draw: () => {}, key: imageKey };
  fetchImage(path, shown.controller.signal).then((image) => {
    if (shownImage !== shown) return URL.revokeObjectURL(image.url);
    Object.assign(shown, image);
    picture.src = image.url;
  }).catch((error) => {
    if (shownImage === shown) shown.error = messageOf(error);
  }).finally(() => screen.invalidate());
  screen.invalidate();
}

function closeImage() {
  if (!shownImage) return;
  shownImage.controller.abort();
  if (shownImage.url) URL.revokeObjectURL(shownImage.url);
  shownImage = null;
  overlay = null;
  if (quick.url) picture.src = quick.url; // a gyorsnézet képe újra a helyére kerül
}

/** @param {string} key */
function imageKey(key) {
  const path = shownImage?.path ?? "";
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

function drawImageView() {
  if (!shownImage) return;
  const { path, url, width, height, error } = shownImage;
  const size = url ? `${width} × ${height}` : "";
  screen.attr(0x30);
  screen.fill(0, 0, screen.cols, 1, " ");
  screen.printAt(0, 0, `View: ${shorten(path, screen.cols - 10 - size.length)}`);
  screen.printAt(screen.cols - size.length - 1, 0, size);
  screen.attr(0x07);
  if (!url) screen.printAt(2, 2, error ? `${error}. F4 shows it as text.` : "Loading...");
  drawKeyBar(KEY_LABELS.image);
}

/** Egy ablak; amíg látszik, ami alatta van, nem kattintható. @param {{ draw: (screen: Screen) => void } | null} window */
function drawModal(window) {
  if (!window) return;
  screen.zone(0, 0, screen.cols, screen.rows, () => "");
  window.draw(screen);
}

// ------------------------------------------------------------------ Videó és hang

/** @type {Overlay} */
const mediaOverlay = { hasCursor: false, draw: () => {}, key: (key) => mediaKey(key) };

/** @param {string} path */
function showMedia(path) {
  shownMedia?.close();
  overlay = mediaOverlay;
  shownMedia = new MediaView(path, () => screen.invalidate(), (message) => {
    closeMedia();
    void offerAsItIs(path, message);
  }, () => saver.activity());
  screen.invalidate();
}

function closeMedia() {
  shownMedia?.close();
  shownMedia = null;
  overlay = null;
}

/** @param {string} key */
function mediaKey(key) {
  const shown = shownMedia;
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
  if (controller.signal.aborted || overlay || dialog || viewer || editor) return; // közben már mást csinálunk
  if (text) await openText(path, text);
  else await offerAsItIs(path, problem);
}

// ------------------------------------------------------------------ PDF

/** @type {Overlay} */
const pdfOverlay = { hasCursor: false, draw: () => {}, key: (key) => pdfKey(key) };

/** @param {string} path */
async function showPdf(path) {
  let next;
  try {
    const { PdfView } = await import("./pdf.js");
    if (overlay || dialog || viewer || editor) return; // közben már mást csinálunk
    next = new PdfView(path, (wrong) => askPdfPassword(path, wrong), () => screen.invalidate());
  } catch (error) {
    return showError("Can't open the file", path, messageOf(error));
  }
  shownPdf = next;
  overlay = pdfOverlay;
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
  shownPdf?.close();
  shownPdf = null;
  overlay = null;
}

/** @param {string} key */
function pdfKey(key) {
  const shown = shownPdf;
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
  if (!next || !searchText) {
    const result = await ask({ title: " View ", text: ["Search for the string".padEnd(64)], input: { value: searchText, width: 64 } });
    if (!result?.value) return;
    searchText = result.value;
  }
  try {
    if (!(await shown.search(searchText, next))) {
      ask({ title: " View ", text: ["Could not find the string", `"${searchText}"`], buttons: [" Ok "], error: true });
    }
  } catch (error) {
    showError("Can't read the file", messageOf(error));
  }
}

function drawPdfView() {
  if (!shownPdf) return;
  const { path, page, pages, zoom, busy, error } = shownPdf;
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

async function view() {
  const panel = activePanel();
  const item = panel.currentItem;
  if (!panel.visible || !item || item.dir) return;
  await openViewer(joinPath(panel.path, item.fullName));
}

/** @param {string} path */
async function openViewer(path) {
  if (state.viewImages && PDF.test(path) && !viewer) return showPdf(path);
  if (state.viewImages && IMAGE.test(path) && !viewer) return showImage(path);
  if (state.viewImages && isMedia(path) && !viewer) return showMedia(path);
  if (state.viewImages && DOCUMENT.test(path) && !isLocal(path) && !viewer) return showDocument(path); // a böngésző mappáiból nincs, aki kiolvassa
  await openText(path);
}

/** @param {string} path @param {Uint8Array} [text] egy dokumentum szövege */
async function openText(path, text) {
  const next = createViewer(path, text);
  try {
    await next.open();
    viewer = next;
  } catch (error) {
    showError("Can't open the file", path, messageOf(error));
  }
  screen.invalidate();
}

/** F7 és Shift+F7 a nézőkében. @param {boolean} next */
async function search(next) {
  const target = viewer;
  if (!target) return;
  if (!next || !searchText) {
    const result = await ask({ title: " View ", text: ["Search for the string".padEnd(64)], input: { value: searchText, width: 64 } });
    if (!result?.value) return;
    searchText = result.value;
  }
  try {
    if (!(await target.search(searchText, next))) {
      ask({ title: " View ", text: ["Could not find the string", `"${searchText}"`], buttons: [" Ok "], error: true });
    }
  } catch (error) {
    showError("Can't read the file", messageOf(error));
  }
}

/** @type {Record<string, (() => void) | undefined>} */
const viewerActions = {
  "Escape": () => { viewer = null; },
  "F3": () => { viewer = null; },
  "F10": () => { viewer = null; },
  "F2": () => viewer?.toggleWrap(),
  "F4": viewRaw,
  "Enter": viewRaw,
  "F7": () => void search(false),
  "Shift+F7": () => void search(true),
  "F1": () => void showHelp(),
};

/** A gyorsnézet követi a másik panel kurzorát; kis késéssel, hogy lapozáskor ne töltsön be mindent. */
function updateQuickView() {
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
  if (!shownImage) picture.src = url;
}

/** @param {typeof quick} request @param {string} path @param {AbortSignal} signal */
async function quickPdf(request, path, signal) {
  const { firstPage } = await import("./pdf.js");
  const box = screen.cellBox(0, 1, screen.cols / 2 - 2, screen.rows - 6);
  const { blob, width, height, pages } = await firstPage(path, box.width * devicePixelRatio, box.height * devicePixelRatio, signal);
  if (signal.aborted) return;
  request.url = URL.createObjectURL(blob);
  request.image = { width, height, pages };
  if (!shownImage) picture.src = request.url;
}

/**
 * A kép a Quick view panel belsejében, vagy F3 után az egész képernyőn: ha nagyobb, arányosan kicsinyítve, ha kisebb, eredeti méretben középen.
 * @param {number} panelHeight
 */
function placePicture(panelHeight) {
  shownMedia?.place(screen.cellBox(0, 1, screen.cols, screen.rows - 3), overlay === mediaOverlay && !dialog && !saver.active && !quitted);
  shownPdf?.place(screen.cellBox(0, 1, screen.cols, screen.rows - 2), overlay === pdfOverlay && !dialog && !saver.active && !quitted);
  if (shownImage) {
    if (!shownImage.url || dialog || saver.active || quitted) picture.hidden = true;
    else fitPicture(shownImage, screen.cellBox(0, 1, screen.cols, screen.rows - 2));
    return;
  }
  const index = panels.findIndex((panel) => panel.visible && panel.kind === "view");
  const covered = dialog || overlay || progress || menu.active || viewer || editor || saver.active || quitted || (running?.visible ?? false);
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

function nextMode() {
  state.mode = (state.mode + 1) % MODES.length;
  screen.setMode(...MODES[state.mode], state.dense);
}

/** Shift+F11: egyszeres, másfélszeres, kétszeres, és elölről. */
function nextDensity() {
  state.dense = (state.dense + 1) % DENSITIES.length;
  screen.setMode(...MODES[state.mode], state.dense);
  saveState();
}

/** @param {string} id */
function colorsOf(id) {
  return (SCHEMES.find((scheme) => scheme.id === id) ?? SCHEMES[0]).papers;
}

/** Options / Colors: a lista a választott színeket azonnal mutatja, az Esc az előzőket adja vissza. */
async function chooseColors() {
  const answer = await ask({
    title: " Colors ", text: [], list: SCHEMES.map(({ name }) => name), selected: Math.max(0, SCHEMES.findIndex(({ id }) => id === state.colors)),
    onMove: (index) => screen.setColors(SCHEMES[index].papers),
  });
  if (answer) state.colors = SCHEMES[answer.button].id;
  screen.setColors(colorsOf(state.colors));
  saveState();
}

// ------------------------------------------------------------------ Szerkesztő

/** F4. @param {string} path @param {{ create?: boolean, template?: string }} [options] */
async function openEditor(path, { create = false, template = "" } = {}) {
  const next = new Editor(path, { ask });
  try {
    await next.open(create);
  } catch (error) {
    const message = messageOf(error);
    if (message === "The file is too large") {
      const answer = await ask({ title: " Edit ", error: true, buttons: ["View", "Cancel"], text: ["The file", shorten(path, 64), "is too large for Edit."] });
      if (answer?.button === 0) await openViewer(path);
    } else showError("Can't open the file", path, message);
    return;
  }
  if (template && next.lines.length === 1 && next.lines[0] === "") {
    next.insert(template);
    next.key("Ctrl+Home");
  }
  editor = next;
  screen.invalidate();
}

function edit() {
  const panel = activePanel();
  const item = panel.currentItem;
  if (!panel.visible || !item || item.dir) return;
  void openEditor(joinPath(panel.path, item.fullName));
}

/** Shift+F4: új vagy megnevezett fájl szerkesztése. */
async function editNamed() {
  const panel = activePanel();
  const result = await ask({ title: " Edit ", text: ["Edit the file:".padEnd(64)], input: { value: panel.currentItem?.dir === false ? panel.currentItem.fullName : "", width: 64 } });
  if (!result?.value.trim()) return;
  const name = result.value.trim();
  await openEditor(resolvePath(realPath(panel), name), { create: true });
}

/** @param {boolean} [saveFirst] Shift+F10 */
async function closeEditor(saveFirst = false) {
  const target = editor;
  if (!target) return;
  if (saveFirst && !(await target.save())) return;
  if (!saveFirst && target.modified) {
    const answer = await ask({ title: " Edit ", buttons: ["Save", "Don't save", "Continue editing"], text: ["You've made changes since the last save."] });
    if (!answer || answer.button === 2) return;
    if (answer.button === 0 && !(await target.save())) return;
  }
  editor = null;
  if (target.owner) return target.owner.close();
  await refresh(activePanel(), activePanel().currentItem?.fullName);
}

async function saveEditorAs() {
  const target = editor;
  if (!target) return;
  const result = await ask({ title: " Edit ", text: ["Save this file as".padEnd(64)], input: { value: target.path, width: 64 } });
  if (!result?.value.trim()) return;
  const name = result.value.trim();
  await target.save(resolvePath(realPath(activePanel()), name));
}

/** @param {boolean} next */
async function editorSearch(next) {
  const target = editor;
  if (!target) return;
  if (!next || !target.search.text) {
    const result = await ask({ title: " Edit ", text: ["Search for the string".padEnd(64)], input: { value: target.search.text || target.selectedText, width: 64 } });
    if (!result?.value) return;
    target.search.text = result.value;
  }
  if (!target.find(target.search.text)) {
    ask({ title: " Edit ", text: ["Could not find the string", `"${target.search.text}"`], buttons: [" Ok "], error: true });
  }
}

/** Ctrl+H: csere, találatonként rákérdezve. */
async function editorReplace() {
  const target = editor;
  if (!target) return;
  const form = await askForm({
    title: " Replace ", minWidth: 60,
    rows: [
      [{ type: "label", text: "Search for: " }, { type: "input", name: "text", value: target.search.text || target.selectedText, width: 44 }],
      [{ type: "label", text: "Replace with:" }, { type: "input", name: "replace", value: target.search.replace, width: 44 }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Replace ]", id: "replace" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!form || form.id === "cancel" || !form.values.text) return;
  target.search = { text: String(form.values.text), replace: String(form.values.replace) };
  let count = 0;
  let all = false;
  while (target.find(target.search.text)) {
    if (!all) {
      screen.invalidate();
      const answer = await ask({ title: " Replace ", buttons: ["Replace", "All", "Skip", "Cancel"], text: ["Replace this occurrence?"] });
      if (!answer || answer.button === 3) break;
      if (answer.button === 2) continue;
      all = answer.button === 1;
    }
    target.replaceSelection(target.search.replace);
    count++;
    if (count > 100000) break;
  }
  if (all || !count) ask({ title: " Replace ", text: [count ? `${count} occurrence${count === 1 ? "" : "s"} replaced` : "Could not find the string"], buttons: [" Ok "], error: !count });
}

/** @type {Record<string, (() => void) | undefined>} */
const editorActions = {
  "F2": () => void editor?.save(),
  "Ctrl+s": () => void editor?.save(),
  "Shift+F2": () => void saveEditorAs(),
  "F7": () => void editorSearch(false),
  "Ctrl+f": () => void editorSearch(false),
  "Shift+F7": () => void editorSearch(true),
  "Ctrl+h": () => void editorReplace(),
  "Escape": () => void closeEditor(),
  "F10": () => void closeEditor(),
  "Shift+F10": () => void closeEditor(true),
  "F1": () => void showHelp(),
};

// ------------------------------------------------------------------ Parancsok

/** A menü- és kiterjesztésfájl változói (VC: !.! ! !\ !@ !!). @param {string} command @param {Panel} panel */
function substitute(command, panel) {
  const item = panel.currentItem;
  const name = item?.fullName ?? "";
  const plain = item && !item.dir && item.ext ? item.name : name;
  return command.replace(/!(\.!|\\|@|!|:)?/g, (_, token) => {
    if (token === ".!") return quote(name, panel.path);
    if (token === "\\") return quote(nativePath(panel.path), panel.path);
    if (token === "@") return panel.operands.map((operand) => quote(operand.fullName, panel.path)).join(" ");
    if (token === "!") return "!";
    if (token === ":") return "";
    return quote(plain, panel.path);
  });
}

/** @param {string} command */
function runCommand(command) {
  commandLine.text = command;
  void execute();
}

async function execute() {
  const panel = activePanel();
  const { path } = panel;
  if (path === TEMP) return void showResultsOnly();
  if (isLocal(path) || isNetwork(path)) {
    showError("Commands can't run here.", `Change to a server drive or to this computer (${keyFor("Alt+F1")}).`);
    return;
  }
  if (archiveOf(path)) {
    showError("Commands can't run inside an archive.", `Leave it (${keyFor("Ctrl+PageUp")}) to run them.`);
    return;
  }
  if (server.readOnly && !isHelper(path)) return void showReadOnly();
  /** @type {Job} */
  const job = { pid: 0, stops: 0, visible: false, path };
  running = job;
  if (isHelper(path) && !(await commandsHere())) {
    running = null; // a beírt parancs megmarad
    screen.invalidate();
    return;
  }
  const command = commandLine.take();
  const timer = setTimeout(() => {
    job.visible = true;
    screen.invalidate();
  }, SHOW_OUTPUT_MS);

  terminal.cols = screen.cols;
  terminal.rows = screen.rows;
  terminal.reset();
  terminal.write(`${shownPath(path)}>${command}\r\n`);
  terminal.running = true;
  let cwd = "";
  try {
    for await (const message of stream({ action: "run", path, command, cols: screen.cols, rows: screen.rows })) {
      if (message.pid) job.pid = message.pid;
      if (message.out) {
        terminal.writeBytes(Uint8Array.from(atob(message.out), (char) => char.charCodeAt(0)));
        screen.invalidate();
      }
      cwd = message.cwd || cwd;
    }
  } catch (error) {
    showError("Can't run the command", messageOf(error));
  } finally {
    clearTimeout(timer);
    running = null;
    terminal.running = false;
    screen.invalidate();
  }
  // A parancs bármelyik mappát megváltoztathatta, a cd pedig át is léphetett máshová.
  if (cwd && cwd !== path) open(panel, cwd);
  else reread(panel);
  reread(otherPanel(panel));
  if (state.autoMenus) void userMenu();
}

/** Szabad-e ezen a gépen parancsot futtatni; ha nem, megmondja, hol engedélyezhető. Az engedélyt a segédprogram maga is ellenőrzi. */
async function commandsHere() {
  const helper = await probeHelper(3000);
  if (!helper?.authorized) return void (await showError("The helper program isn't running on this computer.", `Choose This computer in the drive list (${keyFor("Alt+F1")}).`));
  if (helper.commands === undefined) return void (await offerNewHelper());
  if (helper.commands) return true;
  await ask({
    title: " Commands on this computer ", buttons: [" Ok "],
    text: ["For safety, this page can't run programs on your computer", "until you allow it in the helper program itself:", "",
      "right click its icon in the system tray, and choose", '"Allow commands from the Commander".', ...(helper.os === "windows" ? ["(Windows may hide the icon behind the ^ arrow.)"] : []), "",
      ...(helper.os === "linux" ? ["If there is no icon, exit it, start it once with", '"-commands on", then start it again.'] : ["It can be turned off there at any time."])],
  });
  return false;
}

/** Enter egy fájlon ezen a gépen: Linuxon a futtatható fájl elindul, minden más a hozzá rendelt programmal nyílik meg. @param {string} path @param {Item} item */
async function openHere(path, item) {
  if (!isWindows(path) && item.mode & 0o111 && activePanel().path !== TEMP) return runCommand(`./${quote(item.fullName, path)}`);
  await openWithProgram(path);
}

/** @param {string} path */
async function openWithProgram(path) {
  if (!(await commandsHere())) return;
  try {
    await call({ action: "open", path });
  } catch (error) {
    showError("Can't open the file", path, messageOf(error));
  }
}

/** Ctrl+C: először szépen, másodszorra erővel. */
function stop() {
  if (!running?.pid) return;
  call({ action: "stop", path: running.path, pid: running.pid, force: running.stops++ ? 1 : 0 }).catch((error) =>
    showError("Can't stop the command", error.message));
}

/** A kurzor alatti fájl neve a parancssorba, ha kell, idézőjelek közt. */
function insertFileName() {
  const name = activePanel().visible && activePanel().currentItem?.fullName;
  if (name) commandLine.insert(quote(name, activePanel().path) + " ");
}

/** Alt+F8: a korábbi parancsok; a választott a parancssorba kerül. */
async function history() {
  const commands = commandLine.history.slice(-Math.max(5, screen.rows - 12));
  if (!commands.length) return ask({ title: " History ", text: ["The history is empty"], buttons: [" Ok "] });
  const result = await ask({ title: " History ", text: [], list: commands.map((command) => shorten(command, 70)), selected: commands.length - 1, minWidth: 50 });
  if (result) commandLine.text = commands[result.button];
}

/** Alt+F5: a szerver memóriája és terhelése. */
async function memoryInfo() {
  let info;
  try {
    info = await call({ action: "memory" });
  } catch (error) {
    return showError("Can't read the memory information", messageOf(error));
  }
  const m = info.memory;
  const line = (/** @type {string} */ label, /** @type {number} */ bytes) => `${label.padEnd(18)}${groupDigits(bytes).padStart(16)}  ${humanSize(bytes).padStart(5)}`;
  const days = Math.floor(info.uptime / 86400);
  const uptime = `${days ? `${days} day${days === 1 ? "" : "s"}, ` : ""}${Math.floor((info.uptime % 86400) / 3600)}:${String(Math.floor((info.uptime % 3600) / 60)).padStart(2, "0")}`;
  await ask({
    title: " Memory Info ", buttons: [" Ok "],
    text: [
      `${info.host}, running as ${info.user}`, "",
      line("Total memory", m.MemTotal), line("Free", m.MemFree), line("Available", m.MemAvailable),
      line("Buffers and cache", (m.Buffers ?? 0) + (m.Cached ?? 0)), line("Swap total", m.SwapTotal), line("Swap free", m.SwapFree), "",
      `${"Processors".padEnd(18)}${String(info.cpus).padStart(16)}       `,
      `${"Processes".padEnd(18)}${String(info.processes).padStart(16)}       `,
      `${"Load average".padEnd(18)}${info.load.join(" ").padStart(16)}       `,
      `${"Up for".padEnd(18)}${uptime.padStart(16)}       `,
    ],
  });
}

// ------------------------------------------------------------------ Felhasználói menü, kiterjesztések

/** @param {string} name */
async function readConfigFile(name) {
  if (!configDir) return null;
  try {
    const { data } = await loadFile(`${configDir}/${name}`);
    return new TextDecoder().decode(data);
  } catch {
    return null;
  }
}

/**
 * A VC menüfájl-formátuma: "K: Felirat", alatta behúzva a parancsok; a ' kezdetű sor megjegyzés.
 * @param {string} text @returns {{ key: string, label: string, commands: string[] }[]}
 */
function parseMenu(text) {
  /** @type {{ key: string, label: string, commands: string[] }[]} */
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("'")) continue;
    const head = /^(\S+):\s*(.*)$/.exec(line);
    if (head && !/^\s/.test(line)) entries.push({ key: head[1], label: head[2], commands: [] });
    else entries[entries.length - 1]?.commands.push(line.trim());
  }
  return entries;
}

/** F2. */
async function userMenu() {
  const text = await readConfigFile("vc.mnu");
  if (text === null) {
    const answer = await ask({ title: " User Menu ", text: ["Could not find the menu file"], buttons: ["Create it", "Cancel"], error: true });
    if (answer?.button === 0) await editConfigFile("vc.mnu", MENU_TEMPLATE);
    return;
  }
  const entries = parseMenu(text).filter((entry) => entry.commands.length);
  if (!entries.length) return ask({ title: " User Menu ", text: ["The menu file is empty"], buttons: [" Ok "] });
  const result = await ask({ title: " User Menu ", text: [], list: entries.map((entry) => `${entry.key.padEnd(3)} ${entry.label}`), minWidth: 40 });
  if (result) runCommand(entries[result.button].commands.map((command) => substitute(command, activePanel())).join("\n"));
}

/** @param {Item} item @returns {Promise<string>} a kiterjesztéshez tartozó parancs, vagy "" */
async function extensionCommand(item) {
  if (!item.ext) return "";
  const text = await readConfigFile("vc.ext");
  if (!text) return "";
  const ext = item.ext.toLowerCase();
  const entry = parseMenu(text).find((candidate) => candidate.key.toLowerCase().split(/[,;]/).includes(ext) || candidate.key === "*");
  if (!entry) return "";
  return [entry.label, ...entry.commands].filter(Boolean).join("\n");
}

/** @param {string} name @param {string} template */
async function editConfigFile(name, template) {
  if (!configDir) return showError("The Commander's directory is not available on the server");
  await openEditor(`${configDir}/${name}`, { create: true, template });
}

// ------------------------------------------------------------------ Beállítások

async function configuration() {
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
      [{ type: "check", name: "trash", text: "F8 offers the trasH", value: state.trash }],
      [{ type: "check", name: "viewImages", text: "View images, videos and documents", value: state.viewImages }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Save ]", id: "save" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!result || result.id === "cancel") return;
  const { values } = result;
  for (const key of ["showHidden", "insertDown", "autoTree", "autoSizes", "keyBar", "miniStatus", "clock", "pathPrompt", "fullScreen", "autoMenus", "autoSave", "viewImages", "searchAnywhere", "searchFilters", "tabs", "trash"]) {
    /** @type {Record<string, unknown>} */ (state)[key] = values[key] === true;
  }
  state.blank = Number(values.blank ?? state.blank);
  applySettings();
}

/** @param {"autoMenus" | "pathPrompt" | "keyBar" | "fullScreen" | "autoSizes" | "viewImages" | "miniStatus" | "autoSave" | "clock" | "showHidden" | "searchAnywhere" | "searchFilters" | "tabs"} key */
const toggleSetting = (key) => () => {
  state[key] = !state[key];
  applySettings();
};

/** A böngésző teljes képernyője az alsó sorra kattintva vagy más billentyűről; az F11-et maga a böngésző kezeli. */
async function browserFullScreen() {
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
async function toggleReadOnly() {
  try {
    server.readOnly = (await call({ action: "readonly", on: server.readOnly ? 0 : 1 })).readonly;
  } catch (error) {
    showError("Can't change it", messageOf(error));
  }
  screen.invalidate();
}

/** Options / Keyboard: a billentyűk átállítása. */
async function keyboard() {
  const confirm = async (/** @type {string[]} */ ...text) => (await ask({ title: " Keyboard ", text, buttons: ["Yes", "No"] }))?.button === 0;
  await new Promise((resolve) => {
    overlay = new KeyboardWindow(keys, confirm, () => resolve(null));
    screen.invalidate();
  });
  overlay = null;
  saveState();
  screen.invalidate();
}

/** Egy parancs mostani billentyűje a szövegekbe. @param {string} id */
const keyFor = (id) => keyText(keys.keyOf("panel", id)) || "F9";

function applySettings() {
  saver.minutes = state.blank;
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
async function saveSetup() {
  if (!configDir) return;
  saveState(true);
  try {
    await saveFile(`${configDir}/setup.json`, new TextEncoder().encode(localStorage.getItem(STORAGE_KEY) ?? "{}"), "", "", true);
  } catch (error) {
    showError("Can't save the setup", messageOf(error));
  }
}

/** F10. */
async function quit() {
  if (server.demo) {
    return void (await ask({
      title: ` ${NAME} `, buttons: [" All right "],
      text: ["Quit? That makes no sense here :)", "", "This is a demo, there is no DOS to go back to.", "Have a look around, then just close the tab."],
    }));
  }
  const answer = await ask({ title: ` ${NAME} `, text: ["Do you want to quit?"], buttons: ["Yes", "No", ...(isSingle() ? ["Log out"] : [])] });
  if (answer?.button === 2) return void (location.href = fileURL("logout"));
  if (answer?.button !== 0) return;
  quitted = true;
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

async function showHelp() {
  await new Promise((resolve) => {
    const under = overlay === pdfOverlay || overlay === mediaOverlay || overlay === diffOverlay ? overlay : null;
    overlay = new Help(() => {
      overlay = under;
      resolve(null);
    }, placeLink, keys.changes.map(({ context, label, key }) => ({ context, label, key: key ? keyText(key) : "-" })));
    screen.invalidate();
  });
}

// ------------------------------------------------------------------ Menü

/** A VC 4.05 menüi; aminek nincs akciója, az itt nem értelmezhető, és kikapcsoltként látszik. @returns {import("./menu.js").MenuColumn[]} */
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
        { text: text(activePanel().currentItem?.dir && activePanel().currentItem?.fullName !== ".." ? "upload linK..." : "download linK...", 18, "#share"), action: onFiles(() => void shareLink()) },
        { text: text("shoW checksums...", 18, "#checksums"), action: onFiles(() => void checksums()) },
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
        { text: text("Volume label", 22, "Ctrl+F4") },
        { text: text("memory Info", 22, "Alt+F5"), action: () => void memoryInfo() },
        { text: text("Directory sizes", 22, "Alt+F6"), action: onFiles(directorySizes) },
        { text: text("Find file", 22, "Alt+F7"), action: () => void findFile() },
        { text: text("find dUplicates...", 22, "#duplicates"), action: onFiles(() => void findDuplicates()) },
        { text: text("all files Below", 22, "Ctrl+b"), checked: Boolean(activePanel().results?.reload), action: onFiles(() => void branchView(activePanel())) },
        { text: text("favoRites...", 22, "Ctrl+d"), action: () => void favorites() },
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
        { text: " advanced Options..." },
        { text: text(" eXtension file edit...", 20, "#extensions"), action: () => void editConfigFile("vc.ext", EXTENSION_TEMPLATE) },
        isSingle() ? { text: " change passWord...", action: () => void (location.href = fileURL("password")) } : { text: " Viewers..." },
        { text: " Editors..." },
        null,
        { text: " Auto menus", checked: state.autoMenus, action: toggleSetting("autoMenus") },
        { text: " Path prompt", checked: state.pathPrompt, action: toggleSetting("pathPrompt") },
        { text: text(" Key bar", 20, "#keyBar"), checked: state.keyBar, action: toggleSetting("keyBar") },
        { text: text(" Full screen", 20, "#fullScreen"), checked: state.fullScreen, action: toggleSetting("fullScreen") },
        { text: text(` more characTers${state.dense ? ` ${DENSITIES[state.dense]}x` : ""}`, 20, "#dense"), checked: state.dense > 0, action: nextDensity },
        { text: " auto Directory sizes", checked: state.autoSizes, action: toggleSetting("autoSizes") },
        { text: " View images, videos...", checked: state.viewImages, action: toggleSetting("viewImages") },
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

// ------------------------------------------------------------------ Képernyő

const promptRow = () => screen.rows - (state.keyBar ? 2 : 1);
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
  if (quitted) {
    terminal.draw(screen, screen.rows);
    screen.cursor(false);
    return;
  }
  if (running?.visible) {
    terminal.draw(screen, screen.rows);
    drawModal(dialog);
    screen.cursor(!dialog || dialog.hasCursor);
    return;
  }
  if (shownMedia) {
    screen.zone(0, 0, screen.cols, screen.rows, () => "");
    shownMedia.draw(screen);
    drawKeyBar(shownMedia.element.paused ? KEY_LABELS.media.with(1, "Play") : KEY_LABELS.media);
    if (overlay instanceof Help) drawModal(overlay);
    drawModal(dialog);
    screen.cursor(Boolean(dialog?.hasCursor));
    return;
  }
  if (shownDiff) {
    screen.zone(0, 0, screen.cols, screen.rows, () => "");
    shownDiff.view.draw(screen);
    const { view } = shownDiff;
    const usable = [true, view.isText, true, view.canUndo, view.canTake(1), view.canTake(0), true, true, view.modified(0) || view.modified(1), true];
    drawKeyBar(KEY_LABELS.diff.map((label, i) => (!usable[i] ? "" : i === 1 && view.ignoreSpace ? "ShowSp" : label)));
    if (overlay instanceof Help) drawModal(overlay);
    drawModal(dialog);
    screen.cursor(Boolean(dialog?.hasCursor));
    return;
  }
  if (shownImage || shownPdf) {
    screen.zone(0, 0, screen.cols, screen.rows, (mouse) => (mouse.kind === "wheel" && shownPdf ? (mouse.wheel > 0 ? "ArrowDown" : "ArrowUp") : ""));
    if (shownPdf) drawPdfView();
    else drawImageView();
    if (overlay instanceof Form || overlay instanceof Help) drawModal(overlay);
    drawModal(dialog);
    screen.cursor(dialog ? dialog.hasCursor : Boolean(overlay?.hasCursor));
    return;
  }
  if (editor) {
    editor.drawStatus(screen);
    editor.draw(screen, 0, 1, screen.cols, screen.rows - 2);
    drawKeyBar(dialog || overlay ? KEY_LABELS.modal : barLabels("editor", { plain: KEY_LABELS.edit, shift: KEY_LABELS.editShift }));
    drawModal(overlay);
    drawModal(dialog);
    screen.cursor(dialog ? dialog.hasCursor : overlay ? overlay.hasCursor : true);
    return;
  }
  if (viewer) {
    viewer.drawStatus(screen);
    viewer.draw(screen, 0, 1, screen.cols, screen.rows - 2);
    const text = viewer.wrap ? KEY_LABELS.wrap : KEY_LABELS.unwrap;
    const labels = viewer.hex ? KEY_LABELS.hex : viewer.document ? text.with(3, "Raw") : text;
    drawKeyBar(dialog || overlay ? KEY_LABELS.modal : barLabels("viewer", { plain: labels, shift: KEY_LABELS.viewShift }));
    drawModal(overlay);
    drawModal(dialog);
    screen.cursor(Boolean(dialog?.hasCursor));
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
  if (state.keyBar) drawKeyBar(dialog || overlay || progress || menu.active ? KEY_LABELS.modal : barLabels("panel", KEY_LABELS));
  drawTasks(promptY);
  if (speed) drawSpeedSearch(width, height);
  if (state.clock) drawClock(screen);

  screen.zone(0, 0, screen.cols, 1, (mouse) => {
    if (isClick(mouse) && panels.some((panel) => panel.visible)) {
      speed = null;
      menu.openAt(mouse.x, mouse.x < width ? 0 : 4);
    }
    return "";
  });
  strips.forEach((strip, i) => {
    if (panels[i].visible) for (const { index, x, text } of strip) screen.zone(i * width + 1 + x, 0, text.length, 1, (mouse) => tabMouse(i, tabs[i][index], mouse));
  });
  if (menu.active) menu.draw(screen);
  drawModal(progress);
  drawModal(overlay);
  drawModal(dialog);
  screen.cursor(dialog ? dialog.hasCursor : overlay ? overlay.hasCursor : speed ? true : !progress && !menu.active);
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
  if (!speed) return;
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
  const shown = speed.text.slice(-12);
  screen.printAt(x + 10, y + 1, shown.padEnd(12));
  screen.goto(x + 10 + shown.length, y + 1);
}

/**
 * Az alsó sor a mostani kiosztás szerint: az eredeti parancs a VC feliratával, az odatett a sajátjával.
 * @param {import("./keys.js").Context} context
 * @param {{ plain: string[], shift: string[], ctrl?: string[], alt?: string[] }} sets
 */
function barLabels(context, sets) {
  const set = sets[modifier] ? modifier : "plain";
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
function drawKeyBar(labels) {
  const count = screen.cols < 100 ? 10 : 12; // 80 oszlopban a tizenkettő felirata nem férne ki
  const y = screen.rows - 1;
  if (!labels[10] && modifier === "plain" && keys.ownerOf("panel", "F11")?.id === "#browser") labels = Object.assign([...labels], { 10: "FulScr" });
  Array.from({ length: count }, (_, i) => labels[i] ?? "").forEach((label, i) => {
    const x = Math.floor((i * screen.cols) / count);
    const width = Math.floor(((i + 1) * screen.cols) / count) - x;
    const number = String(i + 1);
    const last = i === count - 1;
    screen.attr(0x07);
    screen.printAt(x, y, number);
    screen.attr(0x30);
    screen.printAt(x + number.length, y, label.padEnd(width - number.length - (last ? 0 : 1)));
    const prefix = { plain: "", shift: "Shift+", ctrl: "Ctrl+", alt: "Alt+" }[modifier];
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

// ------------------------------------------------------------------ Billentyűk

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

/** Balra-jobbra: Brief nézetben a panelé, máskor a parancssoré. @param {-1 | 1} step */
const sideways = (step) => () => {
  const panel = activePanel();
  if (!panel.visible || panel.kind !== "files" || !panel.brief) commandLine.move(step);
  else if (step < 0) panel.left();
  else panel.right();
};

/** @type {Record<string, (() => void) | undefined>} */
const actions = {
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
  "Ctrl+d": () => (commandLine.text ? commandLine.move(1) : void favorites()),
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
  "Shift+F1": () => { statsBox.hidden = !statsBox.hidden; },
  // Aminek alapból nincs billentyűje.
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
  "#menuFile": () => void editConfigFile("vc.mnu", MENU_TEMPLATE),
  "#extensions": () => void editConfigFile("vc.ext", EXTENSION_TEMPLATE),
  "#configuration": () => void configuration(),
  "#keys": () => void keyboard(),
  "#colors": () => void chooseColors(),
  "#dense": nextDensity,
  "#keyBar": toggleSetting("keyBar"),
  "#fullScreen": toggleSetting("fullScreen"),
  "#hidden": toggleSetting("showHidden"),
  "#tabs": toggleSetting("tabs"),
};

/** @param {KeyboardEvent} event */
function updateModifier(event) {
  const now = event.altKey ? "alt" : event.ctrlKey ? "ctrl" : event.shiftKey ? "shift" : "plain";
  if (now === modifier) return;
  modifier = now;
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

/** Más billentyűre tett másolás és kivágás: a böngésző így is a copy eseményt indítja. @param {string} id */
function copyByKey(id) {
  clipboardKey = id;
  if (!document.execCommand("copy")) void showError("The browser did not allow the copy.");
}

/** Más billentyűre tett beillesztés: a szöveget el lehet kérni, a más programban másolt fájlokat nem. @param {string} id */
async function pasteByKey(id) {
  try {
    if (!navigator.clipboard?.readText) throw new Error("The browser allows this only over HTTPS.");
    const raw = await navigator.clipboard.readText();
    if (!raw && !editor) throw new Error("Files copied in other programs can be pasted only with Ctrl+V.");
    clipboardKey = id;
    pasteText(raw, copiedAs(raw), []);
  } catch (error) {
    await showError("Can't use the clipboard", messageOf(error));
  }
}

/** Az egymás után érkező billentyűk sorban futnak, ha egy ablak lassan (a szerverre várva) dolgozza fel őket. */
let modalQueue = Promise.resolve();

addEventListener("keydown", (event) => {
  updateModifier(event);
  if (event.key === "Alt") event.preventDefault(); // a böngésző menüje ne vigye el a fókuszt
  if (saver.activity() || quitted) { // az ébresztő billentyű nem csinál mást
    event.preventDefault();
    if (quitted && !["Alt", "Control", "Shift"].includes(event.key)) {
      quitted = false;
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
  const pressed = gray && !editor && !viewer ? event.code : altGraph ? event.key : keyName(event);
  if (overlay instanceof KeyboardWindow && overlay.waiting && !dialog) { // most bármi lehet
    event.preventDefault();
    void overlay.take(gray ? event.code : pressed).then(() => screen.invalidate());
    screen.invalidate();
    return;
  }
  const context = editor ? "editor" : viewer ? "viewer" : "panel";
  const custom = keys.isCustom(context, pressed);
  if (event.ctrlKey && event.shiftKey && !editor && !custom) return;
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

  const modal = dialog ?? overlay ?? progress ?? (menu.active ? menu : null);
  clipboardKey = pressed;
  if (running && !dialog) {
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
  if (editor) {
    const name = keys.lookup("editor", pressed);
    if (["Ctrl+c", "Ctrl+x", "Ctrl+v", "Ctrl+Insert", "Shift+Insert", "Shift+Delete"].includes(name)) {
      if (!custom) return; // a vágólap a böngésző copy/cut/paste eseményein át megy, ezeket nem szabad elnyelni
      event.preventDefault();
      if (["Ctrl+v", "Shift+Insert"].includes(name)) void pasteByKey(name);
      else copyByKey(name);
      return;
    }
    const action = editorActions[name];
    const used = action ? (action(), true) : !name || (custom || typed || event.ctrlKey ? editor.key(name) : false);
    if (used || functionKey) event.preventDefault();
    screen.invalidate();
    return;
  }
  if (viewer) {
    const name = keys.lookup("viewer", pressed);
    const viewerName = name === pressed ? (event.ctrlKey ? "Ctrl+" : "") + (event.shiftKey && functionKey ? "Shift+" : "") + event.key : name;
    const action = viewerActions[viewerName];
    action?.();
    if (action || !name || viewer?.key(viewerName) || functionKey) event.preventDefault();
    screen.invalidate();
    return;
  }

  // Gyorskeresés: Alt+betű kezdi, utána a sima betűk is folytatják.
  const filesPanel = activePanel().visible && activePanel().kind === "files";
  const char = [...event.key].length === 1 ? event.key : "";
  if (filesPanel && char && !custom && ((event.altKey && !event.ctrlKey && !altGraph) || (speed && typed))) {
    event.preventDefault();
    if (!speed) activePanel().setNarrow(null); // új keresés: a régi szűrés véget ér
    const text = (speed?.text ?? "") + char;
    if (speedSearch(text)) speed = { text };
    else speed ??= { text: "" };
    screen.invalidate();
    return;
  }
  if (speed) {
    if (event.key === "Backspace") {
      event.preventDefault();
      speed = { text: speed.text.slice(0, -1) };
      speedSearch(speed.text, true);
      screen.invalidate();
      return;
    }
    const toggled = { "Ctrl+a": /** @type {const} */ ("searchAnywhere"), "Ctrl+s": /** @type {const} */ ("searchFilters") }[pressed];
    const step = { ArrowDown: /** @type {const} */ (1), ArrowUp: /** @type {const} */ (-1) }[event.key];
    if (toggled || (step && speed.text && !event.ctrlKey && !event.shiftKey)) {
      event.preventDefault();
      if (toggled) toggleSearch(toggled);
      else if (step) activePanel().findNext({ text: speed.text, anywhere: state.searchAnywhere }, step);
      screen.invalidate();
      return;
    }
    speed = null; // a szűrés megmarad: a parancs a leszűrt fájlokra vonatkozik
    if (event.key === "Escape") {
      activePanel().setNarrow(null);
      event.preventDefault();
      screen.invalidate();
      return;
    }
  }

  // A Tree panel a saját billentyűit kezeli, és a másik panel követi.
  const panel = activePanel();
  if (panel.visible && panel.kind === "tree" && panel.tree && !commandLine.text) {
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
  if (inQuickView && !event.altKey && quick.viewer?.key(viewName)) {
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

/** Az utolsó billentyű: a vágólap eseményeiből nem derül ki, melyik indította. */
let clipboardKey = "";
addEventListener("paste", (event) => {
  if (pasteText(event.clipboardData?.getData("text") ?? "", copiedId(event), pastedFiles(event))) event.preventDefault();
});

/** @param {string} raw @param {string} id a Commanderben másolt fájloké @param {FileSystemHandle[]} files @returns {boolean} a miénk volt-e */
function pasteText(raw, id, files) {
  if (editor && !dialog && !overlay) {
    editor.insert(raw);
    screen.invalidate();
    return true;
  }
  const text = raw.trim().replace(/\s*[\r\n]+\s*/g, " ");
  let used = false;
  if (running || menu.active || progress || (viewer && !dialog)) return false;
  if (dialog) for (const char of text) dialog.key(char);
  else if (overlay?.paste) overlay.paste(text);
  else if (!overlay) {
    const panel = activePanel();
    // Shift+Ins, vagy ha már van valami a parancssorban: szöveg kell.
    if (panel.visible && panel.kind === "files" && !commandLine.text && clipboardKey !== "Shift+Insert") {
      used = true;
      void pasteFiles(panel, id, files, text);
    } else commandLine.insert(text);
  }
  screen.invalidate();
  return used;
}
for (const type of /** @type {const} */ (["copy", "cut"])) {
  addEventListener(type, (event) => {
    const cut = type === "cut" || ["Ctrl+x", "Shift+Delete"].includes(clipboardKey);
    if (!editor && !busy() && !speed) return copyFiles(event, cut);
    if (!editor || dialog || overlay) return;
    const text = cut ? editor.cut() : editor.selectedText;
    if (!text) return;
    event.preventDefault();
    event.clipboardData?.setData("text/plain", text);
    screen.invalidate();
  });
}
// Fájlok behúzása a gépről: a panelbe, amelyik fölött elengedték, a szokásos másolással.
/** @param {DragEvent} event */
const carriesFiles = (event) => Boolean(event.dataTransfer?.types.includes("Files"));
const busy = () => Boolean(running || dialog || overlay || progress || viewer || editor || menu.active);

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

/** @param {Panel} panel @param {Promise<(FileSystemHandle | null)[]>} handles */
async function dropFiles(panel, handles) {
  if (panel.path === TEMP) return void showResultsOnly();
  try {
    const { path, found } = await setDropped(/** @type {FileSystemHandle[]} */ ((await handles).filter(Boolean)));
    if (!found.length) return;
    const items = droppedItems(found);
    state.active = panels.indexOf(panel);
    screen.invalidate();
    const result = await perform(panel, false, (hooks) => copyOrMove(hooks, "copy", path, items, panel.path).finally(() => forgetDropped(path)));
    if (result) await refresh(panel, result.done ? baseName(items[0].fullName) : panel.currentItem?.fullName);
  } catch (error) {
    await showError("Can't copy the dropped files", messageOf(error));
  }
}

addEventListener("beforeunload", (event) => {
  // Az oldal bezárása a futó parancsot és másolást is leállítja, a szerkesztett szöveg pedig elveszne.
  if (running || progress || tasks.active || editor?.modified || [0, 1].some((side) => shownDiff?.view.modified(side))) event.preventDefault();
});
addEventListener("keyup", updateModifier);

// ------------------------------------------------------------------ Egér

/** A pixelpontosan mozgó, áttetsző négyzet; a cellájának a hátterét a Screen színezi. */
const pointer = document.createElement("div");
pointer.id = "pointer";
pointer.hidden = true;
document.body.append(pointer);
/** Ahol a gombot lenyomták: a felengedésig oda megy minden. @type {import("./screen.js").Zone | null} */
let grabbed = null;
let lastDown = { x: -1, y: -1 };
let wheelRest = 0;
/** Jobb gombbal húzva mind ilyen lesz. */
let marking = true;

/** @param {MouseEvent} event */
function movePointer(event) {
  const { width, height } = screen.cellBox(0, 0, 1, 1);
  pointer.hidden = false;
  Object.assign(pointer.style, { width: `${width}px`, height: `${height}px`, transform: `translate(${event.clientX - width / 2}px, ${event.clientY - height / 2}px)` });
  screen.mouse(screen.cellAt(event.clientX, event.clientY));
}

/** A lenyomott billentyűvel egyenértékű; így az egér mindenhol ugyanazt teheti, amit a billentyűzet. @param {string} name */
function press(name) {
  const [, modifiers, key] = /** @type {RegExpExecArray} */ (/^((?:Ctrl\+|Alt\+|Shift\+)*)(.+)$/s.exec(name));
  dispatchEvent(new KeyboardEvent("keydown", {
    key, code: key, cancelable: true, ctrlKey: modifiers.includes("Ctrl"), altKey: modifiers.includes("Alt"), shiftKey: modifiers.includes("Shift"),
  }));
}

/** @param {"down" | "drag" | "up" | "wheel"} kind @param {MouseEvent} event @param {number} [wheel] */
function useMouse(kind, event, wheel = 0) {
  if (running && !dialog && (kind !== "wheel" || running.visible)) return;
  const { x, y } = screen.cellAt(event.clientX, event.clientY);
  const double = kind === "down" && event.detail > 0 && event.detail % 2 === 0 && x === lastDown.x && y === lastDown.y;
  if (kind === "down") lastDown = { x, y };
  /** @type {import("./screen.js").Mouse} */
  const mouse = { kind, x, y, double, wheel, shift: event.shiftKey, button: kind === "drag" ? (event.buttons & 2 ? 2 : 0) : event.button };
  let key = /** @type {string | void} */ (undefined);
  if (kind === "drag" || kind === "up") key = grabbed?.(mouse);
  else {
    for (const act of screen.zonesAt(x, y)) {
      if (kind === "down") grabbed = act;
      key = act(mouse);
      if (key !== undefined) break;
    }
  }
  if (key) press(key);
  screen.invalidate();
}

/** Kattintás egy fülre: előveszi; a középső gomb bezárja. @param {number} side @param {Panel} panel @param {import("./screen.js").Mouse} mouse */
function tabMouse(side, panel, mouse) {
  if (mouse.kind !== "down" || mouse.button === 2) return "";
  if (mouse.button === 1) closeTab(panel);
  else {
    state.active = side;
    showTab(side, panel);
  }
  return "";
}

/** @param {Panel} panel @param {import("./screen.js").Mouse} mouse */
function panelMouse(panel, mouse) {
  const { kind, x, y, button } = mouse;
  if (kind === "wheel") {
    if (panel.kind === "files") panel.scrollBy(mouse.wheel);
    else if (panel.kind === "tree") followTree(panel);
    return "";
  }
  if (kind === "up" || button === 1) return "";
  if (kind === "down") {
    speed = null;
    state.active = panels.indexOf(panel);
    if (panel.kind === "tree") followTree(panel);
    if (panel.kind === "files" && !panel.brief && y === 1 && button === 0) setSort(panel, /** @type {const} */ (["name", "size", "time", "time"])[panel.columnAt(x)]);
  }
  const index = panel.indexAt(x, y);
  if (index >= 0) {
    if (button === 2) {
      if (kind === "down") marking = !panel.items[index].selected;
      panel.mark(index, marking);
    }
    panel.current = index;
    if (mouse.double && button === 0) void enter();
  }
  saveState();
  return "";
}

addEventListener("mousemove", (event) => {
  if (saver.activity()) screen.invalidate();
  movePointer(event);
  if (event.buttons && grabbed) useMouse("drag", event);
});
addEventListener("mousedown", (event) => {
  if (event.target instanceof HTMLAnchorElement) return;
  event.preventDefault();
  window.focus();
  movePointer(event);
  if (saver.activity() || quitted) { // mint az ébresztő billentyű
    if (quitted) {
      quitted = false;
      terminal.reset();
    }
    screen.invalidate();
    return;
  }
  useMouse("down", event);
});
addEventListener("mouseup", (event) => {
  if (grabbed) useMouse("up", event);
  grabbed = null;
});
addEventListener("wheel", (event) => {
  if (event.ctrlKey) return; // a böngésző nagyítása
  event.preventDefault();
  if (saver.activity() || quitted) return;
  wheelRest += event.deltaMode ? event.deltaY : event.deltaY / 33;
  const lines = Math.trunc(wheelRest);
  wheelRest -= lines;
  if (lines) useMouse("wheel", event, lines);
}, { passive: false });
addEventListener("contextmenu", (event) => {
  if (!(event.target instanceof HTMLAnchorElement)) event.preventDefault();
});
document.documentElement.addEventListener("mouseleave", () => {
  pointer.hidden = true;
  screen.mouse(null);
});
addEventListener("blur", () => {
  modifier = "plain";
  screen.invalidate();
});

// ------------------------------------------------------------------ Állapot

function loadState() {
  let saved;
  try {
    saved = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}") ?? {};
  } catch {
    saved = {};
  }
  keys.load(saved.keys);
  /** @returns {Record<string, Record<string, any>>} */
  const presets = (/** @type {"find" | "rename"} */ kind) =>
    Object.fromEntries(Object.entries(saved.presets?.[kind] ?? {}).filter(([, values]) => values && typeof values === "object"));
  /** @type {{ name: string, path: string }[]} */
  const favorites = (Array.isArray(saved.favorites) ? saved.favorites : [])
    .filter((/** @type {any} */ item) => typeof item?.name === "string" && typeof item.path === "string")
    .map((/** @type {any} */ { name, path }) => ({ name, path }));
  const settings = {
    favorites,
    presets: { find: presets("find"), rename: presets("rename") },
    active: saved.active === 1 ? 1 : 0,
    mode: MODES[saved.mode] ? Number(saved.mode) : 0,
    keyBar: saved.keyBar !== false,
    miniStatus: saved.miniStatus !== false,
    clock: saved.clock === true,
    blank: BLANK_DELAYS.includes(saved.blank) ? Number(saved.blank) : 5,
    pathPrompt: saved.pathPrompt !== false,
    fullScreen: saved.fullScreen !== false,
    autoSizes: saved.autoSizes === true,
    viewImages: saved.viewImages !== false,
    autoMenus: saved.autoMenus === true,
    showHidden: saved.showHidden !== false,
    insertDown: saved.insertDown !== false,
    autoTree: saved.autoTree !== false,
    autoSave: saved.autoSave !== false,
    dense: [0, 1, 2].includes(saved.dense) ? Number(saved.dense) : saved.dense === true ? 2 : 0, // a 0.18-ig csak ki- és bekapcsolva volt
    colors: SCHEMES.some(({ id }) => id === saved.colors) ? String(saved.colors) : SCHEMES[0].id,
    searchAnywhere: saved.searchAnywhere !== false,
    searchFilters: saved.searchFilters !== false,
    tabs: saved.tabs !== false,
    trash: saved.trash !== false,
  };
  const load = (/** @type {Panel} */ panel, /** @type {any} */ from) => {
    if (typeof from.path === "string") panel.path = from.path;
    panel.brief = from.brief === true;
    if (SORTS.includes(from.sort)) panel.sort = from.sort;
    if (["all", "exec", "custom"].includes(from.filter?.mode) && typeof from.filter.mask === "string") panel.filter = from.filter;
    panel.showHidden = settings.showHidden;
    return panel;
  };
  panels.forEach((panel, i) => {
    const from = saved.panels?.[i] ?? { path: saved.paths?.[i] };
    load(panel, from);
    const others = (Array.isArray(from.tabs) ? from.tabs : []).filter((/** @type {any} */ tab) => typeof tab?.path === "string").slice(0, MAX_TABS);
    // A többi fül csak akkor töltődik be, amikor előveszik.
    if (others[from.tab]) tabs[i] = others.map((/** @type {any} */ tab, /** @type {number} */ at) => (at === from.tab ? panel : load(new Panel(), tab)));
    panel.kind = ["info", "view", "tree"].includes(from.kind) ? from.kind : "files";
    panel.visible = from.visible !== false;
  });
  return settings;
}

/** @param {boolean} [everything] kérésre akkor is, ha az automatikus mentés ki van kapcsolva */
function saveState(everything = state.autoSave) {
  const saved = panels.map((panel, i) => {
    const { path, brief, kind, visible, sort, filter } = panel;
    const others = tabs[i].length < 2 ? {} : { tab: tabs[i].indexOf(panel), tabs: tabs[i].map((tab) => ({ path: tab.path, brief: tab.brief, sort: tab.sort, filter: tab.filter })) };
    return { path, brief, kind, visible, sort, filter, ...others };
  });
  let setup = { ...state, panels: saved, keys: keys.save() };
  if (!everything) { // a külön elmentett dolgok (kedvencek, sablonok, billentyűk) és maga a kapcsoló ilyenkor is megmaradnak
    const { favorites, presets, autoSave } = state;
    setup = { ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"), favorites, presets, autoSave, keys: setup.keys };
  }
  const text = JSON.stringify(setup);
  if (text === localStorage.getItem(STORAGE_KEY)) return;
  localStorage.setItem(STORAGE_KEY, text);
  if (!state.autoSave || !configDir) return;
  // A szerverre is, hogy egy új böngésző ezzel induljon; nem minden lépésnél, és ha nem megy, a böngészőben akkor is megvan.
  clearTimeout(setupTimer);
  setupTimer = setTimeout(() => {
    saveFile(`${configDir}/setup.json`, new TextEncoder().encode(localStorage.getItem(STORAGE_KEY) ?? "{}"), "", "", true).catch(() => {});
  }, SETUP_SAVE_MS);
}

// A saját fájlok helye; ha ebben a böngészőben még nincs beállítás, a szerverre mentettet használjuk.
try {
  const setup = await call({ action: "setup" });
  configDir = setup.config;
  server.readOnly = setup.readonly === true;
  server.fixed = setup.fixed === true;
  server.demo = setup.demo === true;
  server.start = setup.start ?? "/";
  if (!localStorage.getItem(STORAGE_KEY)) {
    const text = await readConfigFile("setup.json");
    if (text) {
      localStorage.setItem(STORAGE_KEY, text);
      location.reload();
    }
    for (const panel of panels) panel.path = server.start;
  }
} catch {
  // Enélkül is működik, csak a menü- és kiterjesztésfájl nem.
}

// Ha egy hálózati kapcsolat bejelentkezést kér (induláskor is), megkérdezzük; ha elveti, a panel a szerverre lép.
networkHooks.login = async (site) => {
  if (dialog || overlay || progress || menu.active) return false; // épp mással foglalkozik
  return (await connectSite(site)) !== null;
};
// Jelszavas archívum; másolás közben is jöhet, akkor a folyamatjelző fölé kerül.
passwordHooks.apart = (signal) => Boolean(tasks.of(signal)?.background);
passwordHooks.ask = async (archive, wrong, signal) => {
  const task = tasks.of(signal);
  if (task?.background) return task.hold([wrong ? "Wrong password, try again." : "This archive has a password:", archive], () => askPassword(archive, wrong));
  return dialog || overlay || menu.active ? null : askPassword(archive, wrong);
};

/** @param {string} archive @param {boolean} wrong @returns {Promise<string | null>} */
async function askPassword(archive, wrong) {
  const form = await askForm({
    title: " Password ",
    rows: [
      ...(wrong ? [[{ type: /** @type {const} */ ("label"), text: "Wrong password, try again.", bright: true }]] : []),
      [{ type: "label", text: "The password of the archive" }],
      [{ type: "label", text: shorten(archive, 60), bright: true }],
      [{ type: "input", name: "password", value: "", width: 40, secret: true }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Ok ]", id: "ok" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  return form && form.id !== "cancel" ? String(form.values.password ?? "") || null : null;
}
await Promise.all(panels.map(async (panel) => {
  const { path } = panel;
  if (!(await open(panel, path)) && path !== server.start) await open(panel, server.start); // a mentett mappa azóta eltűnt
}));
for (const panel of panels) if (panel.kind === "tree") void setTree(panel);
fetchDrives().catch(() => {});
if (state.autoMenus) void userMenu();
else offerHelperUpdate().catch(() => {});
setInterval(() => offerHelperUpdate().catch(() => {}), 6 * 3600 * 1000); // a sokáig nyitva hagyott oldal is szól
