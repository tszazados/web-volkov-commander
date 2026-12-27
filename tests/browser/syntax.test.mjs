import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
  writeFileSync(`${t.files}/a.php`, `<?php\n// árvíz\n$név = "tűrő"; return 12;\n${"$x = 'é';\n".repeat(30_000)}/* vége\nitt */ return;\n`);
  writeFileSync(`${t.files}/b.txt`, "return 12;\n");
});
after(() => t?.stop());

const INKS = { "#55ffff": "text", "#aaaaaa": "comment", "#55ff55": "string", "#ff55ff": "number", "#ffffff": "key", "#ffff55": "name" };
/** A szó színe a képernyőn. @param {string} word */
const colorOf = async (word) => INKS[await t.run(`const { screen } = await import("./app.js"); const y = screen.text.findIndex((line) => line.includes(args[0]));
  return screen.inkAt([...screen.text[y].slice(0, screen.text[y].indexOf(args[0]))].length, y)`, word)];

test("the viewer and the editor color the source code", { skip }, async () => {
  await t.open();
  for (const [key, title] of [["F3", "View: "], ["F4", "UTF-8 LF"]]) {
    await t.press("Home", "ArrowDown", key);
    await t.see(title);
    await t.see("tűrő");
    for (const [word, kind] of [["<?php", "key"], ["árvíz", "comment"], ["$név", "name"], ["tűrő", "string"], ["return", "key"], ["12;", "number"]]) assert.equal(await colorOf(word), kind, `${key} ${word}`);
    await t.press(key === "F3" ? "End" : "Ctrl+End"); // a színekhez az egész fájl kell
    await t.see("itt */");
    await until(async () => (await colorOf("itt */")) === "comment", `${key}: the end is colored`);
    assert.equal(await colorOf("return"), "key");
    await t.press("Escape");
    await t.see(title, false);
  }
  assert.deepEqual(t.errors, []);
});

test("typing changes the colors below, too", { skip }, async () => {
  await t.open();
  await t.press("Home", "ArrowDown", "F4");
  await t.see("UTF-8 LF");
  await t.press("ArrowDown");
  await t.type("/*");
  assert.equal(await colorOf("return"), "comment");
  await t.press("Ctrl+z");
  assert.equal(await colorOf("return"), "key");
  await t.press("Escape");
});

test("other files stay plain, and it can be turned off", { skip }, async () => {
  await t.open();
  await t.press("Home", "ArrowDown", "ArrowDown", "F3");
  await t.see("return 12;");
  assert.equal(await colorOf("return"), "text");
  await t.open(undefined, undefined, { syntax: false });
  await t.press("Home", "ArrowDown", "F3");
  await t.see("árvíz");
  assert.equal(await colorOf("árvíz"), "text");
});
