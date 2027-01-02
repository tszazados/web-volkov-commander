// @ts-check
import { fileURL } from "./address.js";
import { readPart, wholeFile } from "./api.js";
import { maybeInArchive } from "./files.js";

/**
 * PDF a nézőkében, a Mozilla pdf.js könyvtárával (pdf/, Apache 2.0). A könyvtár csak az első PDF-nél töltődik be.
 * A nagy fájlnak csak azokat a darabjait kéri le, amelyek a megjelenített oldalakhoz kellenek.
 * @typedef {{ pages: number, width: number, height: number }} Shown
 */

const PART = 1 << 18;
const WHOLE = 1 << 20; // eddig egyben töltjük le
const MARGIN = 0.98;
const base = fileURL("pdf/");

/** @type {Promise<any> | null} */
let library = null;

function load() {
  library ??= import(`${base}pdf.js`).then((pdf) => {
    pdf.GlobalWorkerOptions.workerSrc = `${base}worker.js`;
    return pdf;
  }).catch((error) => {
    library = null; // hátha legközelebb sikerül
    throw error;
  });
  return library;
}

/**
 * @param {string} path @param {(wrong: boolean) => Promise<string | null>} password @param {AbortSignal} signal
 * @returns {Promise<{ pdf: any, failure: Promise<never> }>} a pdf.js dokumentuma, és ami akkor bukik el, ha a fájl később nem olvasható
 */
async function openDocument(path, password, signal) {
  const pdf = await load();
  const { size, data: first } = await readPart(path, 0, WHOLE);
  signal.throwIfAborted();
  /** @type {Record<string, any>} */
  const options = { cMapUrl: `${base}cmaps/`, standardFontDataUrl: `${base}fonts/`, wasmUrl: `${base}wasm/`, enableXfa: false, isEvalSupported: false, stopAtErrors: false };
  let failed = /** @type {(error: any) => void} */ (() => {});
  const failure = /** @type {Promise<never>} */ (new Promise((_, reject) => { failed = reject; }));
  failure.catch(() => {});
  if (size <= first.length) options.data = first;
  else if (maybeInArchive(path)) options.data = await wholeFile(path, signal); // darabonként mindig elölről kellene kibontani
  else {
    const transport = new pdf.PDFDataRangeTransport(size, first);
    transport.requestDataRange = async (/** @type {number} */ from, /** @type {number} */ to) => {
      try {
        // Egy kérésre egyetlen darabot vár, az egész tartománnyal.
        const whole = new Uint8Array(to - from);
        await Promise.all(Array.from({ length: Math.ceil(whole.length / WHOLE) }, async (_, i) => {
          const at = i * WHOLE;
          const length = Math.min(WHOLE, whole.length - at);
          const { data } = await readPart(path, from + at, length);
          if (data.length !== length) throw new Error("The file has changed");
          whole.set(data, at);
        }));
        if (!signal.aborted) transport.onDataRange(from, whole);
      } catch (error) {
        failed(error);
      }
    };
    Object.assign(options, { range: transport, rangeChunkSize: PART, disableAutoFetch: true, disableStream: true });
  }
  signal.throwIfAborted();
  const task = pdf.getDocument(options);
  signal.addEventListener("abort", () => void task.destroy(), { once: true });
  task.onPassword = async (/** @type {(password: string | Error) => void} */ use, /** @type {number} */ reason) => {
    const typed = await password(reason === pdf.PasswordResponses.INCORRECT_PASSWORD);
    use(typed === null ? new Error("The file needs a password") : typed);
  };
  try {
    return { pdf: await Promise.race([task.promise, failure]), failure };
  } catch (error) {
    void task.destroy();
    throw error instanceof Error && error.name === "InvalidPDFException" ? new Error("This is not a valid PDF file") : error;
  }
}

/** A gyorsnézethez: az oldalak képként. A signal zárja be. @param {string} path @param {AbortSignal} signal */
export async function openPages(path, signal) {
  const { pdf, failure } = await openDocument(path, async () => null, signal);
  /** @param {number} number @param {number} width @param {number} height képernyőpontban */
  const paint = async (number, width, height) => {
    const page = await Promise.race([pdf.getPage(number), failure]);
    const plain = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: Math.min(width / plain.width, height / plain.height) });
    const canvas = document.createElement("canvas");
    canvas.width = Math.max(1, Math.floor(viewport.width));
    canvas.height = Math.max(1, Math.floor(viewport.height));
    await Promise.race([page.render({ canvas, viewport }).promise, failure]);
    signal.throwIfAborted();
    const blob = await new Promise((/** @type {(blob: Blob | null) => void} */ resolve) => canvas.toBlob(resolve));
    if (!blob) throw new Error("The page can't be displayed");
    return { blob, width: canvas.width, height: canvas.height };
  };
  return { pages: Number(pdf.numPages), paint };
}

export class PdfView {
  path;
  pages = 0;
  page = 1;
  error = "";
  /** Az egész oldal, az ablak szélessége, vagy ennyiszeres nagyítás. @type {"page" | "width" | number} */
  zoom = "page";
  busy = true;
  canvas = document.createElement("canvas");

  #controller = new AbortController();
  #onChange;
  /** @type {any} */
  #pdf = null;
  /** @type {any} */
  #task = null;
  #box = { left: 0, top: 0, width: 0, height: 0 };
  #x = 0; #y = 0; // a látható rész bal felső sarka, CSS-pontban
  #size = { width: 0, height: 0 };
  #scale = 1;
  #drawn = "";
  #atBottom = false; // visszafelé lapozva az oldal alja látsszon
  #marks = { page: 0, text: "" };
  /** @type {Map<number, any[]>} */
  #texts = new Map();

  /** @param {string} path @param {(wrong: boolean) => Promise<string | null>} password @param {() => void} onChange */
  constructor(path, password, onChange) {
    this.path = path;
    this.#onChange = onChange;
    this.canvas.id = "page";
    this.canvas.hidden = true;
    document.body.append(this.canvas);
    openDocument(path, password, this.#controller.signal).then(({ pdf, failure }) => {
      failure.catch((error) => this.#fail(error));
      this.#pdf = pdf;
      this.pages = pdf.numPages;
      this.#render();
    }).catch((error) => this.#fail(error));
  }

  /** @param {any} error */
  #fail(error) {
    if (this.#controller.signal.aborted) return;
    this.busy = false;
    this.error = String(error?.message ?? error);
    this.#onChange();
  }

  close() {
    this.#controller.abort();
    this.canvas.remove();
  }

  /** A hely, ahová az oldal kerül. @param {{ left: number, top: number, width: number, height: number }} box @param {boolean} visible */
  place(box, visible) {
    const changed = box.width !== this.#box.width || box.height !== this.#box.height;
    this.#box = box;
    if (changed && this.#pdf) this.#render();
    this.canvas.hidden = !visible || !this.#drawn || this.error !== "";
    this.#put();
  }

  #put() {
    const { left, top, width, height } = this.#box;
    const { width: w, height: h } = this.#size;
    this.#x = Math.max(0, Math.min(this.#x, w - width));
    this.#y = Math.max(0, Math.min(this.#y, h - height));
    const x = w < width ? (width - w) / 2 : -this.#x;
    const y = h < height ? (height - h) / 2 : -this.#y;
    Object.assign(this.canvas.style, {
      left: `${left + x}px`, top: `${top + y}px`, width: `${w}px`, height: `${h}px`,
      clipPath: `inset(${Math.max(0, -y)}px ${Math.max(0, x + w - width)}px ${Math.max(0, y + h - height)}px ${Math.max(0, -x)}px)`,
    });
  }

  async #render() {
    const { width, height } = this.#box;
    if (!width || !height) return;
    const wanted = `${this.page} ${this.zoom} ${width} ${height} ${devicePixelRatio} ${this.#marks.page === this.page ? this.#marks.text : ""}`;
    if (wanted === this.#drawn) return;
    this.#task?.cancel();
    this.busy = true;
    const mine = (this.#task = { cancel: () => {} });
    try {
      const page = await this.#pdf.getPage(this.page);
      if (this.#task !== mine) return;
      const plain = page.getViewport({ scale: 1 });
      const whole = Math.min(width / plain.width, height / plain.height) * MARGIN;
      const scale = this.zoom === "page" ? whole : this.zoom === "width" ? (width / plain.width) * MARGIN : this.zoom;
      const size = { width: plain.width * scale, height: plain.height * scale };
      // A nagyon nagyra nyújtott oldalnál kisebb felbontás: a böngészők vászna véges.
      const density = Math.min(devicePixelRatio, Math.sqrt(2 ** 25 / (size.width * size.height)));
      const viewport = page.getViewport({ scale: scale * density });
      // Külön vászonra, hogy lapozáskor ne villanjon.
      const next = document.createElement("canvas");
      next.width = Math.max(1, Math.round(viewport.width));
      next.height = Math.max(1, Math.round(viewport.height));
      const task = page.render({ canvas: next, viewport });
      mine.cancel = () => task.cancel();
      await task.promise;
      const marks = this.#marks.page === this.page ? await this.#rectangles(this.page, this.#marks.text, viewport) : [];
      if (this.#task !== mine || this.#controller.signal.aborted) return;
      const context = /** @type {CanvasRenderingContext2D} */ (this.canvas.getContext("2d"));
      this.canvas.width = next.width;
      this.canvas.height = next.height;
      context.drawImage(next, 0, 0);
      context.globalCompositeOperation = "multiply";
      context.fillStyle = "#ffe040";
      for (const [x, y, w, h] of marks) context.fillRect(x, y, w, h);
      this.#size = size;
      this.#scale = scale;
      this.#drawn = wanted;
      if (this.#atBottom) this.#y = Infinity;
      if (marks.length) this.#y = marks[0][1] / density - height / 3;
      this.#atBottom = false;
      this.busy = false;
      this.#put();
      this.#onChange();
    } catch (error) {
      if (this.#task === mine && /** @type {any} */ (error)?.name !== "RenderingCancelledException") this.#fail(error);
    }
  }

  /** Az oldal szövegdarabjai. @param {number} number @returns {Promise<any[]>} */
  async #text(number) {
    let items = this.#texts.get(number);
    if (!items) {
      const page = await this.#pdf.getPage(number);
      items = /** @type {any[]} */ ((await page.getTextContent()).items.filter((/** @type {any} */ item) => item.str !== undefined));
      this.#texts.set(number, items);
    }
    return items;
  }

  /** A keresett szöveg helye az oldalon; a szomszédos darabok közt is megtalálja. @param {number} number @param {string} text @param {any} viewport */
  async #rectangles(number, text, viewport) {
    const items = await this.#text(number);
    const whole = joined(items);
    const ruler = /** @type {CanvasRenderingContext2D} */ (document.createElement("canvas").getContext("2d"));
    ruler.font = "100px serif";
    /** @type {number[][]} */
    const found = [];
    for (let at = whole.text.indexOf(text); at >= 0; at = whole.text.indexOf(text, at + text.length)) {
      items.forEach((item, i) => {
        const from = Math.max(at, whole.starts[i]);
        const to = Math.min(at + text.length, whole.starts[i] + item.str.length);
        if (from >= to || !item.width) return;
        const { transform: [a, b, c, d, e, f] } = item;
        // A darabnak csak az egész szélessége ismert: a betűk aránya egy hasonló betűtípusból.
        const share = (/** @type {number} */ end) => ruler.measureText(item.str.slice(0, end)).width;
        const part = (/** @type {number} */ index) => (share(index - whole.starts[i]) / (share(item.str.length) || 1)) * item.width;
        const length = Math.hypot(a, b) || 1;
        const point = (/** @type {number} */ along, /** @type {number} */ up) =>
          viewport.convertToViewportPoint(e + (a / length) * along + c * up, f + (b / length) * along + d * up);
        const corners = [point(part(from), -0.2), point(part(to), -0.2), point(part(from), 0.9), point(part(to), 0.9)];
        const xs = corners.map(([x]) => x);
        const ys = corners.map(([, y]) => y);
        found.push([Math.min(...xs), Math.min(...ys), Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys)]);
      });
    }
    return found;
  }

  /** Keresés oldalanként, körbe is; a következő találat a következő oldalon van. @param {string} typed @param {boolean} next */
  async search(typed, next) {
    if (!this.#pdf) return false;
    const text = plainText(typed);
    if (!text.trim()) return false;
    const first = this.page + (next ? 1 : 0);
    for (let i = 0; i < this.pages; i++) {
      const number = ((first - 1 + i) % this.pages) + 1;
      const items = await this.#text(number);
      if (this.#controller.signal.aborted) return true;
      if (!joined(items).text.includes(text)) continue;
      this.#marks = { page: number, text };
      this.page = number;
      void this.#render();
      return true;
    }
    return false;
  }

  /** @param {number} number @param {boolean} [bottom] */
  goto(number, bottom = false) {
    const page = Math.max(1, Math.min(this.pages, number));
    if (page === this.page || !this.#pdf) return;
    this.page = page;
    this.#y = 0;
    this.#atBottom = bottom;
    void this.#render();
    this.#onChange();
  }

  /** @param {number} factor */
  #magnify(factor) {
    this.zoom = Math.max(0.1, Math.min(8, this.#scale * factor));
    this.#x = (this.#x + this.#box.width / 2) * factor - this.#box.width / 2;
    this.#y = (this.#y + this.#box.height / 2) * factor - this.#box.height / 2;
    void this.#render();
  }

  /** @param {string} key @returns {boolean} a nézőke billentyűje volt-e */
  key(key) {
    if (!this.#pdf) return false;
    const page = this.#box.height * 0.9;
    const line = this.#box.height / 12;
    const scroll = (/** @type {number} */ step) => {
      const last = Math.max(0, this.#size.height - this.#box.height);
      if (step > 0 && this.#y >= last - 1) return this.goto(this.page + 1);
      if (step < 0 && this.#y <= 1) return this.goto(this.page - 1, true);
      this.#y += step;
      this.#put();
    };
    const wide = this.#size.width > this.#box.width + 1;
    switch (key) {
      case "PageDown": case " ": scroll(page); break;
      case "PageUp": case "Backspace": scroll(-page); break;
      case "ArrowDown": scroll(line); break;
      case "ArrowUp": scroll(-line); break;
      case "ArrowRight": case "ArrowLeft": {
        const step = key === "ArrowRight" ? 1 : -1;
        if (!wide) this.goto(this.page + step);
        else {
          this.#x += step * line;
          this.#put();
        }
        break;
      }
      case "Home": case "Control+Home": this.goto(1); break;
      case "End": case "Control+End": this.goto(this.pages); break;
      case "+": case "=": this.#magnify(1.25); break;
      case "-": this.#magnify(0.8); break;
      case "F2":
        this.zoom = this.zoom === "page" ? "width" : "page";
        void this.#render();
        break;
      default: return false;
    }
    this.#onChange();
    return true;
  }
}

/** Kisbetűvel, ékezetek maradnak; a hossz nem változhat, mert a helye is kell. @param {string} text */
const plainText = (text) => [...text].map((char) => (char.toLowerCase().length === char.length ? char.toLowerCase() : char)).join("");

/** Az oldal szövege egyben, és hogy melyik darab hol kezdődik benne. @param {any[]} items */
function joined(items) {
  let text = "";
  const starts = items.map((item) => {
    const start = text.length;
    text += plainText(item.str) + (item.hasEOL ? " " : "");
    return start;
  });
  return { text, starts };
}
