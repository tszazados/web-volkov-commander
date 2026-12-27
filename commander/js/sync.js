// @ts-check
import { joinPath } from "./paths.js";
/**
 * Két mappa összevetése és szinkronizálása: itt a döntések vannak, az ablak a syncer.js-ben, a listák a segédprogramtól jönnek.
 * @typedef {{ name: string, dir: boolean, size: number, time: number, other?: boolean, unread?: boolean }} Side name: a mappához mért útvonal
 * @typedef {"equal" | "leftOnly" | "rightOnly" | "leftNewer" | "rightNewer" | "different" | "conflict"} State
 * @typedef {"none" | "right" | "left" | "deleteLeft" | "deleteRight"} Action right: a bal oldali fájl másolása jobbra
 * @typedef {{ key: string, left?: Side, right?: Side, state: State, action: Action, original: Action, note: string, sums?: "same" | "differ" }} Row
 * @typedef {{ by: "date" | "contents" | "size", way: "both" | "right" | "left", mirror: boolean, filtered: boolean }} Rules
 *   mirror: a cél a forrás pontos mása lesz: az ottani újabb fájl is felülíródik, a többlet törlődik; filtered: maszk miatt nem látunk mindent
 * @typedef {import("./operations.js").Entry} Entry
 * @typedef {{ copies: Entry[], replaces: Entry[], deletes: Entry[] }} Work
 */

/** A FAT és a zip két másodpercre pontos. */
const TOLERANCE = 2;

const parentOf = (/** @type {string} */ key) => key.slice(0, Math.max(0, key.lastIndexOf("/")));

/** Egy maradék nélküli Mapként; ami ugyanarra a kulcsra jut (Abc és abc egy kis-nagybetűt nem különböztető rendszer felé), az ütközik. @param {Side[]} list @param {(name: string) => string} keyOf */
function index(list, keyOf) {
  /** @type {Map<string, Side>} */
  const found = new Map();
  /** @type {Map<string, string>} */
  const doubled = new Map();
  for (const side of list) {
    const key = keyOf(side.name);
    const other = found.get(key);
    if (other) doubled.set(key, other.name === side.name ? "found twice" : "names differ only in case");
    else found.set(key, side);
  }
  return { found, doubled };
}

/**
 * A két lista párosítva, útvonal szerint rendezve. @param {Side[]} left @param {Side[]} right @param {boolean} caseless valamelyik oldal nem különbözteti meg a kis- és nagybetűt
 * @returns {Row[]}
 */
export function pairUp(left, right, caseless) {
  const keyOf = (/** @type {string} */ name) => (caseless ? name.normalize("NFC").toLowerCase() : name.normalize("NFC"));
  const [a, b] = [index(left, keyOf), index(right, keyOf)];
  /** @type {Row[]} */
  const rows = [...new Set([...a.found.keys(), ...b.found.keys()])].map((key) => {
    const row = /** @type {Row} */ ({ key, left: a.found.get(key), right: b.found.get(key), state: "equal", action: "none", original: "none", note: "" });
    const sides = [row.left, row.right];
    if (a.doubled.has(key) || b.doubled.has(key)) row.note = a.doubled.get(key) ?? b.doubled.get(key) ?? "";
    else if (sides.some((side) => side?.unread)) row.note = "can't be read";
    else if (sides.some((side) => side?.other)) row.note = "link or special file";
    else if (row.left && row.right && row.left.dir !== row.right.dir) row.note = "file and directory";
    return row;
  });
  // A könyvtár a tartalma előtt: a / minden más jelnél előbb van.
  const order = (/** @type {string} */ key) => key.replaceAll("/", "\0");
  rows.sort((x, y) => (order(x.key) < order(y.key) ? -1 : 1));
  // Ami bizonytalan mappában van, arról semmit nem tudunk biztosan.
  const blocked = new Set();
  for (const row of rows) {
    if (row.note) blocked.add(row.key);
    else if (blocked.has(parentOf(row.key)) && row.key.includes("/")) {
      row.note = "its directory can't be compared";
      blocked.add(row.key);
    }
  }
  return rows;
}

/** @param {Row} row @param {Rules} rules @returns {State} */
function stateOf({ left, right, note, sums }, { by, filtered }) {
  if (note) return "conflict";
  if (filtered && (left ?? right)?.dir) return "equal"; // nem tudjuk, tényleg üres-e; a fájlokkal együtt úgyis létrejön
  if (!right) return "leftOnly";
  if (!left) return "rightOnly";
  if (left.dir) return "equal";
  const same = left.size === right.size;
  if (by === "size") return same ? "equal" : "different";
  if (by === "contents" && same && sums === "same") return "equal";
  const gap = left.time - right.time;
  if (Math.abs(gap) <= TOLERANCE) return by === "date" && same ? "equal" : "different";
  return gap > 0 ? "leftNewer" : "rightNewer";
}

/** @param {State} state @param {Rules} rules @returns {Action} */
function actionOf(state, { way, mirror }) {
  if (way === "left") { // ugyanaz tükörben
    /** @type {Record<State, State>} */
    const turned = { equal: "equal", conflict: "conflict", different: "different", leftOnly: "rightOnly", rightOnly: "leftOnly", leftNewer: "rightNewer", rightNewer: "leftNewer" };
    const action = actionOf(turned[state], { by: "date", way: "right", mirror, filtered: false });
    return action === "right" ? "left" : action === "deleteRight" ? "deleteLeft" : action;
  }
  switch (state) {
    case "leftOnly": case "leftNewer": return "right";
    case "different": return way === "right" ? "right" : "none";
    case "rightOnly": return way === "both" ? "left" : mirror ? "deleteRight" : "none";
    case "rightNewer": return way === "both" ? "left" : mirror ? "right" : "none";
    default: return "none";
  }
}

/** Az állapotok és a javasolt lépések. @param {Row[]} rows @param {Rules} rules */
export function decide(rows, rules) {
  for (const row of rows) {
    row.state = stateOf(row, rules);
    row.action = row.original = actionOf(row.state, rules);
  }
}

/**
 * Egy sor, miután a két fájlját összehasonlították, és valamelyiket átírták: a régi irány a kézzel összefésült fájlt írná felül.
 * Ha egyformák lettek, nincs vele teendő; ha nem, akkor is újra ki kell választani, merre menjen. @param {Row} row @param {boolean} same @param {Rules} rules
 */
export function settle(row, same, rules) {
  row.sums = same ? "same" : "differ";
  decide([row], rules);
  if (same) [row.state, row.original] = ["equal", "none"];
  row.action = "none";
}

/** Tehető-e ez a sorral. @param {Row} row @param {Action} action */
export function allowed({ left, right, state }, action) {
  if (action === "none") return true;
  if (state === "conflict") return false;
  if (action === "right") return Boolean(left) && !(left?.dir && right);
  if (action === "left") return Boolean(right) && !(right?.dir && left);
  // Kézzel mindkét oldalról csak olyat lehet törölni, aminek a másikon nincs párja.
  return action === "deleteLeft" ? Boolean(left) && !right : Boolean(right) && !left;
}

/** Amit külön sorban érdemes mutatni: a mappák közül csak az üresek és az ütközők. @param {Row[]} rows */
export function visibleRows(rows) {
  const filled = new Set(rows.map(({ key }) => parentOf(key)));
  return rows.filter((row) => row.state === "conflict" ? row.note !== "its directory can't be compared"
    : !(row.left ?? row.right)?.dir || (row.state !== "equal" && !filled.has(row.key)));
}

/**
 * A lépések tételei. Külön vannak, amik új helyre kerülnek (ha ott mégis van valami, a másolás kérdez) és amik felülírnak.
 * @param {Row[]} rows @param {string} leftRoot @param {string} rightRoot @param {Rules} rules
 * @returns {{ right: Work, left: Work }} right: ami a jobb oldalt változtatja
 */
export function plan(rows, leftRoot, rightRoot, rules) {
  const byKey = new Map(rows.map((row) => [row.key, row]));
  const work = () => /** @type {Work} */ ({ copies: [], replaces: [], deletes: [] });
  const result = { right: work(), left: work() };

  for (const [to, from, copy, remove] of /** @type {const} */ ([["right", "left", "right", "deleteRight"], ["left", "right", "left", "deleteLeft"]])) {
    const [source, target] = to === "right" ? [leftRoot, rightRoot] : [rightRoot, leftRoot];
    const made = new Set();
    /** A tétel neve a célban: a már ott lévő mappák írásmódja számít. @param {Row} row @returns {string} */
    const nameIn = (row) => {
      const there = row[to];
      if (there) return there.name;
      const name = /** @type {Side} */ (row[from]).name;
      const parent = byKey.get(parentOf(row.key));
      return parent && row.key.includes("/") ? `${nameIn(parent)}/${name.slice(name.lastIndexOf("/") + 1)}` : name;
    };
    /** @param {Row | undefined} row */
    const makeParents = (row) => {
      if (!row || row[to] || made.has(row.key)) return;
      if (row.key.includes("/")) makeParents(byKey.get(parentOf(row.key)));
      made.add(row.key);
      result[to].copies.push({ from: joinPath(source, /** @type {Side} */ (row[from]).name), to: joinPath(target, nameIn(row)), dir: true, size: 0 });
    };
    for (const row of rows) {
      const side = row[from];
      if (row.action !== copy || !side) continue;
      if (side.dir) {
        makeParents(row);
        continue;
      }
      if (row.key.includes("/")) makeParents(byKey.get(parentOf(row.key)));
      const list = row[to] ? result[to].replaces : result[to].copies;
      list.push({ from: joinPath(source, side.name), to: joinPath(target, nameIn(row)), dir: false, size: side.size });
    }

    // Törlés: a fájlok, aztán a kiürülő mappák, belülről kifelé. Mappa csak akkor, ha biztosan semmi nem marad benne.
    const kept = new Set(); // mappák, amikben marad valami
    const keep = (/** @type {string} */ key) => {
      for (let at = key; at && !kept.has(at); at = at.includes("/") ? parentOf(at) : "") kept.add(at);
    };
    for (const row of rows) {
      const side = row[to];
      if (!side) {
        if (row.action === copy) keep(row.key);
      } else if (row.state === "conflict" || (!side.dir && row.action !== remove) || (side.dir && (row[from] || rules.filtered || (row.original !== remove && row.action !== remove)))) keep(row.key);
    }
    for (const row of [...rows].reverse()) {
      const side = row[to];
      if (!side || row[from] || row.action !== remove || kept.has(row.key)) continue;
      result[to].deletes.push({ from: joinPath(target, side.name), dir: side.dir, size: side.size });
    }
  }
  return result;
}
