import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { after, before, test } from "node:test";
import { fileURLToPath } from "node:url";
import { localDrive, skip as noChrome, start, until } from "./browser.mjs";

/*
 * Az igazi segédprogram, egy jelszó nélkül engedélyező pkexeckel. Amelyik mappába nem írhatunk, oda a "rendszergazda" igen: a CI-n a
 * sudo, másutt egy névtér rendszergazdája, aki a mi fájljainkhoz mindenképp hozzáfér.
 */
const works = (/** @type {string} */ program, /** @type {string[]} */ ...args) => {
  try {
    return Boolean(execFileSync(program, args, { stdio: ["ignore", "pipe", "ignore"] })) || true;
  } catch {
    return false;
  }
};
const SUDO = Boolean(process.env.CI) && works("sudo", "-n", "true");
const skip = noChrome || (process.getuid?.() === 0 && "it needs an unprivileged user") || (!works("go", "version") && "it needs Go")
  || (!SUDO && !works("unshare", "-r", "true") && "there is no way to get more rights here");

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
/** @type {import("node:child_process").ChildProcess} */
let helper;
let port = 0;
let closed = ""; // ide csak a rendszergazda írhat
let asked = ""; // a pkexec ide írja, mit kértek tőle
let answer = ""; // ha létezik, ezzel a hibával utasít vissza
before(async () => {
  if (skip) return;
  t = await start();
  const probe = net.createServer();
  port = await new Promise((resolve) => probe.listen(0, "127.0.0.1", () => resolve(probe.address().port)));
  await new Promise((resolve) => probe.close(resolve));
  [closed, asked, answer] = [`${t.top}/closed`, `${t.top}/asked`, `${t.top}/answer`];
  for (const folder of ["bin", "config/web-volkov-commander"]) mkdirSync(`${t.top}/${folder}`, { recursive: true });
  writeFileSync(`${t.top}/bin/pkexec`, `#!/bin/sh
shift
echo "$2 $3" >> ${asked}
if [ -e ${answer} ]; then cat ${answer} >&2; exit 126; fi
exec ${SUDO ? `sudo -n PKEXEC_UID=$(id -u)` : "unshare -r"} "$@"
`, { mode: 0o755 });
  writeFileSync(`${t.top}/config/web-volkov-commander/helper.json`, JSON.stringify({ pairings: [{ origin: t.origin, tokenHash: createHash("sha256").update("x").digest("hex") }] }));
  execFileSync("go", ["build", "-buildvcs=false", "-o", `${t.top}/bin/helper`, "."], { cwd: fileURLToPath(new URL("../../helper", import.meta.url)) });
  helper = spawn(`${t.top}/bin/helper`, ["-port", String(port), "-background"], {
    stdio: "ignore",
    env: { ...process.env, PATH: `${t.top}/bin:${process.env.PATH}`, XDG_CONFIG_HOME: `${t.top}/config`, DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent" },
  });
  await until(() => fetch(`http://127.0.0.1:${port}/hello`).then(() => true, () => false), "the helper starts");
});
after(async () => {
  helper?.kill();
  if (closed && existsSync(closed)) for (const folder of [closed, `${closed}/hidden`]) if (existsSync(folder)) chmodSync(folder, 0o700);
  await t?.stop();
});

/** A bal panel a zárt mappában, a jobb a mi mappánkban. @param {{ left?: string, right?: string }} [places] */
async function open({ left = `pc:${closed}`, right = `pc:${t.files}` } = {}) {
  for (const folder of [closed, `${closed}/hidden`]) if (existsSync(folder)) chmodSync(folder, 0o700);
  for (const folder of [closed, t.files]) rmSync(folder, { recursive: true, force: true });
  rmSync(answer, { force: true });
  writeFileSync(asked, "");
  mkdirSync(`${closed}/hidden`, { recursive: true });
  mkdirSync(`${t.files}/many`, { recursive: true });
  for (const name of ["a.txt", "b.txt"]) {
    writeFileSync(`${closed}/${name}`, `old ${name}`, { mode: 0o444 });
    writeFileSync(`${t.files}/many/${name}`, `new ${name}`);
  }
  writeFileSync(`${closed}/hidden/deep.txt`, "deep");
  chmodSync(`${closed}/hidden`, 0);
  chmodSync(closed, 0o555);
  await t.go("/?f=style.css");
  await t.run(`localStorage.setItem("commander-helper-token", "x")`);
  const { identifier } = await t.page("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const real = window.fetch.bind(window);
    window.fetch = (input, init) => real(typeof input === "string" ? input.replace("http://127.0.0.1:36715/", "http://127.0.0.1:${port}/") : input, init);
  }` });
  await t.open(left, right);
  await t.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await t.see(/hidden/);
}
const prompts = () => readFileSync(asked, "utf8").split("\n").filter(Boolean);
const read = (/** @type {string} */ path) => readFileSync(path, "utf8");
const there = (/** @type {string} */ path, wanted = true) => until(() => existsSync(path) === wanted, `${path} is ${wanted ? "" : "not "}there`);

test("a directory where only an administrator can make one", { skip }, async () => {
  await open();
  await t.press("F7");
  await t.type("made");
  await t.press("Enter");
  await t.see("as aDministrator");
  await t.see("Permission denied");
  assert.deepEqual(prompts(), []); // kérdés nélkül semmi sem történik
  writeFileSync(answer, "Error executing command as another user: Request dismissed");
  await t.press("d");
  await t.see("There was no permission from an administrator");
  rmSync(answer);
  await t.press("d");
  await there(`${closed}/made`);
  await t.see(/║made/);
  assert.equal(statSync(`${closed}/made`).uid, process.getuid?.()); // a mi mappánkban a miénk lett
  await t.press("F7");
  await t.type("other");
  await t.press("Enter");
  await t.see("as aDministrator"); // minden művelethez újra kell
  await t.press("Escape");
  await t.see("as aDministrator", false);
  assert.ok(!existsSync(`${closed}/other`));
  assert.deepEqual(prompts(), ["-admin mkdir", "-admin mkdir"]);
  assert.deepEqual(t.errors, []);
});

test("copying a directory over files there: one password, and the questions stay", { skip }, async () => {
  await open({ left: `pc:${t.files}/many`, right: `pc:${closed}` });
  await t.press("ArrowDown", "Insert", "Insert", "F5", "Enter");
  await t.see("The following file exists");
  await t.press("Enter"); // Overwrite: ehhez már nincs jogunk
  await t.see("Can't copy the file");
  await t.press("d");
  await t.see("The following file exists"); // a második fájl, ugyanazzal az engedéllyel
  await t.see(/closed\/b\.txt/);
  await t.press("Enter");
  await until(() => read(`${closed}/b.txt`) === "new b.txt", "the second file is copied");
  assert.equal(read(`${closed}/a.txt`), "new a.txt");
  assert.deepEqual(prompts(), ["-admin copy"]);
  assert.deepEqual(readdirSync(closed).filter((name) => name.startsWith(".")), []);
  assert.deepEqual(t.errors, []);
});

test("moving away: the copy is ready, only the original is left", { skip }, async () => {
  await open();
  await t.press("End", "F6", "Enter");
  await t.see("Can't move the file");
  await t.press("d");
  await there(`${closed}/b.txt`, false);
  assert.equal(read(`${t.files}/b.txt`), "old b.txt");
  assert.deepEqual(prompts(), ["-admin move"]);
  assert.deepEqual(t.errors, []);
});

test("deleting a directory that we can't even read", { skip }, async () => {
  await open();
  await t.press("ArrowDown", "F8");
  await t.see("permanently");
  await t.press("Enter"); // a lomtárba
  await t.see("can't go to the trash");
  await t.press("D");
  await t.see("Can't delete the directory");
  await t.press("d");
  await t.see("The following subdirectory is not empty.");
  await t.press("d");
  await there(`${closed}/hidden`, false);
  assert.deepEqual(prompts(), ["-admin delete"]);
  assert.deepEqual(t.errors, []);
});

test("editing: one password until the editor is closed", { skip }, async () => {
  await open();
  await t.press("End", "ArrowUp", "F4");
  await t.see("old a.txt");
  for (const [letter, wanted] of [["1", "1old a.txt"], ["2", "12old a.txt"]]) {
    await t.press(letter, "F2");
    if (letter === "1") {
      await t.see("There was an error writing the file");
      await t.press("d");
    }
    await until(() => read(`${closed}/a.txt`) === wanted, `the file is ${wanted}`);
  }
  assert.equal(statSync(`${closed}/a.txt`).mode & 0o777, 0o444);
  await t.press("Escape");
  await t.see(/hidden/);
  assert.deepEqual(prompts(), ["-admin edit"]);
  assert.deepEqual(t.errors, []);
});

test("renaming in place", { skip }, async () => {
  await open();
  await t.press("End", "Shift+F6");
  await t.type("c");
  await t.press("Enter");
  await t.see("Can't rename the file");
  await t.press("d");
  await there(`${closed}/c.txt`);
  await t.see(/║c +txt/);
  assert.deepEqual(prompts(), ["-admin move"]);
  assert.deepEqual(t.errors, []);
});

test("from the server and from a local folder", { skip }, async () => {
  await localDrive(t, { "local.txt": "from the browser" });
  for (const [left, name, text] of [[`${t.files}/many`, "a.txt", "new a.txt"], ["L:/", "local.txt", "from the browser"]]) {
    await open({ left, right: `pc:${closed}` });
    await t.press("ArrowDown", "F5");
    await t.see("Copy \"");
    await t.press("Enter");
    if (name === "a.txt") {
      await t.see("The following file exists");
      await t.press("Enter");
    }
    await t.see("Can't copy the file");
    await t.press("d");
    await until(() => existsSync(`${closed}/${name}`) && read(`${closed}/${name}`) === text, `${name} arrives`);
    assert.deepEqual(prompts(), ["-admin copy"]);
  }
  assert.deepEqual(t.errors, []);
});

test("without an administrator everything is as before", { skip }, async () => {
  await open({ left: `pc:${t.files}/many`, right: `pc:${closed}` });
  await t.press("ArrowDown", "Insert", "Insert", "F5", "Enter");
  await t.see("The following file exists");
  await t.press("a");
  await t.see("as aDministrator");
  await t.press("a"); // skip All
  await t.see("Can't copy", false);
  assert.equal(read(`${closed}/a.txt`), "old a.txt");
  assert.equal(read(`${closed}/b.txt`), "old b.txt");
  assert.deepEqual(prompts(), []);
  assert.deepEqual(t.errors, []);
});
