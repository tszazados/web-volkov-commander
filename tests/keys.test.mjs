import assert from "node:assert/strict";
import test from "node:test";
import { COMMANDS, KeyMap, keyText, refusal } from "../commander/js/keys.js";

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
  assert.equal(keys.keyOf("panel", "Ctrl+b"), "");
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
    const used = COMMANDS.panel.map(({ id }) => keys.keyOf("panel", id)).filter(Boolean);
    assert.equal(new Set(used).size, used.length);
  }
});

test("ami nem lehet", () => {
  for (const name of ["a", "é", " ", "Enter", "ArrowUp", "Ctrl+w", "Alt+F4", "Unidentified"]) assert.notEqual(refusal("panel", name), "", name);
  for (const name of ["Alt+a", "Ctrl+Shift+k", "F12", "Ctrl++", "Shift+ArrowUp", "NumpadAdd", "Ctrl+Enter"]) assert.equal(refusal("panel", name), "", name);
  assert.notEqual(refusal("editor", "Shift+ArrowUp"), "");
  assert.equal(keyText("Ctrl+Shift+z"), "Ctrl+Shift+Z");
  assert.equal(keyText("Ctrl++"), "Ctrl++");
  assert.equal(keyText("Alt+PageUp", "-"), "Alt-PgUp");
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

test("a verziószám mindenhol ugyanaz", async () => {
  const { VERSION } = await import("../commander/js/version.js");
  const { readFileSync } = await import("node:fs");
  assert.ok(readFileSync(new URL("../helper/winres/winres.json", import.meta.url), "utf8").includes(`"FileVersion": "${VERSION}"`));
});
