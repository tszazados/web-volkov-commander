// @ts-check
/*
 * A legutóbb megnyitott mappák, a legújabb a végén. Mindig a böngésző tárolójából olvassuk: a Commander több ablaka közös listát ír.
 */

const KEY = "commander.directories";
const MOST = 100;

/** @returns {string[]} */
export function visited() {
  try {
    const saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(saved) ? saved.filter((path) => typeof path === "string") : [];
  } catch {
    return [];
  }
}

/** @param {string} path */
export function remember(path) {
  const list = visited();
  if (list.at(-1) !== path) store([...list.filter((old) => old !== path), path]);
}

/** @param {string} path */
export const forget = (path) => store(visited().filter((old) => old !== path));

/** @param {string[]} list */
function store(list) {
  localStorage.setItem(KEY, JSON.stringify(list.slice(-MOST)));
}
