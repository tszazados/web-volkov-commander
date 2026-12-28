import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
let [few, many] = ["", ""];
before(async () => {
  if (skip) return;
  t = await start();
  [few, many] = [`${t.files}/few`, `${t.files}/many`];
  for (const [folder, count] of /** @type {[string, number][]} */ ([[few, 5], [many, 99]])) {
    mkdirSync(folder);
    for (let i = 1; i <= count; i++) writeFileSync(`${folder}/${String(i).padStart(2, "0")}.txt`, "");
  }
});
after(() => t?.stop());

/** Ahol a két panel áll: a kurzor fájlja, és a legfelső látszó. */
const places = () => t.run(`const { panels } = await import("./app.js"); await new Promise(requestAnimationFrame);
  return panels.map((panel) => [panel.currentItem.fullName, panel.top])`);
/** @param {0 | 1} side @param {number} lines */
async function wheel(side, lines) {
  const { x, y } = await t.run(`const { screen } = await import("./app.js"); const { left, top } = screen.cellBox(args[0] ? screen.cols - 20 : 20, 10, 1, 1); return { x: left + 2, y: top + 2 }`, side);
  await t.page("Input.dispatchMouseEvent", { type: "mouseWheel", x, y, deltaX: 0, deltaY: lines * 33 });
}

test("the wheel moves the cursor only in the panel where we are", { skip }, async () => {
  await t.open(few, many); // a bal az aktív
  await wheel(0, 2);
  await until(async () => (await places())[0][0] === "02.txt", "the cursor moves in the active panel");
  await wheel(1, 5);
  await until(async () => (await places())[1][1] === 5, "the list moves in the other panel");
  assert.deepEqual(await places(), [["02.txt", 0], ["..", 5]]);
  await t.press("Tab");
  assert.deepEqual(await places(), [["02.txt", 0], ["..", 0]]); // ahol a kurzor áll
  await wheel(0, 2);
  await wheel(1, 3); // a sorrend miatt ekkorra az előző is megvolt
  await until(async () => (await places())[1][1] === 3, "the list moves in the active panel");
  assert.deepEqual(await places(), [["02.txt", 0], ["03.txt", 3]]); // a kurzor annyit mozdul, hogy látszódjon
  await wheel(0, -5);
  await wheel(1, 1);
  await until(async () => (await places())[1][1] === 4, "the list moves again");
  assert.deepEqual((await places())[0], ["02.txt", 0]);
  assert.deepEqual(t.errors, []);
});

test("a click on a scrolled list goes where it was seen", { skip }, async () => {
  await t.open(few, many);
  await wheel(1, 30);
  await until(async () => (await places())[1][1] === 30, "the list moves");
  const { x, y, name } = await t.run(`const { screen, panels } = await import("./app.js"); const { left, top } = screen.cellBox(screen.cols - 20, 10, 1, 1);
    return { x: left + 2, y: top + 2, name: panels[1].items[38].fullName }`);
  for (const type of ["mousePressed", "mouseReleased"]) await t.page("Input.dispatchMouseEvent", { type, x, y, button: "left", clickCount: 1 });
  await until(async () => (await places())[1][0] === name, "the cursor is there");
  assert.deepEqual((await places())[1], [name, 30]);
});

test("the checkboxes stand in columns", { skip }, async () => {
  await t.open(few, many, { keys: { panel: { "#configuration": "Alt+c" } } });
  await t.press("Alt+c");
  const rows = (await t.see("Configuration")).split("\n");
  const columns = (/** @type {string[]} */ names) => names.map((name) => rows.find((row) => row.includes(name))?.indexOf(name));
  for (const group of [["Insert moves down", "auto Directory sizes", "search filTers panel", "miNi status", "Full screen", "directory taBs", "hiGhlight syntax"], ["cLock", "Auto menus"]]) {
    assert.equal(new Set(columns(group)).size, 1, `${group}: ${columns(group)}`);
  }
  await t.press("Escape");
});
