import test from "node:test";
import assert from "node:assert/strict";
import { nativePath, quote } from "../commander/js/paths.js";

test("file names are quoted for the shell they go to", () => {
  assert.equal(quote("a b.txt", "/srv"), "'a b.txt'");
  assert.equal(quote("it's", "pc:/home/x"), "'it'\\''s'");
  assert.equal(quote("a.txt", "pc:/C:/x"), "a.txt");
  assert.equal(quote("sub/a&b.txt", "pc:/C:/x"), '"sub\\a&b.txt"');
  assert.equal(quote("$x", "/srv"), "'$x'");
});

test("paths in the form of the computer", () => {
  assert.equal(nativePath("pc:/C:/Users/x"), "C:\\Users\\x");
  assert.equal(nativePath("pc:/C:"), "C:\\");
  assert.equal(nativePath("pc:/home/x"), "/home/x");
  assert.equal(nativePath("/srv"), "/srv");
});
