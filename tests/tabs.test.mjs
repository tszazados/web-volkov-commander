import assert from "node:assert/strict";
import test from "node:test";
import { shorten } from "../commander/js/text.js";
import { MAX_TABS, tabName, tabStrip } from "../commander/js/tabs.js";

const strip = (width, names, current, path) => tabStrip(width, names, current, (room) => shorten(path, room));

test("a nyitott fülé a teljes út, a többié a neve", () => {
  const tabs = strip(60, ["www", "letöltések", "backup"], 1, "/home/demo/letöltések");
  assert.deepEqual(tabs.map(({ text }) => text), [" 1:www ", " 2:/home/demo/letöltések ", " 3:backup "]);
  assert.deepEqual(tabs.map(({ x }) => x), [0, 8, 34]);
});

test("mindig elfér, bármennyi fül, bármilyen hosszú név és keskeny panel mellett", () => {
  for (const width of [31, 38, 76, 110]) {
    for (let count = 2; count <= MAX_TABS; count++) {
      for (const name of ["a", "node_modules", "nagyon-hosszú-mappanév-ami-nem-fér-ki"]) {
        for (let current = 0; current < count; current++) {
          const tabs = strip(width, Array(count).fill(name), current, `/srv/valahol/mélyen/${name}`);
          const last = tabs.at(-1);
          assert.ok(last.x + last.text.length <= width, `${width} ${count} ${name}`);
          assert.ok(tabs[current].text.length >= Math.min(15, name.length), tabs[current].text);
          tabs.slice(1).forEach((tab, i) => assert.equal(tab.x, tabs[i].x + tabs[i].text.length + 1));
        }
      }
    }
  }
});

test("a fül neve", () => {
  assert.equal(tabName({ path: "/var/www", results: null }), "www");
  assert.equal(tabName({ path: "/", results: null }), "/");
  assert.equal(tabName({ path: "L:/", results: null }), "L:/");
  assert.equal(tabName({ path: "pc:/C:/Users", results: null }), "Users");
  assert.equal(tabName({ path: "/var/www", results: { label: "x" } }), "www*");
  assert.equal(tabName({ path: "temp:", results: {} }), "temporary");
});
