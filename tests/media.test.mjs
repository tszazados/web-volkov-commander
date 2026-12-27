import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { MEDIA_TYPES, clockText, isMedia, mediaType } from "../commander/js/media.js";

const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("ugyanazokat a videókat és hangokat ismeri a böngésző, a szerver és a segédprogram", () => {
  const go = Object.fromEntries([...read("helper/media.go").matchAll(/"(\w+)": "((?:video|audio)\/\w+)"/g)].map((m) => m.slice(1)));
  const php = Object.fromEntries([...read("commander/tools.php").matchAll(/'(\w+)' => '((?:video|audio)\/\w+)'/g)].map((m) => m.slice(1)));
  assert.deepEqual(go, MEDIA_TYPES);
  assert.deepEqual(php, MEDIA_TYPES);
});

test("ugyanazok a fájlok dokumentumok mindenhol", () => {
  const list = (path, pattern) => read(path).match(pattern)?.[1].split("|").sort();
  const go = list("helper/document.go", /textDocument = .*?\\\.\(([\w|]+)\)\$/);
  assert.ok(go?.includes("docx"));
  assert.deepEqual(list("commander/tools.php", /TEXT_DOCUMENT = .*?\\\.\(([\w|]+)\)\$/), go);
  assert.deepEqual(list("commander/js/viewing.js", /const DOCUMENT = .*?\\\.\(([\w|]+)\)\$/), go);
});

test("a lejátszó", () => {
  assert.equal(mediaType("/a.b/Film.MP4"), "video/mp4");
  assert.equal(mediaType("/a.mp4/film"), "");
  assert.ok(isMedia("x.avi") && !isMedia("x.ts") && !isMedia("mp4"));
  assert.deepEqual([0, 59.9, 61, 3725, NaN, Infinity].map(clockText), ["0:00", "0:59", "1:01", "1:02:05", "0:00", "0:00"]);
});
