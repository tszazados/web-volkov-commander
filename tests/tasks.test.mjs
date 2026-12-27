import assert from "node:assert/strict";
import { test } from "node:test";
import { Tasks } from "../commander/js/tasks.js";

/** A rendes ablakok helyett: feljegyzi, mi jelent meg. */
function front() {
  const shown = [];
  const answers = [];
  return {
    shown, answers,
    ask: async (options) => (shown.push(options.title), answers.shift() ?? null),
    askForm: async () => null,
    progress: (dialog) => void shown.push(dialog),
  };
}
const settle = () => new Promise((resolve) => setTimeout(resolve));

test("in front everything is shown as before", async () => {
  const ui = front();
  const tasks = new Tasks(ui, () => {});
  const task = tasks.begin();
  ui.answers.push({ button: 0 });
  task.ui.progress("window", ["one"], 0.5);
  assert.deepEqual(await task.ui.ask({ title: "exists", text: [] }), { button: 0 });
  task.finish(true);
  assert.deepEqual(ui.shown, ["window", "exists"]);
  assert.deepEqual(tasks.list, []);
  assert.equal(tasks.status, null);
});

test("the queue goes one by one, and a question holds it", async () => {
  const ui = front();
  const tasks = new Tasks(ui, () => {});
  const order = [];
  const run = async (name, work) => {
    const task = tasks.begin();
    task.title = name;
    if (await task.queue()) await work(task);
    order.push(name);
    task.finish(true);
  };
  const first = run("first", async (task) => {
    task.ui.progress("window", ["text"], 0.42);
    assert.equal(tasks.status.text, "first 42% +2");
    order.push(await task.ui.ask({ title: "exists", text: ["The file exists"] }));
  });
  const second = run("second", async () => {});
  const third = run("third", async () => {});
  await settle();
  assert.deepEqual(tasks.list.map(({ state }) => state), ["question", "queued", "queued"]);
  assert.deepEqual(tasks.status, { text: "first is waiting for your answer", alert: true });
  assert.deepEqual(ui.shown, []); // magától semmi sem ugrik fel
  await tasks.list[0].answer(); // Esc
  await settle();
  assert.equal(tasks.list[0].state, "question");
  tasks.list[1].stop();
  await second;
  assert.deepEqual(tasks.list.map(({ state }) => state), ["question", "stopped", "queued"]);
  ui.answers.push("overwrite");
  await tasks.list[0].answer();
  await Promise.all([first, third]);
  assert.deepEqual(order, ["second", "overwrite", "first", "third"]);
  assert.equal(tasks.active, false);
  assert.equal(tasks.status.text, "third done");
  tasks.tidy();
  assert.deepEqual(tasks.list, []);
});

test("a running one goes to the background, and can be stopped at its question", async () => {
  const ui = front();
  const tasks = new Tasks(ui, () => {});
  let left = 0;
  const task = tasks.begin(() => left++);
  task.ui.progress("window", ["text"], 0.1);
  task.detach();
  task.detach();
  assert.deepEqual([left, tasks.list.length, tasks.active], [1, 1, true]);
  assert.deepEqual(ui.shown, ["window", null]);
  task.ui.progress("window", ["text"], 0.2);
  assert.equal(ui.shown.length, 2);
  const answer = task.ui.ask({ title: "exists", text: [] });
  assert.equal(tasks.of(task.controller.signal), task);
  task.stop();
  assert.equal(await answer, null);
  task.finish(false);
  assert.equal(task.state, "stopped");
  assert.equal(tasks.of(task.controller.signal), undefined);
  tasks.tidy();
});

test("a search goes on beside the queue, and waits until somebody looks at it", async () => {
  const tasks = new Tasks(front(), () => {});
  const search = tasks.begin();
  Object.assign(search, { title: "Find File", aside: true, note: "3 found" });
  search.detach();
  assert.deepEqual(tasks.status, { text: "Find File: 3 found", alert: false });
  const copy = tasks.begin();
  copy.title = "Copy";
  assert.equal(await copy.queue(), true); // a keresés nem tartja fel
  assert.equal(tasks.status.text, "Copy 0% +1");
  const second = tasks.begin();
  const waits = second.queue();
  assert.equal(second.state, "queued"); // a másolás viszont igen
  copy.finish(true);
  assert.equal(await waits, true);
  second.finish(true);
  search.note = "5 found";
  search.keep = true;
  search.finish(true);
  assert.deepEqual(tasks.status, { text: "Find File: 5 found", alert: false });
  tasks.tidy();
  assert.deepEqual(tasks.list, [search]);
  assert.equal(tasks.status.text, "Find File: 5 found");
  search.keep = false;
  tasks.tidy();
  assert.deepEqual(tasks.list, []);
});
