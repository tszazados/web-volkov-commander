// @ts-check
import { closeOutside } from "./mouse.js";
import { isClick } from "./screen.js";
import { driveRoot, joinPath, listDirectory, isHidden } from "./files.js";
import { splitDrive } from "./paths.js";
import { clamp, printCentered, shorten } from "./text.js";
/**
 * Mappafa: a Tree panel és az Alt+F10 „Choose Directory” ablaka. A gyökértől indul, de csak a kinyitott
 * ágakat olvassa be, így a nagy lemezeken is gyors.
 * @typedef {import("./screen.js").Screen} Screen
 * @typedef {{ path: string, name: string, depth: number, parent: Node | null, children: Node[] | null, open: boolean }} Node
 */

const collator = new Intl.Collator("hu", { numeric: true });

/** @param {string} path @param {string} name @param {Node | null} parent @returns {Node} */
const node = (path, name, parent) => ({ path, name, depth: parent ? parent.depth + 1 : 0, parent, children: null, open: false });

export class DirTree {
  /** A gyorskereső szövege. */
  search = "";
  #root = node("/", "/", null);
  #visible = /** @type {Node[]} */ ([]);
  #current = 0;
  #top = 0;
  #height = 10;
  #showHidden;

  /** @param {boolean} showHidden */
  constructor(showHidden) {
    this.#showHidden = showHidden;
  }

  get path() {
    return this.#visible[this.#current]?.path ?? this.#root.path;
  }

  /** @param {Node} target */
  async #expand(target) {
    if (!target.children) {
      const items = await listDirectory(target.path);
      target.children = items
        .filter((item) => item.dir && item.fullName !== ".." && (this.#showHidden || !isHidden(item)))
        .sort((a, b) => collator.compare(a.fullName, b.fullName))
        .map((item) => node(joinPath(target.path, item.fullName), item.fullName, target));
    }
    target.open = true;
  }

  #flatten() {
    /** @type {Node[]} */
    const list = [];
    const walk = (/** @type {Node} */ current) => {
      list.push(current);
      if (current.open) for (const child of current.children ?? []) walk(child);
    };
    walk(this.#root);
    this.#visible = list;
  }

  /** Kinyitja az utat a gyökértől a mappáig, és rááll. @param {string} path */
  async show(path) {
    // Helyi meghajtón a fa annak a gyökerétől indul.
    const root = driveRoot(path);
    if (this.#root.path !== root) this.#root = node(root, root, null);
    let current = this.#root;
    await this.#expand(current).catch(() => {});
    for (const part of splitDrive(path).rest.split("/").filter(Boolean)) {
      const next = current.children?.find((child) => child.name === part);
      if (!next) break;
      current = next;
      await this.#expand(current).catch(() => { current.children = []; });
    }
    this.#flatten();
    this.#current = Math.max(0, this.#visible.indexOf(current));
    this.#top = Math.max(0, this.#current - Math.floor(this.#height / 2));
  }

  /** @param {string} key @returns {Promise<boolean>} az övé volt-e */
  async key(key) {
    const item = this.#visible[this.#current];
    const page = Math.max(1, this.#height - 1);
    /** @type {Record<string, number>} */
    const moves = { ArrowUp: -1, ArrowDown: 1, PageUp: -page, PageDown: page, Home: -Infinity, End: Infinity };
    if (key in moves) {
      this.#current = clamp(this.#current + moves[key], 0, this.#visible.length - 1);
      this.search = "";
    } else if ((key === "ArrowRight" || key === "+") && item) {
      await this.#expand(item).catch(() => { item.children = []; });
    } else if ((key === "ArrowLeft" || key === "-") && item) {
      if (item.open && item.children?.length) item.open = false;
      else if (item.parent) this.#current = this.#visible.indexOf(item.parent);
    } else if (key === "Backspace" && this.search) {
      this.search = this.search.slice(0, -1);
    } else if ([...key].length === 1 && key !== " ") {
      // Gyorskeresés a látható mappák között, a kurzortól lefelé.
      const text = (this.search + key).toLocaleLowerCase();
      const order = [...this.#visible.slice(this.#current), ...this.#visible.slice(0, this.#current)];
      const hit = order.find((candidate) => candidate.name.toLocaleLowerCase().startsWith(text));
      if (!hit) return true;
      this.search += key;
      this.#current = this.#visible.indexOf(hit);
    } else return false;
    this.#flatten();
    this.#current = clamp(this.#current, 0, this.#visible.length - 1);
    return true;
  }

  /**
   * @param {Screen} screen @param {number} x @param {number} y @param {number} width @param {number} height
   * @param {{ normal: number, cursor: number }} colors @param {boolean} active
   */
  draw(screen, x, y, width, height, colors, active) {
    this.#height = height;
    screen.zone(x, y, width, height, (mouse) => {
      if (mouse.kind === "wheel") {
        if (active) this.#current = clamp(this.#current + mouse.wheel, 0, this.#visible.length - 1);
        return;
      }
      if (!isClick(mouse)) return;
      const index = this.#top + mouse.y - y;
      const item = this.#visible[index];
      if (!item) return "";
      this.#current = index;
      this.search = "";
      if (mouse.double) return "Enter";
      // Az ágra kattintva kinyílik vagy becsukódik.
      let depth = 0;
      for (let up = item.parent; up; up = up.parent) depth++;
      if (item.parent && mouse.x < x + 3 * depth) return item.open && item.children?.length ? "ArrowLeft" : "ArrowRight";
    });
    if (this.#current < this.#top) this.#top = this.#current;
    if (this.#current >= this.#top + height) this.#top = this.#current - height + 1;
    for (let i = 0; i < height; i++) {
      const item = this.#visible[this.#top + i];
      if (!item) break;
      let prefix = "";
      for (let up = item.parent; up?.parent; up = up.parent) prefix = (isLast(up) ? "   " : "│  ") + prefix;
      if (item.parent) prefix += isLast(item) ? "└──" : "├──";
      screen.attr(colors.normal);
      screen.printAt(x, y + i, shorten(prefix, width));
      const nameX = x + Math.min(prefix.length, width);
      const room = width - (nameX - x);
      if (room <= 0) continue;
      screen.attr(active && this.#top + i === this.#current ? colors.cursor : colors.normal);
      screen.printAt(nameX, y + i, shorten(item.name, room));
    }
  }
}

/** @param {Node} item */
const isLast = (item) => !item.parent?.children || item.parent.children[item.parent.children.length - 1] === item;

/** Alt+F10: mappaválasztó ablak gyorskeresővel. */
export class TreeDialog {
  tree;
  #done;

  /** @param {DirTree} tree @param {(path: string | null) => void} done */
  constructor(tree, done) {
    this.tree = tree;
    this.#done = done;
  }

  get hasCursor() {
    return false;
  }

  /** @param {string} key @returns {Promise<void>} */
  async key(key) {
    if (key === "Escape" || key === "F10") return this.#done(null);
    if (key === "Enter") return this.#done(this.tree.path);
    await this.tree.key(key);
  }

  /** @param {Screen} screen */
  draw(screen) {
    const width = Math.min(screen.cols - 8, 64);
    const height = screen.rows - 6;
    const x = Math.floor((screen.cols - width) / 2);
    const y = 2;
    screen.attr(0x70);
    screen.fill(x, y, width, height, " ");
    screen.printAt(x + 2, y + 1, `╔${"═".repeat(width - 6)}╗`);
    for (let row = 2; row < height - 1; row++) {
      screen.printAt(x + 2, y + row, "║");
      screen.printAt(x + width - 3, y + row, "║");
    }
    screen.printAt(x + 2, y + height - 4, `╟${"─".repeat(width - 6)}╢`);
    screen.printAt(x + 2, y + height - 2, `╚${"═".repeat(width - 6)}╝`);
    for (let row = 1; row <= height; row++) screen.shadow(x + width, y + row, 2);
    screen.shadow(x + 2, y + height, width);
    printCentered(screen, x + width / 2, y + 1, " Choose Directory ");
    closeOutside(screen, x, y, width, height);
    this.tree.draw(screen, x + 4, y + 2, width - 8, height - 6, { normal: 0x70, cursor: 0x30 }, true);
    screen.attr(0x70);
    screen.printAt(x + 4, y + height - 3, "Speed search: ");
    screen.attr(0x30);
    screen.printAt(x + 18, y + height - 3, this.tree.search.padEnd(12).slice(0, width - 24));
  }
}
