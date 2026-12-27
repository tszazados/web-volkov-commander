import assert from "node:assert/strict";
import test from "node:test";
import { allowed, decide, pairUp, plan, settle, visibleRows } from "../commander/js/sync.js";

const file = (name, time = 100, size = 1) => ({ name, dir: false, size, time });
const dir = (name, more = {}) => ({ name, dir: true, size: 0, time: 0, ...more });
const rules = (more = {}) => ({ by: "date", way: "both", mirror: false, filtered: false, ...more });
const run = (left, right, options = {}, caseless = false) => {
  const rows = pairUp(left, right, caseless);
  decide(rows, rules(options));
  const work = plan(rows, "/l", "/r", rules(options));
  const names = (list) => list.map(({ from, to, dir }) => (to ? `${from}>${to}` : from) + (dir ? "/" : "")).join(" ");
  return { rows, state: rows.map(({ key, state, action }) => `${key}:${state}:${action}`).join(" "),
    right: names(work.right.copies), rightOver: names(work.right.replaces), rightDel: names(work.right.deletes),
    left: names(work.left.copies), leftOver: names(work.left.replaces), leftDel: names(work.left.deletes) };
};

test("mindkét irányban, törlés nélkül", () => {
  const r = run([dir("a"), file("a/1"), file("uj", 200), file("regi", 50), file("azonos", 101), file("meret", 100, 5)],
    [dir("b"), dir("b/c"), file("b/c/2"), file("uj", 100), file("regi", 100), file("azonos", 100), file("meret", 100, 6)]);
  assert.equal(r.right, "/l/a>/r/a/ /l/a/1>/r/a/1");
  assert.equal(r.rightOver, "/l/uj>/r/uj");
  assert.equal(r.left, "/r/b>/l/b/ /r/b/c>/l/b/c/ /r/b/c/2>/l/b/c/2");
  assert.equal(r.leftOver, "/r/regi>/l/regi");
  assert.equal(r.rightDel + r.leftDel, "");
  assert.match(r.state, /azonos:equal:none/);
  assert.match(r.state, /meret:different:none/);
});

test("egy irányban az újabb cél és a többlet marad, tükrözésnél nem", () => {
  const left = [file("a", 50), file("k", 100, 3)];
  const right = [file("a", 100), file("k", 100, 4), dir("tobb"), file("tobb/x"), dir("tobb/ures")];
  const update = run(left, right, { way: "right" });
  assert.equal(update.rightOver, "/l/k>/r/k");
  assert.equal(update.rightDel, "");
  const mirror = run(left, right, { way: "right", mirror: true });
  assert.equal(mirror.rightOver, "/l/a>/r/a /l/k>/r/k");
  assert.equal(mirror.rightDel, "/r/tobb/x /r/tobb/ures/ /r/tobb/");
  assert.equal(mirror.left + mirror.leftOver + mirror.leftDel, "");
  const turned = run(right, left, { way: "left", mirror: true });
  assert.equal(turned.leftDel, "/l/tobb/x /l/tobb/ures/ /l/tobb/");
  assert.equal(turned.leftOver, "/r/a>/l/a /r/k>/l/k");
  const filtered = run(left, right, { way: "right", mirror: true, filtered: true });
  assert.equal(filtered.rightDel, "/r/tobb/x");
  assert.equal(run([dir("d"), dir("e"), file("e/1")], [], { filtered: true }).right, "/l/e>/r/e/ /l/e/1>/r/e/1");
});

test("amit nem lehetett elolvasni, abból semmi nem törlődik", () => {
  const r = run([dir("m", { unread: true }), { ...file("link"), other: true }], [dir("m"), dir("m/n"), file("m/n/x"), file("m/y"), dir("link"), file("link/z"), dir("m.x"), file("m.x/1")], { way: "right", mirror: true });
  assert.equal(r.rightDel, "/r/m.x/1 /r/m.x/");
  assert.equal(visibleRows(r.rows).map(({ key }) => key).join(), "link,m,m.x/1");
  for (const row of r.rows.filter(({ state }) => state === "conflict")) for (const action of ["right", "left", "deleteLeft", "deleteRight"]) assert.equal(allowed(row, action), false);
});

test("a kézzel meghagyott fájl mappája is marad", () => {
  const rows = pairUp([], [dir("d"), dir("d/e"), file("d/e/1"), file("d/2")], false);
  const options = rules({ way: "right", mirror: true });
  decide(rows, options);
  rows.find(({ key }) => key === "d/e/1").action = "none";
  assert.deepEqual(plan(rows, "/l", "/r", options).right.deletes.map(({ from }) => from), ["/r/d/2"]);
  rows.find(({ key }) => key === "d/e/1").action = "left";
  const both = plan(rows, "/l", "/r", options);
  assert.deepEqual(both.right.deletes.map(({ from }) => from), ["/r/d/2"]);
  assert.deepEqual(both.left.copies.map(({ to }) => to), ["/l/d", "/l/d/e", "/l/d/e/1"]);
});

test("kis- és nagybetű", () => {
  const left = [dir("Kep"), file("Kep/A.txt", 200), file("Kep/uj.txt")];
  const right = [dir("kep"), file("kep/a.txt", 100)];
  const r = run(left, right, {}, true);
  assert.equal(r.rightOver, "/l/Kep/A.txt>/r/kep/a.txt");
  assert.equal(r.right, "/l/Kep/uj.txt>/r/kep/uj.txt");
  assert.equal(run([file("a"), file("A")], [], {}, true).state, "a:conflict:none");
  assert.equal(run([file("a"), file("A")], [], {}, false).right, "/l/A>/r/A /l/a>/r/a");
  assert.equal(run([file("a\u0301")], [file("\u00e1")]).state, "\u00e1:equal:none");
});

test("tartalom és méret szerint", () => {
  const rows = pairUp([file("a", 1), file("b", 1), file("c", 500)], [file("a", 900), file("b", 1), file("c", 100)], false);
  rows[0].sums = "same";
  rows[1].sums = "differ";
  rows[2].sums = "differ";
  decide(rows, rules({ by: "contents" }));
  assert.equal(rows.map(({ state }) => state).join(), "equal,different,leftNewer");
  decide(rows, rules({ by: "size" }));
  assert.equal(rows.map(({ state }) => state).join(), "equal,equal,equal");
});

test("fájl és mappa ugyanazon a néven", () => {
  const r = run([file("x")], [dir("x"), file("x/1")], { way: "right", mirror: true });
  assert.equal(r.right + r.rightOver + r.rightDel, "");
  assert.equal(r.rows[0].note, "file and directory");
});

test("a kézzel összefésült fájlt nem írja felül a régi irány", () => {
  const rows = pairUp([file("a", 200)], [file("a", 100)], false);
  decide(rows, rules());
  assert.equal(rows[0].action, "right");
  Object.assign(rows[0].right, { time: 300, size: 2 });
  settle(rows[0], false, rules());
  assert.deepEqual([rows[0].state, rows[0].action, rows[0].original], ["rightNewer", "none", "left"]);
  settle(rows[0], true, rules());
  assert.deepEqual([rows[0].state, rows[0].action, rows[0].original], ["equal", "none", "none"]);
  assert.deepEqual(plan(rows, "/l", "/r", rules()).left, { copies: [], replaces: [], deletes: [] });
});
