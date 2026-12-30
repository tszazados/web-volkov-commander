import assert from "node:assert/strict";
import test from "node:test";
import { makeItem } from "../commander/js/files.js";
import { Panel, rightsText } from "../commander/js/panel.js";

const list = (...names) => names.map((name, i) => makeItem({ name: name.replace("/", ""), dir: name.endsWith("/"), size: 1, time: 0, mode: 0 }, i));
const names = (panel) => panel.items.map((item) => item.fullName);
function fresh() {
  const panel = new Panel();
  panel.show("/a", list("../", "docs/", "main.js", "almafa.txt", "makefile", "readme.md"));
  return panel;
}

test("a gyorskereső a név belsejében is talál, de az elején lévő az első", () => {
  const panel = fresh();
  assert.ok(panel.find({ text: "MA", anywhere: true }, false));
  assert.equal(panel.currentItem.fullName, "main.js");
  assert.equal(names(panel).length, 6);
  assert.ok(panel.find({ text: "maf", anywhere: true }, false));
  assert.equal(panel.currentItem.fullName, "almafa.txt");
  assert.ok(!panel.find({ text: "maf", anywhere: false }, false));
  assert.ok(!panel.find({ text: ".", anywhere: false }, false)); // a ".." nem találat
});

test("szűrésnél csak a találatok látszanak, a mappák közül is", () => {
  const panel = fresh();
  assert.ok(panel.find({ text: "ma", anywhere: true }, true));
  assert.deepEqual(names(panel), ["..", "almafa.txt", "main.js", "makefile"]);
  assert.ok(!panel.find({ text: "max", anywhere: true }, true)); // nincs ilyen: marad az előző
  assert.deepEqual(names(panel).length, 4);
  panel.find({ text: "zzz", anywhere: true }, true, true);
  assert.deepEqual(names(panel), [".."]);
  panel.setNarrow(null);
  assert.equal(names(panel).length, 6);
});

test("a kurzor a találatok között lép", () => {
  const panel = fresh();
  const search = { text: "ma", anywhere: true };
  panel.find(search, false);
  panel.findNext(search, 1);
  assert.equal(panel.currentItem.fullName, "makefile");
  panel.findNext(search, 1);
  assert.equal(panel.currentItem.fullName, "makefile");
  panel.findNext(search, -1);
  panel.findNext(search, -1);
  assert.equal(panel.currentItem.fullName, "almafa.txt");
});

test("a művelet csak a látható kijelöltekre vonatkozik, és a szűrés után mind megvan", () => {
  const panel = fresh();
  panel.mark(names(panel).indexOf("readme.md"), true);
  panel.find({ text: "ma", anywhere: true }, true);
  panel.mark(names(panel).indexOf("main.js"), true);
  assert.deepEqual(panel.operands.map((item) => item.fullName), ["main.js"]);
  panel.setNarrow(null);
  assert.deepEqual(panel.operands.map((item) => item.fullName), ["main.js", "readme.md"]);
  assert.equal(panel.currentItem.fullName, "main.js");
});

test("a szűrés az újraolvasást túléli, a mappaváltást nem, és az új fájlt nem rejti el", () => {
  const panel = fresh();
  panel.find({ text: "ma", anywhere: true }, true);
  panel.show("/a", list("../", "main.js", "other"), "main.js");
  assert.deepEqual(names(panel), ["..", "main.js"]);
  panel.show("/a", list("../", "main.js", "other"), "other");
  assert.deepEqual(names(panel), ["..", "main.js", "other"]);
  panel.find({ text: "ma", anywhere: true }, true);
  panel.show("/b", list("../", "x"));
  assert.deepEqual(names(panel), ["..", "x"]);
});

test("a jogok, mint az ls-ben; Windowson az attribútumok", () => {
  const cases = { 0o755: "rwxr-xr-x", 0o640: "rw-r-----", 0: "---------", 0o4755: "rwsr-xr-x", 0o2644: "rw-r-Sr--", 0o1777: "rwxrwxrwt", 0o1776: "rwxrwxrwT" };
  for (const [mode, text] of Object.entries(cases)) assert.equal(rightsText({ mode: Number(mode) }), text);
  assert.equal(rightsText({ mode: 0o444, attributes: 33 }), "R--A");
});

/** A képernyő helyett: a sorai szövegként. */
function drawn(panel, width, height = 8) {
  const rows = Array.from({ length: height }, () => Array(width).fill(" "));
  const screen = { attr() {}, colorize() {}, printAt: (x, y, text) => [...text].forEach((char, i) => { rows[y][x + i] = char; }) };
  panel.draw(screen, 0, width, height, { active: true, miniStatus: true, other: panel, quick: {} });
  return rows.map((row) => row.join(""));
}

test("a nézetek oszlopai", () => {
  const panel = new Panel();
  const item = (name, more) => makeItem({ name, dir: false, size: 7, time: 0, mode: 0o644, ...more }, 0);
  panel.show("/a", [item("..", { dir: true, owner: "root:root", mode: 0o755 }), item("a.txt", { owner: "bob:users" }), item("b"), item("c"), item("d"), item("e")]);
  assert.match(drawn(panel, 80)[1], /Name .*│ +Size +│ +Date +│ Time ║/);
  panel.view = "rights";
  const wide = drawn(panel, 80);
  assert.match(wide[1], /Name .*│ +Size +│ +Rights +│ +Owner +║/);
  assert.match(wide[2], /^║\.\. +│ +▶UP--DIR◀│rwxr-xr-x│root:root +║$/);
  assert.match(wide[3], /^║a +txt│ +7│rw-r--r--│bob:users +║$/);
  assert.match(wide[4], /│rw-r--r--│ +║$/); // régi segédprogram: a tulajdonos nem ismert
  assert.deepEqual([5, 40, 55, 70].map((x) => panel.sortAt(x)), ["name", "size", null, null]);
  const narrow = drawn(panel, 40);
  assert.match(narrow[3], /^║a +txt│rw-r--r--│bob:users +║$/);
  assert.ok(narrow.every((row) => row.length === 40));
  panel.path = "C:/a"; // a böngésző helyi mappáinál a jogokat nem tudni
  assert.match(drawn(panel, 80)[4], /│ +7│ +│ +║$/);

  panel.view = "medium";
  const medium = drawn(panel, 40);
  assert.equal(medium[1].match(/Name/g).length, 2);
  assert.match(medium[2], /^║\.\. +│c +║$/);
  assert.equal(panel.sortAt(5), null);
  assert.equal(panel.indexAt(25, 2), 3);
  panel.right();
  assert.equal(panel.currentItem.fullName, "c");
  panel.left();
  assert.equal(panel.currentItem.fullName, "..");
  panel.view = "brief";
  assert.equal(drawn(panel, 40)[1].match(/Name/g).length, 3);
});
