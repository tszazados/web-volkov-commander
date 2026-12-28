import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { after, before, beforeEach, test } from "node:test";
import { localDrive, localText, skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
let [left, right] = ["", ""];
const lines = (/** @type {Record<number, string | null>} */ change) => Array.from({ length: 120 }, (_, i) => (i + 1 in change ? change[i + 1] : `line ${i + 1} of the file`)).filter((line) => line !== null);
const read = (/** @type {string} */ folder) => readFileSync(`${folder}/x.txt`, "utf8");

before(async () => {
  if (skip) return;
  t = await start();
  [left, right] = [`${t.files}/left`, `${t.files}/right`];
  mkdirSync(left);
  mkdirSync(right);
});
beforeEach(() => {
  if (skip) return;
  writeFileSync(`${left}/x.txt`, `${lines({ 3: "third, on the left", 60: "sixty, left", 100: null }).join("\n")}\n`);
  writeFileSync(`${right}/x.txt`, `${lines({ 3: "third, on the right", 90: "ninety, right\r\nand one more" }).join("\r\n")}\r\n`);
});
after(() => t?.stop());

/** Shift+F3 a két x.txt-n. @param {string} [one] @param {string} [two] */
async function compare(one = left, two = right) {
  await t.open(one, two);
  await t.press("End", "Shift+F3");
  await t.see("Copy ►");
}

test("the differences go from one file to the other", { skip }, async () => {
  await compare();
  await t.see("1 of 4 differences");
  const before = [read(left), read(right)];
  await t.press("F5", "F4", "F6", "F5", "F6", "F5");
  await t.see("No line differs");
  await t.press("Escape");
  await t.see("You've made changes since the last save.");
  assert.deepEqual([read(left), read(right)], before); // mentésig semmi
  await t.press("s");
  await t.see("PullDn");
  const merged = lines({ 3: "third, on the right", 60: "sixty, left", 90: "ninety, right\nand one more", 100: null }).join("\n");
  assert.equal(read(left), `${merged}\n`);
  assert.equal(read(right), `${merged}\n`.replaceAll("\n", "\r\n")); // a saját sorvégeivel
  assert.deepEqual(t.errors, []);
});

test("what somebody else has written meanwhile isn't overwritten", { skip }, async () => {
  await compare();
  await t.press("F5");
  await t.see("*" + right);
  writeFileSync(`${right}/x.txt`, "somebody else");
  await t.press("F9");
  await t.see(/changed/i);
  await t.press("Escape", "Escape");
  await t.see("You've made changes since the last save.");
  await t.press("d");
  await t.see("PullDn");
  assert.equal(read(right), "somebody else");
});

test("a read-only file", { skip: skip || process.getuid?.() === 0 }, async () => {
  chmodSync(`${right}/x.txt`, 0o444);
  await t.open(left, right);
  await t.press("End", "Shift+F3");
  await t.see("◄ Copy");
  await t.press("F5");
  await t.see("x.txt is read-only.");
  chmodSync(`${right}/x.txt`, 0o644);
});

test("the synchronizer doesn't overwrite a merged file", { skip }, async () => {
  utimesSync(`${right}/x.txt`, 1.6e9, 1.6e9);
  await t.open(left, right);
  await t.press("F12");
  await t.see("Synchronize");
  await t.press("Enter");
  await t.see("Copy ►: 1");
  await t.press("F3");
  await t.see("◄ Copy");
  await t.press("F6", "F9");
  await until(() => read(left).includes("third, on the right"), "it is saved");
  await t.see(`*${left}`, false); // a lap is tud már róla, különben az Escape rákérdezne
  await t.press("Escape");
  await t.see("Copy ►: 0   Copy ◄: 0   Delete: 0   Undecided: 1");
  assert.deepEqual(t.errors, []);
});

test("into a drive of the browser and into an archive", { skip }, async () => {
  const text = "1\n日本\n3\n";
  await localDrive(t, { "x.txt": "1\ntwo\n3\n" });
  writeFileSync(`${left}/x.txt`, text);
  await compare(left, "L:/");
  await t.press("F5", "F9");
  await until(async () => (await localText(t, "x.txt").catch(() => "")) === text, "it is saved on the drive");
  writeFileSync(`${right}/x.txt`, Buffer.from([0x31, 10, 0xe1, 10, 0x33, 10])); // á, windows-1250
  execFileSync("php", ["-r", "$z = new ZipArchive(); $z->open($argv[1], ZipArchive::CREATE); $z->addFile($argv[2], 'x.txt'); $z->close();", `${t.files}/pack.zip`, `${right}/x.txt`]);
  await compare(left, `${t.files}/pack.zip`);
  await t.press("F5", "F9");
  await t.see("UTF-8"); // abban a kódolásban nem írható le
  await t.press("Enter");
  await until(() => execFileSync("php", ["-r", "$z = new ZipArchive(); $z->open($argv[1]); echo $z->getFromName('x.txt');", `${t.files}/pack.zip`]).toString() === text, "it is saved in the archive");
  assert.deepEqual(t.errors, []);
});
