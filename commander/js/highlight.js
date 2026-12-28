// @ts-check
import { isArchive, isHidden } from "./files.js";
import { baseName } from "./paths.js";
/**
 * A fájlnevek színe a panelen, a fajtájuk szerint, mint a far2l-ben. Csak a név színes; a kurzor és a kijelölés színe erősebb nála.
 * @typedef {import("./files.js").Item} Item
 */

/** Kikapcsolható (Options / Highlight files). */
export const highlight = { on: true };

/** DOS-os színek; a többi összeállításban a colors.js cseréli le őket. */
export const DIRECTORY = 0x1f;
export const PROGRAM = 0x1a;
export const ARCHIVE = 0x1d;
export const MEDIA = 0x16;
export const FAINT = 0x17;

const PROGRAMS = /\.(exe|com|bat|cmd|msi|ps1|appimage)$/i;
const MEDIA_NAMES = /\.(png|jpe?g|gif|webp|bmp|ico|svg|avif|hei[cf]|tiff?|psd|xcf|raw|cr2|nef|arw|dng|mp3|ogg|oga|opus|flac|wav|m4a|aac|wma|mid|mp4|m4v|webm|mkv|mov|avi|wmv|mpe?g|flv|3gp|ogv)$/i;
const LEFTOVERS = /(~|\.(bak|old|orig|tmp|temp|swp|part|crdownload))$/i;
/** Belül zip, de senki sem archívumnak nézi. */
const DOCUMENTS = /\.(docx|xlsx|pptx|odt|ods|odp|epub)$/i;

/** A név színe, vagy 0, ha a rendes. A fajta erősebb a futtatható jelnél: egy csatolt Windows-meghajtón minden futtatható. @param {Item} item */
export function toneOf(item) {
  const name = baseName(item.fullName);
  if (isHidden(item)) return FAINT;
  if (item.dir) return DIRECTORY;
  if (LEFTOVERS.test(name)) return FAINT;
  if (isArchive(name) && !DOCUMENTS.test(name)) return ARCHIVE;
  if (MEDIA_NAMES.test(name)) return MEDIA;
  return PROGRAMS.test(name) || (item.mode & 0o111) !== 0 && !DOCUMENTS.test(name) ? PROGRAM : 0;
}
