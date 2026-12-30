import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, defaultKeys, KeyMap, keyText, refusal } from "../commander/js/keys.js";

test("minden parancs egyszer szerepel, és elfér a felirata", () => {
  for (const commands of Object.values(COMMANDS)) {
    assert.equal(new Set(commands.map(({ id }) => id)).size, commands.length);
    for (const { short } of commands) assert.ok(short.length <= 6, short);
  }
});

test("alapból minden billentyű önmaga", () => {
  const keys = new KeyMap();
  assert.equal(keys.lookup("panel", "F5"), "F5");
  assert.equal(keys.lookup("panel", "ArrowUp"), "ArrowUp");
  assert.equal(keys.lookup("panel", "x"), "x");
  assert.deepEqual(keys.save(), {});
});

test("az elvett billentyű a régi parancsát elveszti", () => {
  const keys = new KeyMap();
  assert.equal(keys.assign("panel", "#keyBar", "Ctrl+b"), "");
  assert.equal(keys.lookup("panel", "Ctrl+b"), "#keyBar");
  assert.deepEqual(keys.keysOf("panel", "Ctrl+b"), ["Shift+F7"]); // a másik megmarad
  assert.equal(keys.assign("panel", "Ctrl+b", "Alt+b"), "");
  assert.equal(keys.lookup("panel", "Alt+b"), "Ctrl+b");
  assert.equal(keys.assign("panel", "F5", "F12"), "");
  assert.equal(keys.lookup("panel", "F5"), "");
  assert.equal(keys.lookup("viewer", "Ctrl+b"), "Ctrl+b");
  const copy = new KeyMap();
  copy.load(JSON.parse(JSON.stringify(keys.save())));
  assert.deepEqual(copy.save(), keys.save());
  assert.equal(copy.assign("panel", "Ctrl+b", "Ctrl+b"), "");
  assert.equal(copy.keyOf("panel", "#keyBar"), "");
  copy.reset();
  assert.deepEqual(copy.save(), {});
});

test("a menü nem maradhat billentyű nélkül", () => {
  const keys = new KeyMap();
  assert.notEqual(keys.assign("panel", "F9", ""), "");
  assert.notEqual(keys.assign("panel", "F5", "F9"), "");
  assert.equal(keys.assign("panel", "F9", "F12"), "");
  assert.equal(keys.assign("panel", "F5", "F9"), "");
  for (const saved of [{ panel: { F9: "" } }, { panel: { F5: "F9" } }, { panel: { F5: "F12", F6: "F12" } }, { panel: { F5: 3, zzz: "F4" } }, null, { panel: { F5: "a" } }]) {
    keys.load(saved);
    assert.notEqual(keys.keyOf("panel", "F9"), "");
    const used = COMMANDS.panel.flatMap(({ id }) => keys.keysOf("panel", id));
    assert.equal(new Set(used).size, used.length);
  }
});

test("ami nem lehet", () => {
  for (const name of ["a", "é", " ", "Enter", "ArrowUp", "Ctrl+w", "Alt+F4", "Ctrl+F4", "Unidentified"]) assert.notEqual(refusal("panel", name), "", name);
  for (const name of ["Alt+a", "Ctrl+Shift+k", "F12", "Ctrl++", "Shift+ArrowUp", "NumpadAdd", "Ctrl+Enter", "Shift Shift"]) assert.equal(refusal("panel", name), "", name);
  assert.notEqual(refusal("editor", "Shift+ArrowUp"), "");
  assert.equal(keyText("Ctrl+Shift+z"), "Ctrl+Shift+Z");
  assert.equal(keyText("Ctrl++"), "Ctrl++");
  assert.equal(keyText("Alt+PageUp", "-"), "Alt-PgUp");
  assert.equal(keyText("Shift Shift", "-"), "Shift Shift");
});

test("az F11 és az F12 alapból új parancsoké, de elvehetők", () => {
  const keys = new KeyMap();
  assert.equal(keys.lookup("panel", "F12"), "#sync");
  assert.equal(keys.isCustom("panel", "F12"), false);
  assert.equal(keys.assign("panel", "F5", "F12"), "");
  assert.equal(keys.lookup("panel", "F12"), "F5");
  assert.equal(keys.keyOf("panel", "#sync"), "");
  assert.equal(keys.assign("panel", "#sync", "F12"), "");
  assert.equal(keys.isChanged("panel", "#sync"), false);
  keys.reset();
  assert.equal(keys.assign("panel", "#sync", ""), "");
  assert.equal(keys.lookup("panel", "F12"), "");
});

test("egy alapbillentyű csak egy parancsé", () => {
  for (const [context, commands] of Object.entries(COMMANDS)) {
    const all = commands.flatMap(({ id }) => defaultKeys(context, id));
    assert.equal(new Set(all).size, all.length, context);
    for (const { id } of commands) if (!id.startsWith("#")) assert.equal(defaultKeys(context, id)[0], id);
  }
});

test("egy parancsnak több billentyűje is lehet", () => {
  const keys = new KeyMap();
  assert.equal(keys.assign("panel", "F5", "Alt+c", 1), "");
  assert.equal(keys.assign("panel", "F5", "Alt+d", 2), "");
  assert.deepEqual(keys.keysOf("panel", "F5"), ["F5", "Alt+c", "Alt+d"]);
  for (const key of ["F5", "Alt+c", "Alt+d"]) assert.equal(keys.lookup("panel", key), "F5");
  assert.deepEqual([keys.isCustom("panel", "F5"), keys.isCustom("panel", "Alt+c")], [false, true]);
  assert.equal(keys.keyOf("panel", "F5"), "F5"); // a menükben
  assert.equal(keys.assign("panel", "F5", "Alt+c", 0), ""); // ami már az övé, nem kerül bele kétszer
  assert.deepEqual(keys.keysOf("panel", "F5"), ["Alt+c", "Alt+d"]);
  assert.equal(keys.lookup("panel", "F5"), "");
  assert.equal(keys.assign("panel", "F6", "Alt+c", 1), ""); // csak azt az egyet veszi el
  assert.deepEqual([keys.keysOf("panel", "F5"), keys.keysOf("panel", "F6")], [["Alt+d"], ["F6", "Alt+c"]]);
  const copy = new KeyMap();
  copy.load(JSON.parse(JSON.stringify(keys.save())));
  assert.deepEqual(copy.save(), { panel: { F5: "Alt+d", F6: ["F6", "Alt+c"] } });
  assert.deepEqual(copy.changes.map(({ label, keys: own }) => [label, own]), [["Copy", ["Alt+d"]], ["Rename or move", ["F6", "Alt+c"]]]);
  assert.equal(copy.set("panel", "F5", ["F5"]), "");
  assert.equal(copy.isChanged("panel", "F5"), false);
  assert.equal(copy.assign("panel", "F9", "Alt+m", 1), "");
  assert.equal(copy.assign("panel", "F5", "F9", 1), ""); // a menünek van másik
  assert.notEqual(copy.assign("panel", "F5", "Alt+m", 1), "");
  assert.notEqual(copy.assign("panel", "F9", "", 0), "");
});

test("a régi mentés egy szöveget tartalmaz, és a második billentyű külön parancs volt", () => {
  const keys = new KeyMap();
  keys.load({ panel: { "Ctrl+m": "Alt+m", "#keyBar": "Shift+F12", "Ctrl+q": "" }, viewer: { F10: "Alt+q" }, editor: { "Ctrl+s": "", "Ctrl+f": "Alt+f", F2: "F5" } });
  assert.deepEqual(keys.keysOf("panel", "Ctrl+m"), ["Alt+m", "Shift+F6"]);
  assert.deepEqual(keys.keysOf("panel", "Ctrl+q"), ["Ctrl+F3"]);
  assert.equal(keys.lookup("panel", "Shift+F12"), "#keyBar"); // az új alapbillentyű nem veszi el
  assert.deepEqual(keys.keysOf("panel", "#compare"), []);
  assert.deepEqual(keys.keysOf("viewer", "F3"), ["F3", "Alt+q"]);
  assert.deepEqual([keys.keysOf("editor", "F2"), keys.keysOf("editor", "F7")], [["F5"], ["F7", "Alt+f"]]);
  const copy = new KeyMap();
  copy.load(JSON.parse(JSON.stringify(keys.save())));
  assert.deepEqual(copy.save(), keys.save());
  for (const id of ["Ctrl+m", "Ctrl+q", "#compare", "#keyBar"]) assert.deepEqual(copy.keysOf("panel", id), keys.keysOf("panel", id));
});

test("a verziószám mindenhol ugyanaz", async () => {
  const { VERSION } = await import("../commander/js/version.js");
  const { readFileSync } = await import("node:fs");
  assert.ok(readFileSync(new URL("../helper/winres/winres.json", import.meta.url), "utf8").includes(`"FileVersion": "${VERSION}"`));
});
