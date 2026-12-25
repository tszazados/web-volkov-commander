// @ts-check
import { mediaAddress } from "./api.js";
import { isClick } from "./screen.js";
import { clamp, shorten } from "./text.js";
/**
 * F3 egy videón vagy hangfájlon: a böngésző saját lejátszója az egész képernyőn, a program billentyűivel.
 * @typedef {import("./screen.js").Screen} Screen
 */

/** Amit a böngészők le tudnak játszani; ugyanez a lista van a media.go-ban és a tools.php-ban. @type {Record<string, string>} */
export const MEDIA_TYPES = {
  mp4: "video/mp4", m4v: "video/mp4", mov: "video/mp4", webm: "video/webm", mkv: "video/webm", ogv: "video/ogg", "3gp": "video/3gpp",
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg", flac: "audio/flac", wav: "audio/wav",
};
/** Videó vagy hang, de a böngészők nem ismerik. */
const FOREIGN = /\.(avi|wmv|asf|flv|f4v|mpe?g|mpe|vob|rmvb|rm|divx|wma|midi?|ape|ac3|dts|aiff?|mka|amr)$/i;

const STEP = 5; // másodperc
const LOUDER = 0.05;
let volume = 1; // a következő fájl is ilyen hangos
let muted = false;

/** @param {string} path */
export const mediaType = (path) => MEDIA_TYPES[/\.([^./]+)$/.exec(path)?.[1].toLowerCase() ?? ""] ?? "";

/** @param {string} path */
export const isMedia = (path) => mediaType(path) !== "" || FOREIGN.test(path);

/** @param {number} seconds */
export function clockText(seconds) {
  const whole = Number.isFinite(seconds) ? Math.max(0, Math.floor(seconds)) : 0;
  const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor(whole / 60) % 60, whole % 60];
  return `${hours ? `${hours}:${String(minutes).padStart(2, "0")}` : minutes}:${String(rest).padStart(2, "0")}`;
}

export class MediaView {
  path;
  element = document.createElement("video");
  #url = "";
  #controller = new AbortController();
  #onChange; #onFail; #onWatched;

  /**
   * @param {string} path @param {() => void} onChange @param {(message: string) => void} onFail nem játszható le
   * @param {() => void} onWatched film megy: a képernyővédő várjon
   */
  constructor(path, onChange, onFail, onWatched) {
    this.path = path;
    this.#onChange = onChange;
    this.#onFail = onFail;
    this.#onWatched = onWatched;
    const { element } = this;
    element.id = "media";
    element.hidden = true;
    element.playsInline = true;
    element.volume = volume;
    element.muted = muted;
    for (const name of ["loadedmetadata", "durationchange", "play", "pause", "seeked", "volumechange", "ended", "waiting", "playing"]) element.addEventListener(name, onChange);
    element.addEventListener("timeupdate", () => {
      if (element.videoWidth && !element.paused) this.#onWatched();
      onChange();
    });
    element.addEventListener("error", () => {
      if (!this.#controller.signal.aborted && this.#url) this.#fail(element.error?.code === MediaError.MEDIA_ERR_NETWORK ? "The file can't be read" : "The browser can't play this file");
    });
    document.body.append(element);
    void Promise.resolve().then(() => this.#open()); // a hiba se előzze meg, hogy a hívó eltegye a lejátszót
  }

  async #open() {
    const { signal } = this.#controller;
    try {
      if (!mediaType(this.path)) throw new Error("The browser can't play this kind of file");
      const url = await mediaAddress(this.path, mediaType(this.path), signal);
      if (signal.aborted) return void URL.revokeObjectURL(url);
      this.#url = url;
      this.element.src = url;
      await this.element.play().catch(() => {}); // ha a böngésző nem engedi magától, a szóköz elindítja; a hibát az error esemény adja
    } catch (error) {
      if (!signal.aborted) this.#fail(/** @type {Error} */ (error).message);
    }
  }

  /** @param {string} message */
  #fail(message) {
    this.close();
    this.#onFail(message);
  }

  close() {
    this.#controller.abort();
    this.element.pause();
    this.element.removeAttribute("src"); // a letöltés is megáll
    this.element.load();
    this.element.remove();
    if (this.#url.startsWith("blob:")) URL.revokeObjectURL(this.#url);
  }

  /** @param {number} seconds */
  #seek(seconds) {
    const { element } = this;
    if (Number.isFinite(element.duration)) element.currentTime = clamp(seconds, 0, element.duration);
  }

  /** @param {string} key @returns {boolean} a lejátszó billentyűje volt-e */
  key(key) {
    const { element } = this;
    switch (key) {
      case " ": case "F2":
        if (element.paused) void element.play().catch(() => {});
        else element.pause();
        break;
      case "ArrowLeft": this.#seek(element.currentTime - STEP); break;
      case "ArrowRight": this.#seek(element.currentTime + STEP); break;
      case "Home": this.#seek(0); break;
      case "End": this.#seek(element.duration - STEP); break;
      case "ArrowUp": this.#louder(LOUDER); break;
      case "ArrowDown": this.#louder(-LOUDER); break;
      case "m": case "M":
        element.muted = muted = !element.muted;
        break;
      default: return false;
    }
    return true;
  }

  /** @param {number} change */
  #louder(change) {
    volume = clamp(Math.round((this.element.volume + change) * 20) / 20, 0, 1);
    muted = false;
    Object.assign(this.element, { volume, muted });
  }

  /** @param {{ left: number, top: number, width: number, height: number }} box @param {boolean} visible */
  place(box, visible) {
    const { element } = this;
    element.hidden = !visible || !element.videoWidth; // a hangnak nincs képe
    Object.assign(element.style, { left: `${box.left}px`, top: `${box.top}px`, width: `${box.width}px`, height: `${box.height}px` });
  }

  /** A felső sor, alul az idő és a csík; a kattintás oda ugrik. @param {Screen} screen */
  draw(screen) {
    const { element } = this;
    const { cols, rows } = screen;
    const size = element.videoWidth ? `${element.videoWidth} × ${element.videoHeight}` : "";
    screen.attr(0x30);
    screen.fill(0, 0, cols, 1, " ");
    screen.printAt(0, 0, `View: ${shorten(this.path, cols - 10 - size.length)}`);
    screen.printAt(cols - size.length - 1, 0, size);
    screen.attr(0x07);
    const known = element.readyState > 0;
    if (!known) return screen.printAt(2, 2, "Loading...");
    if (!element.videoWidth) {
      const name = shorten(this.path.slice(this.path.lastIndexOf("/") + 1), cols - 8);
      screen.attr(0x0f);
      screen.printAt(Math.floor((cols - [...name].length) / 2), Math.floor(rows / 2) - 1, name);
    }

    const y = rows - 2;
    const left = ` ${element.paused ? "Paused " : "Playing"} ${clockText(element.currentTime)} `;
    const right = ` ${clockText(element.duration)}  ${element.muted ? "Muted" : `Vol ${Math.round(element.volume * 100)}%`} `;
    const width = cols - left.length - right.length;
    const part = Number.isFinite(element.duration) && element.duration > 0 ? element.currentTime / element.duration : 0;
    const done = Math.round(clamp(part, 0, 1) * width);
    screen.attr(0x0b);
    screen.printAt(0, y, left + "█".repeat(done) + "░".repeat(width - done) + right);
    screen.zone(0, 1, cols, rows - 3, (mouse) => (mouse.kind === "wheel" ? (mouse.wheel > 0 ? "ArrowDown" : "ArrowUp") : isClick(mouse) ? " " : ""));
    screen.zone(left.length, y, width, 1, (mouse) => {
      if (mouse.kind === "wheel") return mouse.wheel > 0 ? "ArrowLeft" : "ArrowRight";
      if (mouse.kind !== "up") this.#seek((clamp(mouse.x - left.length, 0, width - 1) / Math.max(1, width - 1)) * element.duration);
      this.#onChange();
      return "";
    });
  }
}
