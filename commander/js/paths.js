// @ts-check
/**
 * Útvonalak. A szerver útvonalai /-rel kezdődnek; a böngészőben felvett helyi mappák meghajtóbetűvel:
 * "L:/alma/körte"; a segédprogram (a böngésző gépe) "pc:" előtaggal: "pc:/home/tib", "pc:/C:/Users";
 * a segédprogram hálózati kapcsolatai a nevükkel: "net:munka/var/www".
 */

/** A böngészőben felvett helyi mappa (L:–P:). @param {string} path */
export const isLocal = (path) => /^[A-Z]:/.test(path);

/** A segédprogram útvonala: a böngésző gépe vagy egy hálózati kapcsolata. @param {string} path */
export const isHelper = (path) => path.startsWith("pc:") || path.startsWith("net:");

/** Egy hálózati kapcsolat útvonala. @param {string} path */
export const isNetwork = (path) => path.startsWith("net:");

/** A hálózati kapcsolat neve ("net:munka/…" → "munka"). @param {string} path */
export const networkName = (path) => /^net:([^/]*)/.exec(path)?.[1] ?? "";

/** "L:/a/b" → { drive: "L:", rest: "/a/b" }; a szerveren a drive üres. @param {string} path */
export function splitDrive(path) {
  const match = /^([A-Z]:|pc:|net:[^/]+)(\/.*)?$/.exec(path);
  return match ? { drive: match[1], rest: match[2] || "/" } : { drive: "", rest: path };
}

/** A meghajtó gyökere: "/" vagy "L:/". @param {string} path */
export const driveRoot = (path) => `${splitDrive(path).drive}/`;

/** @param {string} path */
export const isRoot = (path) => splitDrive(path).rest === "/";

/** @param {string} path @param {string} name */
export function joinPath(path, name) {
  const { drive, rest } = splitDrive(path);
  if (name === "..") return drive + (rest.slice(0, rest.lastIndexOf("/")) || "/");
  return drive + (rest === "/" ? "/" + name : `${rest}/${name}`);
}

/** A mappa a / jellel a végén, ami után a benne lévők neve jön. @param {string} path */
export const prefixOf = (path) => joinPath(path, "");

/** @param {string} path @param {string} folder */
export function isInside(path, folder) {
  const inner = splitDrive(path);
  const outer = splitDrive(folder);
  return inner.drive === outer.drive && `${inner.rest}/`.startsWith(outer.rest === "/" ? "/" : `${outer.rest}/`);
}

/** @param {string} path */
export const baseName = (path) => path.slice(path.lastIndexOf("/") + 1);

/** @param {string} path */
export const dirName = (path) => joinPath(path, "..");

/** A . és .. feloldása; a gyökérből nem lehet kilépni. @param {string} path */
export function normalize(path) {
  const { drive, rest } = splitDrive(path);
  /** @type {string[]} */
  const parts = [];
  for (const part of rest.split("/")) {
    if (part === "..") parts.pop();
    else if (part && part !== ".") parts.push(part);
  }
  return `${drive}/${parts.join("/")}`;
}

/**
 * A beírt név teljes útvonala. Meghajtóbetűvel a helyi meghajtón, pc:-vel és net:névvel a segédprogramon, /-rel vagy ~-mal a szerveren,
 * különben a base mappához képest. A ~ feloldása a szerver dolga, ezért az változatlan marad.
 * @param {string} base @param {string} input
 */
export function resolvePath(base, input) {
  if (/^pc:/i.test(input)) return normalize(`pc:/${input.slice(3)}`);
  const remote = /^net:([^/]+)(.*)$/i.exec(input);
  if (remote) return normalize(`net:${remote[1]}/${remote[2]}`);
  const drive = /^([a-zA-Z]):(.*)$/.exec(input);
  if (drive) return normalize(`${drive[1].toUpperCase()}:/${drive[2]}`);
  if (input === "~" || input.startsWith("~/")) return input;
  if (input.startsWith("/")) return normalize(input);
  return normalize(joinPath(base, input));
}
