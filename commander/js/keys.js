// @ts-check
/**
 * Az átállítható billentyűk. Minden parancsnak az első alapbillentyűje az azonosítója; a program többi része csak ezt
 * látja, a lenyomott billentyűt a KeyMap fordítja le rá. Aminek a VC-ben nem volt billentyűje, annak az azonosítója #-tel
 * kezdődik. Egy parancsnak több billentyűje is lehet: az első látszik a menükben.
 * @typedef {"panel" | "viewer" | "editor"} Context
 * @typedef {{ id: string, label: string, short: string }} Command short: az alsó sorban, legfeljebb 6 betű
 * @typedef {Partial<Record<Context, Record<string, string | string[]>>>} SavedKeys csak az átállítottak; "" vagy [] = nincs billentyűje
 */

/** @type {Record<Context, string>} */
export const CONTEXTS = { panel: "Panels and command line", viewer: "Viewer", editor: "Editor" };

/** @param {[id: string, label: string, short?: string][]} rows @returns {Command[]} */
const list = (rows) => rows.map(([id, label, short = ""]) => ({ id, label, short }));

/** @type {Record<Context, Command[]>} */
export const COMMANDS = {
  panel: list([
    ["F1", "Help", "Help"], ["F2", "User menu", "Menu"], ["F3", "View", "View"], ["F4", "Edit", "Edit"], ["Shift+F4", "Edit a new file", "Edit"],
    ["F5", "Copy", "Copy"], ["Shift+F5", "Pack files", "Pack"], ["F6", "Rename or move", "RenMov"], ["Ctrl+F5", "Copy the file under the cursor", "Copy"], ["Ctrl+F6", "Rename the file under the cursor", "Rename"], ["Shift+F6", "Rename in place", "Rename"], ["Ctrl+F8", "Delete the file under the cursor", "Delete"],
    ["Ctrl+m", "Multi-rename", "MulRen"], ["F7", "Make directory", "Mkdir"], ["F8", "Delete", "Delete"], ["Ctrl+a", "File attributes", "Attrib"], ["Ctrl+g", "Execute on each file", "ExEach"], ["#share", "Download or upload link", "Link"], ["#checksums", "Checksums", "ChkSum"],
    ["F9", "Menu", "PullDn"], ["#palette", "Look for a command", "FndMnu"], ["F10", "Quit", "Quit"], ["Tab", "Other panel", "Other"],
    ["Ctrl+ArrowUp", "New tab", "NewTab"], ["Ctrl+ArrowDown", "Close the tab", "ClsTab"], ["Ctrl+ArrowLeft", "Previous tab", "PrvTab"], ["Ctrl+ArrowRight", "Next tab", "NxtTab"],
    ["Ctrl+PageUp", "Parent directory", "Parent"], ["Ctrl+PageDown", "Open the archive or directory", "Open"],
    ["Insert", "Select or unselect the file", "Select"], ["NumpadAdd", "Select group", "SelGrp"], ["NumpadSubtract", "Unselect group", "UnsGrp"],
    ["NumpadMultiply", "Invert group", "Invert"], ["NumpadDivide", "Restore selection", "Restor"],
    ["Ctrl+r", "Re-read the panel", "ReRead"], ["Ctrl+f", "Filter", "Filter"], ["Ctrl+q", "Quick view", "QView"], ["Ctrl+l", "Info panel", "Info"],
    ["Ctrl+b", "All files below", "Below"], ["Ctrl+u", "Swap panels", "Swap"], ["Ctrl+o", "Both panels on/off", "Panels"],
    ["Ctrl+p", "Other panel on/off", "OthPan"], ["Ctrl+F1", "Left panel on/off", "Left"], ["Ctrl+F2", "Right panel on/off", "Right"],
    ["Alt+F1", "Drive of the left panel", "Left"], ["Alt+F2", "Drive of the right panel", "Right"], ["Alt+F5", "Memory info", "Memory"],
    ["#label", "Volume label", "Label"], ["Alt+F6", "Directory sizes", "DirSiz"], ["Alt+F7", "Find file", "Find"], ["Alt+F8", "Command history", "Histry"],
    ["Alt+F9", "Screen size", "EGA Ln"], ["Alt+F10", "Directory tree", "Tree"], ["Alt+F12", "Recent directories", "Recent"], ["Shift+F9", "Save setup", "SavSet"],
    ["Ctrl+c", "Copy the files to the clipboard", "ClCopy"], ["Ctrl+x", "Cut the files; next command", "ClCut"], ["Ctrl+v", "Paste files or text", "Paste"],
    ["Ctrl+Insert", "File names to the clipboard", "Names"], ["Shift+Insert", "Paste text into the command line", "PasTxt"],
    ["Ctrl+Enter", "File name into the command line", "InsNam"], ["Ctrl+e", "Previous command", "PrvCmd"], ["Ctrl+y", "Clear the command line", "Clear"],
    ["Ctrl+s", "Command line: left", "Left"], ["Ctrl+d", "Favorites; command line: right", "Favor"], ["Shift+F1", "Drawing statistics", "Stats"],
    ["#browser", "Full screen", "FulScr"], ["#dense", "More characters: 1.5x, 2x", "Dense"], ["#colors", "Colors", "Colors"], ["#compare", "Compare directories", "CmpDir"], ["#sync", "Synchronize directories", "Sync"], ["#diff", "Compare two files", "Compar"], ["#trash", "Trash", "Trash"], ["#jobs", "Background jobs", "Jobs"], ["#temp", "Temporary panel", "TmpPan"], ["#toTemp", "Add to the temporary panel", "AddTmp"], ["#duplicates", "Find duplicates", "Duplic"],
    ["#copies", "Select copies", "Copies"], ["#fullNames", "Full paths to the clipboard", "Paths"], ["#explorer", "Copy files for Explorer", "Explor"],
    ["#phone", "Phone clipboard", "Phone"], ["#helper", "Download the helper program", "Helper"], ["#menuFile", "Menu file edit", "MnuFil"], ["#extensions", "Extension file edit", "ExtFil"],
    ["#configuration", "Configuration", "Config"], ["#keys", "Keyboard", "Keys"], ["#keyBar", "Key bar on/off", "KeyBar"],
    ["#fullScreen", "Full height panels on/off", "Height"], ["#hidden", "Hidden files on/off", "Hidden"], ["#highlight", "Colors by file type on/off", "HiLite"], ["#tabs", "Directory tabs on/off", "Tabs"],
  ]),
  viewer: list([
    ["F1", "Help", "Help"], ["F2", "Wrap on/off", "Wrap"], ["F3", "Quit", "Quit"], ["F4", "Hex on/off", "Hex"],
    ["F7", "Search", "Search"], ["Shift+F7", "Search again", "Search"], ["Ctrl+ArrowLeft", "40 columns left"], ["Ctrl+ArrowRight", "40 columns right"],
  ]),
  editor: list([
    ["F1", "Help", "Help"], ["F2", "Save", "Save"], ["Shift+F2", "Save as", "Save.."], ["F10", "Quit", "Quit"], ["Shift+F10", "Save and quit", "Q&Save"],
    ["F7", "Search", "Search"], ["Shift+F7", "Search again", "Search"], ["Ctrl+h", "Replace", "Replac"],
    ["Ctrl+c", "Copy", "Copy"], ["Ctrl+x", "Cut", "Cut"], ["Ctrl+v", "Paste", "Paste"],
    ["Ctrl+a", "Select all", "SelAll"], ["Ctrl+z", "Undo", "Undo"], ["Ctrl+Shift+z", "Redo", "Redo"],
    ["Ctrl+y", "Delete the line", "DelLin"], ["Ctrl+k", "Delete to the end of the line", "DelEnd"],
    ["Ctrl+Delete", "Delete the word", "DelWrd"],
    ["Ctrl+Backspace", "Delete the word to the left", "DelLft"], ["Ctrl+g", "Delete the character", "DelChr"],
    ["Ctrl+ArrowLeft", "Previous word"], ["Ctrl+ArrowRight", "Next word"], ["Ctrl+Home", "Beginning of the file"], ["Ctrl+End", "End of the file"],
    ["Insert", "Insert or overwrite"],
  ]),
};

/** Kétszer egymás után csak a Shift; a typing.js teszi billentyűvé. */
export const DOUBLE_SHIFT = "Shift Shift";

/**
 * Az alapbillentyűk, ahol nem maga az azonosító az egyetlen. A # nélkülieknél az első mindig az azonosító. A böngésző az F11-et
 * maga is érti, az ezért nem lehet azonosító.
 * @type {Record<Context, Record<string, string[]>>}
 */
const DEFAULTS = {
  panel: {
    "#browser": ["F11"], "#dense": ["Shift+F11"], "#sync": ["F12"], "#diff": ["Shift+F3"], "#trash": ["Shift+F8"], "#jobs": ["Shift+F2"], "#share": ["Ctrl+k"],
    "#palette": [DOUBLE_SHIFT, "Ctrl+F9"], "#colors": ["Ctrl+F11"], "#configuration": ["Shift+F10"], "#hidden": ["Alt+F11"],
    "#compare": ["Shift+F12"], "#duplicates": ["Ctrl+F7"],
    // Hogy az alsó sorban is ott legyenek.
    "Ctrl+q": ["Ctrl+q", "Ctrl+F3"], "Ctrl+b": ["Ctrl+b", "Shift+F7"], "Ctrl+d": ["Ctrl+d", "Ctrl+F12"],
  },
  viewer: { "F3": ["F3", "F10"] },
  editor: {
    "F2": ["F2", "Ctrl+s"], "F7": ["F7", "Ctrl+f"], "Ctrl+c": ["Ctrl+c", "Ctrl+Insert"], "Ctrl+x": ["Ctrl+x", "Shift+Delete"], "Ctrl+v": ["Ctrl+v", "Shift+Insert"],
    "Ctrl+z": ["Ctrl+z", "Ctrl+u"], "Ctrl+Delete": ["Ctrl+Delete", "Ctrl+t"], "Ctrl+Backspace": ["Ctrl+Backspace", "Ctrl+w"],
    "Ctrl+Home": ["Ctrl+Home", "Ctrl+PageUp"], "Ctrl+End": ["Ctrl+End", "Ctrl+PageDown"],
  },
};

/** @param {Context} context @param {string} id @returns {string[]} */
export const defaultKeys = (context, id) => DEFAULTS[context][id] ?? (id.startsWith("#") ? [] : [id]);

const CONTEXT_NAMES = /** @type {Context[]} */ (Object.keys(COMMANDS));

/** Enélkül nem lehetne visszajutni a beállításokhoz. */
const NEEDED = "F9";

/** @type {Record<string, string>} */
const NAMES = {
  ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right", PageUp: "PgUp", PageDown: "PgDn", Insert: "Ins", Delete: "Del",
  Escape: "Esc", NumpadAdd: "Gray +", NumpadSubtract: "Gray -", NumpadMultiply: "Gray *", NumpadDivide: "Gray /", " ": "Space",
};

/** A billentyű neve a képernyőn. @param {string} name @param {string} [joint] */
export function keyText(name, joint = "+") {
  const [, modifiers, key] = /** @type {RegExpExecArray} */ (/^((?:Ctrl\+|Alt\+|Shift\+)*)(.*)$/s.exec(name));
  return modifiers.replaceAll("+", joint) + (NAMES[key] ?? (key.length === 1 ? key.toUpperCase() : key));
}

/** Miért nem lehet egy parancs billentyűje; "" ha lehet. @param {Context} context @param {string} name */
export function refusal(context, name) {
  const key = name.replace(/^(Ctrl\+|Alt\+|Shift\+)*/, "");
  const modifiers = name.slice(0, name.length - key.length);
  if (/^Numpad(Add|Subtract|Multiply|Divide)$/.test(name)) return context === "panel" ? "" : "This key types a character here.";
  if ([...key].length === 1 && !modifiers.includes("Ctrl+") && !modifiers.includes("Alt+")) return "This key types a character. Use it with Ctrl or Alt.";
  if (/^(Ctrl\+(Shift\+)?[ntw]|Ctrl\+(Shift\+)?Tab|(Ctrl|Alt)\+F4)$/.test(name)) return "The browser keeps this key for itself.";
  const moves = /^(Enter|Escape|Backspace|Delete|Arrow\w+|Home|End|PageUp|PageDown)$/.test(key);
  if (moves && (!modifiers || (context === "editor" && modifiers === "Shift+"))) return "This key always does the same.";
  if (key === "Tab" && context === "editor" && !modifiers) return "This key always does the same.";
  if (["Unidentified", "Process", "Compose", "ContextMenu", "CapsLock", "NumLock", "ScrollLock", "AltGraph", "Meta"].includes(key)) return "This key can't be used.";
  return "";
}

export class KeyMap {
  /** @type {Record<Context, Map<string, string[]>>} parancs → billentyűk, csak az átállítottak */
  #changed = { panel: new Map(), viewer: new Map(), editor: new Map() };
  /** @type {Record<Context, Map<string, string>>} billentyű → parancs */
  #commands = { panel: new Map(), viewer: new Map(), editor: new Map() };

  constructor() {
    this.#rebuild();
  }

  /** A mentett beállítás; ami nem értelmes benne, kimarad. @param {any} saved */
  load(saved) {
    for (const context of CONTEXT_NAMES) {
      const from = saved?.[context] ?? {};
      const used = new Set(); // amit a mentés kioszt; az alapbillentyűk csak a maradékból kapnak
      const lists = COMMANDS[context].map(({ id }) => {
        const defaults = defaultKeys(context, id);
        const takes = (/** @type {unknown} */ key) => typeof key === "string" && key !== "" && !used.has(key)
          && (defaults.includes(key) || !refusal(context, key)) && Boolean(used.add(key));
        if (Array.isArray(from[id])) return { id, keys: from[id].filter(takes).map((key) => ({ key, own: true })) };
        // A 0.32-ig egy parancsnak egy billentyűje volt, a másodiké külön parancs: a szöveg csak azt az egyet cseréli le.
        return { id, keys: [id, ...defaults.slice(1)].map((old, i) => (from[old] === "" || takes(from[old]) ? { key: String(from[old]), own: true } : { key: defaults[i] ?? "", own: false })) };
      });
      this.#changed[context].clear();
      for (const { id, keys } of lists) this.#store(context, id, keys.filter(({ key, own }) => key && (own || !used.has(key))).map(({ key }) => key));
    }
    if (!this.keyOf("panel", NEEDED)) { // kézzel elrontott mentés: a menü nem veszhet el
      this.#take("panel", NEEDED);
      this.#changed.panel.delete(NEEDED);
    }
    this.#rebuild();
  }

  /** Egy billentyű szövegként, hogy a régebbi változat is értse. @returns {SavedKeys} */
  save() {
    /** @type {SavedKeys} */
    const saved = {};
    for (const context of CONTEXT_NAMES) {
      const changed = [...this.#changed[context]];
      if (changed.length) saved[context] = Object.fromEntries(changed.map(([id, keys]) => [id, keys.length > 1 || defaultKeys(context, id).length > 1 ? [...keys] : keys[0] ?? ""]));
    }
    return saved;
  }

  #rebuild() {
    for (const context of CONTEXT_NAMES) {
      this.#commands[context] = new Map(COMMANDS[context].flatMap(({ id }) => this.keysOf(context, id).map((key) => /** @type {[string, string]} */ ([key, id]))));
    }
  }

  /** @param {Context} context @param {string} id @param {string[]} keys */
  #store(context, id, keys) {
    const defaults = defaultKeys(context, id);
    if (keys.length === defaults.length && keys.every((key, i) => key === defaults[i])) this.#changed[context].delete(id);
    else this.#changed[context].set(id, keys);
  }

  /** Akié eddig volt, attól elveszi; a többi billentyűje megmarad. @param {Context} context @param {string} key */
  #take(context, key) {
    for (const { id } of COMMANDS[context]) {
      const keys = this.keysOf(context, id);
      if (keys.includes(key)) this.#store(context, id, keys.filter((other) => other !== key));
    }
  }

  /** @param {Context} context @param {string} id @returns {string[]} a parancs mostani billentyűi */
  keysOf(context, id) {
    return this.#changed[context].get(id) ?? defaultKeys(context, id);
  }

  /** @param {Context} context @param {string} id @returns {string} az első billentyűje, vagy "" */
  keyOf(context, id) {
    return this.keysOf(context, id)[0] ?? "";
  }

  /** @param {Context} context @param {string} id */
  isChanged(context, id) {
    return this.#changed[context].has(id);
  }

  /** Átállították-e erre a billentyűre valamelyik parancsot. @param {Context} context @param {string} key */
  isCustom(context, key) {
    const id = this.#commands[context].get(key);
    return id !== undefined && !defaultKeys(context, id).includes(key);
  }

  /**
   * A lenyomott billentyű parancsa. A nem átállítható billentyűk önmaguk maradnak, az elvett billentyű viszont ""
   * @param {Context} context @param {string} key
   */
  lookup(context, key) {
    const id = this.#commands[context].get(key);
    if (id !== undefined) return id;
    return COMMANDS[context].some((command) => defaultKeys(context, command.id).includes(key)) ? "" : key;
  }

  /** Akié most ez a billentyű. @param {Context} context @param {string} key @returns {Command | undefined} */
  ownerOf(context, key) {
    const id = this.#commands[context].get(key);
    return COMMANDS[context].find((command) => command.id === id);
  }

  /** Lehetnek-e ezek a parancs billentyűi. @param {Context} context @param {string} id @param {string[]} keys @returns {string} a hiba, vagy "" */
  problem(context, id, keys) {
    const refused = keys.filter((key) => !defaultKeys(context, id).includes(key)).map((key) => refusal(context, key)).find(Boolean);
    if (refused) return refused;
    const menu = id === NEEDED ? keys : this.keysOf("panel", NEEDED).filter((key) => !keys.includes(key));
    return context === "panel" && !menu.length ? "The menu must have a key." : "";
  }

  /**
   * Egy parancs összes billentyűje; akitől elvesz egyet, annak a többi marad.
   * @param {Context} context @param {string} id @param {string[]} keys @returns {string} a hiba, vagy ""
   */
  set(context, id, keys) {
    const problem = this.problem(context, id, keys);
    if (problem) return problem;
    for (const key of keys) this.#take(context, key);
    this.#store(context, id, keys);
    this.#rebuild();
    return "";
  }

  /**
   * Egy parancs egyik billentyűje.
   * @param {Context} context @param {string} id @param {string} key "" = ne legyen @param {number} [at] hányadik helyére; a végére is kerülhet
   * @returns {string} a hiba, vagy ""
   */
  assign(context, id, key, at = 0) {
    const keys = [...this.keysOf(context, id)];
    keys.splice(at, 1, ...(key ? [key] : []));
    return this.set(context, id, [...new Set(keys)]);
  }

  /** Az összes alapbillentyű vissza. */
  reset() {
    for (const keys of Object.values(this.#changed)) keys.clear();
    this.#rebuild();
  }

  /** Az átállítottak, a súgóba. @returns {{ context: Context, label: string, keys: string[] }[]} */
  get changes() {
    return CONTEXT_NAMES.flatMap((context) =>
      COMMANDS[context].filter(({ id }) => this.isChanged(context, id)).map(({ id, label }) => ({ context, label, keys: this.keysOf(context, id) })));
  }
}
