import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { COMMANDS, defaultKeys } from "../../commander/js/keys.js";
import { skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
  mkdirSync(`${t.files}/sub`);
  writeFileSync(`${t.files}/a.txt`, "alma\r\nkorte\r\n");
  writeFileSync(`${t.files}/sub/b.txt`, "b".repeat(3000));
});
after(() => t?.stop());

/** Az utolsó: a kétszeri Shift helyett is legyen egy. @param {string} id */
const defaultKey = (id) => defaultKeys("panel", id).at(-1) ?? "";
/** Aminek alapból nincs billentyűje, az itt kap egyet. */
const free = [..."bcdeghijklmnopqrstuvwxyz0123456789"];
const keys = Object.fromEntries(COMMANDS.panel.filter(({ id }) => !defaultKey(id)).map(({ id }) => [id, `Alt+${free.shift()}`]));
const idle = () => t.run(`const { app } = await import("./app.js"); const { menu } = await import("./menus.js");
  return !(app.running || app.dialog || app.overlay || app.progress || app.viewer || app.editor || menu.active)`);

/** Vissza a panelekhez, akármi van nyitva. */
async function close(after = "") {
  await until(async () => {
    if (await idle()) return true;
    await t.press((await t.text()).includes("since the last save") ? "d" : "Escape"); // a szerkesztő kérdésére: Don't save
    return false;
  }, `Esc closes everything after ${after}`);
}

test("the windows of the commands", { skip }, async () => {
  mkdirSync(`${t.top}/other`);
  await t.open(t.files, `${t.top}/other`, { keys: { panel: keys } });
  /** @type {[command: string, text: string | RegExp][]} */
  const windows = [
    ["F1", "Help: tszazados' web commander"], ["F2", "Could not find the menu file"], ["F3", "View: "], ["F4", "UTF-8 CRLF"], ["Shift+F4", "Edit"],
    ["F5", "in Background"], ["Shift+F5", "Pack"], ["F6", "Rename or move"], ["Ctrl+m", "Multi-rename"], ["F7", "Create the directory"], ["F8", "Do you wish to delete"],
    ["Ctrl+a", "attributes"], ["#share", "Download link"], ["#checksums", "SHA-256 checksums"], ["F9", "Commands"], ["Ctrl+f", "Filter"],
    ["Alt+F1", "Choose left drive"], ["Alt+F2", "Choose right drive"], ["Alt+F5", "Memory Info"], ["Alt+F7", "Containing:"], ["Alt+F8", "history"], ["Alt+F10", "Choose Directory"], ["Alt+F12", "Recent directories"], ["Ctrl+g", "Execute on each file"],
    ["Ctrl+d", "Favorite directories"], ["#sync", "Synchronize"], ["#trash", "Trash"], ["#jobs", "Nothing is running in the background"], ["#duplicates", "Files are the same if all of their content is."],
    ["#colors", "Colors"], ["#configuration", "Configuration"], ["#keys", "Panels and command line"], ["#helper", "Download the helper program for"], ["#palette", "Look for a command"],
  ];
  for (const [id, text] of windows) {
    await t.press("End", keys[id] ?? defaultKey(id));
    await t.see(typeof text === "string" ? new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") : text);
    await close();
  }
  assert.deepEqual(t.errors, []);
});

test("no command throws, whatever is under the cursor", { skip }, async () => {
  await t.open(t.files, `${t.files}/sub`, { keys: { panel: keys } });
  const left = ["F10", "#browser"]; // kilépne; a teljes képernyőhöz igazi felhasználó kell
  for (const { id } of COMMANDS.panel) {
    if (left.includes(id)) continue;
    await t.press("Home", keys[id] ?? defaultKey(id));
    await close(id);
  }
  await t.open(t.files, `${t.files}/sub`, { keys: { panel: keys } });
  for (const { id } of COMMANDS.panel) {
    if (left.includes(id)) continue;
    await t.press("End", keys[id] ?? defaultKey(id));
    await close(id);
  }
  assert.deepEqual(t.errors, []);
});

test("every item of the menus", { skip }, async () => {
  await t.open();
  const count = await t.run(`const { menu } = await import("./menus.js"); menu.open(0); const found = menu.menus?.length ?? 6; return found`);
  await t.press("Escape");
  await close();
  for (let column = 0; column < count; column++) {
    await t.press("F9");
    for (let i = 0; i < column; i++) await t.press("ArrowRight");
    await t.press("ArrowDown");
    if (column === count - 1) await t.see("Look for a command"); // a Menu Search alatt nincs lista
    await t.press("Escape", "Escape");
    await close();
  }
  assert.deepEqual(t.errors, []);
});

test("Space measures a directory, but in a command it is a space", { skip }, async () => {
  await t.open(t.files, "/");
  await t.press("Home", "ArrowDown", " ");
  await t.see(/^║sub +│ +3000│/m);
  await t.see(/^║a\.txt +13 /m); // a kurzor továbbment
  await t.press(" ", "Home", "ArrowDown", " "); // egy fájlon semmi: a parancssor üres marad
  await t.see(/^║a\.txt +13 /m);
  await t.press("Home", "ArrowDown");
  await t.type("echo one  two");
  await t.see("files>echo one  two");
  await t.press("Enter");
  await t.see("files>echo", false);
  await until(idle, "the command ends");
  await t.press("Ctrl+o");
  await t.see(/^one two/m);
});

test("the editor saves, and asks if somebody else has changed the file", { skip }, async () => {
  const file = `${t.files}/a.txt`;
  const saved = (/** @type {string} */ text) => until(() => readFileSync(file, "utf8") === text, `the file is ${JSON.stringify(text)}`);
  await t.open();
  await t.press("End", "F4");
  await t.see("UTF-8 CRLF");
  await t.press("X", "F2");
  await saved("Xalma\r\nkorte\r\n");
  writeFileSync(file, "somebody else");
  await t.press("Y", "F2");
  await t.see(/changed/i);
  assert.equal(readFileSync(file, "utf8"), "somebody else");
  await t.press("Enter");
  await saved("XYalma\r\nkorte\r\n");
  assert.deepEqual(t.errors, []);
});

test("copying, moving, deleting", { skip }, async () => {
  mkdirSync(`${t.files}/from`);
  mkdirSync(`${t.files}/to`);
  for (const name of ["1", "2", "3"]) writeFileSync(`${t.files}/from/${name}`, name);
  await t.open(`${t.files}/from`, `${t.files}/to`);
  const there = (/** @type {string} */ folder, /** @type {string} */ names) => until(async () => (await t.run(`
    const { panels } = await import("./app.js"); return panels.map((panel) => panel.items.map((item) => item.fullName).join(" "))`))[folder === "from" ? 0 : 1] === names, `${folder}: ${names}`);
  await there("from", ".. 1 2 3");
  await t.press("Home", "ArrowDown", "Insert", "Insert", "F5");
  await t.see("in Background");
  await t.press("Enter");
  await there("to", ".. 1 2");
  await t.press("End", "F6");
  await t.see("Rename or move");
  await t.press("Enter");
  await there("to", ".. 1 2 3");
  await there("from", ".. 1 2");
  await t.press("Tab", "End", "F8");
  await t.see("Do you wish to delete");
  await t.press("d"); // Delete permanently
  await there("to", ".. 1 2");
  assert.equal(readFileSync(`${t.files}/to/2`, "utf8"), "2");
  assert.deepEqual(t.errors, []);
});

test("Shift+F6 renames in the panel", { skip }, async () => {
  const folder = `${t.files}/names`;
  mkdirSync(folder);
  for (const name of ["a.txt", "b.txt", "c.txt"]) writeFileSync(`${folder}/${name}`, name);
  const there = (/** @type {string[]} */ ...names) => until(() => readdirSync(folder).sort().join() === names.join(), names.join());
  const current = (/** @type {string} */ name) => until(() => t.run(`const { activePanel, app } = await import("./app.js"); return !app.overlay && activePanel().currentItem?.fullName === args[0]`, name), `the cursor is on ${name}`);
  await t.open(folder, t.files);
  await t.press("Home", "ArrowDown", "Shift+F6");
  await t.see(/║a\.txt /); // egyben, nem két oszlopban
  await t.type("z"); // a kiterjesztés marad
  await t.press("Enter");
  await there("b.txt", "c.txt", "z.txt");
  await current("z.txt");
  await t.press("Shift+F6", "End", "Backspace", "Escape");
  await current("z.txt");
  await there("b.txt", "c.txt", "z.txt");
  await t.press("Shift+F6");
  await t.type("b");
  await t.press("Enter"); // foglalt
  await t.see("already exists");
  await t.press("Enter");
  await t.see(/║b +txt.*\n║c +txt.*\n║b\.txt /); // a beírt név megmaradt
  await t.press("Home", "Delete");
  await t.type("egy hosszabb név, mint az oszlopa, de elfér a panelben ");
  await t.press("Enter");
  const long = "egy hosszabb név, mint az oszlopa, de elfér a panelben .txt";
  await there("b.txt", "c.txt", long);
  assert.equal(readFileSync(`${folder}/${long}`, "utf8"), "a.txt");
  await current(long);
  await t.press("Home", "Shift+F6"); // a .. nem nevezhető át
  await t.press("ArrowDown", "Insert", "Shift+F6"); // egy kijelölt mellett is a kurzor alatti
  await t.type("d");
  await t.press("Enter");
  await there("b.txt", "d.txt", long);
  await current("d.txt");
  await t.press("Home", "ArrowDown", "Insert", "Insert", "Shift+F6");
  await t.see("Multi-rename: 2 files");
  await t.press("Escape");
  await t.see("Multi-rename", false);
  assert.deepEqual(t.errors, []);
});
