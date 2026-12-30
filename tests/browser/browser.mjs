/*
 * A böngészős próbák közös része: a dist/commander.php a PHP saját szerverén, előtte egy elvágható és
 * lassítható kapcsolat, és egy Chrome, amelyiket a DevTools-protokollján át vezetünk. Nem kell hozzá telepíteni semmit.
 *
 * A próbák billentyűket nyomnak, és a képernyő szövegére várnak (see). Fix ideig várni nem szabad: egy lassabb gépen kevés.
 */
import { execFileSync, spawn } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../..", import.meta.url));
const PASSWORD = "correct horse battery";
const PATIENCE = Number(process.env.PATIENCE) || 15000;

const chromes = process.env.CHROME ? [process.env.CHROME] : ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser"];
const CHROME = chromes.find((name) => {
  try {
    return execFileSync(name, ["--version"], { stdio: ["ignore", "pipe", "ignore"] });
  } catch {
    return false;
  }
});
/** A test() skip beállításának. Ahol a CHROME meg van adva (CI), ott nem maradhat ki szó nélkül. */
export const skip = !CHROME && !process.env.CHROME ? "it needs Chrome or Chromium (or set CHROME)" : false;

export const sleep = (/** @type {number} */ ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const sha = (/** @type {string} */ file) => execFileSync("sha256sum", ["--", file]).toString().slice(0, 64);

/** @param {() => any} check @param {string} what @param {number} [patience] */
export async function until(check, what, patience = PATIENCE) {
  for (const end = Date.now() + patience; ; await sleep(30)) {
    const result = await check();
    if (result) return result;
    if (Date.now() > end) throw new Error(`This never happened: ${what}`);
  }
}

const listening = (/** @type {net.Server} */ server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));

/** Átjáró a szerver előtt. A cut elvágja a kapcsolatokat, amíg az up vissza nem adja; a hold a megadott kérések válaszát tartja vissza. */
async function openGate(target) {
  const gate = {
    port: 0, down: false, rate: 0, // bájt másodpercenként
    sent: 0, // amennyi a böngészőtől jött
    left: Infinity, // ennyi bájt után magától elvágja, bármerre mennek
    cut() {
      gate.down = true;
      for (const end of [...open]) end();
    },
    up() { gate.down = false; },
    /** @param {string} text ami a kérésben áll @returns {() => void} ezzel mehet tovább */
    hold(text) {
      const holding = { text, waiting: [] };
      holds.add(holding);
      return () => {
        holds.delete(holding);
        for (const release of holding.waiting) release();
      };
    },
    close() {
      gate.cut();
      server.close();
    },
  };
  const open = new Set();
  const holds = new Set();
  const server = net.createServer((client) => {
    if (gate.down) return client.destroy();
    const inner = net.connect(target, "127.0.0.1");
    const end = () => {
      client.destroy();
      inner.destroy();
      open.delete(end);
    };
    open.add(end);
    client.on("error", end).on("close", end);
    inner.on("error", end).on("close", () => client.end()); // ami még úton van a böngészőhöz, azt megkapja
    const count = (/** @type {number} */ bytes) => {
      gate.left -= bytes;
      if (gate.left > 0) return;
      gate.left = Infinity;
      gate.cut();
    };
    const slowly = (/** @type {net.Socket} */ socket, /** @type {number} */ bytes) => {
      if (!gate.rate) return;
      socket.pause();
      setTimeout(() => socket.resume(), (bytes / gate.rate) * 1000);
    };
    client.on("data", (data) => {
      gate.sent += data.length;
      for (const holding of holds) {
        if (!data.includes(holding.text)) continue;
        inner.pause();
        holding.waiting.push(() => inner.resume());
      }
      inner.write(data);
      count(data.length);
      slowly(client, data.length);
    });
    inner.on("data", (data) => {
      client.write(data);
      count(data.length);
      slowly(inner, data.length);
    });
  });
  gate.port = await listening(server);
  return gate;
}

/** A csomag, ha nem régebbi annál, amiből készült. */
function packed() {
  const file = `${ROOT}/dist/commander.php`;
  const time = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;
  const sources = ["commander", "tools"].flatMap((folder) => readdirSync(`${ROOT}/${folder}`, { recursive: true }).map((name) => `${ROOT}/${folder}/${name}`));
  if (sources.some((source) => statSync(source).mtimeMs > time)) throw new Error("Run php tools/pack.php first");
  return file;
}

/** Amit elindítottunk, és a mappáik: egy félbeszakított próba után se maradjon belőlük semmi. @type {Map<string, number[]>} */
const running = new Map();
/** @param {string} top */
function kill(top) {
  for (const pid of running.get(top) ?? []) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {
      // már kilépett
    }
  }
  running.set(top, []);
}
process.on("exit", () => {
  for (const top of running.keys()) {
    kill(top);
    for (let i = 0; i < 40; i++) {
      try {
        rmSync(top, { recursive: true, force: true });
        break;
      } catch {
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50); // a Chrome épp csak most lép ki
      }
    }
  }
});
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => process.exit(1)); // on: a második már takarítás közben jön

/** @param {{ rate?: number }} [options] */
export async function start({ rate = 0 } = {}) {
  const top = mkdtempSync(`${tmpdir()}/commander-browser-`);
  running.set(top, []);
  const files = `${top}/files`;
  mkdirSync(files);
  mkdirSync(`${top}/site`);
  copyFileSync(packed(), `${top}/site/commander.php`);
  const probe = net.createServer();
  const inner = await listening(probe);
  await new Promise((resolve) => probe.close(resolve));
  const php = spawn("php", ["-d", "display_errors=1", "-d", "display_startup_errors=1", "-S", `127.0.0.1:${inner}`, "commander.php"], { cwd: `${top}/site`, stdio: "ignore", env: { ...process.env, PHP_CLI_SERVER_WORKERS: "6" }, detached: true });
  running.get(top)?.push(php.pid);
  const gate = await openGate(inner);
  const origin = `http://127.0.0.1:${gate.port}`;
  await until(() => fetch(origin).then(() => true, () => false), "the server starts");
  const first = await fetch(origin, { method: "POST", headers: { Origin: origin }, body: new URLSearchParams({ new: PASSWORD, again: PASSWORD }), redirect: "manual" });
  const [cookie, value] = first.headers.get("set-cookie").split(";")[0].split("=");
  gate.rate = rate;

  const chrome = spawn(CHROME ?? "", ["--headless=new", "--remote-debugging-port=0", `--user-data-dir=${top}/chrome`, "--no-first-run", "--window-size=1200,800", ...(process.env.CI ? ["--no-sandbox"] : []), "about:blank"],
    { stdio: ["ignore", "ignore", "pipe"], detached: true });
  if (chrome.pid) running.get(top)?.push(chrome.pid);
  const address = await new Promise((resolve, reject) => {
    let text = "";
    chrome.on("error", reject);
    chrome.on("exit", () => reject(new Error(`Chrome didn't start: ${text}`)));
    chrome.stderr.on("data", (data) => {
      text += data;
      const found = /ws:\/\/\S+/.exec(text);
      if (found) resolve(found[0]);
    });
  });
  const socket = new WebSocket(address);
  await new Promise((resolve) => { socket.onopen = resolve; });
  let id = 0;
  const waiting = new Map();
  const errors = [];
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    if (message.id) {
      const { resolve, reject } = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) reject(new Error(message.error.message));
      else resolve(message.result);
    } else if (message.method === "Page.javascriptDialogOpening") { // "biztosan elhagyod?": igen
      void send("Page.handleJavaScriptDialog", { accept: true }, message.sessionId);
    } else if (message.method === "Runtime.exceptionThrown") {
      const { exception, text } = message.params.exceptionDetails;
      errors.push(exception?.description ?? text);
    }
  };
  const send = (method, params = {}, sessionId = undefined) => new Promise((resolve, reject) => {
    waiting.set(++id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true });
  const page = (method, params) => send(method, params, sessionId);
  for (const domain of ["Page", "Runtime", "Network"]) await page(`${domain}.enable`);
  await page("Network.setCookie", { name: cookie, value, url: origin, httpOnly: true, sameSite: "Strict" });

  /** A lapon futó program, az args a paraméterei. @param {string} body @param {any[]} args */
  const run = async (body, ...args) => {
    const { result, exceptionDetails } = await page("Runtime.evaluate", { expression: `(async (...args) => { ${body} })(...${JSON.stringify(args)})`, awaitPromise: true, returnByValue: true });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  /** @param {string} [path] */
  const go = async (path = "/") => {
    await page("Page.navigate", { url: origin + path });
    await until(() => run(`return location.href === args[0] && document.readyState === "complete"`, new URL(path, origin).href).catch(() => false), `${path} opens`);
  };
  const text = async () => (await run(`return (await import("./app.js")).screen.text`)).join("\n");

  /** A Commander, a két panel a megadott mappában. @param {string} [left] @param {string} [right] @param {object} [settings] */
  const open = async (left = files, right = files, settings = {}) => {
    if ((await run("return location.origin")) !== origin) await go("/?f=style.css"); // a beállítás a betöltés előtt a helyére kerül
    await run(`localStorage.setItem("commander", JSON.stringify(args[0]))`, { panels: [{ path: left }, { path: right }], mode: 0, blank: 0, ...settings });
    await go();
    await run(`await import("./main.js")`);
  };
  /** @param {string | RegExp} wanted @param {boolean} [there] */
  const see = async (wanted, there = true) => {
    let last = "";
    const found = () => (typeof wanted === "string" ? last.includes(wanted) : wanted.test(last));
    await until(async () => {
      last = await text();
      return found() === there;
    }, "").catch(() => { throw new Error(`${wanted} ${there ? "isn't" : "is still"} on the screen:\n${last}\n${errors.join("\n")}`); });
    return last;
  };

  const CODES = { Enter: 13, Escape: 27, Tab: 9, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Home: 36, End: 35, PageUp: 33, PageDown: 34, Insert: 45, Delete: 46, Backspace: 8, Shift: 16 };
  /** @param {string[]} names pl. "F5", "Shift+F3", "Ctrl+k" */
  const press = async (...names) => {
    for (const name of names) {
      const [, before, key] = /^((?:\w+\+)*)(.+)$/s.exec(name);
      const modifiers = (before.includes("Alt+") ? 1 : 0) | (before.includes("Ctrl+") ? 2 : 0) | (before.includes("Shift+") ? 8 : 0);
      const code = /^F\d+$/.test(key) ? 111 + Number(key.slice(1)) : CODES[key] ?? key.toUpperCase().charCodeAt(0);
      const event = { key, code: /^[a-z]$/i.test(key) ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: code, modifiers };
      const typed = key === "Enter" ? "\r" : [...key].length === 1 && !(modifiers & 3) ? key : undefined;
      await page("Input.dispatchKeyEvent", { type: typed ? "keyDown" : "rawKeyDown", ...event, ...(typed ? { text: typed } : {}) });
      await page("Input.dispatchKeyEvent", { type: "keyUp", ...event });
      await run("await new Promise(requestAnimationFrame)"); // a következő már az új képernyőnek szóljon
    }
  };

  const stop = async () => {
    socket.close();
    gate.close();
    kill(top);
    await until(() => {
      try {
        rmSync(top, { recursive: true, force: true });
        return running.delete(top);
      } catch {
        return false; // a Chrome még írt bele
      }
    }, "the temporary files are deleted");
  };
  /** Kép a hibakereséshez. @param {string} file */
  const picture = async (file) => writeFileSync(file, Buffer.from((await page("Page.captureScreenshot", { format: "png" })).data, "base64"));

  return { top, files, origin, gate, errors, page, run, go, open, see, press, type: (/** @type {string} */ words) => press(...words), stop, picture, text };
}

/** Az L: meghajtó: a böngésző saját tárolója, mintha egy megnyitott mappa volna. @param {Awaited<ReturnType<typeof start>>} t @param {Record<string, string | number>} contents név → szöveg, vagy ennyi véletlen bájt */
export async function localDrive(t, contents) {
  await t.go("/?f=style.css");
  await t.run(`
    const folder = await (await navigator.storage.getDirectory()).getDirectoryHandle("L", { create: true });
    for (const [name, content] of Object.entries(args[0])) {
      const file = await (await folder.getFileHandle(name, { create: true })).createWritable();
      if (typeof content === "string") await file.write(content);
      else for (let left = content; left > 0; left -= 65536) await file.write(crypto.getRandomValues(new Uint8Array(Math.min(left, 65536))));
      await file.close();
    }
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("commander", 1);
      request.onupgradeneeded = () => request.result.createObjectStore("drives", { keyPath: "letter" });
      request.onerror = reject;
      request.onsuccess = () => {
        const change = request.result.transaction("drives", "readwrite");
        change.objectStore("drives").put({ letter: "L", name: "L", handle: folder });
        change.oncomplete = () => { request.result.close(); resolve(); };
      };
    });`, contents);
}
const LOCAL_FILE = `const file = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle("L")).getFileHandle(args[0])).getFile();`;
export const localText = (t, name) => t.run(`${LOCAL_FILE} return file.text()`, name);
export const localSha = (t, name) => t.run(`${LOCAL_FILE}
  return [...new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, "0")).join("")`, name);
