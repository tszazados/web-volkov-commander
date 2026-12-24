import test from "node:test";
import assert from "node:assert/strict";
import { TEMP, dirName, folderOf, isRoot, joinPath, ownerOf, resolvePath } from "../commander/js/paths.js";

test("the temporary panel holds whole paths", () => {
  assert.equal(joinPath(TEMP, "net:nas/a/b.txt"), "net:nas/a/b.txt");
  assert.equal(joinPath(TEMP, ".."), TEMP);
  assert.equal(folderOf(TEMP, "pc:/C:/x/y.txt"), "pc:/C:/x");
  assert.equal(folderOf(TEMP, "/y.txt"), "/");
  assert.equal(folderOf("/srv", "sub/y.txt"), "sub");
  assert.equal(folderOf("/srv", "y.txt"), "");
  assert.ok(isRoot(TEMP));
});

test("a typed target needs its full path on the temporary panel", () => {
  assert.throws(() => resolvePath(TEMP, "name.txt"));
  assert.equal(resolvePath(TEMP, "/srv/x"), "/srv/x");
  assert.equal(resolvePath(TEMP, "pc:/tmp"), "pc:/tmp");
});

test("one request goes to one owner", () => {
  assert.deepEqual(["/a", "pc:/a", "net:one/a", "net:two/a", "L:/a", "M:/b"].map(ownerOf).length, 6);
  assert.notEqual(ownerOf("net:one/a"), ownerOf("net:two/a"));
  assert.equal(ownerOf("L:/a"), ownerOf("M:/b"));
  assert.equal(dirName("net:one/a/b"), "net:one/a");
});
