import test from "node:test";
import assert from "node:assert/strict";
import { diffLines, diffWords, endsOf, hunksOf, readText, shortestEdit, takeHunk, writeText } from "../commander/js/diff.js";
import { DiffView } from "../commander/js/differ.js";

/** Az eredmény a két szöveget adja-e vissza, sorban, és a "same" tényleg egyforma-e. */
function check(a, b) {
  const rows = diffLines(a, b);
  assert.deepEqual(rows.filter((row) => row.left >= 0).map((row) => row.left), a.map((_, i) => i));
  assert.deepEqual(rows.filter((row) => row.right >= 0).map((row) => row.right), b.map((_, i) => i));
  for (const { left, right, kind } of rows) {
    if (kind === "same") assert.equal(a[left], b[right]);
    if (kind === "changed") assert.ok(left >= 0 && right >= 0);
    if (kind === "left") assert.equal(right, -1);
    if (kind === "right") assert.equal(left, -1);
  }
  return rows;
}
const show = (a, b) => check([...a], [...b]).map(({ left, right, kind }) => (kind === "same" ? a[left] : kind === "left" ? `-${a[left]}` : kind === "right" ? `+${b[right]}` : `${a[left]}>${b[right]}`)).join(" ");

test("small texts", () => {
  assert.equal(show("abc", "abc"), "a b c");
  assert.equal(show("", "ab"), "+a +b");
  assert.equal(show("ab", ""), "-a -b");
  assert.equal(show("abcd", "abxcd"), "a b +x c d");
  assert.equal(show("abxcd", "abcd"), "a b -x c d");
  assert.equal(show("abc", "axc"), "a b>x c");
  assert.equal(show("aabbcc", "aabcc").replaceAll(/[+-]/g, "").length, 11);
});

test("random texts, against the real longest common subsequence", () => {
  let seed = 7;
  let [found, possible] = [0, 0];
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  for (let round = 0; round < 1500; round++) {
    const letters = 2 + random(6);
    const make = () => Array.from({ length: random(25) }, () => String.fromCharCode(97 + random(letters)));
    const [a, b] = [make(), make()];
    const same = check(a, b).filter(({ kind }) => kind === "same").length;
    const best = Array.from({ length: a.length + 1 }, () => new Array(b.length + 1).fill(0));
    for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) best[i][j] = a[i] === b[j] ? 1 + best[i + 1][j + 1] : Math.max(best[i + 1][j], best[i][j + 1]);
    const pairs = new Int32Array(a.length).fill(-1);
    const codes = (list) => Int32Array.from(list, (text) => text.charCodeAt(0));
    shortestEdit(codes(a), codes(b), 0, a.length, 0, b.length, pairs);
    assert.equal(pairs.filter((j) => j >= 0).length, best[0][0], `${a.join("")} ${b.join("")}`); // ez a része pontos
    pairs.filter((j) => j >= 0).forEach((j, i, all) => assert.ok(!i || all[i - 1] < j));
    pairs.forEach((j, i) => assert.ok(j < 0 || a[i] === b[j]));
    found += same;
    possible += best[0][0];
  }
  assert.ok(found > 0.95 * possible, `${found} of ${possible}`); // a váz miatt az egész lehet valamivel rosszabb
});

test("the most similar lines are next to each other", () => {
  const rows = check(["start", "  const width = 10;", "end"], ["start", "// a new comment", "  const width = 12;", "end"]);
  assert.deepEqual(rows.map(({ kind }) => kind), ["same", "right", "changed", "same"]);
});

test("white space can be ignored", () => {
  const [a, b] = [["if (x) {", "\treturn  1;", "}"], ["if (x) {", "  return 1;", "}"]];
  assert.equal(hunksOf(diffLines(a, b)).length, 1);
  assert.equal(hunksOf(diffLines(a, b, true)).length, 0);
});

test("the differing words of a line", () => {
  const cut = (line, ranges) => ranges.map(([from, to]) => line.slice(from, to));
  const [a, b] = ["let width = old + 10; // árvíz", "let height = old + 12; // árvíz"];
  const [left, right] = diffWords(a, b);
  assert.deepEqual([cut(a, left), cut(b, right)], [["width", "10"], ["height", "12"]]);
  assert.deepEqual(diffWords("one two", "három 4"), [[[0, 7]], [[0, 7]]]);
});

test("large files are fast", () => {
  const a = Array.from({ length: 200000 }, (_, i) => `line ${i % 5000} ${i % 7 ? "x" : i}`);
  const b = a.filter((_, i) => i % 997).map((line, i) => (i % 1003 ? line : `${line} changed`));
  const start = performance.now();
  assert.ok(hunksOf(check(a, b)).length > 300);
  const c = Array.from({ length: 30000 }, (_, i) => String(i % 13)); // semmi egyedi sor
  check(c, c.map((line, i) => (i % 3 ? line : "other")));
  assert.ok(performance.now() - start < 8000);
});

const bytes = (text) => new TextEncoder().encode(text);

test("texts, encodings, line ends", () => {
  const read = (data) => ({ ...readText(data), ends: endsOf(readText(data)) });
  assert.deepEqual(read(bytes("a\nb\n")), { lines: ["a", "b"], breaks: ["\n", "\n"], ends: "LF", encoding: "UTF-8" });
  assert.deepEqual(read(bytes("\ufeffa\r\nb")), { lines: ["a", "b"], breaks: ["\r\n", ""], ends: "CRLF, no line end at the end", encoding: "UTF-8 with BOM" });
  assert.deepEqual(read(Uint8Array.of(0xe1, 10)), { lines: ["á"], breaks: ["\n"], ends: "LF", encoding: "windows-1250" });
  assert.deepEqual(read(new Uint8Array(0)), { lines: [], breaks: [], ends: "", encoding: "UTF-8" });
  assert.equal(readText(Uint8Array.of(65, 0, 66)), null);
});

const string = (text) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(writeText(text));

test("a file is written back byte for byte", () => {
  for (const text of ["", "\n", "a", "a\n", "a\r\nb\nc", "\ufeffx\r\n", "a\rb\n\n\n", "árvíz\ttűrő\r\n"]) assert.deepEqual(writeText(readText(bytes(text))), bytes(text), JSON.stringify(text));
  const old = Uint8Array.from({ length: 255 }, (_, i) => i + 1); // windows-1250
  assert.equal(readText(old).encoding, "windows-1250");
  assert.deepEqual(writeText(readText(old)), old);
  assert.equal(writeText({ lines: ["日本"], breaks: [""], encoding: "windows-1250" }), null);
});

test("random files: every difference taken over, either way, in any order", () => {
  let seed = 11;
  const random = (n) => (seed = (seed * 48271) % 2147483647) % n;
  const make = () => {
    const end = random(2) ? "\n" : "\r\n";
    const lines = Array.from({ length: random(14) }, () => "abcdef"[random(6)] + (random(4) ? "" : " x"));
    return lines.join(end) + (lines.length && random(3) ? end : "");
  };
  for (let round = 0; round < 3000; round++) {
    let texts = [readText(bytes(make())), readText(bytes(make()))];
    let rows = diffLines(texts[0].lines, texts[1].lines);
    for (let hunks = hunksOf(rows); hunks.length; hunks = hunksOf(rows)) {
      const to = random(2);
      const before = texts;
      const result = takeHunk(rows, { left: texts[0], right: texts[1] }, hunks[random(hunks.length)], to ? "right" : "left");
      rows = result.rows;
      texts = to ? [texts[0], result.text] : [result.text, texts[1]];
      assert.equal(hunksOf(rows).length, hunks.length - 1);
      for (const [side, name] of [[0, "left"], [1, "right"]]) { // minden sor megvan, sorban, és ami egyformának látszik, az is
        assert.deepEqual(rows.map((row) => row[name]).filter((line) => line >= 0), texts[side].lines.map((_, i) => i));
        assert.equal(texts[side].breaks.length, texts[side].lines.length);
        assert.ok(texts[side].breaks.slice(0, -1).every(Boolean));
      }
      for (const { left, right, kind } of rows) if (kind === "same") assert.equal(texts[0].lines[left], texts[1].lines[right]);
      if (!endsOf(before[to]).startsWith("mixed") && endsOf(before[to])) assert.ok(!endsOf(result.text).startsWith("mixed")); // az itteni sorvégek maradnak
    }
    assert.deepEqual(texts[0].lines, texts[1].lines);
  }
});

test("the window: take, undo, save", () => {
  const view = new DiffView({ path: "a", data: bytes("1\n2\n3\n4\n5\n") }, { path: "b", data: bytes("1\r\nx\r\n3\r\n5\r\n6"), locked: "" });
  view.first();
  assert.equal(view.count, 3);
  assert.equal(view.take(1), "");
  assert.equal(string(view.text(1)), "1\r\n2\r\n3\r\n5\r\n6");
  assert.equal(view.take(0), ""); // a következőn áll: a 4 csak a bal oldalon van
  assert.equal(string(view.text(0)), "1\n2\n3\n5\n");
  assert.deepEqual([view.modified(0), view.modified(1), view.count], [true, true, 1]);
  view.markSaved(1, view.text(1));
  assert.equal(view.modified(1), false);
  assert.equal(view.take(0), "");
  assert.equal(string(view.text(0)), "1\n2\n3\n5\n6");
  assert.equal(view.count, 0);
  assert.equal(view.take(0), ""); // nincs több
  for (let i = 0; i < 2; i++) view.undo();
  assert.deepEqual([string(view.text(0)), view.modified(0), view.modified(1)], ["1\n2\n3\n4\n5\n", false, false]);
  view.undo();
  assert.deepEqual([string(view.text(1)), view.modified(1), view.canUndo, view.count], ["1\r\nx\r\n3\r\n5\r\n6", true, false, 3]);
});

test("a read-only side stays as it is", () => {
  const view = new DiffView({ path: "a", data: bytes("1\n") }, { path: "b", data: bytes("2\n"), locked: "read-only" });
  view.first();
  assert.equal(view.take(1), "read-only");
  assert.deepEqual([view.modified(1), view.canUndo, view.canTake(0), view.canTake(1)], [false, false, true, false]);
  const binary = new DiffView({ path: "a", data: Uint8Array.of(0, 1) }, { path: "b", data: Uint8Array.of(0, 2) });
  assert.deepEqual([binary.take(0), binary.canTake(0), binary.modified(0)], ["", false, false]);
});
