// @ts-check
import { call, server } from "./api.js";
import { app, askForm, panels, state, STORAGE_KEY, tasks } from "./app.js";
import { open, setTree } from "./browsing.js";
import { readConfigFile, userMenu } from "./commanding.js";
import { connectSite, fetchDrives, offerHelperUpdate } from "./drives.js";
import { networkHooks } from "./helper.js";
import { menu } from "./menus.js";
import { passwordHooks } from "./passwords.js";
import { place } from "./paths.js";
import { shorten } from "./text.js";
import "./drawing.js";
import "./pointing.js";
import "./typing.js";
/*
 * Az indulás: a szerveren lévő beállítások, a panelek első megnyitása. A Commander többi része:
 *
 *   app.js                     ami mindenhol kell: panelek, képernyő, beállítások, kérdések; és a közös állapot (app)
 *   drawing, typing, pointing  egy képkocka, a billentyűk, az egér; menus, settings: F9 és a beállítások
 *   browsing, places, drives   a panelek tartalma, a fülek és kedvencek, a meghajtók és kapcsolatok
 *   viewing, paging, editing   F3, F3 egy PDF-en, F4; quickview: Ctrl+Q; comparing: Shift+F3
 *   working, renaming, ...     egy-egy művelet: trashing, pasting, searching, synchronizing, linking, summing, commanding
 *
 * Ezek egymást is hívják, ezért betöltéskor (függvényen kívül) csak az app.js-ből és egymás function-jeiből használhatnak bármit.
 */

// A saját fájlok helye; ha ebben a böngészőben még nincs beállítás, a szerverre mentettet használjuk.
try {
  const setup = await call({ action: "setup" });
  app.configDir = setup.config;
  server.readOnly = setup.readonly === true;
  server.fixed = setup.fixed === true;
  server.demo = setup.demo === true;
  if (server.demo) place.host = "demo"; // a lap címe itt nem mond semmit
  server.start = setup.start ?? "/";
  if (!localStorage.getItem(STORAGE_KEY)) {
    const text = await readConfigFile("setup.json");
    if (text) {
      localStorage.setItem(STORAGE_KEY, text);
      location.reload();
    }
    for (const panel of panels) panel.path = server.start;
  }
} catch {
  // Enélkül is működik, csak a menü- és kiterjesztésfájl nem.
}

// Ha egy hálózati kapcsolat bejelentkezést kér (induláskor is), megkérdezzük; ha elveti, a panel a szerverre lép.
networkHooks.login = async (site) => {
  if (app.dialog || app.overlay || app.progress || menu.active) return false; // épp mással foglalkozik
  return (await connectSite(site)) !== null;
};
// Jelszavas archívum; másolás közben is jöhet, akkor a folyamatjelző fölé kerül.
passwordHooks.apart = (signal) => Boolean(tasks.of(signal)?.background);
passwordHooks.ask = async (archive, wrong, signal) => {
  const task = tasks.of(signal);
  if (task?.background) return task.hold([wrong ? "Wrong password, try again." : "This archive has a password:", archive], () => askPassword(archive, wrong));
  return app.dialog || app.overlay || menu.active ? null : askPassword(archive, wrong);
};

/** @param {string} archive @param {boolean} wrong @returns {Promise<string | null>} */
async function askPassword(archive, wrong) {
  const form = await askForm({
    title: " Password ",
    rows: [
      ...(wrong ? [[{ type: /** @type {const} */ ("label"), text: "Wrong password, try again.", bright: true }]] : []),
      [{ type: "label", text: "The password of the archive" }],
      [{ type: "label", text: shorten(archive, 60), bright: true }],
      [{ type: "input", name: "password", value: "", width: 40, secret: true }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Ok ]", id: "ok" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  return form && form.id !== "cancel" ? String(form.values.password ?? "") || null : null;
}
await Promise.all(panels.map(async (panel) => {
  const { path } = panel;
  if (!(await open(panel, path)) && path !== server.start) await open(panel, server.start); // a mentett mappa azóta eltűnt
}));
for (const panel of panels) if (panel.kind === "tree") void setTree(panel);
fetchDrives().catch(() => {});
if (state.autoMenus) void userMenu();
else offerHelperUpdate().catch(() => {});
setInterval(() => offerHelperUpdate().catch(() => {}), 6 * 3600 * 1000); // a sokáig nyitva hagyott oldal is szól
