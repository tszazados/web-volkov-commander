import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { sha, skip, start, until } from "./browser.mjs";

const MB = 1 << 20;
/** @type {Awaited<ReturnType<typeof start>>} */
let t;
let [inbox, big, small, empty] = ["", "", "", ""];
let link = "";
before(async () => {
  if (skip) return;
  t = await start({ rate: 10e6 });
  [inbox, big, small, empty] = [`${t.files}/Beérkező`, `${t.top}/nagy fájl.bin`, `${t.top}/kicsi.txt`, `${t.top}/üres.txt`];
  mkdirSync(inbox);
  writeFileSync(big, randomBytes(9 * MB));
  writeFileSync(small, "szia");
  writeFileSync(empty, "");
});
after(() => t?.stop());

const arrived = () => readdirSync(inbox).sort();
/** @param {string[]} files */
async function send(...files) {
  await until(() => t.run(`return document.querySelector("#choose")?.disabled === false`), "the page is ready");
  const { root } = await t.page("DOM.getDocument", {});
  const { nodeId } = await t.page("DOM.querySelector", { nodeId: root.nodeId, selector: "#input" });
  await t.page("DOM.setFileInputFiles", { nodeId, files });
}
const rows = () => t.run(`return [...document.querySelectorAll("#files li")].map((row) => row.innerText.replace(/\\n+/g, " | "))`);

test("Ctrl+K on a directory makes a link", { skip }, async () => {
  await t.open();
  await t.press("End", "Ctrl+k");
  await t.see("Link to a directory");
  await t.press("u", "Enter"); // Upload into it
  await t.see("?f=put/");
  const { links } = await t.run(`const { call } = await import("./api.js"); return call({ action: "sharelist" })`);
  assert.deepEqual(links.map(({ kind, path }) => [kind, path]), [["upload", inbox]]);
  link = `?f=put/${links[0].id}`;
  assert.deepEqual(t.errors, []);
});

test("others can upload with it, without a login", { skip }, async () => {
  await t.page("Network.clearBrowserCookies");
  await t.go(`/${link}`);
  t.gate.left = 4.5 * MB;
  await send(small, big, empty);
  await until(() => t.gate.down, "the connection is cut");
  t.gate.up();
  await until(() => arrived().length === 3 && arrived().every((name) => !name.startsWith(".")), "all of them arrive");
  assert.deepEqual(arrived(), ["kicsi.txt", "nagy fájl.bin", "üres.txt"].sort());
  assert.equal(sha(`${inbox}/nagy fájl.bin`), sha(big));
});

test("it goes on after the page was closed, under another name", { skip }, async () => {
  await t.go(`/${link}`);
  t.gate.left = 5.5 * MB;
  await send(big);
  await until(() => t.gate.down, "the connection is cut");
  await t.page("Page.navigate", { url: "about:blank" });
  t.gate.up();
  const half = arrived().find((name) => name.startsWith(".commander-up"));
  assert.ok(half, arrived().join());
  const have = statSync(`${inbox}/${half}`).size;
  await t.go(`/${link}`);
  const sent = t.gate.sent;
  await send(big);
  await until(() => arrived().includes("nagy fájl (2).bin"), "it arrives");
  assert.equal(sha(`${inbox}/nagy fájl (2).bin`), sha(big));
  assert.ok(t.gate.sent - sent < 9 * MB - have + MB, `sent ${t.gate.sent - sent}, had ${have}`);
});

test("an upload can be cancelled", { skip }, async () => {
  t.gate.rate = 1e6;
  await send(big);
  await until(() => arrived().some((name) => name.startsWith(".")), "it has begun");
  await until(() => t.run(`const button = document.querySelector("#files li:last-child button"); button?.click(); return Boolean(button)`), "there is a button for it");
  await until(() => arrived().length === 4 && !arrived().some((name) => name.startsWith(".")), "the half is deleted");
  assert.equal((await rows()).length, 2);
  assert.deepEqual(t.errors, []);
});
