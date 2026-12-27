// @ts-check
/**
 * A forráskódok színei a nézőkében és a szerkesztőben. Nem nyelvtan, csak egy soronként dolgozó kereső: egy nyelvről annyit tud,
 * hogyan néz ki benne a megjegyzés, a szöveg, a szám, és mik a kulcsszavai. Amit nem ismer fel, az a rendes színű marad.
 *
 * Új nyelvhez egy sor kell a LANGUAGES-be, és a szabályai a MODES-ba.
 *
 * @typedef {[find: string, kind: number, to?: string, how?: "start" | "swap" | "page"]} Rule
 *   find: szabályos kifejezés, csak (?:) csoportokkal. to: ezután melyik módban folytatódik, BACK: vissza az előzőbe.
 *   start: csak ott érvényes, ahol egy kifejezés kezdődhet (a / osztás is lehet); page: csak HTML-ben vagy abba ágyazva;
 *   swap: a mostani mód helyére lép
 * @typedef {{ kind?: number, words?: Set<string>, constants?: Set<string>, fold?: boolean, rules: Rule[] }} Source
 *   kind: ami egyik szabályra sem illik; fold: a kis- és nagybetű egyforma
 * @typedef {{ find: RegExp } & Source} Mode
 * @typedef {{ mode: Mode, below: State | null, depth: number, page: boolean, end: string }} State
 *   page: a fájl HTML-lel kezdődik; end: a heredoc záró szava
 * @typedef {(from: number, to: number, kind: number) => void} Paint
 */

/** A darabok fajtái; a színük a TONES-ban. */
export const TEXT = 0;
export const COMMENT = 1;
export const STRING = 2;
export const NUMBER = 3; // és az állandók: true, null
export const KEY = 4; // kulcsszó, HTML-elem
export const NAME = 5; // változó, tulajdonság, kulcs
/** A szó maga dönti el: kulcsszó, állandó vagy sima szöveg. */
const WORD = -1;

/** DOS-os színek a fajták sorrendjében; a többi összeállításban a colors.js cseréli le őket. */
export const TONES = [0x1b, 0x17, 0x1a, 0x1d, 0x1f, 0x1e];

/** Kikapcsolható (Options / Configuration, hiGhlight syntax). */
export const syntax = { on: true };

/** Az ennél hosszabb sor (tömörített kód, adat) sima marad. */
const MAX_LINE = 5_000;
const MAX_DEPTH = 100;
const BACK = "back";
const HEREDOC = "heredoc:";

/** @param {string} text */
const set = (text) => new Set(text.split(" "));

const DOUBLE = '"[^"\\\\]*(?:\\\\.[^"\\\\]*)*\\\\?"?';
const SINGLE = "'[^'\\\\]*(?:\\\\.[^'\\\\]*)*\\\\?'?";
const DIGITS = "\\b(?:0[xX][\\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+|\\d[\\d_]*(?:\\.\\d[\\d_]*)?(?:[eE][+-]?\\d+)?)[nj]?\\b";
const IDENTIFIER = "[A-Za-z_$\\u0080-\\uffff][\\w$\\u0080-\\uffff]*";
const HEX_COLOR = "#[\\da-fA-F]{3,8}(?![\\w-])(?![^;{}]*\\{)";

/** Egy lapba ágyazott PHP. @type {Rule} */
const PHP_START = ["<\\?(?:php\\b|=|(?!\\w))", KEY, "php", "page"];

/** @type {Rule[]} */
const JS = [
  ["//.*", COMMENT],
  ["/\\*", COMMENT, "comment"],
  PHP_START,
  ["</script\\s*>?", KEY, BACK],
  [`${DOUBLE}|${SINGLE}`, STRING],
  ["`", STRING, "template"],
  ["/(?:[^/\\\\\\[]|\\\\.|\\[(?:[^\\]\\\\]|\\\\.)*\\])+/[a-z]*", STRING, undefined, "start"],
  [DIGITS, NUMBER],
  ["\\.{3}", TEXT],
  [`\\.\\s*#?${IDENTIFIER}`, TEXT],
  ["from(?=\\s*[\"'])", KEY],
  [IDENTIFIER, WORD],
];
const JS_WORDS = {
  words: set("async await break case catch class const continue debugger default delete do else enum export extends finally for function if implements import in instanceof interface let new of package private protected public return static super switch this throw try typeof var void while with yield"),
  constants: set("true false null undefined NaN Infinity"),
};

/** @type {Rule[]} */
const SHELL = [
  ["\\\\.", TEXT],
  ["'", STRING, "single"],
  ["\\$'(?:[^'\\\\]|\\\\.)*'?", STRING],
  ['"', STRING, "shellDouble"],
  ["\\$\\(", TEXT, "shellInner"],
  ["\\$\\{", NAME, "shellBraces"], ["\\$(?:\\w+|[#?@*!$-])", NAME],
  ["<<<", TEXT],
  ["<<-?\\s*[\"'\\\\]?[A-Za-z_]\\w*[\"']?", KEY, `${HEREDOC}shellHere`],
  ["[A-Za-z_]\\w*(?=\\+?=)", NAME],
  ["\\d+(?=[\\s;)]|$)", NUMBER],
  ["(?:[^\\s\"'$`;|&()<>#\\\\]|\\\\.)(?:[^\\s\"'$`;|&()<>\\\\]|\\\\.)*", WORD],
  ["#.*", COMMENT],
];
const SHELL_WORDS = { words: set("if then else elif fi for while until do done case esac in function select time return exit break continue local export readonly declare unset shift source trap eval exec set") };

/** @type {Rule[]} */
const CSS = [
  ["/\\*", COMMENT, "comment"],
  PHP_START,
  ["</style\\s*>?", KEY, BACK],
  ["url\\([^)\"']*\\)", STRING],
  [`${DOUBLE}|${SINGLE}`, STRING],
  ["@[A-Za-z][\\w-]*|!\\s*[a-z]+", KEY],
  [HEX_COLOR, NUMBER],
  ["(?:--|\\$)[A-Za-z][\\w-]*", NAME],
  ["-?[A-Za-z][\\w-]*(?=\\s*:[^{};]*(?:[;}]|$))", NAME],
  ["[#.]?-?[A-Za-z_][\\w-]*", TEXT],
  ["-?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:%|[A-Za-z]+)?", NUMBER],
];

/** @type {Rule[]} */
const PYTHON = [
  ["#.*", COMMENT],
  ['"""', STRING, "pythonDouble"],
  ["'''", STRING, "pythonSingle"],
  [`${DOUBLE}|${SINGLE}`, STRING],
  ["^\\s*@[\\w.]+", NAME],
  [DIGITS, NUMBER],
  [`\\.\\s*${IDENTIFIER}`, TEXT],
  [IDENTIFIER, WORD],
];

/** @type {Record<string, Source>} */
const MODES = {
  comment: { kind: COMMENT, rules: [["\\*/", COMMENT, BACK]] },
  single: { kind: STRING, rules: [["'", STRING, BACK]] },

  html: {
    rules: [
      ["<!--", COMMENT, "htmlComment"],
      ["<\\?xml.*?(?:\\?>|$)|<![A-Za-z][^>]*>?", COMMENT],
      ["<!\\[CDATA\\[", KEY, "cdata"],
      PHP_START,
      ["<script(?![\\w-])", KEY, "scriptTag"],
      ["<style(?![\\w-])", KEY, "styleTag"],
      ["</?[A-Za-z][\\w:.-]*", KEY, "tag"],
      ["&(?:\\w+|#\\d+|#[xX][\\da-fA-F]+);", NUMBER],
    ],
  },
  htmlComment: { kind: COMMENT, rules: [["-->", COMMENT, BACK], PHP_START] },
  cdata: { rules: [["\\]\\]>", KEY, BACK]] },
  htmlDouble: { kind: STRING, rules: [['"', STRING, BACK], PHP_START] },
  htmlSingle: { kind: STRING, rules: [["'", STRING, BACK], PHP_START] },

  js: { ...JS_WORDS, rules: JS },
  jsInner: { ...JS_WORDS, rules: [["\\}", TEXT, BACK], ["\\{", TEXT, "jsInner"], ...JS] },
  template: { kind: STRING, rules: [["\\\\.", STRING], ["`", STRING, BACK], ["\\$\\{", TEXT, "jsInner"], PHP_START] },
  css: { rules: CSS },
  scss: { rules: [["url\\([^)\"']*\\)", STRING], ["//.*", COMMENT], ...CSS] },
  json: {
    constants: set("true false null"),
    rules: [["//.*", COMMENT], ["/\\*", COMMENT, "comment"], [`${DOUBLE}(?=\\s*:)`, NAME], [DOUBLE, STRING], [`-?${DIGITS}`, NUMBER], [IDENTIFIER, WORD]],
  },

  php: {
    fold: true,
    words: set("abstract and array as break callable case catch class clone const continue declare default do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum exit extends final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new or print private protected public readonly require require_once return self static switch throw trait try unset use var while xor yield"),
    constants: set("true false null"),
    rules: [
      ["\\?>", KEY, BACK],
      ["(?://|#(?!\\[))(?:(?!\\?>).)*", COMMENT],
      ["/\\*", COMMENT, "comment"],
      ["<<<\\s*[\"']?\\w+[\"']?", KEY, `${HEREDOC}phpHere`],
      ['"', STRING, "phpDouble"],
      ["'", STRING, "phpSingle"],
      ["`[^`]*`?", STRING],
      ["\\$+\\w+", NAME],
      [DIGITS, NUMBER],
      [`(?:\\??->|::)\\s*${IDENTIFIER}`, TEXT],
      [IDENTIFIER, WORD],
    ],
  },
  phpDouble: { kind: STRING, rules: [["\\\\.", STRING], ['"', STRING, BACK], ["\\$[A-Za-z_]\\w*", NAME]] },
  phpSingle: { kind: STRING, rules: [["\\\\.", STRING], ["'", STRING, BACK]] },
  phpHere: { kind: STRING, rules: [["\\\\.", STRING], ["\\$[A-Za-z_]\\w*", NAME]] },

  sql: {
    fold: true,
    words: set("add all alter and any as asc auto_increment begin between by cascade case check collate column commit constraint create cross database declare default delete desc distinct drop else end engine except exists explain fetch for foreign from full function grant group having if ignore in index inner insert intersect into is join key language left like limit lock not offset on or order outer partition primary procedure references rename replace returning returns revoke right rollback select set show table temporary then to transaction trigger truncate union unique unlock update use using values view when where with"),
    constants: set("null true false"),
    rules: [
      ["--.*|^\\s*#.*", COMMENT], ["/\\*", COMMENT, "comment"], ["'", STRING, "phpSingle"], ['"[^"]*"?|`[^`]*`?', NAME], [DIGITS, NUMBER],
      ["[@:]\\w+", NAME], [`\\.\\s*${IDENTIFIER}`, TEXT], [IDENTIFIER, WORD],
    ],
  },

  shell: { ...SHELL_WORDS, rules: SHELL },
  shellInner: { ...SHELL_WORDS, rules: [["\\)", TEXT, BACK], ["\\(", TEXT, "shellInner"], ...SHELL] },
  shellDouble: { kind: STRING, rules: [["\\\\.", STRING], ['"', STRING, BACK], ["\\$\\(", TEXT, "shellInner"], ["\\$\\{", NAME, "shellBraces"], ["\\$(?:\\w+|[#?@*!$-])", NAME]] },
  shellBraces: {
    kind: NAME,
    rules: [["\\\\.", NAME], ["\\}", NAME, BACK], ["\\$\\{", NAME, "shellBraces"], ["\\$\\(", TEXT, "shellInner"], ['"', STRING, "shellDouble"], ["'[^'}]*'", STRING]],
  },
  shellHere: { kind: STRING, rules: [["\\\\.", STRING], ["\\$\\{", NAME, "shellBraces"], ["\\$\\w+", NAME]] },

  python: {
    words: set("and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield"),
    constants: set("True False None self cls"),
    rules: PYTHON,
  },
  pythonDouble: { kind: STRING, rules: [["\\\\.", STRING], ['"""', STRING, BACK]] },
  pythonSingle: { kind: STRING, rules: [["\\\\.", STRING], ["'''", STRING, BACK]] },

  ini: {
    fold: true,
    constants: set("true false yes no on off null none"),
    rules: [
      ["^\\s*[;#].*|\\s;.*|\\s#\\s.*", COMMENT], ["^\\s*\\[.*\\]", KEY], ["^\\s*[^=\\s\\[][^=]*?(?=\\s*=)", NAME], [`${DOUBLE}|'[^']*'?`, STRING],
      ["-?\\b\\d+(?:\\.\\d+)?[KMGkmg]?(?=[\\s,;]|$)", NUMBER], ["[^\\s\"'=,;]+", WORD],
    ],
  },
  yaml: {
    fold: true,
    constants: set("true false yes no on off null ~"),
    rules: [
      ["(?:^|\\s)#.*", COMMENT], ["^(?:---|\\.\\.\\.)(?=\\s|$)", KEY], ["^\\s*(?:- +)*(?:[\\w./$<][^:#\"'{}\\[\\]]*|\"[^\"]*\"|'[^']*')(?=:(?:\\s|$))", NAME],
      [DOUBLE, STRING], ["'(?:[^']|'')*'?", STRING], ["[&*][\\w-]+", NAME], ["!\\S*", KEY],
      ["-?\\d[\\d._]*(?=[\\s,\\]}]|$)", NUMBER], ["[^\\s\"'\\[\\]{},][^\\s\\[\\]{},]*", WORD],
    ],
  },
};

/** Egy HTML-elem belseje. @param {string} [inside] ami a záró > után jön: a script és a style tartalma @returns {Source} */
const tag = (inside) => ({
  rules: [
    ["/>", KEY, BACK], inside ? [">", KEY, inside, "swap"] : [">", KEY, BACK], ['"', STRING, "htmlDouble"], ["'", STRING, "htmlSingle"], PHP_START,
    ["=\\s*[^\\s\"'<>=]+", STRING], ["[^\\s\"'<>=/]+", NAME],
  ],
});
Object.assign(MODES, { tag: tag(), scriptTag: tag("js"), styleTag: tag("css") });

/** Melyik fájl milyen nyelvű; a PHP is a lapban kezdődik. @type {[mode: string, names: RegExp, firstLine?: RegExp][]} */
const LANGUAGES = [
  ["html", /\.(php\d?|phtml|html?|xhtml|xml|svg|xsl|xsd|rss|vue)$/i, /^\s*<(\?(php|xml)\b|!doctype html|html\b)|^#!.*\bphp/i],
  ["js", /\.([cm]?[jt]s|[jt]sx)$/i, /^#!.*\b(node|deno|bun)\b/],
  ["json", /\.(json[c5]?|webmanifest|geojson|map)$|(^|\/)composer\.lock$/i],
  ["css", /\.css$/i],
  ["scss", /\.(scss|less)$/i],
  ["sql", /\.sql$/i],
  ["python", /\.pyw?$/i, /^#!.*\bpython/],
  ["shell", /\.(sh|bash|zsh|ksh)$|(^|\/)\.?(bash_\w+|bashrc|zshrc|profile|zprofile)$/i, /^#!.*\b(ba|z|k|da)?sh\b/],
  ["ini", /\.(ini|cfg|conf|cnf|properties|toml|desktop|service|timer)$|(^|\/)\.(env(\.\w+)*|htaccess|editorconfig|gitconfig|npmrc)$/i],
  ["yaml", /\.ya?ml$/i],
];

const compiled = /** @type {Map<string, Mode>} */ (new Map());

/** A mód a hozzá tartozó egyetlen nagy keresővel, az első használatkor. @param {string} name @returns {Mode} */
function modeOf(name) {
  let mode = compiled.get(name);
  if (!mode) {
    const source = MODES[name];
    mode = { ...source, find: new RegExp(source.rules.map(([find]) => `(${find})`).join("|"), "g") };
    compiled.set(name, mode);
  }
  return mode;
}

/** @param {string} name @param {State | null} below @param {string} [end] @returns {State} */
const enter = (name, below, end = "") => ({ mode: modeOf(name), below, depth: below ? below.depth + 1 : 0, page: below ? below.page : name === "html", end });

/** Egy fájl kezdő állapota, vagy null, ha nem ismerjük a nyelvét. @param {string} path @param {string} firstLine @returns {State | null} */
export function languageOf(path, firstLine) {
  const name = path.replaceAll("\\", "/");
  const found = LANGUAGES.find(([, names]) => names.test(name)) ?? LANGUAGES.find(([, , first]) => first?.test(firstLine.slice(0, 200)));
  return found ? enter(found[0], null) : null;
}

/** @param {Mode} mode @param {string} text */
function wordKind({ words, constants, fold }, text) {
  const word = fold ? text.toLowerCase() : text;
  return words?.has(word) ? KEY : constants?.has(word) ? NUMBER : TEXT;
}

/** Kezdődhet-e itt kifejezés; ha nem, akkor a / osztás. @param {string} line @param {number} at @param {number} last az előző darab fajtája */
function canStart(line, at, last) {
  const char = line.slice(0, at).trimEnd().at(-1);
  return char === undefined || !(/[\w$\u0080-\uffff]/.test(char) ? last !== KEY : /[)\]"'`]/.test(char));
}

/**
 * Végigmegy egy soron. A mód szabályai közül mindig az első találat számít, és ha egy helyen több is illene, a korábbi szabály.
 * @param {string} line @param {State} state a sor elején @param {Paint} [paint] @returns {State} a következő sor elején
 */
export function scan(line, state, paint) {
  if (line.length > MAX_LINE) return state;
  let at = 0;
  if (state.end && state.below) {
    const word = /^\s*(\w+)/.exec(line);
    if (word?.[1] === state.end) {
      at = word[0].length;
      paint?.(0, at, KEY);
      state = state.below;
    }
  }
  let last = TEXT;
  let heredoc = /** @type {[mode: string, end: string] | null} */ (null); // csak a következő sorban kezdődik
  while (at < line.length) {
    const { mode } = state;
    mode.find.lastIndex = at;
    const match = mode.find.exec(line);
    const start = match ? match.index : line.length;
    if (start > at) paint?.(at, start, mode.kind ?? TEXT);
    if (!match) break;
    const text = match[0];
    const [, kind, to, how] = mode.rules[match.findIndex((group, i) => i > 0 && group !== undefined) - 1];
    if ((how === "start" && !canStart(line, start, last)) || (how === "page" && !state.page)) {
      paint?.(start, start + 1, mode.kind ?? TEXT);
      at = start + 1;
      last = TEXT;
      continue;
    }
    last = kind === WORD ? wordKind(mode, text) : kind;
    at = start + text.length;
    paint?.(start, at, last);
    if (to === BACK) state = state.below ?? state;
    else if (to?.startsWith(HEREDOC)) heredoc = [to.slice(HEREDOC.length), /\w+/.exec(text)?.[0] ?? ""];
    else if (to && how === "swap") state = enter(to, state.below);
    else if (to && state.depth < MAX_DEPTH) state = enter(to, state);
  }
  return heredoc ? enter(heredoc[0], state, heredoc[1]) : state;
}

/** Egy szerkesztett szöveg színei. Megjegyzi, melyik sor milyen állapotban kezdődik, így csak a változás utáni sorokat nézi újra. */
export class Highlighter {
  #states;

  /** @param {State} first */
  constructor(first) {
    this.#states = [first];
  }

  /** @param {number} row az első megváltozott sor */
  changed(row) {
    this.#states.length = Math.min(this.#states.length, row + 1);
  }

  /** Egy sor betűinek fajtái. @param {string[]} lines @param {number} row */
  kinds(lines, row) {
    const states = this.#states;
    while (states.length <= row) states.push(scan(lines[states.length - 1], states[states.length - 1]));
    const kinds = new Uint8Array(lines[row].length);
    scan(lines[row], states[row], (from, to, kind) => kinds.fill(kind, from, to));
    return kinds;
  }
}
