// @ts-check
import { shorten } from "./text.js";
/**
 * Útvonalak. A szerver útvonalai /-rel kezdődnek; a böngészőben felvett helyi mappák meghajtóbetűvel:
 * "L:/alma/körte"; a segédprogram (a böngésző gépe) "pc:" előtaggal: "pc:/home/tib", "pc:/C:/Users";
 * a segédprogram hálózati kapcsolatai a nevükkel: "net:munka/var/www".
 */

/** Az átmeneti panel: nem mappa, a tételeinek a neve maga a teljes útvonaluk. */
export const TEMP = "temp:";

/** A böngészőben felvett helyi mappa (L:–P:). @param {string} path */
export const isLocal = (path) => /^[A-Z]:/.test(path);

/** A segédprogram útvonala: a böngésző gépe vagy egy hálózati kapcsolata. @param {string} path */
export const isHelper = (path) => path.startsWith("pc:") || path.startsWith("net:");

/** Egy hálózati kapcsolat útvonala. @param {string} path */
export const isNetwork = (path) => path.startsWith("net:");

/** Egy Android-telefon útvonala: "net:adb-Pixel_6/sdcard". @param {string} path */
export const isPhone = (path) => path.startsWith("net:adb-");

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
export const isRoot = (path) => path === TEMP || splitDrive(path).rest === "/";

/** @param {string} path @param {string} name */
export function joinPath(path, name) {
  if (path === TEMP) return name === ".." ? TEMP : name;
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

/** Egy találat mappája a panel mappájához képest ("" maga a panel mappája); az átmeneti panelen a teljes útvonala. @param {string} base @param {string} name */
export const folderOf = (base, name) => (base === TEMP ? dirName(name) : name.slice(0, Math.max(0, name.lastIndexOf("/"))));

/** A Windows egy mappája vagy fájlja a segédprogramon át. @param {string} path */
export const isWindows = (path) => /^pc:\/[A-Z]:/i.test(path);

/** Ahogyan azon a gépen írják: "C:\\mappa", vagy "/home/én". @param {string} path */
export const nativePath = (path) => (isWindows(path) ? path.slice(4).replaceAll("/", "\\").replace(/^(.:)$/, "$1\\") : isHelper(path) && !isNetwork(path) ? path.slice(3) : path);

/** Ahogyan a panelek tetején és a parancssorban látszik: a Windows mappái a saját írásmódjukkal. @param {string} path */
export const shownPath = (path) => (isWindows(path) ? nativePath(path) : path);

/** A szerver neve a panelek tetején: ahogy a címsorban van, akár IP-cím. A main.js átírhatja. */
export const place = { host: globalThis.location?.hostname ?? "" };

/** Ahol az útvonal van: "example.com:", "pc:", "net:munka", "L:". @param {string} path */
export const placeOf = (path) => splitDrive(path).drive || (path !== TEMP && place.host ? `${place.host}:` : "");

/**
 * A panel tetejére: hogy hol van, és az útvonal; ha nem fér ki, a gép neve a hely felénél többet csak a rövid útvonaltól kap, és egészen szűk helyen kimarad.
 * @param {string} path @param {number} [room]
 */
export function placedPath(path, room = Infinity) {
  if (ownerOf(path) !== "server" || path === TEMP) return shorten(isWindows(path) ? `pc:${nativePath(path)}` : path, room);
  const host = placeOf(path);
  if (host.length + path.length <= room) return host + path;
  if (room < 20) return shorten(path, room);
  const name = shorten(host, Math.max(Math.floor(room / 2), room - path.length));
  return name + shorten(path, room - name.length);
}

/** Parancssorba írva: ha kell, idézőjelek közt, a bash vagy (a Windows mappáiban) a cmd szabályai szerint. @param {string} text @param {string} folder ahol a parancs fut */
export function quote(text, folder) {
  if (isWindows(folder)) return /^[\p{L}\p{N}._\\/:~#$@-]+$/u.test(text) ? text.replaceAll("/", "\\") : `"${text.replaceAll("/", "\\")}"`;
  return /^[\p{L}\p{N}._/+:@%,-]+$/u.test(text) ? text : `'${text.replaceAll("'", "'\\''")}'`;
}

/** Kié az útvonal: a szerveré, a segédprogramé, vagy egy hálózati kapcsolaté; a böngésző helyi mappái mind egyek. @param {string} path */
export const ownerOf = (path) => (isLocal(path) ? "local" : isNetwork(path) ? splitDrive(path).drive : isHelper(path) ? "helper" : "server");

/** Amelyik nevű fájlba be lehet lépni; ugyanez a lista van az archive.php-ban és a segédprogramban. */
const ARCHIVE_NAME = /\.(zip|jar|war|apk|xpi|epub|cbz|docx|xlsx|pptx|odt|ods|odp|7z|cb7|rar|cbr|iso|tar|tgz|tbz2?|txz|tzst|gz|bz2|xz|zst)$/i;
/** Ezek is tömörített fájlok, de Enterre nem ez az, amit várnánk (Ctrl+PgDn-re megnyílnak). */
const DOCUMENT_NAME = /\.(epub|docx|xlsx|pptx|odt|ods|odp|apk|xpi)$/i;
/** Ilyen archívumot készíteni is tudunk; a 7z-hez és a rarhoz ott kell lennie a 7-Zipnek, illetve a WinRARnak. */
const NEW_ARCHIVE = /\.(zip|cbz|7z|cb7|rar|cbr|tar|tar\.gz|tgz|tar\.xz|txz|tar\.zst|tzst)$/i;

/** @param {string} name */
export const isArchive = (name) => ARCHIVE_NAME.test(name);
/** @param {string} name */
export const opensOnEnter = (name) => ARCHIVE_NAME.test(name) && !DOCUMENT_NAME.test(name);
/** @param {string} name */
export const canCreateArchive = (name) => NEW_ARCHIVE.test(name);

/** Amelyiknek jelszava is lehet. @param {string} name */
export const canLockArchive = (name) => /\.(zip|cbz|7z|cb7|rar|cbr)$/i.test(name);

/** Lehet-e az útvonal egy archívumon belül (hogy tényleg, azt csak a gazdája tudja: mappát is hívhatnak így). @param {string} path */
export const maybeInArchive = (path) => path.split("/").slice(0, -1).some(isArchive);

/** A panelekben eddig megnyitott archívumok. @type {Set<string>} */
export const openedArchives = new Set();

/** Az archívum, amelyikben az útvonal van, vagy "". @param {string} path */
export const archiveOf = (path) => [...openedArchives].find((archive) => path === archive || path.startsWith(`${archive}/`)) ?? "";

/** A legkülső tömörített fájl az útvonalban, a neve alapján, vagy "". @param {string} path */
export function outerArchive(path) {
  const parts = path.split("/");
  const at = parts.findIndex(isArchive);
  return at < 0 ? "" : parts.slice(0, at + 1).join("/");
}

/** Van-e ott lomtár: a szerveren és a segédprogram gépén, de hálózaton, helyi mappában és archívumban nincs. @param {string} path */
export const hasTrash = (path) => !isLocal(path) && !isNetwork(path) && !archiveOf(dirName(path));

/** Amelyik nem egy másik kiválasztott mappa része: a mappával együtt az is megy. @param {string[]} chosen */
export function outermost(chosen) {
  const all = new Set(chosen);
  return [...all].filter((path) => {
    for (let at = path.lastIndexOf("/"); at > 0; at = path.lastIndexOf("/", at - 1)) if (all.has(path.slice(0, at))) return false;
    return true;
  });
}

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
 * különben a base mappához képest. A Windows írásmódja ("C:\\mappa") mindig a segédprogram gépét jelenti. A ~ feloldása a szerver dolga, ezért az változatlan marad.
 * @param {string} base @param {string} input
 */
export function resolvePath(base, input) {
  if (base === TEMP && !/^([/~]|pc:|net:|[a-z]:)/i.test(input)) throw new Error("Type the full path");
  if (/^[a-z]:\\/i.test(input) || (isWindows(base) && /^[a-z]:/i.test(input) && !/^[l-p]:/i.test(input))) return normalize(`pc:/${input[0].toUpperCase()}:/${input.slice(2).replaceAll("\\", "/")}`);
  if (isWindows(base) && !/^([/~]|pc:|net:|[a-z]:)/i.test(input)) input = input.replaceAll("\\", "/");
  if (/^pc:/i.test(input)) return normalize(`pc:/${input.slice(3)}`);
  const remote = /^net:([^/]+)(.*)$/i.exec(input);
  if (remote) return normalize(`net:${remote[1]}/${remote[2]}`);
  const drive = /^([a-zA-Z]):(.*)$/.exec(input);
  if (drive) return normalize(`${drive[1].toUpperCase()}:/${drive[2]}`);
  if (input === "~" || input.startsWith("~/")) return input;
  if (input.startsWith("/")) return normalize(input);
  return normalize(joinPath(base, input));
}
