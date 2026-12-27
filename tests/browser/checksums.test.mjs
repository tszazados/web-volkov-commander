import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { appendFileSync, chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { localDrive, localSha, localText, sha, skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
let dir = "";
const list = () => `${dir}/SHA256SUMS`;
before(async () => {
  if (skip) return;
  t = await start();
  dir = `${t.files}/iso`;
  mkdirSync(`${dir}/sub dir/deep`, { recursive: true });
  writeFileSync(`${dir}/a.bin`, randomBytes(3 << 20));
  writeFileSync(`${dir}/árvíz tűrő.txt`, "víz");
  writeFileSync(`${dir}/sub dir/deep/c.txt`, "c");
  writeFileSync(`${dir}/z.txt`, "z");
});
after(() => t?.stop());

/** Az összes fájl kijelölve, és a Checksums ablaka. @param {string} path */
async function sums(path) {
  await t.open(path, path, { keys: { panel: { "#checksums": "Alt+k" } } });
  const count = await t.run(`const { panels } = await import("./app.js"); return panels[0].items.length`);
  await t.press("Home", "ArrowDown", ...Array(count - 1).fill("Insert"), "Alt+k");
}

test("a list of a whole directory, for sha256sum too", { skip }, async () => {
  await sums(dir);
  await t.see("4 files");
  await t.see(sha(`${dir}/a.bin`));
  await t.press("F2");
  await t.see("Save them into the file");
  await t.press("Enter");
  await until(() => existsSync(list()), "it is saved");
  const check = execFileSync("sha256sum", ["-c", "--strict", "SHA256SUMS"], { cwd: dir }).toString();
  assert.equal(check.match(/: OK$/gm)?.length, 4, check);

  // Még egyszer: a régi lista saját magát ne sorolja fel.
  const before = readFileSync(list(), "utf8");
  await sums(dir);
  await t.see("5 files");
  await t.press("F2");
  await t.see("Save them into the file");
  await t.press("Enter");
  await t.see("exists already.");
  rmSync(list());
  await t.press("Enter");
  await until(() => existsSync(list()), "it is saved again");
  assert.equal(readFileSync(list(), "utf8"), before);
});

test("checking the files against the list", { skip }, async () => {
  await t.open(dir, dir, { keys: { panel: { "#checksums": "Alt+k" } } });
  const onTheList = () => t.run(`const { panels, screen } = await import("./app.js"); panels[0].current = panels[0].items.findIndex((item) => item.fullName === "SHA256SUMS"); screen.invalidate()`);
  await onTheList();
  await t.press("Alt+k");
  await t.see("All 4 files are intact");
  await t.press("Escape");
  appendFileSync(`${dir}/z.txt`, "!");
  rmSync(`${dir}/a.bin`);
  await t.press("Alt+k");
  await t.see("2 of 4 files are not as in the list:");
  assert.deepEqual(t.errors, []);
});

test("a directory that can't be read isn't left out without a word", { skip: skip || process.getuid?.() === 0 }, async () => {
  const some = `${t.files}/some`;
  mkdirSync(`${some}/inside/closed`, { recursive: true });
  writeFileSync(`${some}/inside/x`, "x");
  writeFileSync(`${some}/inside/closed/y`, "y");
  chmodSync(`${some}/inside/closed`, 0);
  await sums(some);
  await t.see("1 directory can't be read, see the end of the list.");
  await t.see(/2 +inside\/closed\/ +This directory can't be read/);
  // Üres másolat se legyen belőle, a böngésző meghajtóján sem.
  await localDrive(t, { "big.bin": 100000 });
  for (const target of [`${t.files}/copy/`, "L:/"]) {
    await t.open(some, target === "L:/" ? target : t.files);
    await t.press("Home", "ArrowDown", "F5");
    await t.see("in Background");
    if (target !== "L:/") await t.type(target);
    await t.press("Enter");
    await t.see("Access denied");
    await t.press("Escape");
  }
  chmodSync(`${some}/inside/closed`, 0o755);
  assert.deepEqual(t.errors, []);
});

test("a file on a drive of the browser", { skip }, async () => {
  await localDrive(t, { "big.bin": 3 << 20 });
  const sum = await localSha(t, "big.bin");
  await t.open("L:/", "L:/", { keys: { panel: { "#checksums": "Alt+k" } } });
  await t.press("End", "Alt+k");
  await t.see(sum);
  await t.press("s");
  await t.see("Save them into the file");
  await t.press("Enter");
  await until(async () => (await localText(t, "big.bin.sha256").catch(() => "")) === `${sum}  big.bin\n`, "it is saved on the drive");
  assert.deepEqual(t.errors, []);
});
