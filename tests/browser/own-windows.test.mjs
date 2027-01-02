import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { localDrive, skip, start, until } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
});
after(() => t?.stop());

/** Egy Windows segédprogramja, a lapon belül: a C: beépített lemez, az E: egy pendrive. @param {{ old?: boolean, left?: string }} [options] */
async function openWindows({ old = false, left = "pc:/C:" } = {}) {
  await t.go("/?f=style.css");
  await t.run(`localStorage.setItem("commander-helper-token", "x")`);
  const { identifier } = await t.page("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const labels = { "C:": "Rendszer", "E:": "" };
    const real = window.fetch.bind(window);
    globalThis.asked = [];
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (!url.startsWith("http://127.0.0.1:36715/")) return real(input, init);
      if (url.endsWith("/hello")) return Response.json({ app: "web-volkov-commander-helper", version: "dev", os: "windows", authorized: true });
      const q = Object.fromEntries(new URLSearchParams(String(init.body)));
      const drive = q.path?.slice(4, 6);
      if (q.action === "label" && !${old}) {
        asked.push(q);
        const answer = { drive, label: labels[drive], most: drive === "C:" ? 32 : 11 };
        if (q.set !== "1") return Response.json(answer);
        if (drive === "C:" && q.admin !== "1") return Response.json({ ...answer, needs: "admin" });
        if (q.label === "bad?") return Response.json({ error: "This label can't be used on this drive" }, { status: 400 });
        return Response.json({ ...answer, label: labels[drive] = q.label });
      }
      if (q.action === "memory" && !${old}) return Response.json({ memory: { MemTotal: 17e9, MemAvailable: 9e9, Cached: 4e9, SwapTotal: 2e9, SwapFree: 1e9 }, busy: 7, uptime: 90061, processes: 210, cpus: 12, host: "OTTHON", user: "tib" });
      if (q.action === "phones" && !${old}) {
        asked.push(q);
        return Response.json(globalThis.phones ?? { adb: false, phones: [] });
      }
      if (q.action === "drives") return Response.json({ drives: Object.entries(labels).map(([name, device]) => ({ device, path: "pc:/" + name, type: "NTFS", total: 2e9, free: 1e9 })) });
      if (q.action === "info") return Response.json({ device: labels[drive], mount: drive + "\\\\", total: 2e9, free: 1e9, memory: 1, memoryFree: 1, dirinfo: null, helper: "PC" });
      if (q.action === "list") return Response.json({ items: [{ name: "Windows", dir: true, size: 0, time: 0, mode: 493 }] });
      return Response.json({ error: "Unknown action" }, { status: 400 });
    };
  }` });
  await t.open(left, t.files, { keys: { panel: { "#label": "Alt+v" } } });
  await t.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
}
const asked = () => t.run(`return asked.filter(({ set }) => set).map(({ path, label, admin = "" }) => [path, label, admin].join())`);

test("the label of a built-in disk needs a permission", { skip }, async () => {
  await openWindows();
  await t.press("Ctrl+l", "Alt+v"); // az Info panel is mutatja
  await t.see("The label of drive C: is Rendszer");
  await t.type("Új lemez");
  await t.press("Enter");
  await t.see("Windows will ask for your permission now");
  await t.press("Enter");
  await t.see("The label of drive C: is Új lemez");
  await t.press("Enter");
  await t.see(/Volume in drive C:\\ is Új lemez/);
  assert.deepEqual(await asked(), ["pc:/C:,Új lemez,", "pc:/C:,Új lemez,1"]);
  await t.press("Alt+F1");
  await t.see(/C  C:  Új lemez +NTFS/);
  await t.see(/E  E: +NTFS/);
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});

test("the label of a pendrive, from the menu", { skip }, async () => {
  await openWindows();
  await t.run(`const { goTo } = await import("./browsing.js"); const { panels } = await import("./app.js"); await goTo(panels[0], "pc:/E:")`);
  await t.press("F9", "ArrowRight", "ArrowRight", "ArrowDown");
  await t.see("Volume label...");
  await t.press("v");
  await t.see("Drive E: has no label");
  await t.press("Enter"); // nem változott
  await t.see("Volume label", false);
  await t.press("Alt+v");
  await t.see("Drive E: has no label"); // előbb kérdezi meg a mostanit
  await t.type("bad?");
  await t.press("Enter");
  await t.see("This label can't be used on this drive");
  await t.press("Enter");
  assert.deepEqual(await asked(), ["pc:/E:,bad?,"]);
});

test("an older helper, and a drive of the server", { skip }, async () => {
  await openWindows({ old: true });
  await t.press("Alt+v");
  await t.see("is too old");
  await t.press("Escape", "Tab", "Alt+v");
  await t.see("Only the drives of your own Windows computer");
  await t.press("Enter");
  assert.deepEqual(t.errors, []);
});

test("Memory info is about the computer of the panel", { skip }, async () => {
  await openWindows();
  await t.press("Alt+F5");
  const own = await t.see("This computer: OTTHON, running as tib");
  assert.match(own, /Total memory +17 000 000 000/);
  assert.match(own, /Processor usage +7 %/);
  assert.match(own, /Up for +1 day, 1:01/);
  assert.doesNotMatch(own, /Load average|Free  /);
  await t.press("Enter", "Tab", "Alt+F5"); // a jobb panel a szerveren áll
  assert.match(await t.see("The server: "), /Load average/);
  await t.press("Enter", "Ctrl+l", "Alt+F5"); // az Info a jobb panelről szól, akkor is, ha a balon állunk
  await t.see("The server: ");
  await t.press("Enter", "Tab", "Alt+F5");
  await t.see("The server: ");
  await t.press("Enter");
  assert.deepEqual(t.errors, []);
});

test("Memory info with an older helper", { skip }, async () => {
  await openWindows({ old: true });
  await t.press("Alt+F5");
  await t.see("is too old");
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});

test("the Info panel of a local folder tells the memory of this computer", { skip }, async () => {
  await localDrive(t, { "a.txt": "a" });
  await openWindows({ left: "L:/" });
  await t.press("Ctrl+l");
  await t.see("17 000 000 000 Bytes Memory");
  await t.see("This computer: OTTHON");
  await t.see("on the computer running this browser");
  await t.press("Alt+F5");
  await t.see("This computer: OTTHON, running as tib");
  await t.press("Enter");
  await openWindows({ left: "L:/", old: true }); // a régi segédprogram nem tudja: marad a szerveré
  await t.press("Ctrl+l");
  assert.doesNotMatch(await t.see("on the computer running this browser"), /OTTHON|17 000 000 000/);
  await t.press("Alt+F5");
  await t.see("The server: ");
  await t.press("Enter");
  assert.deepEqual(t.errors, []);
});

const pixel = { name: "adb-Pixel_6", title: "Pixel 6", state: "device", problem: "", path: "net:adb-Pixel_6/sdcard", total: 12e10, free: 5e10 };
const setPhones = (/** @type {object[]} */ ...phones) => t.run(`globalThis.phones = args[0]`, { adb: true, phones });

test("a connected phone is in the drive list", { skip }, async () => {
  await openWindows();
  await setPhones(pixel, { ...pixel, name: "adb-FA79", title: "FA79", state: "unauthorized", problem: "Allow USB debugging on the phone: the question is on its screen" });
  await t.press("Alt+F1");
  const list = await t.see("Pixel 6");
  assert.match(list, /A  Pixel 6 +ADB +47G free of 112G, phone/);
  assert.doesNotMatch(list, /FA79/);
  await t.press("a");
  await t.see(/ net:adb-Pixel_6\/sdcard /);
  await t.press("Alt+F1"); // azon áll, ahol a panel
  await t.see("Drive letter");
  await t.press("Enter");
  await t.see("Drive letter", false);
  await t.see(/ net:adb-Pixel_6\/sdcard /);
  assert.deepEqual(await t.run(`return asked.filter(({ start }) => start).length`), 0); // a lista nem indította el az adb-t
  assert.deepEqual(t.errors, []);
});

test("Android phone: adb is started, and what is missing is told", { skip }, async () => {
  await openWindows();
  await t.press("Alt+F1");
  await t.see("#  Android phone (ADB)...");
  await t.press("#");
  await t.see("Download the SDK Platform-Tools");
  await setPhones();
  await t.press("Enter");
  await t.see("No phone is connected.");
  await setPhones({ ...pixel, state: "unauthorized", problem: "Allow USB debugging on the phone: the question is on its screen" });
  await t.press("Enter");
  await t.see("the question is on its screen");
  await setPhones(pixel, { ...pixel, name: "adb-Galaxy", title: "Galaxy", path: "net:adb-Galaxy/sdcard" });
  await t.press("Enter");
  await t.see("Choose the phone:");
  await t.press("ArrowDown", "Enter");
  await t.see(/ net:adb-Galaxy\/sdcard /);
  assert.equal(await t.run(`return asked.filter(({ start }) => start).length`), 4);
  assert.deepEqual(t.errors, []);
});

test("Android phone with an older helper", { skip }, async () => {
  await openWindows({ old: true });
  await t.press("Alt+F1");
  await t.see("Android phone (ADB)");
  await t.press("#");
  await t.see("is too old");
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});

test("Linux: the command that unpacks and starts the helper", { skip }, async () => {
  await t.go("/?f=style.css");
  const { identifier } = await t.page("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const real = window.fetch.bind(window);
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (url.startsWith("http://127.0.0.1:36715/")) throw new TypeError("Failed to fetch"); // nem fut
      return init?.method === "HEAD" ? new Response("") : real(input, init);
    };
    HTMLAnchorElement.prototype.click = function () { globalThis.downloaded = this.download; };
    navigator.clipboard.writeText = async (text) => { globalThis.copied = text; };
  }` });
  await t.open(t.files, t.files, { mode: 1 }); // 80×25: a parancs ott is egészben látszik
  await t.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
  await t.press("Alt+F1");
  await t.see("Choose left drive:"); // a lista a szerverre vár
  await t.press("*");
  await t.see("isn't running on this computer");
  await t.see("Downloaded already? ~/web-commander/start.sh starts it.");
  await t.press("D");
  await t.see("Download the helper program for");
  await t.press("Enter"); // Linuxon ez van kijelölve
  const { LINUX_INSTALL } = await import("../../commander/js/helper.js");
  for (const line of LINUX_INSTALL) await t.see(line);
  await t.see("~/web-commander/start.sh -autostart on");
  assert.equal(await t.run("return downloaded"), "web-volkov-commander-helper-linux.tar.gz");
  await t.press("C");
  await t.see("It is on the clipboard.");
  assert.equal(await t.run("return copied"), LINUX_INSTALL.join("\n"));
  await t.press("Escape", "Escape");
  assert.deepEqual(t.errors, []);
});

test("where the code of the helper is, with a tray and without", { skip }, async () => {
  for (const [os, hint] of [["linux", "list of notifications (GNOME:"], ["windows", "Click the program's icon in the system tray."]]) {
    await t.go("/?f=style.css");
    await t.run(`localStorage.removeItem("commander-helper-token")`);
    const { identifier } = await t.page("Page.addScriptToEvaluateOnNewDocument", { source: `{
      const real = window.fetch.bind(window);
      window.fetch = async (input, init) => {
        const url = String(input?.url ?? input);
        if (!url.startsWith("http://127.0.0.1:36715/")) return real(input, init);
        return Response.json(url.endsWith("/hello") ? { app: "web-volkov-commander-helper", version: "dev", os: "${os}", authorized: false } : { started: true });
      };
    }` });
    await t.open();
    await t.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
    await t.press("Alt+F1");
    await t.see("*  This computer...");
    await t.press("*");
    await t.see("Type the code from the helper program's notification.");
    await t.see(hint);
    await t.press("Escape");
  }
  assert.deepEqual(t.errors, []);
});

/** Egy segédprogram, amelyik parancsot futtatna; az újat a szerver adja. @param {{ version: string, commands: boolean }} helper */
async function openHelper({ version, commands }) {
  await t.go("/?f=style.css");
  await t.run(`localStorage.setItem("commander-helper-token", "x"); localStorage.setItem("commander-helper-skip", "v0.35.0")`);
  const { identifier } = await t.page("Page.addScriptToEvaluateOnNewDocument", { source: `{
    const real = window.fetch.bind(window);
    const helper = { app: "web-volkov-commander-helper", version: "${version}", os: "linux", platform: "linux/amd64", authorized: true, commands: ${commands} };
    globalThis.ran = [];
    window.fetch = async (input, init) => {
      const url = String(input?.url ?? input);
      if (/helper(\\/|%2F)version.txt/.test(url)) return new Response("v0.35.0");
      if (/helper(\\/|%2F)update.txt/.test(url)) return new Response("linux/amd64 0 program");
      if (/helper(\\/|%2F)program/.test(url)) return new Response("new");
      if (!url.startsWith("http://127.0.0.1:36715/")) return real(input, init);
      if (url.endsWith("/hello")) return Response.json(helper);
      const q = Object.fromEntries(new URLSearchParams(init.body instanceof Uint8Array ? url.split("?")[1] : String(init.body)));
      if (q.action === "update") {
        if (q.step === "install") Object.assign(helper, { version: q.version, commands: true });
        return Response.json({ ready: q.step === "file" });
      }
      if (q.action === "run") {
        ran.push(q.path + " " + q.command);
        return new Response('{"pid":7}\\n{"out":"' + btoa("it ran") + '"}\\n{"cwd":"' + q.path + '"}\\n');
      }
      if (q.action === "drives") return Response.json({ drives: [{ device: "sda", path: "pc:/", type: "ext4", total: 2e9, free: 1e9 }] });
      if (q.action === "list") return Response.json({ items: [{ name: "home", dir: true, size: 0, time: 0, mode: 493 }] });
      return Response.json({ error: "Unknown action" }, { status: 400 });
    };
  }` });
  await t.open("pc:/", t.files);
  await t.page("Page.removeScriptToEvaluateOnNewDocument", { identifier });
}
const ran = () => t.run(`return ran`);

test("a command on this computer runs without asking", { skip }, async () => {
  await openHelper({ version: "v0.35.0", commands: true });
  await t.type("uptime");
  await t.press("Enter");
  await until(async () => (await ran()).length, "the command runs");
  assert.deepEqual(await ran(), ["pc:/ uptime"]);
  assert.deepEqual(t.errors, []);
});

test("a command with an older helper: it upgrades itself, then the command runs", { skip }, async () => {
  await openHelper({ version: "v0.34.3", commands: false });
  await t.type("uptime");
  await t.press("Enter");
  await t.see("A new version of the helper program is ready: v0.35.0");
  await t.press("Escape");
  await t.see("is ready", false);
  await t.see(/>uptime/); // a beírt parancs megmaradt
  assert.deepEqual(await ran(), []);
  await t.press("Enter");
  await t.see("A new version of the helper program is ready: v0.35.0");
  await t.press("Enter");
  await until(async () => (await ran()).length, "the command runs");
  assert.deepEqual(await ran(), ["pc:/ uptime"]);
  assert.deepEqual(t.errors, []);
});

test("commands turned off in the helper", { skip }, async () => {
  await openHelper({ version: "v0.35.0", commands: false });
  await t.type("uptime");
  await t.press("Enter");
  await t.see("Commands are turned off in the helper program");
  await t.press("Enter");
  assert.deepEqual(await ran(), []);
  assert.deepEqual(t.errors, []);
});
