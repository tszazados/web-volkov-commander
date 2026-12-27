// @ts-check
/*
 * Egy feltöltési link lapja (receive.php): bárki látja, aki a címet ismeri, belépés nélkül. A fájlok egymás után, darabokban
 * mennek; ami megszakadt, az ugyanabból a böngészőből később is folytatható. A keretét a single-stub.php adja (receivePage).
 */
/** @type {typeof import("../js/connection.js")} */
const { ConnectionLost, problemOf, retrying } = await import(new URL("?f=js/connection.js", document.baseURI).href);

const PART = 1 << 20;
const STORE = "commander-sent";
const BAR = 20;
const list = /** @type {HTMLElement} */ (document.getElementById("files"));
const input = /** @type {HTMLInputElement} */ (document.getElementById("input"));
const button = /** @type {HTMLButtonElement} */ (document.getElementById("choose"));
const address = new URL(String(list.dataset.address), document.baseURI).href;

/** @returns {Record<string, string>} */
function remembered() {
  try {
    return JSON.parse(localStorage.getItem(STORE) ?? "{}");
  } catch {
    return {};
  }
}

/** @param {string} key @param {string | null} token */
function remember(key, token) {
  const { [key]: _, ...others } = remembered();
  try {
    localStorage.setItem(STORE, JSON.stringify(token ? { ...others, [key]: token } : others));
  } catch {
    // akkor nem lehet később folytatni
  }
}

/** @param {string} what @param {Record<string, string | number>} params @param {AbortSignal} [signal] @param {ArrayBuffer} [body] @returns {Promise<{ size: number, done: boolean }>} */
async function request(what, params, signal, body) {
  const query = new URLSearchParams(Object.entries(params).map(([name, value]) => [name, String(value)]));
  let response;
  try {
    response = await fetch(`${address}/${what}&${query}`, { method: "POST", headers: { "X-Commander": "1", "Content-Type": "application/octet-stream" }, body, signal });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ConnectionLost("No connection");
  }
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw problemOf(response.status, data, "Server");
  return data;
}

/** Egy fájl sora a lapon. @param {File} file */
function addRow(file) {
  const row = document.createElement("li");
  const name = document.createElement("b");
  const state = document.createElement("div");
  const cancel = document.createElement("button");
  name.textContent = file.name;
  cancel.textContent = "Cancel";
  row.append(name, state, cancel);
  list.append(row);
  const controller = new AbortController();
  cancel.onclick = () => {
    controller.abort();
    end("Cancelled");
  };
  /** @param {string} text @param {boolean} [error] */
  const end = (text, error = false) => {
    state.textContent = text;
    state.className = error ? "error" : "";
    cancel.remove();
  };
  /** @param {number} sent @param {string} [note] */
  const show = (sent, note = "") => {
    const part = file.size ? sent / file.size : 0;
    const full = Math.floor(part * BAR);
    state.textContent = `${"█".repeat(full)}${"░".repeat(BAR - full)} ${Math.floor(part * 100)}% ${note}`;
  };
  state.textContent = "Waiting";
  return { file, signal: controller.signal, show, end };
}

/** @param {ReturnType<typeof addRow>} row */
async function send({ file, signal, show, end }) {
  if (signal.aborted) return;
  const key = JSON.stringify([address, file.name, file.size, file.lastModified]);
  let token = remembered()[key] ?? "";
  let sent = 0;
  /** @template T @param {(attempt: number) => Promise<T>} work */
  const patient = (work) => retrying(work, signal, (message) => show(sent, `${message}; trying again...`));
  try {
    show(0);
    let done = false;
    if (token) {
      const state = await patient(() => request("state", { token }, signal));
      done = state.done;
      if (!done && state.size && state.size <= file.size) sent = state.size;
      else token = "";
    }
    if (!token) token = Array.from(crypto.getRandomValues(new Uint8Array(12)), (byte) => byte.toString(16).padStart(2, "0")).join("");
    remember(key, token);
    while (!done) {
      const body = await file.slice(sent, sent + PART).arrayBuffer().catch(() => { throw new Error("The file can't be read"); });
      const last = sent + body.byteLength >= file.size;
      const params = { token, offset: sent, last: last ? 1 : 0, name: file.name, time: Math.floor(file.lastModified / 1000) };
      await patient((attempt) => request("part", { ...params, again: attempt ? 1 : 0 }, signal, body));
      sent += body.byteLength;
      show(sent);
      done = last;
    }
    remember(key, null);
    end("Arrived");
  } catch (error) {
    if (!(error instanceof ConnectionLost)) {
      remember(key, null);
      void request("cancel", { token }).catch(() => {});
    }
    if (!signal.aborted) end(error instanceof ConnectionLost ? "The connection was lost. Choose the file again, and it goes on from here." : /** @type {Error} */ (error).message, true);
  }
}

let work = Promise.resolve();
let waiting = 0;

/** @param {Iterable<File>} files */
function add(files) {
  for (const row of [...files].map(addRow)) {
    waiting++;
    work = work.then(() => send(row)).finally(() => waiting--);
  }
}

button.onclick = () => input.click();
input.onchange = () => {
  add(input.files ?? []);
  input.value = ""; // ugyanaz a fájl újra választható legyen
};
addEventListener("dragover", (event) => event.preventDefault());
addEventListener("drop", (event) => {
  event.preventDefault();
  const items = [...(event.dataTransfer?.items ?? [])];
  if (items.some((item) => item.webkitGetAsEntry?.()?.isDirectory)) return alert("Only files can be sent. Pack the folder into a zip first.");
  add(event.dataTransfer?.files ?? []);
});
addEventListener("beforeunload", (event) => {
  if (waiting) event.preventDefault();
});
button.disabled = false;

export {};
