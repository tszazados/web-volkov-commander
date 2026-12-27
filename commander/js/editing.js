// @ts-check
import { activePanel, app, ask, askForm, messageOf, screen, showError } from "./app.js";
import { realPath, refresh } from "./browsing.js";
import { Editor } from "./editor.js";
import { joinPath, resolvePath } from "./files.js";
import { showHelp } from "./settings.js";
import { shorten } from "./text.js";
import { openViewer } from "./viewing.js";
/*
 * F4: a szerkesztő megnyitása, bezárása, keresés és csere.
 */

/** F4. @param {string} path @param {{ create?: boolean, template?: string }} [options] */
export async function openEditor(path, { create = false, template = "" } = {}) {
  const next = new Editor(path, { ask });
  try {
    await next.open(create);
  } catch (error) {
    const message = messageOf(error);
    if (message === "The file is too large") {
      const answer = await ask({ title: " Edit ", error: true, buttons: ["View", "Cancel"], text: ["The file", shorten(path, 64), "is too large for Edit."] });
      if (answer?.button === 0) await openViewer(path);
    } else showError("Can't open the file", path, message);
    return;
  }
  if (template && next.lines.length === 1 && next.lines[0] === "") {
    next.insert(template);
    next.key("Ctrl+Home");
  }
  app.editor = next;
  screen.invalidate();
}

export function edit() {
  const panel = activePanel();
  const item = panel.currentItem;
  if (!panel.visible || !item || item.dir) return;
  void openEditor(joinPath(panel.path, item.fullName));
}

/** Shift+F4: új vagy megnevezett fájl szerkesztése. */
export async function editNamed() {
  const panel = activePanel();
  const result = await ask({ title: " Edit ", text: ["Edit the file:".padEnd(64)], input: { value: panel.currentItem?.dir === false ? panel.currentItem.fullName : "", width: 64 } });
  if (!result?.value.trim()) return;
  const name = result.value.trim();
  await openEditor(resolvePath(realPath(panel), name), { create: true });
}

/** @param {boolean} [saveFirst] Shift+F10 */
async function closeEditor(saveFirst = false) {
  const target = app.editor;
  if (!target) return;
  if (saveFirst && !(await target.save())) return;
  if (!saveFirst && target.modified) {
    const answer = await ask({ title: " Edit ", buttons: ["Save", "Don't save", "Continue editing"], text: ["You've made changes since the last save."] });
    if (!answer || answer.button === 2) return;
    if (answer.button === 0 && !(await target.save())) return;
  }
  app.editor = null;
  if (target.owner) return target.owner.close();
  await refresh(activePanel(), activePanel().currentItem?.fullName);
}

async function saveEditorAs() {
  const target = app.editor;
  if (!target) return;
  const result = await ask({ title: " Edit ", text: ["Save this file as".padEnd(64)], input: { value: target.path, width: 64 } });
  if (!result?.value.trim()) return;
  const name = result.value.trim();
  await target.save(resolvePath(realPath(activePanel()), name));
}

/** @param {boolean} next */
async function editorSearch(next) {
  const target = app.editor;
  if (!target) return;
  if (!next || !target.search.text) {
    const result = await ask({ title: " Edit ", text: ["Search for the string".padEnd(64)], input: { value: target.search.text || target.selectedText, width: 64 } });
    if (!result?.value) return;
    target.search.text = result.value;
  }
  if (!target.find(target.search.text)) {
    ask({ title: " Edit ", text: ["Could not find the string", `"${target.search.text}"`], buttons: [" Ok "], error: true });
  }
}

/** Ctrl+H: csere, találatonként rákérdezve. */
async function editorReplace() {
  const target = app.editor;
  if (!target) return;
  const form = await askForm({
    title: " Replace ", minWidth: 60,
    rows: [
      [{ type: "label", text: "Search for: " }, { type: "input", name: "text", value: target.search.text || target.selectedText, width: 44 }],
      [{ type: "label", text: "Replace with:" }, { type: "input", name: "replace", value: target.search.replace, width: 44 }],
      [{ type: "label", text: "─" }],
      [{ type: "button", text: "[ Replace ]", id: "replace" }, { type: "button", text: "[ Cancel ]", id: "cancel" }],
    ],
  });
  if (!form || form.id === "cancel" || !form.values.text) return;
  target.search = { text: String(form.values.text), replace: String(form.values.replace) };
  let count = 0;
  let all = false;
  while (target.find(target.search.text)) {
    if (!all) {
      screen.invalidate();
      const answer = await ask({ title: " Replace ", buttons: ["Replace", "All", "Skip", "Cancel"], text: ["Replace this occurrence?"] });
      if (!answer || answer.button === 3) break;
      if (answer.button === 2) continue;
      all = answer.button === 1;
    }
    target.replaceSelection(target.search.replace);
    count++;
    if (count > 100000) break;
  }
  if (all || !count) ask({ title: " Replace ", text: [count ? `${count} occurrence${count === 1 ? "" : "s"} replaced` : "Could not find the string"], buttons: [" Ok "], error: !count });
}

/** @type {Record<string, (() => void) | undefined>} */
export const editorActions = {
  "F2": () => void app.editor?.save(),
  "Ctrl+s": () => void app.editor?.save(),
  "Shift+F2": () => void saveEditorAs(),
  "F7": () => void editorSearch(false),
  "Ctrl+f": () => void editorSearch(false),
  "Shift+F7": () => void editorSearch(true),
  "Ctrl+h": () => void editorReplace(),
  "Escape": () => void closeEditor(),
  "F10": () => void closeEditor(),
  "Shift+F10": () => void closeEditor(true),
  "F1": () => void showHelp(),
};
