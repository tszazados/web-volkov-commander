import assert from "node:assert/strict";
import { test } from "node:test";
import { ConnectionLost, problemOf, retrying } from "../commander/js/connection.js";

const signal = new AbortController().signal;

test("a lost connection is tried again, with the number of the attempt", async () => {
  const attempts = [];
  const waits = [];
  const answer = await retrying(async (attempt) => {
    attempts.push(attempt);
    if (attempt < 3) throw new ConnectionLost("gone");
    return "arrived";
  }, signal, (message) => waits.push(message), 1000, 1);
  assert.equal(answer, "arrived");
  assert.deepEqual(attempts, [0, 1, 2, 3]);
  assert.deepEqual(waits, ["gone", "gone", "gone"]);
});

test("other errors are not", async () => {
  for (const error of [new Error("no space"), new ConnectionLost("log in", true)]) {
    let count = 0;
    await assert.rejects(retrying(async () => { count++; throw error; }, signal, () => {}, 1000, 1), error);
    assert.equal(count, 1);
  }
});

test("it gives up after a while", async () => {
  let count = 0;
  await assert.rejects(retrying(async () => { count++; throw new ConnectionLost("gone"); }, signal, () => {}, 7, 1), ConnectionLost);
  assert.equal(count, 4); // 1 + 2 + 4 ezredmásodperc várakozás után
});

test("Esc ends the waiting at once", async () => {
  const controller = new AbortController();
  const work = retrying(async () => { throw new ConnectionLost("gone"); }, controller.signal, () => setTimeout(() => controller.abort()), 1e6, 1e5);
  await assert.rejects(work, { name: "AbortError" });
});

test("which answers mean a lost connection", () => {
  const lost = (status, data = {}) => problemOf(status, data, "Server") instanceof ConnectionLost;
  assert.equal(lost(502), true);
  assert.equal(lost(503), true);
  assert.equal(lost(500), false);
  assert.equal(lost(400, { error: "Permission denied" }), false);
  assert.equal(lost(400, { error: "The network connection was lost", lost: true }), true);
  assert.match(problemOf(413, {}, "Server").message, /this much data at once/);
  assert.equal(problemOf(401, { error: "The login has expired" }, "Server").hopeless, true);
  assert.equal(problemOf(502, {}, "Server").message, "Server error (502)");
});
