// @ts-check
/*
 * SHA-256 darabonként. A böngésző sajátja (crypto.subtle) csak egyben tud számolni, ahhoz pedig az egész fájlnak a memóriában
 * kellene lennie. A böngésző helyi mappáihoz kell; másutt a szerver és a segédprogram számol.
 */

/** Az első számú prím négyzet- vagy köbgyökének törtrésze 32 biten: a szabvány állandói. @param {number} count @param {number} power */
function constants(count, power) {
  const found = new Uint32Array(count);
  for (let n = 2, i = 0; i < count; n++) {
    let prime = true;
    for (let d = 2; d * d <= n; d++) if (n % d === 0) prime = false;
    if (prime) found[i++] = ((n ** power) % 1) * 2 ** 32;
  }
  return found;
}
const K = new Int32Array(constants(64, 1 / 3)); // előjelesen a böngésző jóval gyorsabban számol vele
const START = constants(8, 1 / 2);

export class Sha256 {
  #state = START.slice();
  #block = new Uint8Array(64);
  #filled = 0;
  #length = 0;
  #w = new Int32Array(64);

  /** @param {Uint8Array} data */
  update(data) {
    this.#length += data.length;
    let at = 0;
    if (this.#filled) {
      at = Math.min(64 - this.#filled, data.length);
      this.#block.set(data.subarray(0, at), this.#filled);
      this.#filled += at;
      if (this.#filled < 64) return this;
      this.#mix(this.#block, 0, 64);
    }
    const whole = data.length - ((data.length - at) % 64);
    this.#mix(data, at, whole);
    this.#block.set(data.subarray(whole));
    this.#filled = data.length - whole;
    return this;
  }

  /** Az összeg, a szokásos hexadecimális alakban; utána már nem folytatható. */
  digest() {
    const end = new Uint8Array(this.#filled < 56 ? 64 : 128);
    end.set(this.#block.subarray(0, this.#filled));
    end[this.#filled] = 0x80;
    new DataView(end.buffer).setBigUint64(end.length - 8, BigInt(this.#length) * 8n);
    this.#mix(end, 0, end.length);
    return Array.from(this.#state, (word) => word.toString(16).padStart(8, "0")).join("");
  }

  /** @param {Uint8Array} data @param {number} from @param {number} to 64 többszöröse a from-tól */
  #mix(data, from, to) {
    const w = this.#w;
    const state = this.#state;
    let a = state[0] | 0, b = state[1] | 0, c = state[2] | 0, d = state[3] | 0, e = state[4] | 0, f = state[5] | 0, g = state[6] | 0, h = state[7] | 0;
    for (let at = from; at < to; at += 64) {
      for (let i = 0; i < 16; i++) {
        const p = at + i * 4;
        w[i] = (data[p] << 24) | (data[p + 1] << 16) | (data[p + 2] << 8) | data[p + 3];
      }
      for (let i = 16; i < 64; i++) {
        const x = w[i - 15];
        const y = w[i - 2];
        w[i] = (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7] + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10)) + w[i - 16];
      }
      const a0 = a, b0 = b, c0 = c, d0 = d, e0 = e, f0 = f, g0 = g, h0 = h;
      for (let i = 0; i < 64; i++) {
        const t = (h + (((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7))) + ((e & f) ^ (~e & g)) + K[i] + w[i]) | 0;
        const u = ((((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10))) + ((a & b) ^ (a & c) ^ (b & c))) | 0;
        h = g;
        g = f;
        f = e;
        e = (d + t) | 0;
        d = c;
        c = b;
        b = a;
        a = (t + u) | 0;
      }
      a = (a + a0) | 0;
      b = (b + b0) | 0;
      c = (c + c0) | 0;
      d = (d + d0) | 0;
      e = (e + e0) | 0;
      f = (f + f0) | 0;
      g = (g + g0) | 0;
      h = (h + h0) | 0;
    }
    state.set([a, b, c, d, e, f, g, h]);
  }
}
