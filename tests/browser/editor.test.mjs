import assert from "node:assert/strict";
import { chmodSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start, until } from "./browser.mjs";

const LIMIT = 30 << 20;

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
});
after(() => t?.stop());

const lines = () => t.run(`const { app } = await import("./app.js"); return app.editor?.lines.length`);

test("a file of 30 MB can be changed and saved", { skip }, async () => {
  const line = `const value = "szöveg"; // ${"-".repeat(70)}\n`;
  const count = Math.floor((LIMIT - 10) / Buffer.byteLength(line));
  const text = line.repeat(count);
  writeFileSync(`${t.files}/a.js`, text);
  await t.open(t.files, t.files);
  await t.press("ArrowDown", "F4");
  await t.see("const value");
  assert.equal(await lines(), count);
  await t.type("//new");
  await t.press("Enter", "Ctrl+a", "Delete");
  assert.equal(await lines(), 1);
  await t.press("Ctrl+z"); // ennyi sort a splice már nem fogadna el
  assert.equal(await lines(), count + 1);
  await t.press("F2");
  await until(async () => !(await t.run(`const { app } = await import("./app.js"); return app.editor.modified`)), "it is saved");
  assert.ok(readFileSync(`${t.files}/a.js`, "utf8") === `//new\n${text}`);
  chmodSync(`${t.files}/a.js`, 0o444);
  chmodSync(t.files, 0o555);
  await t.type("x");
  await t.press("F2");
  await t.see("There was an error writing the file"); // és nem mondja mentettnek
  chmodSync(t.files, 0o755);
  chmodSync(`${t.files}/a.js`, 0o644);
  await t.press("Enter");
  await t.see("There was an error", false);
  assert.ok(await t.run(`const { app } = await import("./app.js"); return app.editor.modified`));
  assert.deepEqual(t.errors, []);
});

test("a larger one is offered for viewing", { skip }, async () => {
  writeFileSync(`${t.files}/a.js`, "x".repeat(LIMIT + 1));
  await t.open(t.files, t.files);
  await t.press("ArrowDown", "F4");
  await t.see("is too large for Edit.");
  await t.press("Escape");
});
