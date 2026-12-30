import assert from "node:assert/strict";
import test from "node:test";
import { PaletteWindow, search } from "../commander/js/palette.js";

const entry = (label, group = "", more = {}) => ({ label, group, keys: [], hot: true, words: "", action: () => {}, ...more });
const ENTRIES = [
  entry("Copy", "Files", { keys: ["F5"] }), entry("cOpy file names", "Files"), entry("select Copies...", "Files", { action: undefined }), entry("Find file", "Commands", { words: "search" }),
  entry("cOlors...", "Options", { words: "theme scheme", keys: ["Ctrl+F11"] }), entry("Highlight files", "Options", { words: "Colors by file type" }),
  entry("Directory sizes", "Commands"), entry("sort by Size", "Left"), entry("sort by Size", "Right"),
];
const find = (query) => search(ENTRIES, query).map(({ label, group }) => (label.startsWith("sort") ? `${group} ${label}` : label));

test("a label's own words come before the other ones", () => {
  assert.deepEqual(find("color"), ["cOlors...", "Highlight files"]);
  assert.deepEqual(find("THEME"), ["cOlors..."]);
  assert.deepEqual(find("cop"), ["Copy", "cOpy file names", "select Copies..."]);
  assert.deepEqual(find("size"), ["Directory sizes", "Left sort by Size", "Right sort by Size"]);
  assert.deepEqual(find("size right"), ["Right sort by Size"]); // bármilyen sorrendben, a menü neve is
  assert.deepEqual(find("folder"), ["Directory sizes"]);
  assert.deepEqual(find("ctrl+f11"), ["cOlors..."]);
  assert.deepEqual(find("f5"), ["Copy"]);
  assert.deepEqual(find("xyz"), []);
  assert.equal(find("  ").length, ENTRIES.length);
});

test("typing narrows the list, Enter chooses, but not what can't be used", () => {
  /** @type {any[]} */
  const chosen = [];
  const window = new PaletteWindow(ENTRIES, (entry) => chosen.push(entry && entry.label));
  for (const key of "copies") window.key(key);
  window.key("Enter");
  assert.deepEqual(chosen, []);
  for (let i = 0; i < 6; i++) window.key("Backspace");
  window.paste("cop\n");
  window.key("ArrowDown");
  window.key("Shift Shift"); // nem betű
  window.key("Enter");
  assert.deepEqual(chosen, ["cOpy file names"]);
  window.key("Escape");
  assert.deepEqual(chosen, ["cOpy file names", null]);
});
