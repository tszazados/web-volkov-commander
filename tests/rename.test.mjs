// node --test tests/
import test from "node:test";
import assert from "node:assert/strict";
globalThis.localStorage ??= { getItem: () => null, setItem() {}, removeItem() {} };
globalThis.location ??= { href: "http://localhost/" };
const { PLAIN, checkNames, follow, isTemporary, newNames, photoDate, planSteps, reversed, sourceOf } = await import("../commander/js/rename.js");

const item = (fullName, dir = false) => ({ fullName, dir, date: new Date(2026, 7, 2, 9, 5, 7), size: 0 });
const sources = (...names) => names.map((name) => sourceOf(item(name.replace(/\/$/, ""), name.endsWith("/")), "/base/kepek"));
const names = (list, rules, photos = new Map()) => {
  const { rows, error } = newNames(list, { ...PLAIN, ...rules }, photos);
  return error || rows.map((row) => row.to).join("|");
};

test("signs", () => {
  const one = sources("Nyaralás.kép.JPG");
  const check = (name, want, more = {}) => assert.equal(names(one, { name, ext: "", ...more }), want, name);
  check("[N]", "Nyaralás.kép");
  check("[N1-3]", "Nya");
  check("[N3]", "a");
  check("[N3-]", "aralás.kép");
  check("[N2,4]", "yara");
  check("[N-3-]", "kép");
  check("[N-3--2]", "ké");
  check("[N1--5]", "Nyaralás");
  check("[N9,99]", ".kép");
  check("[E]", "JPG");
  check("[P]_[C]", "kepek_1");
  check("[Y-M-D]_[hms]", "2026-08-02_090507");
  check("[yMD]", "260802");
  check("[[]x]", "[x]");
  check("[Q]", "Unknown sign: [Q]");
  check("[N", "Unknown sign: [N");
  check("[N0]", "Unknown sign: [N0]");
  assert.equal(names(sources("a.x", "b.x", "c"), { name: "k[C]", start: 9, step: 2, digits: 3 }), "k009.x|k011.x|k013");
  assert.equal(names(sources("a", "b"), { name: "[C10+5:4]" }), "0010|0015");
  assert.equal(names(sources("mappa.v1/", ".bashrc", "x.tar.gz")), "mappa.v1|.bashrc|x.tar.gz");
});

test("letters and replace", () => {
  const one = sources("ÁRVÍZ tűrő-o'neil.TXT");
  assert.equal(names(one, { letters: "lower" }), "árvíz tűrő-o'neil.txt");
  assert.equal(names(one, { letters: "upper" }), "ÁRVÍZ TŰRŐ-O'NEIL.TXT");
  assert.equal(names(one, { letters: "first" }), "Árvíz tűrő-o'neil.TXT");
  assert.equal(names(one, { letters: "words" }), "Árvíz Tűrő-O'neil.TXT");
  assert.equal(names(sources("a.b.txt"), { find: ".", replace: "$&_" }), "a$&_b$&_txt");
  assert.equal(names(sources("IMG_12.jpg"), { find: "img_(\\d+)", replace: "kép $1", regex: true }), "kép 12.jpg");
  assert.equal(names(sources("IMG_12.jpg"), { find: "img", replace: "x", matchCase: true }), "IMG_12.jpg");
  assert.equal(names(sources("a"), { find: "(", regex: true }), "Invalid regular expression");
});

test("problems", () => {
  const check = (list, rules, existing, windows = false) => {
    const { rows } = newNames(list, { ...PLAIN, ...rules }, new Map());
    checkNames(list, rows, new Map(Object.entries(existing)), { windows });
    return rows.map((row) => row.note).join("|");
  };
  assert.equal(check(sources("a.t", "b.t"), { name: "x" }, { "": ["a.t", "b.t"] }), "same name twice|same name twice");
  assert.equal(check(sources("a.t"), { name: "c" }, { "": ["a.t", "c.t"] }), "already exists");
  assert.equal(check(sources("a.t"), { name: "C" }, { "": ["a.t", "c.t"] }), "");
  assert.equal(check(sources("a.t"), { name: "C" }, { "": ["a.t", "c.t"] }, true), "already exists");
  assert.equal(check(sources("a.t"), { name: "A" }, { "": ["a.t"] }, true), "");
  assert.equal(check(sources("a/x.t", "b/x.t"), { name: "y" }, { a: ["x.t"], b: ["x.t"] }), "|");
  assert.equal(check(sources("a.t"), { name: "a/b" }, {}), "invalid name");
  assert.equal(check(sources("a.t"), { name: "", ext: "" }, {}), "empty name");
  assert.equal(check(sources("a.t"), { name: "a?" }, {}), "");
  assert.equal(check(sources("a.t"), { name: "a?" }, {}, true), "invalid on Windows");
  assert.equal(check(sources("a", "b"), { name: "b" }, { "": ["a", "b"] }), "same name twice|same name twice");
});

/** Lépésenként végrehajtja egy képzelt lemezen; foglalt névre hibázik. */
function run(files, steps, fold = (path) => path) {
  const disk = new Map(files.map((name) => [name, name]));
  for (const { from, to } of steps) {
    const taken = [...disk.keys()].find((path) => fold(path) === fold(to));
    assert.ok(taken === undefined || (taken === from && !isTemporary(from)), `${to} is taken`);
    assert.ok([...disk.keys()].some((path) => path === from || path.startsWith(`${from}/`)), `${from} is missing`);
    for (const [path, id] of [...disk]) {
      if (path !== from && !path.startsWith(`${from}/`)) continue;
      disk.delete(path);
      disk.set(to + path.slice(from.length), id);
    }
  }
  return disk;
}

test("order, swaps, undo", () => {
  const cases = [
    [["a", "b", "c"], ["b", "c", "d"]],
    [["a", "b", "c"], ["b", "c", "a"]],
    [["a", "b"], ["b", "a"]],
    [["a", "b", "c", "d"], ["b", "a", "d", "c"]],
    [["a", "b", "c"], ["a", "x", "b"]],
    [["d/", "d/x", "d/y"], ["e", "y", "x"]],
    [["d/", "d/s/", "d/s/f"], ["e", "t", "g"]],
    [["a"], ["A"]],
    [["a", "B"], ["b", "A"]],
  ];
  for (const windows of [false, true]) for (const recase of [false, true]) for (const [from, to] of cases) {
    const list = sources(...from);
    const rows = list.map((source, i) => ({ from: source.name, to: to[i], note: "", bad: false }));
    const steps = planSteps("/base", list, rows, { windows, recase });
    const files = from.map((name) => `/base/${name.replace(/\/$/, "")}`);
    const fold = windows ? (path) => path.toLowerCase() : undefined;
    const disk = run(files, steps, fold);
    assert.ok(![...disk.keys()].some(isTemporary));
    files.forEach((file, i) => {
      const now = follow(file, steps);
      assert.equal(disk.get(now), file);
      assert.equal(now.split("/").pop(), to[i]);
    });
    const back = run([...disk.keys()], reversed(steps), fold);
    assert.deepEqual([...back.keys()].sort(), [...files].sort());
  }
  for (let round = 0; round < 300; round++) { // véletlen cserék
    const from = [..."abcdefgh"].slice(0, 1 + (round % 8));
    const pool = [...from, "x", "y"].sort(() => Math.random() - 0.5);
    const list = sources(...from);
    const steps = planSteps("/base", list, list.map((source, i) => ({ from: source.name, to: pool[i], note: "", bad: false })), { windows: false, recase: false });
    const disk = run(from.map((name) => `/base/${name}`), steps);
    from.forEach((name, i) => assert.equal(disk.get(`/base/${pool[i]}`), `/base/${name}`));
  }
});

test("photo date", () => {
  for (const little of [true, false]) {
    const data = new Uint8Array(200);
    const view = new DataView(data.buffer);
    view.setUint16(0, 0xffd8);
    view.setUint16(2, 0xffe0); view.setUint16(4, 4); // előbb egy másik szakasz
    view.setUint16(8, 0xffe1); view.setUint16(10, 150); view.setUint32(12, 0x45786966);
    const t = 18;
    view.setUint16(t, little ? 0x4949 : 0x4d4d); view.setUint16(t + 2, 42, little); view.setUint32(t + 4, 8, little);
    view.setUint16(t + 8, 1, little); view.setUint16(t + 10, 0x8769, little); view.setUint32(t + 18, 30, little);
    view.setUint16(t + 30, 1, little); view.setUint16(t + 32, 0x9003, little); view.setUint32(t + 40, 60, little);
    data.set(new TextEncoder().encode("2024:02:29 23:59:58"), t + 60);
    assert.deepEqual(photoDate(data), new Date(2024, 1, 29, 23, 59, 58));
    for (let size = 0; size < t + 79; size++) assert.equal(photoDate(data.slice(0, size)), null);
  }
  const [source] = sources("a.jpg");
  assert.equal(names([source], { name: "[xYMD]" }, new Map([[source.item, new Date(2024, 1, 29)]])), "20240229.jpg");
  assert.equal(newNames([source], { ...PLAIN, name: "[xYMD]" }, new Map([[source.item, null]])).rows[0].note, "no photo date");
});
