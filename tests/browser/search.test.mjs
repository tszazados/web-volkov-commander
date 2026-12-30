import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
  mkdirSync(`${t.files}/a/b`, { recursive: true });
  for (const name of ["a/one.txt", "a/b/two.txt", "three.txt"]) writeFileSync(`${t.files}/${name}`, "pear");
  writeFileSync(`${t.files}/a/four.md`, "apple");
});
after(() => t?.stop());

/** @param {string} mask */
async function find(mask) {
  await t.press("Alt+F7");
  await t.see("Containing:");
  await t.type(mask); // az első betűje a régit törli
  await t.press("Enter");
}
const tabs = () => t.run(`const { tabs, panels } = await import("./app.js"); return tabs.map((side, i) => side.map((tab) => (tab === panels[i] ? ">" : "") + (tab.results?.label ?? "")))`);

test("the results go into the panel", { skip }, async () => {
  await t.open();
  await find("*.txt");
  await t.see("3 files found.");
  await t.press("p");
  await t.see(/^║a\/b\/two +txt│/m);
  assert.deepEqual(await tabs(), [[`>Found: *.txt in 127.0.0.1:${t.files}`], [">"]]);
});

test("a search that is ready can go on a new tab", { skip }, async () => {
  await t.open();
  await find("*.txt");
  await t.see("[ new Tab ]");
  await t.press("t");
  await t.see(`2:Found: *.txt in`);
  assert.deepEqual(await tabs(), [["", `>Found: *.txt in 127.0.0.1:${t.files}`], [">"]]);
});

test("searches go on in the background, beside each other, and open a tab at the end", { skip }, async () => {
  await t.open();
  const first = t.gate.hold("mask=*.txt");
  const second = t.gate.hold("mask=*.md");
  await find("*.txt");
  await t.see("[ Background ]");
  await t.press("b");
  await t.see("Find File: searching");
  await find("*.md");
  await t.see("[ Background ]");
  await t.press("b");
  await t.see("Find File: searching +1");
  await t.press("Shift+F2");
  await t.see(/running +Find File: \*\.md in/);
  await t.press("Escape");
  assert.deepEqual(await tabs(), [[">"], [">"]]);

  second(); // a később indított van előbb kész
  await t.see(" 2:*.md ");
  await t.see(/^║three +txt│/m); // a panel maradt, ahol volt
  first();
  await t.see(" 3:*.txt ");
  assert.deepEqual(await tabs(), [[">", `Found: *.md in 127.0.0.1:${t.files}`, `Found: *.txt in 127.0.0.1:${t.files}`], [">"]]);
  await t.see("Find File: 3 found");
  await t.press("Ctrl+3");
  await t.see(/^║a\/b\/two +txt│/m);
  assert.deepEqual(t.errors, []);
});

test("the window of a search in the background", { skip }, async () => {
  await t.open();
  const go = t.gate.hold("mask=*.txt");
  await find("*.txt");
  await t.see("[ Background ]");
  await t.press("b", "Shift+F2");
  await t.see("Enter: show it");
  await t.press("Enter");
  await t.see("[ Stop ]");
  await t.press("Escape"); // csak otthagyja
  await t.see("[ Stop ]", false);
  await t.see("Find File: searching");
  await t.press("Shift+F2");
  await t.see("Enter: show it");
  await t.press("Enter");
  await t.see("[ Stop ]");
  go();
  await t.see("3 files found.");
  assert.deepEqual(await tabs(), [[">"], [">"]]); // nézik: nem kell fül
  await t.press("p");
  await t.see(/^║a\/b\/two +txt│/m);
  assert.deepEqual(await tabs(), [[`>Found: *.txt in 127.0.0.1:${t.files}`], [">"]]);
});

test("without tabs the results wait among the jobs", { skip }, async () => {
  await t.open(t.files, t.files, { tabs: false });
  const go = t.gate.hold("mask=*.txt");
  await find("*.txt");
  await t.see("[ Background ]");
  await t.press("b");
  await t.see("Find File: searching");
  go();
  await t.see("Find File: 3 found");
  await t.press("Shift+F2");
  await t.see(/done +Find File: \*\.txt in/);
  await t.press("Escape"); // még nem nézték meg
  await t.see("Find File: 3 found");
  await t.press("Shift+F2");
  await t.see("Enter: show it");
  await t.press("Enter");
  await t.see("[ New search ]");
  await t.press("g"); // Go to
  await t.see(/^║two +txt│|^║one +txt│|^║three +txt│/m);
  assert.deepEqual(t.errors, []);
});

test("a stopped one leaves nothing, a fourth has to wait", { skip }, async () => {
  await t.open();
  const go = t.gate.hold("action=findfiles");
  for (let i = 0; i < 3; i++) {
    await find("*.txt");
    await t.see("[ Background ]");
    await t.press("b");
    await t.see("[ Background ]", false);
  }
  await find("*.txt");
  await t.see("[ Background ]");
  await t.press("b");
  await t.see("3 searches are running in the background already.");
  await t.press("Escape", "q");
  await t.see("[ Background ]", false);
  await t.press("Shift+F2");
  await t.see("Del: stop it");
  await t.press("Delete");
  await t.see("Do you wish to stop this?");
  await t.press("Enter");
  await t.see(/stopped +Find File/);
  await t.press("Escape");
  await t.see("Find File: searching +1");
  go();
  await t.see(" 3:*.txt ");
  assert.equal((await tabs())[0].length, 3);
  assert.deepEqual(t.errors, []);
});

test("duplicates", { skip }, async () => {
  await t.open(t.files, t.files, { keys: { panel: { "#duplicates": "Alt+d" } } });
  await t.press("Alt+d");
  await t.see("Files are the same if all of their content is.");
  await t.press("Enter");
  await t.see("3 files in 1 group, 8B could be freed");
  await t.press("p");
  await t.see("Of each group select all but one.");
  await t.press("Enter");
  await t.see("8 bytes in 2 selected files");
  assert.deepEqual(t.errors, []);
});
