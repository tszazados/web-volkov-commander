// @ts-check
import { call, loadFile, server, stream } from "./api.js";
import { activePanel, app, ask, commandLine, keyFor, messageOf, otherPanel, screen, SHOW_OUTPUT_MS, showError, showReadOnly, state, terminal } from "./app.js";
import { open, operation, refreshInfo, reread, showResultsOnly } from "./browsing.js";
import { offerNewHelper } from "./drives.js";
import { openEditor } from "./editing.js";
import { archiveOf, isHelper, isLocal, isNetwork, isWindows, nativePath, quote, TEMP } from "./files.js";
import { HelperTooOld, knowsHelper, networkCall, probeHelper } from "./helper.js";
import { shownPath } from "./paths.js";
import { groupDigits, humanSize, shorten } from "./text.js";
/*
 * A parancssor, a felhasználói menü és a kiterjesztések parancsai.
 */
/** @typedef {import("./files.js").Item} Item */
/** @typedef {import("./app.js").Job} Job */
/** @typedef {import("./panel.js").Panel} Panel */

export const MENU_TEMPLATE = `' User menu. A line "key: Label" starts an entry, the indented lines under it
' are its commands. !.! is the file name, ! the name without extension,
' !\\ the current directory, !@ the selected files.
D: Disk usage of the current directory
   du -sh !\\
F: File type
   file !.!
L: Line count of the selected files
   wc -l !@
`;

export const EXTENSION_TEMPLATE = `' Extension file: Enter on a file runs the command of its extension.
' !.! is the file name, ! the name without extension.
sh: bash !.!
php: php !.!
py: python3 !.!
`;

// ------------------------------------------------------------------ Parancsok

const TOKENS = /!(\.!|\\|@|!|:)?/g;

/**
 * A menü- és kiterjesztésfájl változói (VC: !.! ! !\ !@ !!).
 * @param {string} command @param {Panel} panel @param {Item | undefined} [item] erről a fájlról szól @param {Item[]} [items] a kijelöltek
 */
export function substitute(command, panel, item = panel.currentItem, items = panel.operands) {
  // A mínusszal kezdődő név a parancsnak kapcsoló volna.
  const quoted = (/** @type {string} */ name) => quote(name.startsWith("-") ? `./${name}` : name, panel.path);
  const name = item?.fullName ?? "";
  const plain = item && !item.dir && item.ext ? item.name : name;
  return command.replace(TOKENS, (_, token) => {
    if (token === ".!") return quoted(name);
    if (token === "\\") return quote(nativePath(panel.path), panel.path);
    if (token === "@") return items.map((operand) => quoted(operand.fullName)).join(" ");
    if (token === "!") return "!";
    if (token === ":") return "";
    return quoted(plain);
  });
}

/** @param {string} command */
export function runCommand(command) {
  commandLine.text = command;
  void execute();
}

/** Futhat-e parancs abban a mappában; ha nem, megmondja, miért. @param {string} path */
function runsIn(path) {
  if (path === TEMP) void showResultsOnly();
  else if (isLocal(path) || isNetwork(path)) void showError("Commands can't run here.", `Change to a server drive or to this computer (${keyFor("Alt+F1")}).`);
  else if (archiveOf(path)) void showError("Commands can't run inside an archive.", `Leave it (${keyFor("Ctrl+PageUp")}) to run them.`);
  else if (server.readOnly && !isHelper(path)) void showReadOnly();
  else return true;
  return false;
}

/** A parancssor parancsa. */
export const execute = () => run(() => [commandLine.take()]);

const EACH_KEY = "commander.each";

/** Ctrl+G: egy parancs a kijelölt fájlokra, mindegyikre külön, egymás után. A Ctrl+C a többit is leállítja. */
export async function runOnEach() {
  const { panel, items } = operation();
  if (!items.length || !runsIn(panel.path)) return;
  const width = 64;
  const answer = await ask({
    title: " Execute on each file ", input: { value: localStorage.getItem(EACH_KEY) ?? "", width }, buttons: ["Run", "Cancel"],
    text: [items.length > 1 ? `The command to run on each of the ${items.length} selected files:` : `The command to run on ${shorten(items[0].fullName, 40)}:`,
      "!.! is the name of the file, ! the name without extension.", "Without them the name goes to the end."],
  });
  const typed = answer?.button === 0 ? answer.value.trim() : "";
  if (!typed) return;
  localStorage.setItem(EACH_KEY, typed);
  const named = [...typed.matchAll(TOKENS)].some(([, token]) => token === undefined || token === ".!" || token === "@");
  const command = named ? typed : `${typed} !.!`;
  await run(() => items.map((item) => substitute(command, panel, item, [item])));
}

/** Parancsok egymás után az aktív panel mappájában. @param {() => string[]} take csak akkor hívja, ha már biztosan futhatnak */
async function run(take) {
  const panel = activePanel();
  const { path } = panel;
  if (!runsIn(path)) return;
  /** @type {Job} */
  const job = { pid: 0, stops: 0, visible: false, path };
  app.running = job;
  if (isHelper(path) && !(await commandsHere())) {
    app.running = null; // a beírt parancs megmarad
    screen.invalidate();
    return;
  }
  const commands = take();
  const timer = setTimeout(() => {
    job.visible = true;
    screen.invalidate();
  }, SHOW_OUTPUT_MS);

  terminal.cols = screen.cols;
  terminal.rows = screen.rows;
  terminal.running = true;
  let cwd = "";
  try {
    for (const [at, command] of commands.entries()) {
      terminal.reset();
      if (job.halted) {
        terminal.write(`Stopped after ${at} of ${commands.length} files\r\n`);
        break;
      }
      terminal.write(`${shownPath(path)}>${command}\r\n`);
      for await (const message of stream({ action: "run", path, command, cols: screen.cols, rows: screen.rows })) {
        if (message.pid) job.pid = message.pid;
        if (message.out) {
          terminal.writeBytes(Uint8Array.from(atob(message.out), (char) => char.charCodeAt(0)));
          screen.invalidate();
        }
        cwd = message.cwd || cwd;
      }
      job.pid = 0;
    }
  } catch (error) {
    showError("Can't run the command", messageOf(error));
  } finally {
    clearTimeout(timer);
    app.running = null;
    terminal.running = false;
    screen.invalidate();
  }
  // A parancs bármelyik mappát megváltoztathatta, a cd pedig át is léphetett máshová.
  if (cwd && cwd !== path && commands.length === 1) open(panel, cwd);
  else reread(panel);
  reread(otherPanel(panel));
  if (state.autoMenus) void userMenu();
}

/** Szabad-e ezen a gépen parancsot futtatni; ha nem, megmondja, hol engedélyezhető. Az engedélyt a segédprogram maga is ellenőrzi. */
async function commandsHere() {
  const helper = await probeHelper(3000);
  if (!helper?.authorized) return void (await showError("The helper program isn't running on this computer.", `Choose This computer in the drive list (${keyFor("Alt+F1")}).`));
  if (helper.commands === undefined) return void (await offerNewHelper());
  if (helper.commands) return true;
  await ask({
    title: " Commands on this computer ", buttons: [" Ok "],
    text: ["For safety, this page can't run programs on your computer", "until you allow it in the helper program itself:", "",
      "right click its icon in the system tray, and choose", '"Allow commands from the Commander".', ...(helper.os === "windows" ? ["(Windows may hide the icon behind the ^ arrow.)"] : []), "",
      ...(helper.os === "linux" ? ["If there is no icon, stop it (pkill web-volkov), start it once", 'with "-commands on", then start it again.'] : ["It can be turned off there at any time."])],
  });
  return false;
}

/** Enter egy fájlon ezen a gépen: Linuxon a futtatható fájl elindul, minden más a hozzá rendelt programmal nyílik meg. @param {string} path @param {Item} item */
export async function openHere(path, item) {
  if (!isWindows(path) && item.mode & 0o111 && activePanel().path !== TEMP) return runCommand(`./${quote(item.fullName, path)}`);
  await openWithProgram(path);
}

/** @param {string} path */
export async function openWithProgram(path) {
  if (!(await commandsHere())) return;
  try {
    await call({ action: "open", path });
  } catch (error) {
    showError("Can't open the file", path, messageOf(error));
  }
}

/** Ctrl+C: először szépen, másodszorra erővel. */
export function stop() {
  if (!app.running) return;
  app.running.halted = true;
  if (!app.running.pid) return;
  call({ action: "stop", path: app.running.path, pid: app.running.pid, force: app.running.stops++ ? 1 : 0 }).catch((error) =>
    showError("Can't stop the command", error.message));
}

/** A kurzor alatti fájl neve a parancssorba, ha kell, idézőjelek közt. */
export function insertFileName() {
  const name = activePanel().visible && activePanel().currentItem?.fullName;
  if (name) commandLine.insert(quote(name, activePanel().path) + " ");
}

/** Alt+F8: a korábbi parancsok; a választott a parancssorba kerül. */
export async function history() {
  const commands = commandLine.history.slice(-Math.max(5, screen.rows - 12));
  if (!commands.length) return ask({ title: " History ", text: ["The history is empty"], buttons: [" Ok "] });
  const result = await ask({ title: " History ", text: [], list: commands.map((command) => shorten(command, 70)), selected: commands.length - 1, minWidth: 50 });
  if (result) commandLine.text = commands[result.button];
}

/**
 * Annak a gépnek az állapota, amelyiké az aktív panel (az Info és a gyorsnézet a másik panelről szól): a segédprogram gépe, vagy a
 * szerver. A böngészőben megnyitott helyi mappa is ezen a gépen van, de arról csak a futó segédprogram tud beszélni.
 * @returns {Promise<{ own: boolean, info: any }>}
 */
async function computerState() {
  const panel = ["info", "view"].includes(activePanel().kind) ? otherPanel() : activePanel();
  if (isHelper(panel.path) && !isNetwork(panel.path)) return { own: true, info: await networkCall({ action: "memory" }) };
  if (isLocal(panel.path) && knowsHelper() && (await probeHelper())?.authorized) {
    try {
      return { own: true, info: await networkCall({ action: "memory" }) };
    } catch {
      // egy régebbi segédprogram: akkor a szerveré
    }
  }
  return { own: false, info: await call({ action: "memory" }) };
}

/** Alt+F5: a szerver vagy a saját gép memóriája és terhelése. */
export async function memoryInfo() {
  let own, info;
  try {
    ({ own, info } = await computerState());
  } catch (error) {
    if (error instanceof HelperTooOld) return offerNewHelper(" Memory Info ");
    return showError("Can't read the memory information", messageOf(error));
  }
  const m = info.memory;
  /** Amit az a rendszer nem árul el, az kimarad. @param {string} label @param {number | undefined} bytes */
  const line = (label, bytes) => (bytes === undefined ? [] : [`${label.padEnd(18)}${groupDigits(bytes).padStart(16)}  ${humanSize(bytes).padStart(5)}`]);
  const other = (/** @type {string} */ label, /** @type {string} */ value) => `${label.padEnd(18)}${value.padStart(16)}       `;
  const days = Math.floor(info.uptime / 86400);
  const uptime = `${days ? `${days} day${days === 1 ? "" : "s"}, ` : ""}${Math.floor((info.uptime % 86400) / 3600)}:${String(Math.floor((info.uptime % 3600) / 60)).padStart(2, "0")}`;
  await ask({
    title: " Memory Info ", buttons: [" Ok "],
    text: [
      `${own ? "This computer" : "The server"}: ${info.host}, running as ${info.user}`, "",
      ...line("Total memory", m.MemTotal), ...line("Free", m.MemFree), ...line("Available", m.MemAvailable),
      ...line("Buffers and cache", (m.Buffers ?? 0) + (m.Cached ?? 0)), ...line("Swap total", m.SwapTotal), ...line("Swap free", m.SwapFree), "",
      other("Processors", String(info.cpus)), other("Processes", String(info.processes)),
      ...(info.load ? [other("Load average", info.load.join(" "))] : []), ...(info.busy === undefined ? [] : [other("Processor usage", `${info.busy} %`)]),
      other("Up for", uptime),
    ],
  });
}

// ------------------------------------------------------------------ Felhasználói menü, kiterjesztések

/** @param {string} name */
export async function readConfigFile(name) {
  if (!app.configDir) return null;
  try {
    const { data } = await loadFile(`${app.configDir}/${name}`);
    return new TextDecoder().decode(data);
  } catch {
    return null;
  }
}

/**
 * A VC menüfájl-formátuma: "K: Felirat", alatta behúzva a parancsok; a ' kezdetű sor megjegyzés.
 * @param {string} text @returns {{ key: string, label: string, commands: string[] }[]}
 */
function parseMenu(text) {
  /** @type {{ key: string, label: string, commands: string[] }[]} */
  const entries = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim() || line.startsWith("'")) continue;
    const head = /^(\S+):\s*(.*)$/.exec(line);
    if (head && !/^\s/.test(line)) entries.push({ key: head[1], label: head[2], commands: [] });
    else entries[entries.length - 1]?.commands.push(line.trim());
  }
  return entries;
}

/** F2. */
export async function userMenu() {
  const text = await readConfigFile("vc.mnu");
  if (text === null) {
    const answer = await ask({ title: " User Menu ", text: ["Could not find the menu file"], buttons: ["Create it", "Cancel"], error: true });
    if (answer?.button === 0) await editConfigFile("vc.mnu", MENU_TEMPLATE);
    return;
  }
  const entries = parseMenu(text).filter((entry) => entry.commands.length);
  if (!entries.length) return ask({ title: " User Menu ", text: ["The menu file is empty"], buttons: [" Ok "] });
  const result = await ask({ title: " User Menu ", text: [], list: entries.map((entry) => `${entry.key.padEnd(3)} ${entry.label}`), minWidth: 40 });
  if (result) runCommand(entries[result.button].commands.map((command) => substitute(command, activePanel())).join("\n"));
}

/** @param {Item} item @returns {Promise<string>} a kiterjesztéshez tartozó parancs, vagy "" */
export async function extensionCommand(item) {
  if (!item.ext) return "";
  const text = await readConfigFile("vc.ext");
  if (!text) return "";
  const ext = item.ext.toLowerCase();
  const entry = parseMenu(text).find((candidate) => candidate.key.toLowerCase().split(/[,;]/).includes(ext) || candidate.key === "*");
  if (!entry) return "";
  return [entry.label, ...entry.commands].filter(Boolean).join("\n");
}

/** @param {string} name @param {string} template */
export async function editConfigFile(name, template) {
  if (!app.configDir) return showError("The Commander's directory is not available on the server");
  await openEditor(`${app.configDir}/${name}`, { create: true, template });
}

/** A Windows meghajtója ("pc:/C:"), ahol a panel áll, vagy a meghajtók listájában a kurzor alatti; "", ha nem ilyen. @param {Panel} panel */
export function windowsDrive(panel) {
  const path = panel.path === "pc:/" ? `pc:/${panel.currentItem?.fullName ?? ""}` : panel.path;
  return isWindows(path) ? path.slice(0, 6) : "";
}

/** A meghajtó címkéje. A beépített lemezekét csak a rendszergazda írhatja át: azt a Windows a saját ablakában kérdezi meg. */
export async function volumeLabel() {
  const path = windowsDrive(activePanel());
  if (!path) return showError("Only the drives of your own Windows computer have a label here.", 'Open one of them first: Alt+F1, "This computer".');
  const title = " Volume label ";
  try {
    const { drive, label: old, most } = await networkCall({ action: "label", path });
    const answer = await ask({
      title, input: { value: old, width: most + 1 }, buttons: [" Ok ", "Cancel"],
      text: [old ? `The label of drive ${drive} is ${old}` : `Drive ${drive} has no label`, `The new one, at most ${most} characters:`],
    });
    const label = answer?.button === 0 ? answer.value.trim() : old;
    if (label === old) return;
    const params = { action: "label", path, set: 1, label };
    let result = await networkCall(params);
    if (result.needs === "admin") {
      const agreed = await ask({
        title, buttons: ["Continue", "Cancel"],
        text: [`Only an administrator can change the label of drive ${drive}`, "Windows will ask for your permission now. If you don't", "see its window, look for it on the taskbar."],
      });
      if (agreed?.button !== 0) return;
      result = await networkCall({ ...params, admin: 1 });
    }
    refreshInfo();
    await ask({ title, buttons: [" Ok "], text: [result.label ? `The label of drive ${drive} is ${result.label}` : `Drive ${drive} has no label now`] });
  } catch (error) {
    if (error instanceof HelperTooOld) return offerNewHelper(title);
    await showError("Can't change the label", messageOf(error));
  }
}
