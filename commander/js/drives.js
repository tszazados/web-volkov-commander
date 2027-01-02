// @ts-check
import { fileURL } from "./address.js";
import { call, server } from "./api.js";
import { app, ask, askForm, messageOf, panels, screen, showError, tabs, withProgress } from "./app.js";
import { goTo, open } from "./browsing.js";
import { isHelper, isInside, isNetwork, isPhone, loadDrives, networkName, TEMP } from "./files.js";
import { confirmPairing, DOWNLOADS, handOverUpdate, helperBlocked, HelperTooOld, installUpdate, knowsHelper, LINUX_INSTALL, LINUX_START, networkCall, newerHelper, onLinux, probeHelper, startPairing } from "./helper.js";
import { addLocalDrive, hooks as localHooks, localDrives, removeLocalDrive } from "./local.js";
import { menu } from "./menus.js";
import { humanSize, shorten } from "./text.js";
/*
 * A meghajtók listája, a hálózati kapcsolatok, és a segédprogram: csatlakozás, letöltés, frissítés.
 */

const PLATFORM_TOOLS = "https://developer.android.com/tools/releases/platform-tools";
const HELPER_SKIP_KEY = "commander-helper-skip"; // az elhalasztott frissítés

// ------------------------------------------------------------------ Kedvenc mappák

/** A szerver meghajtói legutóbb; így az Alt+F1 azonnal nyílik, és a gyorsan leütött betű sem a parancssorba megy. */
let driveCache = /** @type {import("./files.js").Drive[] | null} */ (null);
export const fetchDrives = async () => (driveCache = await loadDrives());

/**
 * Alt+F1, Alt+F2: meghajtóválasztó. Elöl a szerver meghajtói 0-tól számozva, utánuk a böngésző gépének
 * felvett helyi mappái (L:, M:, …), a végén egy új helyi mappa felvétele. Del: a helyi mappa kivétele a listából.
 * @param {0 | 1} side @returns {Promise<unknown>}
 */
export async function chooseDrive(side) {
  const panel = panels[side];
  let drives;
  let locals;
  let own; // a segédprogram meghajtói és a csatlakoztatott telefonok; null, ha nem fut vagy nincs párosítva
  try {
    const cached = driveCache;
    [drives, locals, own] = await Promise.all([cached ?? fetchDrives(), localDrives().catch(() => []), helperDrives()]);
    if (cached) fetchDrives().catch(() => {}); // a szabad hely a következő megnyitásra frissül
  } catch (error) {
    return showError("Can't read the drive list", messageOf(error));
  }
  if (app.dialog || app.overlay || app.progress || menu.active || app.running) return; // közben már mást csinálunk
  drives = drives.slice(0, Math.max(1, Math.min(10, screen.rows - 14 - locals.length - (own?.length ?? 0))));
  const helpers = withLetters(own ?? [], locals.map((drive) => drive.letter));
  const width = Math.max(...helpers.map((drive) => drive.name.length), ...drives.map((drive) => drive.path.length), ...locals.map((drive) => drive.name.length));
  const name = side ? "right" : "left";
  const list = [
    ...drives.map(({ path, type, free, total }, i) =>
      `${i}  ${path.padEnd(width)}  ${type.padEnd(5)} ${humanSize(free).padStart(5)} free of ${humanSize(total).padStart(4)}`),
    ...locals.map((drive) => `${drive.letter}  ${drive.name.padEnd(width)}  local folder`),
    ...helpers.map(({ letter, name, type, free, total, path }) =>
      `${letter}  ${name.padEnd(width)}  ${type.padEnd(5)} ${humanSize(free).padStart(5)} free of ${humanSize(total).padStart(4)}, ${isNetwork(path) ? "phone" : "this computer"}`),
    ...(own ? [] : ["*  This computer..."]),
    "@  Network connections...",
    "#  Android phone (ADB)...",
    "+  Add local folder...",
    "=  Temporary panel",
  ];
  const adding = list.length - 2;
  const phoneIndex = adding - 1;
  const networkIndex = adding - 2;
  const thisComputer = own ? -1 : adding - 3;
  const helperStart = drives.length + locals.length;
  const helperIndex = helpers.findLastIndex((drive) => isInside(panel.path, drive.path) || (isNetwork(drive.path) && isNetwork(panel.path) && networkName(drive.path) === networkName(panel.path)));
  const localIndex = locals.findIndex((drive) => panel.path.startsWith(`${drive.letter}:`));
  // A legmélyebb csatolási pont az, amin most állunk; a lista útvonal szerint rendezett.
  const selected = panel.path === TEMP ? adding + 1 : isNetwork(panel.path) && helperIndex < 0 ? (isPhone(panel.path) ? phoneIndex : networkIndex) : isHelper(panel.path) ? (helperIndex >= 0 ? helperStart + helperIndex : own ? adding : thisComputer) : localIndex >= 0 ? drives.length + localIndex : Math.max(0, drives.findLastIndex((drive) => isInside(panel.path, drive.path)));
  const result = await ask({
    title: " Drive letter ",
    text: [`Choose ${name} drive:`],
    bright: name,
    list,
    selected,
    keys: ["Delete", "Insert", "+", "*", "@", "#", "="],
    centerX: Math.floor(screen.cols * (side ? 0.75 : 0.25)),
  });
  if (!result) return;
  const index = result.button;
  const chosenLocal = index >= drives.length && index < helperStart ? locals[index - drives.length] : null;
  if (server.demo && (result.key ? result.key !== "=" : index >= drives.length && index <= adding)) {
    return void (await ask({ title: " Demo ", text: ["The demo can't leave this page.", "The installed Commander can."], buttons: [" Ok "] }));
  }

  if (result.key === "Delete") {
    if (!chosenLocal) return chooseDrive(side);
    const answer = await ask({
      title: " Local folder ", buttons: ["Remove", "Cancel"],
      text: [`Remove ${chosenLocal.letter}: (${shorten(chosenLocal.name, 40)}) from the drive list?`, "The folder itself stays untouched."],
    });
    if (answer?.button === 0) {
      try {
        await removeLocalDrive(chosenLocal.letter);
      } catch (error) {
        return showError("Can't remove the local folder", messageOf(error));
      }
      for (const other of tabs.flat()) if (other.path.startsWith(`${chosenLocal.letter}:`)) await open(other, server.start);
    }
    return chooseDrive(side);
  }

  if (!own && (result.key === "*" || (!result.key && index === thisComputer))) {
    return (await connectHelper()) ? chooseDrive(side) : undefined;
  }
  if (result.key === "@" || (!result.key && index === networkIndex)) return chooseSite(side);
  if (result.key === "#" || (!result.key && index === phoneIndex)) return choosePhone(side);
  if (result.key === "=" || (!result.key && index === adding + 1)) return goTo(panel, TEMP);
  let path;
  if (result.key === "Insert" || result.key === "+" || index === adding) {
    let added;
    try {
      added = await addLocalDrive();
    } catch (error) {
      return showError("Can't add a local folder", messageOf(error));
    }
    if (!added) return; // a mappaválasztót bezárták
    path = `${added.letter}:/`;
  } else {
    path = chosenLocal ? `${chosenLocal.letter}:/` : (helpers[index - helperStart] ?? drives[index]).path;
  }
  await goTo(panel, path);
}

/**
 * @typedef {{ name: string, protocol?: string, host: string, port: number, user: string, key: string, path: string, saved: boolean, connected: boolean }} Site
 */

/** A szerkesztőben beírt jelszó; save: "1", ha meg kell jegyezni. @typedef {{ password: string, save: string }} Login */

/** A protokollok szokásos portja. @type {Record<string, number>} */
const PROTOCOL_PORTS = { sftp: 22, ftps: 21, ftp: 21 };
const KNOWN_PORTS = ["22", "21", "990"]; // a 990 a régi fajta (azonnal titkosító) FTPS

/** user@gép, a nem szokásos port és az FTP is. @param {Site} site */
const siteAddress = (site) => `${site.user}@${site.host}${site.port === PROTOCOL_PORTS[site.protocol || "sftp"] ? "" : `:${site.port}`}${site.protocol ? `  ${site.protocol.toUpperCase()}` : ""}`;

/** Ha nincs még segédprogram, előbb azt; true, ha elérhető. */
async function ensureHelper() {
  if (knowsHelper() && (await probeHelper())?.authorized) return true;
  return connectHelper();
}

/** @typedef {{ name: string, title: string, state: string, problem: string, path: string, total: number, free: number }} Phone */

/**
 * Android-telefon az adb-n át. Itt a segédprogram el is indítja az adb-t; ha a telefon nem érhető el, megmondja, mi hiányzik.
 * @param {0 | 1} side @returns {Promise<unknown>}
 */
async function choosePhone(side) {
  if (!(await ensureHelper())) return;
  const title = " Android phone ";
  for (;;) {
    /** @type {{ adb: boolean, phones: Phone[] } | null} */
    let answer;
    try {
      answer = await withProgress(title, (say, signal) => {
        say("Looking for the phone...");
        return Promise.race([networkCall({ action: "phones", start: 1 }), new Promise((_, stop) => signal.addEventListener("abort", stop))]);
      });
    } catch (error) {
      if (error instanceof HelperTooOld) return offerNewHelper(title);
      return showError("Can't reach the phone", messageOf(error));
    }
    if (!answer) return; // Esc
    const { adb, phones } = answer;
    if (!adb) {
      const chosen = await ask({
        title, buttons: ["Try again", "Download", "Cancel"],
        text: ["The phone is reached through adb, a program of Google,", "and it isn't on this computer. Download the SDK Platform-Tools,", "and unpack it next to the helper program (or install the", "android-tools package on Linux)."],
      });
      if (chosen?.button === 1) window.open(PLATFORM_TOOLS, "_blank", "noopener");
      if (!chosen || chosen.button === 2) return;
      continue;
    }
    if (!phones.length) {
      const chosen = await ask({
        title, buttons: ["Try again", "Cancel"],
        text: ["No phone is connected.", "", "Connect it with a USB cable, and turn on USB debugging in its", "Settings, Developer options. These appear when you tap the", "build number seven times in About phone."],
      });
      if (chosen?.button !== 0) return;
      continue;
    }
    let phone = phones[0];
    if (phones.length > 1) {
      const width = Math.max(...phones.map((item) => item.title.length));
      const chosen = await ask({
        title, text: ["Choose the phone:"], list: phones.map((item, i) => `${i < 9 ? i + 1 : " "}  ${item.title.padEnd(width)}  ${item.problem ? item.state : item.name}`),
        selected: Math.max(0, phones.findIndex((item) => !item.problem)),
      });
      if (!chosen) return;
      phone = phones[chosen.button];
    }
    if (!phone.problem) return goTo(panels[side], phone.path);
    const [what, how] = phone.problem.split(": ");
    const chosen = await ask({ title, buttons: ["Try again", "Cancel"], text: [phone.title, "", what, ...(how ? [how] : [])] });
    if (chosen?.button !== 0) return;
  }
}

/**
 * Hálózati kapcsolatok (SFTP, FTPS, FTP) a segédprogramon át: a jelszó a böngészőből csak a segédprogramhoz megy.
 * Enter: csatlakozás, Ins: új, F4: szerkesztés, Del: törlés, -: bontás.
 * @param {0 | 1} side @param {string} [chosen] ezen álljon a kurzor @returns {Promise<unknown>}
 */
async function chooseSite(side, chosen) {
  if (!(await ensureHelper())) return;
  /** @type {Site[]} */
  let sites;
  let ftp = false; // a v0.3.0 előtti segédprogram csak az SFTP-t ismeri
  try {
    const answer = await networkCall({ action: "sites" });
    sites = answer.sites;
    ftp = answer.protocols?.includes("ftp") ?? false;
  } catch (error) {
    if (error instanceof HelperTooOld) return offerNewHelper();
    return showError("Can't read the network connections", messageOf(error));
  }
  const panel = panels[side];
  const width = Math.max(4, ...sites.map((site) => site.name.length));
  const list = [
    ...sites.map((site, i) => `${i < 9 ? i + 1 : " "}  ${site.name.padEnd(width)}  ${siteAddress(site)}${site.connected ? "  (connected)" : ""}`),
    "+  New connection...",
  ];
  const current = sites.findIndex((site) => site.name === (chosen ?? networkName(panel.path)));
  const result = await ask({
    title: " Network connections ",
    text: ["Enter Connect   Ins New   F4 Edit   Del Remove   - Disconnect"],
    list,
    selected: current >= 0 ? current : sites.length ? 0 : sites.length,
    keys: ["Insert", "+", "F4", "Delete", "-"],
    centerX: Math.floor(screen.cols * (side ? 0.75 : 0.25)),
  });
  if (!result) return;
  const site = sites[result.button];
  /** @param {string} name @param {Login} [login] */
  const enter = async (name, login) => {
    const path = await connectSite(name, login);
    if (path) await goTo(panel, isNetwork(panel.path) && networkName(panel.path) === name ? panel.path : path);
    return path !== null;
  };
  // A szerkesztőben beírt jelszóval rögtön csatlakozunk: így derül ki, jó-e, és csak a jót jegyezzük meg.
  const enterEdited = async (/** @type {{ name: string, login?: Login } | null} */ edited, /** @type {string} */ before = "") => {
    if (edited?.login && (await enter(edited.name, edited.login))) return;
    return chooseSite(side, (edited?.name ?? before) || undefined);
  };
  if (result.key === "Insert" || result.key === "+" || (!result.key && !site)) {
    return enterEdited(await editSite(null, ftp));
  }
  if (!site) return chooseSite(side);
  if (result.key === "F4") {
    return enterEdited(await editSite(site, ftp), site.name);
  }
  if (result.key === "Delete" || result.key === "-") {
    const removing = result.key === "Delete";
    if (removing) {
      const answer = await ask({
        title: " Network connections ", buttons: ["Remove", "Cancel"],
        text: [`Remove ${site.name} (${siteAddress(site)})?`, "Its saved password and the server's key are forgotten too.", "Nothing changes on the server."],
      });
      if (answer?.button !== 0) return chooseSite(side, site.name);
    }
    try {
      await networkCall({ action: removing ? "siteremove" : "disconnect", name: site.name });
    } catch (error) {
      await showError(`Can't ${removing ? "remove" : "disconnect"} ${site.name}`, messageOf(error));
    }
    for (const other of tabs.flat()) if (networkName(other.path) === site.name && isNetwork(other.path)) await open(other, server.start);
    return chooseSite(side);
  }
  await enter(site.name);
}

/** Új kapcsolat (site: null), vagy egy meglévő módosítása; a mentett nevet adja vissza, és a jelszót, ha beírták. @param {Site | null} site @param {boolean} ftp tud-e a segédprogram FTP-t @returns {Promise<{ name: string, login?: Login } | null>} */
async function editSite(site, ftp) {
  const values = { name: site?.name ?? "", host: site?.host ?? "", port: String(site?.port ?? 22), user: site?.user ?? "", key: site?.key ?? "", path: site?.path ?? "" };
  let password = "";
  let remember = site?.saved ?? false;
  let protocol = site?.protocol || "sftp";
  for (;;) {
    const label = (/** @type {string} */ text) => /** @type {import("./form.js").Field} */ ({ type: "label", text: text.padEnd(11) });
    const input = (/** @type {keyof typeof values} */ name, width = 44) => /** @type {import("./form.js").Field} */ ({ type: "input", name, value: values[name], width });
    const result = await askForm({
      title: site ? " Edit connection " : " New connection ",
      onChoose: (radio, field) => {
        const portField = field("port");
        if (portField && KNOWN_PORTS.includes(portField.value.trim())) portField.value = String(PROTOCOL_PORTS[radio.value]);
      },
      rows: [
        [label("Protocol"), ...["sftp", "ftps", "ftp"].map((value) => /** @type {import("./form.js").Field} */ ({ type: "radio", name: "protocol", text: value.toUpperCase(), value, checked: value === protocol }))],
        [{ type: "label", text: "           FTPS is FTP with encryption" }],
        [label("Server"), input("host", 30), { type: "label", text: "Port" }, input("port", 5)],
        [label("User"), input("user")],
        [label("Password"), { type: "input", name: "password", value: password, width: 44, secret: true }],
        [{ type: "label", text: site?.saved ? "           Empty: keeps what is saved" : "           Empty: asks when connecting" }],
        [label(""), { type: "check", name: "remember", text: "Remember the password on this computer", value: remember }],
        [label("Key file"), input("key")],
        [{ type: "label", text: "           Only for SFTP key login, like ~/.ssh/id_ed25519" }],
        [label("Directory"), input("path")],
        [{ type: "label", text: "           Empty: the home directory" }],
        [label("Name"), input("name")],
        [{ type: "label", text: "           Shown in the list and in the paths (net:name/...)" }],
        [{ type: "label", text: "─" }],
        [{ type: "button", text: "[ Save ]", id: "save" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
      ],
    });
    if (!result || result.id === "cancel") return null;
    for (const name of /** @type {(keyof typeof values)[]} */ (Object.keys(values))) values[name] = String(result.values[name] ?? "").trim();
    password = String(result.values.password ?? "");
    remember = result.values.remember === true;
    protocol = String(result.values.protocol ?? "sftp");
    const forget = site?.saved === true && !remember;
    if (!ftp && (protocol !== "sftp" || forget)) { // a régi szó nélkül SFTP-nek venné, a jelszót pedig megtartaná
      await offerNewHelper();
      return null;
    }
    if (protocol === "ftp" && site?.protocol !== "ftp") {
      const answer = await ask({
        title: " Plain FTP ", error: true, buttons: ["Use FTP", "Back"], selected: 1,
        text: ["Plain FTP sends the password and the files unencrypted:", "anyone on the way can read them. If the server knows", "FTPS or SFTP, choose that instead."],
      });
      if (!answer) return null;
      if (answer.button !== 0) continue;
    }
    const port = Number(values.port);
    try {
      const data = JSON.stringify({ name: values.name, protocol, host: values.host, port: Number.isInteger(port) ? port : 0, user: values.user, key: values.key, path: values.path });
      const { name } = await networkCall({ action: "sitesave", data, old: site?.name ?? "", forget: forget ? "1" : "0" });
      return password ? { name, login: { password, save: remember ? "1" : "0" } } : { name };
    } catch (error) {
      if (error instanceof HelperTooOld) {
        await offerNewHelper();
        return null;
      }
      await showError("Can't save the connection", messageOf(error));
    }
  }
}

/**
 * Csatlakozás; ha a segédprogram kérdez (a kiszolgáló kulcsa, jelszó, a kulcsfájl jelmondata), itt válaszolunk.
 * @param {string} name @param {Login} [login] a már beírt jelszó @returns {Promise<string | null>} a kezdőmappa, vagy null
 */
export async function connectSite(name, login) {
  /** @type {Record<string, string>} */
  let params = { action: "connect", name, ...login };
  for (;;) {
    let answer;
    try {
      answer = await networkCall(params);
    } catch (error) {
      if (error instanceof HelperTooOld) await offerNewHelper();
      else await showError(`Can't connect to ${name}`, messageOf(error));
      return null;
    }
    if (answer.connected) return answer.path;
    if (answer.needs === "hostkey") {
      const key = answer.hostKey;
      const certificate = key.type === "certificate";
      const what = certificate ? "certificate" : "key";
      const choice = await ask(key.changed
        ? {
          title: ` The server's ${what} has changed! `, error: true, buttons: ["Connect anyway", "Cancel"], selected: 1,
          text: [`${name} shows another ${what} than before. Someone may be`, "listening in between. Connect only if you know that the", `server was reinstalled or its ${what} was replaced.`, "", `Before: ${key.known}`, `Now:    ${key.fingerprint}`],
        }
        : {
          title: ` ${name} `, buttons: ["Connect", "Cancel"],
          text: certificate
            ? ["This computer can't verify the server's certificate.", key.reason, "Many servers use their own certificate; its fingerprint:", key.fingerprint, "If you can, compare it with what the server's owner says."]
            : ["This server is new to this computer. Its key:", key.fingerprint, `(${key.type})`, "If you can, compare it with what the server's owner says."],
        });
      if (choice?.button !== 0) return null;
      params = { ...params, accept: key.fingerprint };
      continue;
    }
    const passphrase = answer.needs === "passphrase";
    const form = await askForm({
      title: ` ${name} `,
      rows: [
        [{ type: "label", text: answer.message, bright: true }],
        [{ type: "label", text: passphrase ? "Passphrase of the key file:" : "Password:" }],
        [{ type: "input", name: "secret", value: "", width: 40, secret: true }],
        [{ type: "check", name: "save", text: passphrase ? "Save the passphrase on this computer" : "Save the password on this computer", value: params.save === "1" }],
        [{ type: "label", text: "─" }],
        [{ type: "button", text: "[ Connect ]", id: "connect" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
      ],
    });
    if (!form || form.id === "cancel") return null;
    const secret = String(form.values.secret ?? "");
    if (!secret) continue;
    params = { ...params, [passphrase ? "passphrase" : "password"]: secret, save: form.values.save ? "1" : "0" };
  }
}

/** A régi segédprogram ezt még nem ismeri. */
export async function offerNewHelper(title = " Network connections ") {
  const answer = await ask({
    title, buttons: ["Download", "Cancel"],
    text: ["The helper program on this computer is too old", "for this. Download the new version,", "close the running one, and start the new one."],
  });
  if (answer?.button === 0) await downloadHelper(title);
}

/**
 * Induláskor: ha a szerveren újabb segédprogram van, mint ami fut, szól; ugyanarról a változatról elhalasztás után nem kérdez újra.
 * @param {boolean} [needed] most kellene, tehát akkor is kérdez @returns {Promise<boolean>} true, ha már az új fut
 */
export async function offerHelperUpdate(needed = false) {
  const version = await newerHelper();
  if (!version) {
    if (needed) await offerNewHelper(" This computer ");
    return false;
  }
  const ready = await handOverUpdate().catch(() => false); // a tálcaikon menüjéből is telepíthető, ha itt elhalasztja
  if (!needed) {
    if (localStorage.getItem(HELPER_SKIP_KEY) === version) return false;
    if (app.dialog || app.overlay || app.progress || menu.active || app.viewer || app.editor || app.quitted) return false; // majd legközelebb
  }
  const title = " This computer ";
  if (ready) {
    const chosen = await ask({
      title, buttons: ["Upgrade", "Later"],
      text: [`A new version of the helper program is ready: ${version}`, "It restarts itself; pairings and connections are kept.", "Later you find it in the menu of its tray icon."],
    });
    if (chosen?.button !== 0) {
      localStorage.setItem(HELPER_SKIP_KEY, version);
      return false;
    }
    try {
      await installUpdate(version);
    } catch (error) {
      await showError(/** @type {Error} */ (error).message);
      return false;
    }
    if (!needed) await ask({ title, buttons: ["OK"], text: [`The helper program is version ${version} now.`] });
    return true;
  }
  const answer = await ask({
    title, buttons: ["Download", "Later"],
    text: [`A new version of the helper program is available: ${version}`, "Download it, exit the running one (right click on its icon),", "and start the new one. Pairings and connections are kept."],
  });
  if (answer?.button === 0) await downloadHelper(title);
  else localStorage.setItem(HELPER_SKIP_KEY, version);
  return false;
}

/** A segédprogram letöltése; false, ha nem sikerült, vagy meggondolta magát. @param {string} [title] */
export async function downloadHelper(title = " This computer ") {
  const chosen = await ask({ title, text: ["Download the helper program for"], list: DOWNLOADS.map(({ label }, i) => `${i + 1}  ${label}`), selected: onLinux() ? DOWNLOADS.findIndex(({ label }) => label === "Linux") : 0 });
  const download = chosen && DOWNLOADS[chosen.button];
  if (!download) return false;
  // Előbb megnézzük, hogy fent van-e: a hiányzó fájl helyett a böngésző egy hibaoldalt mentene.
  const response = await fetch(fileURL(`helper/${download.file}`), { method: "HEAD" }).catch(() => null);
  if (!response?.ok) {
    await showError("The helper program is not installed on this server.");
    return false;
  }
  const link = document.createElement("a");
  link.href = fileURL(`helper/${download.file}`);
  link.download = download.file;
  link.click();
  if (download.file.endsWith(".exe")) await ask({ title, buttons: ["Started"], text: ["Start the downloaded program.", "It stays in the system tray, as an icon."] });
  else await explainLinux(title);
  return true;
}

/** Linuxon nincs mire kattintani: a parancs, amelyik a letöltött csomagot kibontja és elindítja. @param {string} title */
async function explainLinux(title) {
  const width = Math.max(...LINUX_INSTALL.map((line) => line.length));
  let note = "If the browser saved it elsewhere, correct the second line.";
  for (;;) {
    const answer = await ask({
      title, buttons: ["Copy", "Started"],
      text: [
        "This unpacks the download and starts it. Paste it in a terminal:", "", ...LINUX_INSTALL.map((line) => line.padEnd(width)), "",
        "Next time only the last line is needed. It stays in the tray;", "without a tray (GNOME) keep the terminal open, or start it with",
        `${LINUX_START} -autostart on`, "then it runs in the background, now and at every sign-in.", note,
      ],
    });
    if (answer?.button !== 0) return;
    note = (await navigator.clipboard?.writeText(LINUX_INSTALL.join("\n")).then(() => true, () => false))
      ? "It is on the clipboard." : "The browser didn't let it on the clipboard.";
  }
}

/** A böngésző gépének meghajtói és a már elérhető telefonok, ha a segédprogram fut, és ez a böngésző párosítva van vele. */
async function helperDrives() {
  if (!knowsHelper() || !(await probeHelper())?.authorized) return null;
  try {
    const [{ drives }, { phones }] = await Promise.all([
      call({ action: "drives", path: "pc:/" }),
      networkCall({ action: "phones" }).catch(() => ({ phones: [] })), // egy régebbi segédprogram ezt nem ismeri
    ]);
    const ready = /** @type {Phone[]} */ (phones).filter((phone) => !phone.problem);
    return /** @type {import("./files.js").Drive[]} */ ([...drives, ...ready.map(({ title, path, total, free }) => ({ device: title, path, type: "ADB", total, free }))]);
  } catch {
    return null;
  }
}

/** Betűk a segédprogram meghajtóihoz: Windowson a sajátjuk, ha szabad, különben a következő szabad. @param {import("./files.js").Drive[]} drives @param {string[]} taken */
function withLetters(drives, taken) {
  const used = new Set(taken);
  const own = drives.map(({ path }) => {
    const letter = /^pc:\/([A-Z]):$/.exec(path)?.[1] ?? "";
    if (!letter || used.has(letter)) return "";
    used.add(letter);
    return letter;
  });
  return drives.map((drive, i) => {
    const letter = own[i] || [..."ABCDEFGHIJKLMNOPQRSTUVWXYZ"].find((candidate) => !used.has(candidate)) || " ";
    used.add(letter);
    if (isNetwork(drive.path)) return { ...drive, letter, name: shorten(drive.device, 32) };
    const label = own[i] || /^pc:\/[A-Z]:$/.test(drive.path) ? shorten(drive.device, 32) : ""; // a Windowson a device a kötetcímke
    return { ...drive, letter, name: `${drive.path.replace(/^pc:(\/(?=[A-Z]:))?/, "")}  ${label}`.trimEnd() };
  });
}

/** A segédprogram letöltése vagy párosítása. @returns {Promise<boolean>} true, ha a meghajtói már használhatók */
async function connectHelper() {
  const title = " This computer ";
  // Az első kérésnél a Chrome engedélyt kérhet, arra idő kell.
  let found = await probeHelper(30000);
  while (!found) {
    const answer = await ask({
      title, buttons: ["Try again", "Download", "Cancel"],
      text: (await helperBlocked())
        ? ["The browser doesn't let this page reach programs on this computer.", "Click the icon to the left of the address, allow access to", "apps on this device (or the local network), then try again."]
        : ["The helper program isn't running on this computer.", "Start it, or download it. If the browser asks, allow access", "to apps on this device (the local network).",
          ...(onLinux() ? [`Downloaded already? ${LINUX_START} starts it.`] : [])],
    });
    if (!answer || answer.button === 2) return false;
    if (answer.button === 1 && !(await downloadHelper(title))) return false;
    found = await probeHelper(30000);
  }
  if (found.authorized) return true;
  // Linuxon lehet, hogy nincs tálca (GNOME), a háttérben futó programnak pedig terminálja sincs.
  const missed = found.os === "linux"
    ? ["Missed it? It is in the desktop's list of notifications (GNOME:", "click the clock), and at the program's tray icon or terminal."]
    : ["Missed it? Click the program's icon in the system tray."];
  try {
    await startPairing();
    for (;;) {
      const answer = await ask({ title, text: ["Type the code from the helper program's notification.", ...missed], input: { value: "", width: 12 }, buttons: ["Connect", "Cancel"] });
      if (!answer || answer.button === 1) return false;
      try {
        await confirmPairing(answer.value);
        return true;
      } catch (error) {
        await showError("Can't connect to the helper program", messageOf(error));
        if (messageOf(error) !== "Wrong code") return false;
      }
    }
  } catch (error) {
    await showError("Can't connect to the helper program", messageOf(error));
    return false;
  }
}

// Ha a böngésző újra engedélyt kér egy helyi mappához (pl. újratöltés után), előbb mi kérdezünk:
// a válasz billentyűje után már megnyílhat a böngésző engedélyablaka.
localHooks.askPermission = async (drive) => {
  const answer = await ask({
    title: " Local folder ", buttons: ["Allow", "Cancel"],
    text: ["The browser asks again for your permission", `to use ${drive.letter}: (${shorten(drive.name, 40)}).`],
  });
  return answer?.button === 0;
};
