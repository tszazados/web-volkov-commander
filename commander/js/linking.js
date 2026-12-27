// @ts-check
import { fileURL, isSingle } from "./address.js";
import { call, server } from "./api.js";
import { ask, askForm, messageOf, screen, showError } from "./app.js";
import { operation } from "./browsing.js";
import { archiveOf, joinPath } from "./files.js";
import { ownerOf } from "./paths.js";
import { humanSize, shorten, stamp } from "./text.js";
/*
 * Ctrl+K: ideiglenes letöltő és feltöltő linkek másoknak.
 */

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
export async function shareLink() {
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
