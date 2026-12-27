import assert from "node:assert/strict";
import { existsSync, readdirSync, statSync } from "node:fs";
import { after, before, test } from "node:test";
import { localDrive, localSha, sha, skip, start, until } from "./browser.mjs";

const MB = 1 << 20;
const SIZE = 12 * MB;
/** @type {Awaited<ReturnType<typeof start>>} */
let t;
let sum = "";
const uploads = () => readdirSync(t.files).filter((name) => name.startsWith(".commander-up"));
before(async () => {
  if (skip) return;
  t = await start({ rate: 12e6 });
  await localDrive(t, { "big.bin": SIZE });
  sum = await localSha(t, "big.bin");
});
after(() => t?.stop());

/** F5 a bal panel utolsó fájlján, a jobb panelbe. @param {string} left @param {string} right @param {string} [name] */
async function copy(left, right, name) {
  await t.open(left, right);
  await t.press("End", "F5");
  await t.see("in Background");
  if (name) await t.type(name);
  await t.press("Enter");
}

test("an upload goes on after the connection was lost", { skip }, async () => {
  await copy("L:/", t.files);
  t.gate.left = 5 * MB;
  await t.see("can't be reached");
  assert.equal(uploads().length, 1);
  const sent = t.gate.sent;
  t.gate.up();
  await until(() => existsSync(`${t.files}/big.bin`), "it is ready");
  assert.equal(sha(`${t.files}/big.bin`), sum);
  assert.ok(t.gate.sent - sent < SIZE - 3 * MB, "it didn't start again");
  assert.deepEqual(uploads(), []);
});

test("and even after the page was closed", { skip }, async () => {
  await copy("L:/", t.files, `${t.files}/second.bin`);
  t.gate.left = 7 * MB;
  await until(() => t.gate.down, "the connection is cut");
  await t.see("can't be reached");
  await t.page("Page.navigate", { url: "about:blank" });
  t.gate.up();
  const have = statSync(`${t.files}/${uploads()[0]}`).size;
  assert.ok(have >= 4 * MB, `${have} bytes have arrived`);
  await copy("L:/", t.files, `${t.files}/second.bin`);
  const sent = t.gate.sent;
  await until(() => existsSync(`${t.files}/second.bin`), "it is ready");
  assert.equal(sha(`${t.files}/second.bin`), sum);
  assert.ok(t.gate.sent - sent < SIZE - have + MB, `sent ${t.gate.sent - sent}, had ${have}`);
  assert.deepEqual(uploads(), []);
});

test("a download goes on too", { skip }, async () => {
  await copy(t.files, "L:/", "L:/back.bin");
  t.gate.left = 4 * MB;
  await t.see(/connection was lost|can't be reached/);
  t.gate.up();
  await until(async () => (await localSha(t, "back.bin").catch(() => "")) === sum, "it is ready");
});

test("Esc while waiting leaves nothing behind", { skip }, async () => {
  await copy("L:/", t.files, `${t.files}/third.bin`);
  t.gate.left = 5 * MB;
  await t.see("can't be reached");
  t.gate.up();
  await t.press("Escape");
  await t.see("PullDn");
  await until(() => uploads().length === 0, "the half is deleted");
  assert.ok(!existsSync(`${t.files}/third.bin`));
  assert.deepEqual(t.errors, []);
});
