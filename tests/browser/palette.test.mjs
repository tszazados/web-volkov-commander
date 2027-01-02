import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
  mkdirSync(`${t.files}/sub`);
  writeFileSync(`${t.files}/sub/a.txt`, "a");
  writeFileSync(`${t.files}/b.txt`, "b");
});
after(() => t?.stop());

const TITLE = "Look for a command";
const saved = () => t.run(`return JSON.parse(localStorage.getItem("commander"))`);
/** A két leütés közt kevés idő lehet; egy lassú gépen többször is kell próbálni. */
const twice = () => until(async () => {
  await t.press("Shift", "Shift");
  return (await t.text()).includes(TITLE);
}, "Shift twice opens the search");

test("Shift twice looks for a command, and does it", { skip }, async () => {
  await t.open();
  await twice();
  await t.see(/Help +Files +F1 /);
  await t.type("colo");
  await t.see(/cOlors\.\.\. +Options +Ctrl\+F11/);
  await t.see("Make directory", false);
  await t.press("Enter");
  await t.see("Blue (original)");
  await t.press("Escape");
  await t.see(TITLE, false);

  await twice();
  await t.type("sort size left");
  await t.press("Enter");
  await until(async () => (await saved()).panels[0].sort === "size", "the left panel is sorted");
  assert.equal((await saved()).panels[1].sort, "name");

  await twice();
  await t.type("quick view"); // egyik menüben sincs
  await t.press("Enter");
  await t.see(" Quick view ");
  assert.deepEqual(t.errors, []);
});

test("it opens from the menu and from the tree, but doesn't disturb typing or a window", { skip }, async () => {
  await t.open();
  await t.press("F9", "ArrowDown", "Ctrl+F9");
  await t.see(TITLE);
  await t.press("Escape");
  await t.see(TITLE, false);
  await t.press("F9");
  await twice();
  await t.press("Escape");

  await t.press("Shift", "A", "Shift", "B", "Shift"); // nagybetűk
  await t.see("files>AB");
  await t.press("F7");
  await t.see("Create the directory");
  await t.press("Shift", "Shift", "Shift");
  await t.see("Create the directory");
  await t.see(TITLE, false);
  await t.press("Escape", "Escape");
  await t.see("files>AB", false);

  await t.press("Ctrl+F9");
  await t.type("tree panel left");
  await t.press("Enter");
  await t.see("Tree 127.0.0.1:");
  await twice();
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});

test("a command can have more keys", { skip }, async () => {
  await t.open();
  await t.press("Shift+F7"); // alapból is
  await t.see(/║sub\/a +txt/);
  await t.press("Shift+F7");
  await t.see(/║sub\/a +txt/, false);
  await t.press("Ctrl+F9");
  await t.type("hotkeys");
  await t.press("Enter");
  await t.see("Ins: one more");
  await t.press("f", "f"); // Filter, File attributes: a betű lép
  await t.press("Home", "a", "ArrowDown", "ArrowUp"); // All files below; a második billentyűje is látsszon
  await t.see(/All files below +Ctrl\+B .*\n.* also +Shift\+F7/);
  await t.press("Insert");
  await t.see("press the key...");
  await t.press("Alt+F3");
  await t.see(/\* All files below +Ctrl\+B .*\n.* also +Shift\+F7 .*\n.* also +Alt\+F3/);
  await t.press("Insert", "F5");
  await t.see("F5 belongs to this command:");
  await t.press("n");
  await t.see(/also +F5/, false);
  await t.press("Home", "a", "ArrowDown", "ArrowUp", "Delete"); // csak az elsőt
  await t.see(/\* All files below +Shift\+F7 .*\n.* also +Alt\+F3/);
  await t.press("Escape");
  assert.deepEqual((await saved()).keys, { panel: { "Ctrl+b": ["Shift+F7", "Alt+F3"] } });
  await t.press("Alt+F3");
  await t.see(/║sub\/a +txt/);
  await t.press("Alt+F3");
  await t.see(/║sub\/a +txt/, false);
  await t.press("Ctrl+F9");
  await t.type("files below");
  await t.see(/all files Below +Commands +Shift\+F7, Alt\+F3/);
  await t.press("Escape");
  await t.press("Ctrl+F9");
  await t.type("keyboard");
  await t.press("Enter", "Home", "a", "ArrowDown", "ArrowUp", "Backspace");
  await t.see(/  All files below +Ctrl\+B .*\n.* also +Shift\+F7/);
  await t.press("Escape");
  assert.deepEqual((await saved()).keys, {});
  assert.deepEqual(t.errors, []);
});

test("the function keys of the favorites and the hidden files", { skip }, async () => {
  await t.open();
  await t.type("ab");
  await t.press("Home", "Ctrl+F12"); // Ctrl+D itt a parancssorban lépne
  await t.see("Favorite directories");
  await t.press("Escape");
  await t.see("files>ab");
  await t.press("Alt+F11");
  await until(async () => (await saved()).showHidden === false, "the hidden files are off");
  assert.deepEqual(t.errors, []);
});

test("the top line of a panel tells the server", { skip }, async () => {
  await t.open(t.files, `${t.files}/sub`);
  await t.see(`127.0.0.1:${t.files} `);
  await t.see(`127.0.0.1:${t.files}/sub `);
  await t.see(`${t.files}>`); // a parancssorban nem
  await t.see(`127.0.0.1:${t.files}>`, false);
  await t.press("Shift+F7");
  await t.see(`All files in 127.0.0.1:${t.files}`);
  assert.deepEqual(t.errors, []);
});

test("Menu Search in the menu bar has no list: it is the command itself", { skip }, async () => {
  await t.open();
  await t.press("F9");
  await t.see(/Right +Menu Search/);
  await t.press("M");
  await t.see(TITLE);
  await t.press("Escape", "F9", "ArrowLeft", "Enter");
  await t.see(TITLE);
  await t.press("Escape", "F9", "ArrowDown", "ArrowLeft"); // nyitott listáról: csak áll rajta, és a következő lista megint nyílik
  await t.see(/Right +Menu Search/);
  await t.see(TITLE, false);
  await t.see("On/Off", false);
  await t.press("ArrowLeft");
  await t.see("On/Off");
  await t.press("Escape");

  const click = async (/** @type {string[]} */ ...types) => {
    const at = await t.run(`const { screen } = await import("./app.js"); const { left, top, width, height } = screen.cellBox(55, 0, 1, 1); return { x: left + width / 2, y: top + height / 2 }`);
    for (const type of types) await t.page("Input.dispatchMouseEvent", { type, ...at, button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: 1 });
  };
  await t.press("F9");
  await click("mousePressed", "mouseReleased");
  await t.see(TITLE);
  await t.press("Escape");
  await t.see(TITLE, false);
  assert.deepEqual(t.errors, []);
});

test("the permissions view shows the owner, and it is remembered", { skip }, async () => {
  await t.open();
  await t.press("F9", "L", "P");
  await t.see(/║b +txt│.*rw-r--r--│\w+:\w+/);
  await until(async () => (await saved()).panels[0].view === "rights", "the view is saved");
  await t.press("Ctrl+b"); // az almappák fájljainál is
  await t.see(/║sub\/a +txt│.*rw-r--r--│\w+:\w+/);
  await t.press("Escape", "F9", "L", "E");
  await until(async () => (await saved()).panels[0].view === "medium", "two columns of names");
  assert.equal((await t.text()).split("\n")[1].match(/Name/g)?.length, 3); // a jobb panelé a harmadik
  assert.deepEqual(t.errors, []);
});
