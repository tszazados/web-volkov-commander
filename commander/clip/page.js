// @ts-check
/* A QR-kód ide vezet; a # utáni kulcsot a böngésző nem küldi el a szervernek. A csomagnév miatt csak a mi appunk kaphatja meg. */
const key = location.hash.slice(1);
if (/^[\w-]{43}$/.test(key)) {
  const button = /** @type {HTMLAnchorElement} */ (document.getElementById("open"));
  const server = new URL(location.search ? location.href : ".", location.href); // commander.php?f=clip/, vagy a mappa
  server.hash = "";
  const data = new URLSearchParams({ server: server.href, key });
  button.href = `intent://pair?${data}#Intent;scheme=webcommander;package=io.github.tszazados.webcommander;end`;
  button.hidden = false;
  /** @type {HTMLElement} */ (document.getElementById("missing")).hidden = true;
}
