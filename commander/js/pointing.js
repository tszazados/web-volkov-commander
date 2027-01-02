// @ts-check
import { app, panels, saver, saveState, screen, state, terminal } from "./app.js";
import { enter, followTree, setSort } from "./browsing.js";
import { closeTab, showTab } from "./places.js";
import { quick } from "./quickview.js";
/*
 * Az egér.
 */
/** @typedef {import("./panel.js").Panel} Panel */

/** A pixelpontosan mozgó, áttetsző négyzet; a cellájának a hátterét a Screen színezi. */
const pointer = document.createElement("div");
pointer.id = "pointer";
pointer.hidden = true;
document.body.append(pointer);
/** Ahol a gombot lenyomták: a felengedésig oda megy minden. @type {import("./screen.js").Zone | null} */
let grabbed = null;
let lastDown = { x: -1, y: -1 };
let wheelRest = 0;
/** Jobb gombbal húzva mind ilyen lesz. */
let marking = true;

/** @param {MouseEvent} event */
function movePointer(event) {
  const { width, height } = screen.cellBox(0, 0, 1, 1);
  pointer.hidden = false;
  Object.assign(pointer.style, { width: `${width}px`, height: `${height}px`, transform: `translate(${event.clientX - width / 2}px, ${event.clientY - height / 2}px)` });
  screen.mouse(screen.cellAt(event.clientX, event.clientY));
}

/** A lenyomott billentyűvel egyenértékű; így az egér mindenhol ugyanazt teheti, amit a billentyűzet. @param {string} name */
function press(name) {
  const [, modifiers, key] = /** @type {RegExpExecArray} */ (/^((?:Ctrl\+|Alt\+|Shift\+)*)(.+)$/s.exec(name));
  dispatchEvent(new KeyboardEvent("keydown", {
    key, code: key, cancelable: true, ctrlKey: modifiers.includes("Ctrl"), altKey: modifiers.includes("Alt"), shiftKey: modifiers.includes("Shift"),
  }));
}

/** @param {"down" | "drag" | "up" | "wheel"} kind @param {MouseEvent} event @param {number} [wheel] */
function useMouse(kind, event, wheel = 0) {
  if (app.running && !app.dialog && (kind !== "wheel" || app.running.visible)) return;
  const { x, y } = screen.cellAt(event.clientX, event.clientY);
  const double = kind === "down" && event.detail > 0 && event.detail % 2 === 0 && x === lastDown.x && y === lastDown.y;
  if (kind === "down") lastDown = { x, y };
  /** @type {import("./screen.js").Mouse} */
  const mouse = { kind, x, y, double, wheel, shift: event.shiftKey, alt: event.altKey, button: kind === "drag" ? (event.buttons & 2 ? 2 : 0) : event.button };
  let key = /** @type {string | void} */ (undefined);
  if (kind === "drag" || kind === "up") key = grabbed?.(mouse);
  else {
    for (const act of screen.zonesAt(x, y)) {
      if (kind === "down") grabbed = act;
      key = act(mouse);
      if (key !== undefined) break;
    }
  }
  if (key) press(key);
  screen.invalidate();
}

/** Kattintás egy fülre: előveszi; a középső gomb bezárja. @param {number} side @param {Panel} panel @param {import("./screen.js").Mouse} mouse */
export function tabMouse(side, panel, mouse) {
  if (mouse.kind !== "down" || mouse.button === 2) return "";
  if (mouse.button === 1) closeTab(panel);
  else {
    state.active = side;
    showTab(side, panel);
  }
  return "";
}

/** @param {Panel} panel @param {import("./screen.js").Mouse} mouse */
export function panelMouse(panel, mouse) {
  const { kind, x, y, button } = mouse;
  if (kind === "wheel") {
    const active = panels.indexOf(panel) === state.active;
    if (panel.kind === "files") panel.scrollBy(mouse.wheel, active);
    else if (panel.kind === "tree" && active) followTree(panel);
    else if (panel.kind === "view") quick.turn?.(mouse.wheel > 0 ? "PageDown" : "PageUp", true);
    return "";
  }
  if (kind === "up" || button === 1) return "";
  if (kind === "down") {
    app.speed = null;
    state.active = panels.indexOf(panel);
    if (panel.kind === "tree") followTree(panel);
    const sort = panel.kind === "files" && y === 1 && button === 0 ? panel.sortAt(x) : null;
    if (sort) setSort(panel, sort);
  }
  const index = panel.indexAt(x, y);
  if (index >= 0) {
    if (button === 2) {
      if (kind === "down") marking = !panel.items[index].selected;
      panel.mark(index, marking);
    }
    panel.current = index;
    if (mouse.double && button === 0) void enter();
  }
  saveState();
  return "";
}

addEventListener("mousemove", (event) => {
  if (saver.activity()) screen.invalidate();
  movePointer(event);
  if (event.buttons && grabbed) useMouse("drag", event);
});
addEventListener("mousedown", (event) => {
  if (event.target instanceof HTMLAnchorElement) return;
  event.preventDefault();
  window.focus();
  movePointer(event);
  if (saver.activity() || app.quitted) { // mint az ébresztő billentyű
    if (app.quitted) {
      app.quitted = false;
      terminal.reset();
    }
    screen.invalidate();
    return;
  }
  useMouse("down", event);
});
addEventListener("mouseup", (event) => {
  if (grabbed) useMouse("up", event);
  grabbed = null;
});
addEventListener("wheel", (event) => {
  if (event.ctrlKey) return; // a böngésző nagyítása
  event.preventDefault();
  if (saver.activity() || app.quitted) return;
  wheelRest += event.deltaMode ? event.deltaY : event.deltaY / 33;
  const lines = Math.trunc(wheelRest);
  wheelRest -= lines;
  if (lines) useMouse("wheel", event, lines);
}, { passive: false });
addEventListener("contextmenu", (event) => {
  if (!(event.target instanceof HTMLAnchorElement)) event.preventDefault();
});
document.documentElement.addEventListener("mouseleave", () => {
  pointer.hidden = true;
  screen.mouse(null);
});
addEventListener("blur", () => {
  app.modifier = "plain";
  screen.invalidate();
});
