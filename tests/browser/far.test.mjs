import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
  for (const name of ["one", "two", "sub", "list"]) mkdirSync(`${t.files}/${name}`);
  for (const name of [".hidden", "a.zip", "b.png", "c.sh", "d.txt", "e.bak"]) writeFileSync(`${t.files}/list/${name}`, "x");
  mkdirSync(`${t.files}/list/z`);
  chmodSync(`${t.files}/list/c.sh`, 0o755);
});
after(() => t?.stop());

const paths = () => t.run(`const { panels } = await import("./app.js"); return panels.map(({ path }) => path)`);
const at = (/** @type {string} */ path) => until(async () => (await paths())[0] === path, `the panel is in ${path}`);
const idle = () => until(() => t.run(`const { app } = await import("./app.js"); return !(app.running || app.dialog || app.overlay)`), "nothing is running");

test("the names have the color of their type, and it can be turned off", { skip }, async () => {
  /** A nevek színe a bal panelen. @returns {Promise<Record<string, string>>} */
  const colors = () => t.run(`const { screen, panels } = await import("./app.js"); await new Promise(requestAnimationFrame);
    return Object.fromEntries(panels[0].items.map((item, i) => [item.fullName, screen.inkAt(1, 2 + i)]))`);
  const wanted = { "..": "#000000", z: "#ffffff", ".hidden": "#aaaaaa", "a.zip": "#ff55ff", "b.png": "#ffaa55", "c.sh": "#55ff55", "d.txt": "#55ffff", "e.bak": "#aaaaaa" };
  await t.open(`${t.files}/list`, t.files, { keys: { panel: { "#highlight": "Alt+h" } } });
  await t.see(/║e +bak│/);
  assert.deepEqual(await colors(), wanted);
  assert.equal(await t.run(`const { screen } = await import("./app.js"); return screen.inkAt(screen.cols / 2 - 10, 3)`), "#55ffff"); // csak a név színes
  await t.press("ArrowDown", "ArrowDown", "ArrowDown", "Insert"); // a kijelölt sárga
  assert.equal((await colors())["a.zip"], "#ffff55");
  await t.press("Alt+h");
  const plain = await colors();
  assert.deepEqual([plain.z, plain["c.sh"], plain[".hidden"], plain["a.zip"]], ["#55ffff", "#55ffff", "#55ffff", "#ffff55"]);
  await t.go(); // a beállítás megmarad
  await t.see(/║e +bak│/);
  assert.equal((await colors()).z, "#55ffff");
  assert.deepEqual(t.errors, []);
});

test("Alt+F12: the recent directories", { skip }, async () => {
  await t.run(`localStorage.removeItem("commander.directories")`);
  await t.open(t.files, `${t.files}/list`);
  await t.press("Home", "ArrowDown", "ArrowDown", "Enter"); // one
  await at(`${t.files}/one`);
  await t.press("Enter"); // vissza
  await at(t.files);
  await t.press("End", "Enter"); // two
  await at(`${t.files}/two`);
  await t.press("Ctrl+r");
  const saved = () => t.run(`return JSON.parse(localStorage.getItem("commander.directories"))`);
  assert.deepEqual([...(await saved())].slice(-3), [`${t.files}/one`, t.files, `${t.files}/two`]);
  assert.equal((await saved()).length, 4); // és a másik panelé
  await t.press("Alt+F12");
  await t.see("Recent directories");
  await t.press("o"); // a betű nem választ
  await t.see("Recent directories");
  await t.press("Enter");
  await at(t.files);
  await t.press("Alt+F12");
  await t.see("Recent directories");
  await t.press("Home", "Delete");
  await until(async () => (await saved()).length === 3, "one is removed");
  await t.press("Escape");
  await t.see("Recent directories", false);
  await t.run(`localStorage.setItem("commander.directories", JSON.stringify(["/no/such", ${JSON.stringify(t.files)}]))`);
  await t.press("Alt+F12", "Enter");
  await t.see("Can't open the directory");
  await t.press("Enter");
  await t.see("Recent directories"); // itt ki lehet venni
  await t.press("Delete");
  await until(async () => (await saved()).length === 1, "it is removed");
  await t.press("Escape");
  assert.deepEqual(await paths(), [t.files, `${t.files}/list`]);
  assert.deepEqual(t.errors, []);
});

test("Ctrl+G: a command on each file", { skip }, async () => {
  const folder = `${t.files}/sub`;
  for (const name of ["a b.txt", "it's.txt", "-n.txt", "$(id).txt", "left.txt"]) writeFileSync(`${folder}/${name}`, `${name}\n`);
  await t.open(folder, folder);
  await t.press("Home", "ArrowDown", "Insert", "Insert", "Insert", "Insert", "Ctrl+g");
  await t.see("each of the 4 selected files");
  await t.type("cp !.! !.copy");
  await t.press("Enter");
  await idle();
  for (const name of ["a b", "it's", "-n", "$(id)"]) assert.equal(readFileSync(`${folder}/${name}.copy`, "utf8"), `${name}.txt\n`);
  assert.throws(() => readFileSync(`${folder}/left.copy`));
  await t.see("$(id)");

  // Név nélkül a végére kerül; az előző parancsot felkínálja, és gépelésre lecseréli.
  await t.press("End");
  await until(() => t.run(`const { activePanel } = await import("./app.js"); return activePanel().currentItem.fullName === "left.txt"`), "the cursor is on the last file");
  await t.press("Ctrl+g");
  await t.see("cp !.! !.copy");
  await t.type("echo found >>");
  await t.press("Enter");
  await until(() => readFileSync(`${folder}/left.txt`, "utf8") === "left.txt\nfound\n", "the command has run");
  await idle();
  await t.see(/^║left +txt│ +15│/m); // az újraolvasás a kurzort is visszateszi: előtte ne lépjünk

  // A Ctrl+C a többit sem indítja el.
  await t.press("Home", "ArrowDown", "Insert", "Insert", "Insert", "Ctrl+g");
  await t.see("each of the 3 selected files");
  await t.type("echo start; sleep 20; echo !.!");
  await t.press("Enter");
  await t.see(/^start *$/m);
  await t.press("Ctrl+c");
  await idle();
  await t.press("Ctrl+o");
  await t.see("Stopped after 1 of 3 files");
  await t.press("Ctrl+o");
  assert.deepEqual(t.errors, []);
});

test("the editor: columns with the keys, the clipboard and the mouse", { skip }, async () => {
  writeFileSync(`${t.files}/one/a.txt`, "alma\nkorte\nszilva\n");
  await t.open(`${t.files}/one`, t.files);
  await t.press("End", "F4");
  await t.see("UTF-8 LF");
  await t.press("Alt+Shift+ArrowDown", "Alt+Shift+ArrowDown");
  await t.see("Blk  UTF-8");
  await t.type("- ");
  await t.see(/^- alma *\n- korte *\n- szilva/m);
  await t.press("Alt+Shift+ArrowRight", "Alt+Shift+ArrowRight");
  const clipboard = (/** @type {"cut" | "copy" | "paste"} */ type, /** @type {string} */ text = "") => t.run(`
    const { app } = await import("./app.js"); app.clipboardKey = ""; const data = new DataTransfer(); if (args[1]) data.setData("text/plain", args[1]);
    dispatchEvent(new ClipboardEvent(args[0], { clipboardData: data, cancelable: true })); return data.getData("text/plain")`, type, text);
  assert.equal(await clipboard("cut"), "al\nko\nsz");
  await t.see(/^- ma *\n- rte *\n- ilva/m);
  await t.press("Ctrl+Home");
  await clipboard("paste", "al\r\nko\r\nsz");
  await t.see(/^al- ma *\nko- rte *\nsz- ilva/m);

  // Alt és az egér: a 2. oszloptól a 4-ig, két sor.
  const cell = (/** @type {number} */ x, /** @type {number} */ y) => t.run(`const { screen } = await import("./app.js"); const { left, top, width, height } = screen.cellBox(args[0], args[1], 1, 1); return { x: left + width / 2, y: top + height / 2 }`, x, y);
  for (const [type, x, y] of /** @type {[string, number, number][]} */ ([["mousePressed", 2, 1], ["mouseMoved", 3, 2], ["mouseMoved", 4, 2], ["mouseReleased", 4, 2]])) {
    await t.page("Input.dispatchMouseEvent", { type, ...(await cell(x, y)), button: "left", buttons: type === "mouseReleased" ? 0 : 1, clickCount: type === "mouseMoved" ? 0 : 1, modifiers: 1 });
  }
  assert.equal(await clipboard("copy"), "- \n- ");
  await t.press("Delete", "F2");
  await until(() => readFileSync(`${t.files}/one/a.txt`, "utf8") === "alma\nkorte\nsz- ilva\n", "it is saved");
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});

test("a menu longer than the screen scrolls", { skip }, async () => {
  await t.open(t.files, t.files, { mode: 1 }); // 80×25
  await t.press("F9", "ArrowRight", "ArrowDown");
  const top = await t.see("User menu");
  assert.match(top, /↓/);
  assert.doesNotMatch(top, /│ Quit/);
  await t.press("End");
  const end = await t.see("Quit");
  assert.match(end, /↑/);
  assert.doesNotMatch(end, /User menu/);
  await t.press("Home");
  await t.see("User menu");
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});
