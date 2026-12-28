// @ts-check
/**
 * Az átállítható billentyűk. Minden parancsnak az alapbillentyűje az azonosítója; a program többi része csak ezt
 * látja, a lenyomott billentyűt a KeyMap fordítja le rá. Aminek nincs alapbillentyűje, annak az azonosítója #-tel kezdődik.
 * @typedef {"panel" | "viewer" | "editor"} Context
 * @typedef {{ id: string, label: string, short: string }} Command short: az alsó sorban, legfeljebb 6 betű
 * @typedef {Partial<Record<Context, Record<string, string>>>} SavedKeys csak az átállítottak; "" = nincs billentyűje
 */

/** @type {Record<Context, string>} */
export const CONTEXTS = { panel: "Panels and command line", viewer: "Viewer", editor: "Editor" };

/** @param {[id: string, label: string, short?: string][]} rows @returns {Command[]} */
const list = (rows) => rows.map(([id, label, short = ""]) => ({ id, label, short }));

/** @type {Record<Context, Command[]>} */
export const COMMANDS = {
  panel: list([
    ["F1", "Help", "Help"], ["F2", "User menu", "Menu"], ["F3", "View", "View"], ["F4", "Edit", "Edit"], ["Shift+F4", "Edit a new file", "Edit"],
    ["F5", "Copy", "Copy"], ["Shift+F5", "Pack files", "Pack"], ["F6", "Rename or move", "RenMov"], ["Ctrl+F5", "Copy the file under the cursor", "Copy"], ["Ctrl+F6", "Rename the file under the cursor", "Rename"], ["Ctrl+F8", "Delete the file under the cursor", "Delete"],
    ["Ctrl+m", "Multi-rename", "MulRen"], ["F7", "Make directory", "Mkdir"], ["F8", "Delete", "Delete"], ["Ctrl+a", "File attributes", "Attrib"], ["Ctrl+g", "Execute on each file", "ExEach"], ["#share", "Download or upload link", "Link"], ["#checksums", "Checksums", "ChkSum"],
    ["F9", "Menu", "PullDn"], ["F10", "Quit", "Quit"], ["Tab", "Other panel", "Other"],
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
    ["#browser", "Full screen", "FulScr"], ["#dense", "More characters: 1.5x, 2x", "Dense"], ["#colors", "Colors", "Colors"], ["#compare", "Compare directories", "Compar"], ["#sync", "Synchronize directories", "Sync"], ["#diff", "Compare two files", "Compar"], ["#trash", "Trash", "Trash"], ["#jobs", "Background jobs", "Jobs"], ["#temp", "Temporary panel", "TmpPan"], ["#toTemp", "Add to the temporary panel", "AddTmp"], ["#duplicates", "Find duplicates", "Duplic"],
    ["#copies", "Select copies", "Copies"], ["#fullNames", "Full paths to the clipboard", "Paths"], ["#explorer", "Copy files for Explorer", "Explor"],
    ["#phone", "Phone clipboard", "Phone"], ["#menuFile", "Menu file edit", "MnuFil"], ["#extensions", "Extension file edit", "ExtFil"],
    ["#configuration", "Configuration", "Config"], ["#keys", "Keyboard", "Keys"], ["#keyBar", "Key bar on/off", "KeyBar"],
    ["#fullScreen", "Full height panels on/off", "Height"], ["#hidden", "Hidden files on/off", "Hidden"], ["#highlight", "Colors by file type on/off", "HiLite"], ["#tabs", "Directory tabs on/off", "Tabs"],
  ]),
  viewer: list([
    ["F1", "Help", "Help"], ["F2", "Wrap on/off", "Wrap"], ["F3", "Quit", "Quit"], ["F10", "Quit (second key)", "Quit"], ["F4", "Hex on/off", "Hex"],
    ["F7", "Search", "Search"], ["Shift+F7", "Search again", "Search"], ["Ctrl+ArrowLeft", "40 columns left"], ["Ctrl+ArrowRight", "40 columns right"],
  ]),
  editor: list([
    ["F1", "Help", "Help"], ["F2", "Save", "Save"], ["Ctrl+s", "Save (second key)", "Save"], ["Shift+F2", "Save as", "Save.."], ["F10", "Quit", "Quit"], ["Shift+F10", "Save and quit", "Q&Save"],
    ["F7", "Search", "Search"], ["Ctrl+f", "Search (second key)", "Search"], ["Shift+F7", "Search again", "Search"], ["Ctrl+h", "Replace", "Replac"],
    ["Ctrl+c", "Copy", "Copy"], ["Ctrl+x", "Cut", "Cut"], ["Ctrl+v", "Paste", "Paste"],
    ["Ctrl+Insert", "Copy (second key)", "Copy"], ["Shift+Delete", "Cut (second key)", "Cut"], ["Shift+Insert", "Paste (second key)", "Paste"],
    ["Ctrl+a", "Select all", "SelAll"], ["Ctrl+z", "Undo", "Undo"], ["Ctrl+u", "Undo (second key)", "Undo"], ["Ctrl+Shift+z", "Redo", "Redo"],
    ["Ctrl+y", "Delete the line", "DelLin"], ["Ctrl+k", "Delete to the end of the line", "DelEnd"],
    ["Ctrl+Delete", "Delete the word", "DelWrd"], ["Ctrl+t", "Delete the word (second key)", "DelWrd"],
    ["Ctrl+Backspace", "Delete the word to the left", "DelLft"], ["Ctrl+w", "Delete the word to the left (second key)", "DelLft"], ["Ctrl+g", "Delete the character", "DelChr"],
    ["Ctrl+ArrowLeft", "Previous word"], ["Ctrl+ArrowRight", "Next word"], ["Ctrl+Home", "Beginning of the file"], ["Ctrl+End", "End of the file"],
    ["Ctrl+PageUp", "Beginning of the file (second key)"], ["Ctrl+PageDown", "End of the file (second key)"], ["Insert", "Insert or overwrite"],
  ]),
};

/** Alapbillentyűk, amelyek a VC-ben nem voltak. A böngésző az F11-et maga is érti, az azonosítójuk ezért nem a billentyű. @type {Record<string, string>} */
const DEFAULTS = { "#browser": "F11", "#dense": "Shift+F11", "#sync": "F12", "#diff": "Shift+F3", "#trash": "Shift+F8", "#jobs": "Shift+F2", "#share": "Ctrl+k" };

/** @param {string} id */
export const defaultKey = (id) => DEFAULTS[id] ?? (id.startsWith("#") ? "" : id);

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
  if (/^(Ctrl\+(Shift\+)?[ntw]|Ctrl\+(Shift\+)?Tab|Alt\+F4)$/.test(name)) return "The browser keeps this key for itself.";
  const moves = /^(Enter|Escape|Backspace|Delete|Arrow\w+|Home|End|PageUp|PageDown)$/.test(key);
  if (moves && (!modifiers || (context === "editor" && modifiers === "Shift+"))) return "This key always does the same.";
  if (key === "Tab" && context === "editor" && !modifiers) return "This key always does the same.";
  if (["Unidentified", "Process", "Compose", "ContextMenu", "CapsLock", "NumLock", "ScrollLock", "AltGraph", "Meta"].includes(key)) return "This key can't be used.";
  return "";
}

export class KeyMap {
  /** @type {Record<Context, Map<string, string>>} parancs → billentyű, csak az átállítottak */
  #changed = { panel: new Map(), viewer: new Map(), editor: new Map() };
  /** @type {Record<Context, Map<string, string>>} billentyű → parancs */
  #commands = { panel: new Map(), viewer: new Map(), editor: new Map() };

  constructor() {
    this.#rebuild();
  }

  /** A mentett beállítás; ami nem értelmes benne, kimarad. @param {any} saved */
  load(saved) {
    for (const context of /** @type {Context[]} */ (Object.keys(COMMANDS))) {
      this.#changed[context].clear();
      const used = new Set();
      for (const [id, key] of Object.entries(saved?.[context] ?? {})) {
        if (typeof key !== "string" || !COMMANDS[context].some((command) => command.id === id)) continue;
        if (key && (refusal(context, key) || used.has(key))) continue;
        if (key) used.add(key);
        if (key !== defaultKey(id)) this.#changed[context].set(id, key);
      }
      // Kézzel elrontott vagy régi mentés: egy billentyű csak egy parancsé lehet, és a menü nem veszhet el.
      for (const { id } of COMMANDS[context]) {
        if (!this.#changed[context].has(id) && used.has(defaultKey(id))) this.#changed[context].set(id, "");
      }
    }
    if (!this.keyOf("panel", NEEDED)) {
      for (const [id, key] of this.#changed.panel) if (key === NEEDED) this.#changed.panel.set(id, "");
      this.#changed.panel.delete(NEEDED);
    }
    this.#rebuild();
  }

  /** @returns {SavedKeys} */
  save() {
    /** @type {SavedKeys} */
    const saved = {};
    for (const [context, keys] of Object.entries(this.#changed)) {
      if (keys.size) saved[/** @type {Context} */ (context)] = Object.fromEntries(keys);
    }
    return saved;
  }

  #rebuild() {
    for (const context of /** @type {Context[]} */ (Object.keys(COMMANDS))) {
      const commands = new Map();
      for (const { id } of COMMANDS[context]) {
        const key = this.keyOf(context, id);
        if (key) commands.set(key, id);
      }
      this.#commands[context] = commands;
    }
  }

  /** @param {Context} context @param {string} id @returns {string} a parancs mostani billentyűje, vagy "" */
  keyOf(context, id) {
    return this.#changed[context].get(id) ?? defaultKey(id);
  }

  /** @param {Context} context @param {string} id */
  isChanged(context, id) {
    return this.#changed[context].has(id);
  }

  /** Átállították-e erre a billentyűre valamelyik parancsot. @param {Context} context @param {string} key */
  isCustom(context, key) {
    const id = this.#commands[context].get(key);
    return id !== undefined && defaultKey(id) !== key;
  }

  /**
   * A lenyomott billentyű parancsa. A nem átállítható billentyűk önmaguk maradnak, az elvett billentyű viszont ""
   * @param {Context} context @param {string} key
   */
  lookup(context, key) {
    const id = this.#commands[context].get(key);
    if (id !== undefined) return id;
    return COMMANDS[context].some((command) => defaultKey(command.id) === key) ? "" : key;
  }

  /** Akié most ez a billentyű. @param {Context} context @param {string} key @returns {Command | undefined} */
  ownerOf(context, key) {
    const id = this.#commands[context].get(key);
    return COMMANDS[context].find((command) => command.id === id);
  }

  /** Megkaphatja-e a parancs ezt a billentyűt. @param {Context} context @param {string} id @param {string} key @returns {string} a hiba, vagy "" */
  assignable(context, id, key) {
    const problem = key && key !== defaultKey(id) ? refusal(context, key) : "";
    if (problem) return problem;
    const owner = key ? this.ownerOf(context, key) : undefined;
    return context === "panel" && ((id === NEEDED && !key) || (owner?.id === NEEDED && id !== NEEDED)) ? "The menu must have a key." : "";
  }

  /**
   * Új billentyű egy parancsnak; akitől elveszi, az billentyű nélkül marad.
   * @param {Context} context @param {string} id @param {string} key "" = ne legyen @returns {string} a hiba, vagy ""
   */
  assign(context, id, key) {
    const problem = this.assignable(context, id, key);
    if (problem) return problem;
    const owner = key ? this.ownerOf(context, key) : undefined;
    if (owner && owner.id !== id) this.#changed[context].set(owner.id, "");
    if (key === defaultKey(id)) this.#changed[context].delete(id);
    else this.#changed[context].set(id, key);
    this.#rebuild();
    return "";
  }

  /** Az összes alapbillentyű vissza. */
  reset() {
    for (const keys of Object.values(this.#changed)) keys.clear();
    this.#rebuild();
  }

  /** Az átállítottak, a súgóba. @returns {{ context: Context, label: string, key: string }[]} */
  get changes() {
    return /** @type {Context[]} */ (Object.keys(COMMANDS)).flatMap((context) =>
      COMMANDS[context].filter(({ id }) => this.isChanged(context, id)).map(({ id, label }) => ({ context, label, key: this.keyOf(context, id) })));
  }
}
