import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { sha, skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
let [folder, saved] = ["", ""];
before(async () => {
  if (skip) return;
  t = await start();
  [folder, saved] = [`${t.files}/Nyári képek #1`, `${t.top}/saved`];
  mkdirSync(`${folder}/50% & más`, { recursive: true });
  mkdirSync(saved);
  writeFileSync(`${folder}/50% & más/tó+part?.jpg`, randomBytes(3 << 20));
  writeFileSync(`${folder}/olvass el.txt`, "szia");
  writeFileSync(`${folder}/.titok`, "secret");
});
after(() => t?.stop());

const shown = () => t.run(`return [...document.querySelectorAll("td a")].map((link) => link.textContent)`);
/** @param {string} words */
const click = (words) => t.run(`[...document.querySelectorAll("a")].find((link) => link.textContent === args[0]).click()`, words);

test("Ctrl+K on a directory makes a link to download it", { skip }, async () => {
  await t.open();
  await t.press("End", "Ctrl+k");
  await t.see("Link to a directory");
  await t.press("Enter");
  await t.see("?f=get/");
  const { links } = await t.run(`const { call } = await import("./api.js"); return call({ action: "sharelist" })`);
  assert.deepEqual(links.map(({ kind, path }) => [kind, path]), [["folder", folder]]);
  await t.press("Escape", "Ctrl+k");
  await t.see("Link to a directory");
  await t.press("l");
  await t.see(/▼ .*Nyári képek #1\/ +0x/);
  assert.deepEqual(t.errors, []);
  await t.page("Network.clearBrowserCookies");
  await t.go(`/?f=get/${links[0].id}`);
});

test("others see what is in it, and can download it, without a login", { skip }, async () => {
  await t.page("Page.setDownloadBehavior", { behavior: "allow", downloadPath: saved });
  assert.deepEqual(await shown(), ["50% & más/", "olvass el.txt"]);
  await click("50% & más/");
  await until(async () => (await shown().catch(() => [])).join() === "tó+part?.jpg", "the directory in it opens");
  await click("tó+part?.jpg");
  await until(() => existsSync(`${saved}/tó+part_.jpg`), "the picture is saved"); // a Chrome a ? helyett _ jelet ír
  assert.equal(sha(`${saved}/tó+part_.jpg`), sha(`${folder}/50% & más/tó+part?.jpg`));
  await click("Nyári képek #1");
  await until(async () => (await shown().catch(() => [])).length === 2, "back to the top");
  await click("Download all in a zip");
  const zip = `${saved}/Nyári képek #1.zip`;
  await until(() => existsSync(zip), "the zip is saved");
  execFileSync("unzip", ["-q", zip, "-d", saved]);
  execFileSync("diff", ["-r", "-x", ".titok", folder, `${saved}/Nyári képek #1`]);
  assert.ok(!existsSync(`${saved}/Nyári képek #1/.titok`));
  assert.deepEqual(t.errors, []);
});
