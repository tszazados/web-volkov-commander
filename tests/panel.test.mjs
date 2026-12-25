import assert from "node:assert/strict";
import test from "node:test";
import { makeItem } from "../commander/js/files.js";
import { Panel } from "../commander/js/panel.js";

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
