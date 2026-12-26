import test from "node:test";
import assert from "node:assert/strict";
import { diffLines, diffWords, hunksOf, readText, shortestEdit } from "../commander/js/diff.js";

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

test("texts, encodings, line ends", () => {
  const bytes = (text) => new TextEncoder().encode(text);
  assert.deepEqual(readText(bytes("a\nb\n")), { lines: ["a", "b"], ends: "LF", encoding: "UTF-8" });
  assert.deepEqual(readText(bytes("\ufeffa\r\nb")), { lines: ["a", "b"], ends: "CRLF, no line end at the end", encoding: "UTF-8 with BOM" });
  assert.deepEqual(readText(Uint8Array.of(0xe1, 10)), { lines: ["á"], ends: "LF", encoding: "windows-1250" });
  assert.deepEqual(readText(new Uint8Array(0)), { lines: [], ends: "", encoding: "UTF-8" });
  assert.equal(readText(Uint8Array.of(65, 0, 66)), null);
});
