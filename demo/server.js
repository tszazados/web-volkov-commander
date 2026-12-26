// @ts-check
/**
 * A bemutató „szervere": az api.php-nak szóló kéréseket az oldalon belül futó program (helper/demo_js.go) kapja meg.
 * Más címre innen semmi sem megy: a többi kérést itt, és a lap Content-Security-Policy-ja is elutasítja.
 */
{
  const STORAGE_KEY = "commander"; // ugyanez a js/main.js-ben
  if (!localStorage.getItem(STORAGE_KEY)) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({ panels: [{ path: "/home/demo" }, { path: "/home/demo/archives" }] }));
  }
  const { demoDisk, Go } = /** @type {any} */ (globalThis);
  const note = /** @type {HTMLElement} */ (document.getElementById("loading"));
  const load = window.fetch.bind(window);

  /** @param {string} file @param {string} type */
  async function unzipped(file, type) {
    const response = await load(file);
    if (!response.ok || !response.body) throw new Error(`${file}: ${response.status}`);
    return new Response(response.body.pipeThrough(new DecompressionStream("gzip")), { headers: { "Content-Type": type } });
  }

  async function start() {
    const go = new Go();
    go.env = { HOME: "/home/demo", XDG_DATA_HOME: "/var/lib/commander", TMPDIR: "/tmp" }; // a lomtár ne a saját mappában jelenjen meg
    const [disk, program] = await Promise.all([
      unzipped("disk.tar.gz", "application/x-tar").then((response) => response.arrayBuffer()),
      unzipped("server.wasm.gz", "application/wasm").then((response) => WebAssembly.instantiateStreaming(response, go.importObject)),
    ]);
    demoDisk.unpack(new Uint8Array(disk));
    await new Promise((resolve) => {
      Object.assign(globalThis, { commanderReady: () => resolve(null) });
      void go.run(program.instance);
    });
    note.remove();
  }
  const ready = start();
  ready.catch((error) => {
    note.textContent = `The demo can't start in this browser. ${error.message}`;
  });

  window.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : input, document.baseURI);
    if (url.origin !== location.origin) throw new TypeError("The demo can't leave this page");
    if (!url.pathname.endsWith("/api.php")) return load(input, init);
    await ready;
    init.signal?.throwIfAborted();
    const inURL = url.search.length > 1;
    const query = inURL ? url.search.slice(1) : String(init.body ?? "");
    const body = inURL && init.body ? new Uint8Array(await new Response(init.body).arrayBuffer()) : null;
    const passwords = new Headers(init.headers).get("X-Commander-Passwords") ?? "";
    return new Promise((resolve) => {
      /** @type {any} */ (globalThis).commanderServer(query, passwords, body,
        (/** @type {number} */ status, /** @type {Record<string, string>} */ headers, /** @type {Uint8Array<ArrayBuffer>} */ data) => resolve(new Response(data, { status, headers })));
    });
  };
}
