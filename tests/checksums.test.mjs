import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { test } from "node:test";
import { formatSums, isSumList, listedPath, parseSums, verdict } from "../commander/js/checksums.js";
import { Sha256 } from "../commander/js/sha256.js";

const real = (data) => createHash("sha256").update(data).digest("hex");
const A = "a".repeat(64);
const B = "b".repeat(64);

test("SHA-256 is the same as everybody else's", () => {
  assert.equal(new Sha256().digest(), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.equal(new Sha256().update(new TextEncoder().encode("abc")).digest(), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  for (let length = 0; length < 200; length++) {
    const data = randomBytes(length);
    assert.equal(new Sha256().update(data).digest(), real(data), `${length} bytes`);
  }
});

test("in pieces of any size, too", () => {
  const data = randomBytes(1 << 20);
  for (const size of [1000, 64, 65536, 777777]) {
    const hash = new Sha256();
    for (let at = 0; at < data.length; at += size) hash.update(data.subarray(at, at + size));
    assert.equal(hash.digest(), real(data), `pieces of ${size}`);
  }
});

test("which files are lists", () => {
  for (const name of ["a.iso.sha256", "SHA256SUMS", "sha256sum.txt", "x.SHA256SUM", "x.sha256.txt"]) assert.ok(isSumList(name), name);
  for (const name of ["a.iso", "sha256.js", "mysha256sums.pdf", "notes.txt"]) assert.ok(!isSumList(name), name);
});

test("a list is written and read like sha256sum does", () => {
  const sums = [{ name: "a b.txt", sum: A }, { name: "sub/árvíz.bin", sum: B }, { name: "odd\\new\nline", sum: A }, { name: " space", sum: B }];
  assert.equal(formatSums(sums).split("\n")[0], `${A}  a b.txt`);
  assert.equal(formatSums(sums).split("\n")[2], `\\${A}  odd\\\\new\\nline`);
  assert.deepEqual(parseSums(formatSums(sums), "SHA256SUMS"), sums);
});

test("other forms", () => {
  const text = `\ufeff# comment\r\n${A.toUpperCase()} *binary.exe\r\nSHA256 (bsd (1).iso) = ${B}\r\n\r\nnonsense`;
  assert.deepEqual(parseSums(text, "x.sha256"), [{ name: "binary.exe", sum: A }, { name: "bsd (1).iso", sum: B }]);
  assert.deepEqual(parseSums(`${A}\n`, "disk.iso.sha256"), [{ name: "disk.iso", sum: A }]);
  assert.deepEqual(parseSums(`${A}\n`, "SHA256SUMS"), []);
});

test("where the listed files are", () => {
  assert.equal(listedPath("/srv/iso", "sub/./a.iso"), "/srv/iso/sub/a.iso");
  assert.equal(listedPath("/srv/iso", "../b"), "/srv/b");
  assert.equal(listedPath("/srv/iso", "/etc/hosts"), "/etc/hosts");
  assert.equal(listedPath("/srv", "L:x"), "/srv/L:x");
  assert.equal(listedPath("L:/iso", "/x"), "L:/x");
  assert.equal(listedPath("net:work/iso", "a\\b"), "net:work/iso/a\\b");
  assert.equal(listedPath("pc:/C:/iso", "sub\\a.iso"), "pc:/C:/iso/sub/a.iso");
  assert.equal(listedPath("pc:/C:/iso", "d:\\a.iso"), "pc:/D:/a.iso");
});

test("the verdict", () => {
  assert.equal(verdict(A, { sum: A }), "");
  assert.equal(verdict(A, { sum: B }), "differs");
  assert.equal(verdict(A, { error: "File not found" }), "missing");
  assert.equal(verdict(A, { error: "Permission denied" }), "can't be read");
  assert.equal(verdict(A, undefined), "can't be read");
});
