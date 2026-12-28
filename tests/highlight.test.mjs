import assert from "node:assert/strict";
import test from "node:test";
import { SCHEMES } from "../commander/js/colors.js";
import { makeItem } from "../commander/js/files.js";
import { ARCHIVE, DIRECTORY, FAINT, MEDIA, PROGRAM, toneOf } from "../commander/js/highlight.js";

const tone = (name, more = {}) => toneOf(makeItem({ name, dir: false, size: 1, time: 0, mode: 0o644, ...more }, 0));

test("a nevek színe a fajtájuk szerint", () => {
  for (const [name, wanted] of [["a.txt", 0], ["Makefile", 0], ["a.zip", ARCHIVE], ["b/c.tar.gz", ARCHIVE], ["a.docx", 0], ["KEP.JPG", MEDIA], ["a.mp3", MEDIA], ["a.EXE", PROGRAM],
    ["a.bak", FAINT], ["a.txt~", FAINT], [".bashrc", FAINT], ["b/.x.zip", FAINT], ["exe", 0]]) assert.equal(tone(name), wanted, name);
  assert.equal(tone("run", { mode: 0o755 }), PROGRAM);
  assert.equal(tone("a.jpg", { mode: 0o755 }), MEDIA);
  assert.equal(tone("a.docx", { mode: 0o755 }), 0);
  assert.equal(tone("docs", { dir: true, mode: 0o755 }), DIRECTORY);
  assert.equal(tone("..", { dir: true }), DIRECTORY);
  assert.equal(tone(".git", { dir: true }), FAINT);
  assert.equal(tone("pagefile.sys", { attributes: 2 }), FAINT); // a Windows rejtett fájlja
});

test("minden színösszeállításban van színük", () => {
  for (const { id, papers } of SCHEMES) assert.match(papers[1].inks[MEDIA & 15] ?? "", /^#[\da-f]{6}$/, id);
});
