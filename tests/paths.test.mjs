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

test("a Windows mappái a saját írásmódjukkal látszanak, és úgy be is írhatók", async () => {
  const { shownPath, resolvePath } = await import("../commander/js/paths.js");
  for (const [path, shown] of [["pc:/C:", "C:\\"], ["pc:/C:/Users/én", "C:\\Users\\én"], ["pc:/home/tib", "pc:/home/tib"], ["/var/www", "/var/www"], ["L:/a", "L:/a"]]) assert.equal(shownPath(path), shown);
  for (const [base, input, want] of [["/var", "C:\\Users\\x", "pc:/C:/Users/x"], ["pc:/C:/a", "d:/b", "pc:/D:/b"], ["pc:/C:/a", "b\\c", "pc:/C:/a/b/c"], ["pc:/C:/a", "L:/b", "L:/b"], ["pc:/C:/a", "/etc", "/etc"], ["/var", "a\\b", "/var/a\\b"], ["pc:/C:/a", "C:\\", "pc:/C:"]]) assert.equal(resolvePath(base, input), want, input);
});

test("a panel tetején ott van, hogy hol van a mappa", async () => {
  const { place, placedPath, placeOf } = await import("../commander/js/paths.js");
  assert.equal(placedPath("/var/www"), "/var/www"); // a lap címe nélkül
  place.host = "files.example.com";
  for (const [path, shown] of [["/var/www", "files.example.com:/var/www"], ["/", "files.example.com:/"], ["pc:/home/tib", "pc:/home/tib"], ["pc:/C:/Users", "pc:C:\\Users"],
    ["net:nas/a", "net:nas/a"], ["L:/a", "L:/a"], [TEMP, TEMP]]) assert.equal(placedPath(path), shown);
  assert.deepEqual(["/a", "pc:/a", "net:nas/a", "L:/a", TEMP].map(placeOf), ["files.example.com:", "pc:", "net:nas", "L:", ""]);
  assert.equal(placedPath("/var/www", 26), "files.example.com:/var/www");
  assert.equal(placedPath("/var/www", 25), "files.ex…ple.com:/var/www");
  assert.equal(placedPath("/srv/a/very/long/path/of/a/project", 36), "files.example.com:/srv/a/ve…/project");
  assert.equal(placedPath("/srv/a/very/long/path/of/a/project", 16), "/srv/a/v…project"); // szűk helyen a mappa a fontosabb
  for (let room = 1; room < 60; room++) assert.ok(placedPath("/srv/a/very/long/path", room).length <= room);
  place.host = "";
});
