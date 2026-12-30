// @ts-check
import { saveFile, server } from "./api.js";
import { SCHEMES } from "./colors.js";
import { CommandLine } from "./commandline.js";
import { Dialog } from "./dialog.js";
import { Form } from "./form.js";
import { highlight } from "./highlight.js";
import { KeyMap, keyText } from "./keys.js";
import { Panel, VIEWS } from "./panel.js";
import { Saver } from "./saver.js";
import { Screen } from "./screen.js";
import { syntax } from "./syntax.js";
import { MAX_TABS } from "./tabs.js";
import { Tasks } from "./tasks.js";
import { Terminal } from "./terminal.js";
import { shorten } from "./text.js";
/*
 * Ami mindenhol kell: a panelek, a képernyő, a beállítások, és a kérdések ablakai. Az app a közös, változó állapot: ami épp a
 * képernyőn van. Ez a modul egyik társát sem hívja, így elsőként készül el.
 */

/** @typedef {import("./files.js").Sort} Sort */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {{ pid: number, stops: number, halted?: boolean, visible: boolean, path: string }} Job halted: kérték, hogy a többi már ne induljon el */
/** @typedef {{ key: (key: string) => void | Promise<void>, draw: (screen: Screen) => void, hasCursor: boolean, stays?: boolean, paste?: (text: string) => void }} Overlay */

const FONT = '"Victor Mono"';
export const STORAGE_KEY = "commander";
export const SHOW_OUTPUT_MS = 150;
/** @type {[number, number | "auto"][]} */
export const MODES = [[160, "auto"], [80, 25], [160, 25]];
/** @type {Sort[]} */
const SORTS = ["name", "ext", "time", "size", "unsorted"];
export const BLANK_DELAYS = [0, 1, 5, 10, 30];

// A betűknek a karakterképek elkészítése előtt be kell töltődniük (latin, ő, cirill, görög).
await document.fonts.load(`100 16px ${FONT}`, "aőжα");

export const canvas = /** @type {HTMLCanvasElement} */ (document.getElementById("screen"));
export const statsBox = /** @type {HTMLElement} */ (document.getElementById("stats"));

export const panels = [new Panel(), new Panel()];
/** A két oldal fülei; amelyik látszik (panels[i]), mindig köztük van. */
export const tabs = [[panels[0]], [panels[1]]];
export const keys = new KeyMap();
export const state = loadState();
export const screen = new Screen(canvas, {
  cols: MODES[state.mode][0], rows: MODES[state.mode][1], step: state.dense, fontFamily: `${FONT}, monospace`, fontWeight: 100,
});
screen.setColors(colorsOf(state.colors));
export const terminal = new Terminal();
export const commandLine = new CommandLine();
export const saver = new Saver(() => screen.invalidate());
saver.minutes = state.blank;
syntax.on = state.syntax;
highlight.on = state.highlight;
saver.activity(); // a konstruktor még az alapértelmezett idővel indította

/** Ami épp a képernyőn van, és amit több modul is változtat. */
export const app = {
  /** A futó parancs. Csak kis késéssel tűnnek el a panelek, hogy egy gyors cd-től ne villanjon a képernyő. */
  running: /** @type {Job | null} */ (null),
  dialog: /** @type {Dialog | null} */ (null),
  /** Több mezős ablak, súgó, fa, keresés: amíg látszik, minden billentyű az övé. */
  overlay: /** @type {Overlay | null} */ (null),
  /** A futó másolás vagy törlés ablaka. */
  progress: /** @type {Dialog | null} */ (null),
  /** F3: a teljes képernyős nézőke. */
  viewer: /** @type {import("./viewer.js").Viewer | null} */ (null),
  /** F4: a szerkesztő. */
  editor: /** @type {import("./editor.js").Editor | null} */ (null),
  /** F3 egy képen: a kép az egész képernyőn. Közben ez az overlay. */
  shownImage: /** @type {{ path: string, url: string, width: number, height: number, error: string, controller: AbortController } | null} */ (null),
  /** F3 egy PDF-en: az egész képernyőn; közben ez az overlay. A modul csak akkor töltődik be, ha kell. */
  shownPdf: /** @type {import("./pdf.js").PdfView | null} */ (null),
  /** F3 egy videón vagy hangfájlon: a lejátszó; közben ez az overlay. */
  shownMedia: /** @type {import("./media.js").MediaView | null} */ (null),
  /** Két fájl egymás mellett; közben ez az overlay. */
  shownDiff: /** @type {{ view: import("./differ.js").DiffView, save: () => Promise<boolean>, close: () => void } | null} */ (null),
  /** Alt+betű: gyorskeresés a panelen. */
  speed: /** @type {{ text: string } | null} */ (null),
  /** F10 után: a képernyő a parancsok kimenetét mutatja, és egy billentyűre újraindul. */
  quitted: false,
  searchText: "",
  modifier: /** @type {"plain" | "shift" | "ctrl" | "alt"} */ ("plain"),
  /** Ahol a szerveren a Commander saját fájljai vannak. */
  configDir: "",
  /** Az utolsó billentyű: a vágólap eseményeiből nem derül ki, melyik indította. */
  clipboardKey: "",
};
let setupTimer = 0;
const SETUP_SAVE_MS = 3000;

export const activePanel = () => panels[state.active];
export const otherPanel = (panel = activePanel()) => panels[0] === panel ? panels[1] : panels[0];

// ------------------------------------------------------------------ Ablakok

/** @param {import("./dialog.js").Options} options @returns {Promise<import("./dialog.js").Result | null>} */
export function ask(options) {
  return new Promise((resolve) => {
    const show = () => {
      app.dialog = new Dialog(options, (result) => {
        app.dialog = null;
        waitingDialogs.shift()?.();
        resolve(result);
      });
      screen.invalidate();
    };
    if (app.dialog) waitingDialogs.push(show); // egy háttérben futó művelet hibája ne tüntesse el, amire épp válaszolnak
    else show();
  });
}

/** @type {(() => void)[]} */
const waitingDialogs = [];

/** @param {string[]} text */
export const showError = (...text) => ask({ title: " Error ", text: text.map((line) => shorten(line, 70)), buttons: [" Ok "], error: true });

export const showReadOnly = () => (server.fixed
  ? showError("This copy of the Commander only reads the server's files:", "it has no password of its own. commander.php can do everything.")
  : showError("The server is read-only.", 'It can be turned off in the menu: Options, "read-only server".'));

/** @param {unknown} error */
export const messageOf = (error) => /** @type {Error} */ (error).message;

/** @param {import("./form.js").FormOptions} options @returns {Promise<import("./form.js").FormResult | null>} */
export function askForm(options) {
  return new Promise((resolve) => {
    const under = app.overlay?.stays ? app.overlay : null; // a PDF jelszavát fölötte kérjük
    app.overlay = new Form(options, (result) => {
      app.overlay = under;
      resolve(result);
      screen.invalidate();
    });
    screen.invalidate();
  });
}

/** @type {import("./operations.js").Ui} */
export const ui = {
  ask,
  askForm,
  progress(next) {
    app.progress = next;
    screen.invalidate();
  },
};

/** A háttérbe küldött műveletek. */
export const tasks = new Tasks(ui, () => screen.invalidate());

// ------------------------------------------------------------------ Szinkronizálás

/**
 * Hosszabb munka egy Esc-re megszakítható ablakkal. @template T @param {string} title
 * @param {(say: (...text: string[]) => void, signal: AbortSignal) => Promise<T>} work @returns {Promise<T | null>} null, ha megszakították
 */
export async function withProgress(title, work) {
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

// ------------------------------------------------------------------ PDF

/** @param {string} id */
export function colorsOf(id) {
  return (SCHEMES.find((scheme) => scheme.id === id) ?? SCHEMES[0]).papers;
}

// ------------------------------------------------------------------ Beállítások

/** Egy parancs mostani billentyűje a szövegekbe. @param {string} id */
export const keyFor = (id) => keyText(keys.keyOf("panel", id)) || "F9";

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
    syntax: saved.syntax !== false,
    highlight: saved.highlight !== false,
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
    panel.view = VIEWS.includes(from.view) ? from.view : from.brief === true ? "brief" : "full"; // a 0.33-ig csak a brief volt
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
export function saveState(everything = state.autoSave) {
  const saved = panels.map((panel, i) => {
    const { path, view, kind, visible, sort, filter } = panel;
    const others = tabs[i].length < 2 ? {} : { tab: tabs[i].indexOf(panel), tabs: tabs[i].map((tab) => ({ path: tab.path, view: tab.view, sort: tab.sort, filter: tab.filter })) };
    return { path, view, kind, visible, sort, filter, ...others };
  });
  let setup = { ...state, panels: saved, keys: keys.save() };
  if (!everything) { // a külön elmentett dolgok (kedvencek, sablonok, billentyűk) és maga a kapcsoló ilyenkor is megmaradnak
    const { favorites, presets, autoSave } = state;
    setup = { ...JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"), favorites, presets, autoSave, keys: setup.keys };
  }
  const text = JSON.stringify(setup);
  if (text === localStorage.getItem(STORAGE_KEY)) return;
  localStorage.setItem(STORAGE_KEY, text);
  if (!state.autoSave || !app.configDir) return;
  // A szerverre is, hogy egy új böngésző ezzel induljon; nem minden lépésnél, és ha nem megy, a böngészőben akkor is megvan.
  clearTimeout(setupTimer);
  setupTimer = setTimeout(() => {
    saveFile(`${app.configDir}/setup.json`, new TextEncoder().encode(localStorage.getItem(STORAGE_KEY) ?? "{}"), "", "", true).catch(() => {});
  }, SETUP_SAVE_MS);
}
