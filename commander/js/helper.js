// @ts-check
/*
 * A segédprogram: a böngésző gépén futó kis program, amely a gép meghajtóit adja a Commandernek
 * ("pc:/…" útvonalak). Ugyanazokat a kéréseket érti, mint a szerver, de csak párosítás után:
 * a program ablakában megjelenő kódot egyszer be kell írni, utána egy titkos kulccsal kérdezünk.
 */

import { fileURL } from "./address.js";
import { ConnectionLost, problemOf } from "./connection.js";
import { checkPasswordNeeded, passwordHeaders, withPasswords } from "./passwords.js";

export const HELPER_URL = "http://127.0.0.1:36715";
const TOKEN_KEY = "commander-helper-token";
const PROBE_MS = 700;

/** @typedef {{ app: string, version: string, os: string, platform?: string, authorized: boolean, commands?: boolean }} HelperState */

/** @param {Record<string, string | number>} params */
const encode = (params) => new URLSearchParams(Object.entries(params).map(([key, value]) => [key, String(value)]));

const token = () => localStorage.getItem(TOKEN_KEY) ?? "";

/** Volt-e már párosítás. Enélkül nem szólítjuk meg magunktól: a Chrome az első kérésnél engedélyt kér. */
export const knowsHelper = () => token() !== "";

/** Fut-e a segédprogram, és ez a böngésző párosítva van-e vele; null, ha nem fut. @param {number} [wait] ezredmásodperc @returns {Promise<HelperState | null>} */
export async function probeHelper(wait = PROBE_MS) {
  try {
    const response = await fetch(`${HELPER_URL}/hello`, {
      headers: token() ? { Authorization: `Bearer ${token()}` } : {},
      signal: AbortSignal.timeout(wait),
    });
    const state = await response.json();
    return state.app === "web-volkov-commander-helper" ? state : null;
  } catch {
    return null;
  }
}

/** A felhasználó (vagy a böngésző) letiltotta-e, hogy az oldal a gép programjait elérje. */
export async function helperBlocked() {
  for (const name of ["loopback-network", "local-network-access"]) { // a Chrome verziójától függ, melyiket ismeri
    try {
      return (await navigator.permissions.query({ name: /** @type {PermissionName} */ (name) })).state === "denied";
    } catch {
      // ezt a nevet nem ismeri
    }
  }
  return false;
}

/** @param {Record<string, string>} params */
async function pairStep(params) {
  const response = await fetch(`${HELPER_URL}/pair`, { method: "POST", body: encode(params) });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error ?? `Helper error (${response.status})`);
  return data;
}

/** A párosítás eleje: a segédprogram kiírja a kódot a saját ablakába. */
export const startPairing = () => pairStep({ step: "start" });

/** @param {string} code */
export async function confirmPairing(code) {
  const { token: received } = await pairStep({ step: "confirm", code });
  localStorage.setItem(TOKEN_KEY, received);
}

/**
 * Ha egy hálózati kapcsolat bejelentkezést kér (pl. szakadás után, mentett jelszó nélkül), a Commander ezzel kérdez;
 * true, ha sikerült csatlakozni. Amíg nincs beállítva (induláskor), nem kérdezünk.
 */
export const networkHooks = { login: /** @type {((site: string) => Promise<boolean>) | null} */ (null) };

/** Egy kapcsolathoz egyszerre egy bejelentkezés: a két panel ne kérje kétszer. @type {Map<string, Promise<boolean>>} */
const logins = new Map();

/** @param {string} site */
function login(site) {
  const pending = logins.get(site);
  if (pending) return pending;
  const started = (networkHooks.login?.(site) ?? Promise.resolve(false)).finally(() => logins.delete(site));
  logins.set(site, started);
  return started;
}

class LoginNeeded extends Error {
  /** @param {string} message @param {string} site */
  constructor(message, site) {
    super(message);
    this.site = site;
  }
}

/** @param {Record<string, string | number>} params @param {AbortSignal} [signal] @param {Uint8Array} [body] */
export async function helperRequest(params, signal, body) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await withPasswords(() => sendToHelper(params, signal, body), signal);
    } catch (error) {
      const site = error instanceof LoginNeeded ? error.site : "";
      if (!site || attempt > 0 || signal?.aborted || !(await login(site))) throw error;
    }
  }
}

/** @param {Record<string, string | number>} params @param {AbortSignal} [signal] @param {Uint8Array} [body] */
async function sendToHelper(params, signal, body) {
  const headers = { Authorization: `Bearer ${token()}`, ...passwordHeaders(true), ...(body ? { "Content-Type": "application/octet-stream" } : {}) };
  const url = body ? `${HELPER_URL}/api?${encode(params)}` : `${HELPER_URL}/api`;
  let response;
  try {
    response = await fetch(url, { method: "POST", headers, body: body ? /** @type {BodyInit} */ (body) : encode(params), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ConnectionLost("The helper program is not running on this computer");
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("This browser is not paired with the helper: choose \"This computer\" in the drive list");
  checkPasswordNeeded(response.status, data);
  if (response.status === 428 && data.login) throw new LoginNeeded(data.error, data.login);
  throw problemOf(response.status, data, "Helper");
}

/** A segédprogram egyéb szolgáltatásai. @param {Record<string, string | number>} params @param {AbortSignal} [signal] */
export const helperCall = async (params, signal) => (await sendToHelper(params, signal)).json();

/** A hálózati kapcsolatok kezelése; a régi segédprogram ezt még nem ismeri. @param {Record<string, string | number>} params */
export async function networkCall(params) {
  try {
    return await (await sendToHelper(params)).json();
  } catch (error) {
    if (/** @type {Error} */ (error).message === "Unknown action") throw new HelperTooOld();
    throw error;
  }
}

export class HelperTooOld extends Error {
  constructor() {
    super("The helper program on this computer is too old for network connections");
  }
}

/** @param {string} version @returns {number[] | null} csak a kiadott változatok (v1.2.3) hasonlíthatók össze */
const versionParts = (version) => /^v(\d+)\.(\d+)\.(\d+)$/.exec(version.trim())?.slice(1).map(Number) ?? null;

/** A v0.35.0 előtti segédprogram még külön engedélyt várt a parancsokhoz. @param {HelperState} helper */
export function asksForCommands({ version }) {
  const [major, minor] = versionParts(version) ?? [1, 0]; // a saját fordítású ("dev") újnak számít
  return major === 0 && minor < 35;
}

/** Az ezen a szerveren letölthető segédprogram változata, ha újabb a futónál; különben null. */
export async function newerHelper() {
  const found = knowsHelper() && (await probeHelper());
  const running = versionParts((found && found.version) || "");
  if (!running) return null;
  const response = await fetch(fileURL("helper/version.txt"), { cache: "no-store" }).catch(() => null);
  const version = response?.ok ? (await response.text()).trim() : "";
  const offered = versionParts(version);
  const difference = offered?.map((part, i) => part - running[i]).find((part) => part !== 0) ?? 0;
  return difference > 0 ? version : null;
}

/**
 * Az új változat átadása a futó segédprogramnak, amely az aláírását ellenőrzi, és szól, hogy frissíthető.
 * A program maga nem tölt le semmit. Hamis, ha a futó változat ezt még nem tudja, vagy a szerveren nincs aláírt jegyzék.
 */
export async function handOverUpdate() {
  const platform = (await probeHelper())?.platform;
  if (!platform) return false;
  const response = await fetch(fileURL("helper/update.txt"), { cache: "no-store" }).catch(() => null);
  const manifest = response?.ok ? await response.text() : "";
  const file = manifest.split("\n").map((line) => line.split(" ")).find((fields) => fields.length === 3 && fields[0] === platform)?.[2];
  if (!file || !/^[\w.-]+$/.test(file)) return false;
  if ((await helperCall({ action: "update", step: "check", manifest })).ready) return true;
  const program = await fetch(fileURL(`helper/${file}`), { cache: "no-store" });
  if (!program.ok) return false;
  const sent = await sendToHelper({ action: "update", step: "file", manifest }, undefined, new Uint8Array(await program.arrayBuffer()));
  return (await sent.json()).ready === true;
}

/** Telepíti az átadott változatot, és megvárja, amíg az új elindul. @param {string} version */
export async function installUpdate(version) {
  await helperCall({ action: "update", step: "install", version });
  for (let wait = 0; wait < 60; wait++) {
    if ((await probeHelper())?.version === version) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error("The new version of the helper program did not start");
}

/** A letölthető változatok; a telepítő a Commander helper/ mappájába teszi őket. */
export const DOWNLOADS = [
  { label: "Windows", file: "web-volkov-commander-helper-windows-amd64.exe" },
  { label: "Windows on ARM", file: "web-volkov-commander-helper-windows-arm64.exe" },
  { label: "Linux", file: "web-volkov-commander-helper-linux.tar.gz" },
];

/** Linuxon fut-e a böngésző; a telefon nem számít annak. */
export const onLinux = () => /Linux/.test(navigator.userAgent) && !/Android/.test(navigator.userAgent);
export const LINUX_START = "~/web-commander/start.sh";
/** A letöltött csomag kibontása és indítása: terminálba illesztve egyetlen parancs. Egy sor legfeljebb 64 betű, ennyi fér ki 80 oszlopon. */
export const LINUX_INSTALL = [
  "mkdir -p ~/web-commander && cd ~/web-commander &&",
  'tar -xzf "$(xdg-user-dir DOWNLOAD)"/web-*-helper-linux.tar.gz &&', // a letöltések mappája nyelvenként más
  LINUX_START,
];
