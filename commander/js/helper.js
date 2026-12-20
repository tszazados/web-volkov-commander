// @ts-check
/*
 * A segédprogram: a böngésző gépén futó kis program, amely a gép meghajtóit adja a Commandernek
 * ("pc:/…" útvonalak). Ugyanazokat a kéréseket érti, mint a szerver, de csak párosítás után:
 * a program ablakában megjelenő kódot egyszer be kell írni, utána egy titkos kulccsal kérdezünk.
 */

export const HELPER_URL = "http://127.0.0.1:36715";
const TOKEN_KEY = "commander-helper-token";
const PROBE_MS = 700;

/** @typedef {{ app: string, version: string, os: string, authorized: boolean }} HelperState */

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

/** @param {Record<string, string | number>} params @param {AbortSignal} [signal] @param {Uint8Array} [body] */
export async function helperRequest(params, signal, body) {
  const headers = { Authorization: `Bearer ${token()}`, ...(body ? { "Content-Type": "application/octet-stream" } : {}) };
  const url = body ? `${HELPER_URL}/api?${encode(params)}` : `${HELPER_URL}/api`;
  let response;
  try {
    response = await fetch(url, { method: "POST", headers, body: body ? /** @type {BodyInit} */ (body) : encode(params), signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("The helper program is not running on this computer");
  }
  if (response.ok) return response;
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) throw new Error("This browser is not paired with the helper: choose \"This computer\" in the drive list");
  throw new Error(data.error ?? `Helper error (${response.status})`);
}

/** A letölthető változatok; a telepítő a Commander helper/ mappájába teszi őket. */
export const DOWNLOADS = [
  { label: "Windows", file: "web-volkov-commander-helper-windows-amd64.exe" },
  { label: "Windows on ARM", file: "web-volkov-commander-helper-windows-arm64.exe" },
  { label: "Linux", file: "web-volkov-commander-helper-linux.tar.gz" },
];
