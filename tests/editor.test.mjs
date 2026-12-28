import assert from "node:assert/strict";
import test from "node:test";
import { Editor } from "../commander/js/editor.js";

/** @param {string} text @param {...string} keys */
function edit(text, ...keys) {
  const editor = new Editor("/a.txt", { ask: async () => null });
  editor.lines = text.split("\n");
  press(editor, ...keys);
  return editor;
}
const press = (editor, ...keys) => {
  for (const name of keys) {
    const [, key, times] = /^(.*?)(?: x(\d+))?$/.exec(name);
    for (let i = 0; i < Number(times ?? 1); i++) assert.ok(editor.key(key), key);
  }
  return editor;
};
const text = (editor) => editor.lines.join("\n");
const [left, right, up, down] = ["Left", "Right", "Up", "Down"].map((name) => `Alt+Shift+Arrow${name}`);

test("oszlopos kijelölés: másolás, kivágás, visszavonás", () => {
  const editor = edit("alma 1\nkorte 2\nszilva 3", "ArrowRight", `${right} x3`, `${down} x2`);
  assert.equal(editor.selectedText, "lma\nort\nzil");
  assert.equal(editor.cut(), "lma\nort\nzil");
  assert.equal(text(editor), "a 1\nke 2\nsva 3");
  press(editor, "Ctrl+z");
  assert.equal(text(editor), "alma 1\nkorte 2\nszilva 3");
  assert.equal(editor.selectedText, "");
  press(editor, "Ctrl+Shift+z");
  assert.equal(text(editor), "a 1\nke 2\nsva 3");
});

test("visszafelé, felfelé, és a fájl szélein megáll", () => {
  const editor = edit("abcd\nefgh", "Ctrl+End", `${left} x2`, `${up} x5`);
  assert.equal(editor.selectedText, "cd\ngh");
  press(editor, `${left} x9`);
  assert.equal(editor.selectedText, "abcd\nefgh");
  press(editor, "ArrowRight"); // sima nyílra vége
  assert.equal(editor.selectedText, "");
  press(editor, "Ctrl+Home", "Alt+Shift+End", "Alt+Shift+PageDown", "Alt+Shift+Home", right);
  assert.equal(editor.selectedText, "a\ne");
});

test("gépelés minden sorba, egyetlen lépésként visszavonható", () => {
  const editor = edit("a\nb\nc", `${down} x2`, "/", "/", " ");
  assert.equal(text(editor), "// a\n// b\n// c");
  press(editor, "Backspace", "Backspace");
  assert.equal(text(editor), "/a\n/b\n/c");
  press(editor, "Delete");
  assert.equal(text(editor), "/\n/\n/");
  press(editor, "Ctrl+z");
  assert.equal(text(editor), "a\nb\nc");
  assert.ok(!editor.modified);
  press(editor, "Ctrl+Home", `${right}`, `${down} x2`, "x"); // a kijelölt oszlop helyére
  assert.equal(text(editor), "x\nx\nx");
  press(editor, "Ctrl+Home", `${down} x2`, "y"); // máshol folytatva: külön lépés
  assert.equal(text(editor), "yx\nyx\nyx");
  press(editor, "Ctrl+z");
  assert.equal(text(editor), "x\nx\nx");
});

test("a rövid sorok végén túl", () => {
  const editor = edit("hosszu\na\n\nhosszu", "End", `${down} x3`, "|");
  assert.equal(text(editor), "hosszu|\na     |\n      |\nhosszu|");
  press(editor, "Backspace x2");
  assert.equal(text(editor), "hossz\na    \n     \nhossz");
  const short = edit("hosszu\na\nhosszu", "End", `${down} x2`, "Backspace");
  assert.equal(text(short), "hossz\na\nhossz");
  assert.equal(text(edit("ab\na", `${right} x9`, down, "Delete")), "\n");
  assert.equal(text(edit("ab", "Delete", `${right} x3`, `${left} x3`, "Backspace")), "b");
});

test("oszlopos beillesztés", () => {
  const editor = edit("1 a\n2 bb\n3 c", "ArrowRight", "ArrowRight", `${right} x2`, `${down} x2`);
  const clip = editor.cut();
  assert.equal(clip, "a\nbb\nc");
  press(editor, "Ctrl+Home");
  editor.paste(clip.replaceAll("\n", "\r\n")); // a Windows vágólapja átírja
  assert.equal(text(editor), "a 1 \nbb2 \nc 3 ");
  press(editor, "Ctrl+z");
  assert.equal(text(editor), "1 \n2 \n3 ");
  press(editor, "Ctrl+End");
  editor.paste(clip); // a fájl végén túl új sorok lesznek
  assert.equal(text(editor), "1 \n2 \n3 a\n  bb\n  c");
  press(editor, "!");
  assert.equal(text(editor), "1 \n2 \n3 a\n  bb\n  c!");
});

test("más szöveg beillesztése sima, oszlopok helyére oszlopos", () => {
  const editor = edit("ab\ncd");
  editor.paste("1\n2\n");
  assert.equal(text(editor), "1\n2\nab\ncd");
  press(editor, "Ctrl+Home", "ArrowDown", "ArrowDown", right, down);
  editor.paste("X\r\nY\r\nZ\r\n");
  assert.equal(text(editor), "1\n2\nXb\nYd\nZ");
  press(editor, "Ctrl+Home", down);
  editor.paste("=");
  assert.equal(text(editor), "=1\n=2\nXb\nYd\nZ");
  editor.selectAll();
  editor.copy(); // sima kijelölés: a beillesztése is az
  press(editor, "Ctrl+End");
  editor.paste("=1\n=2\nXb\nYd\nZ");
  assert.equal(text(editor), "=1\n=2\nXb\nYd\nZ=1\n=2\nXb\nYd\nZ");
});

test("tabulátor, emoji, felülírás", () => {
  const editor = edit("\tx\n        y\n😀😀z", "Ctrl+End", "Home", right, up);
  assert.equal(editor.selectedText, " \n😀");
  press(editor, "Delete");
  assert.equal(text(editor), "\tx\n       y\n😀z");
  press(editor, "Backspace");
  assert.equal(text(editor), "\tx\n       y\n😀z"); // a nulladik oszlop előtt nincs semmi
  press(editor, "ArrowRight", up, "Backspace"); // a felső sorban ez egy tabulátor belseje
  assert.equal(text(editor), "\tx\n      y\n😀z");
  assert.equal(text(edit("😀a\n😀b", "ArrowRight", down, "Backspace")), "a\nb");
  assert.equal(text(edit("abc\ndef", "Insert", down, "1", "2")), "12c\n12f");
  assert.equal(text(edit("\ta\n\tb", down, "Tab")), "\t\ta\n\t\tb");
});

test("ami nem oszlopos, az a kurzornál folytatódik", () => {
  assert.equal(text(edit("ab\ncd", right, down, "Enter")), "ab\nc\nd");
  assert.equal(text(edit("ab\ncd", right, down, "Ctrl+k")), "ab\nc");
  assert.equal(edit("ab\ncd", right, down, "Shift+ArrowRight").selectedText, "d");
  const editor = edit("ab\ncd", right, down);
  assert.ok(editor.find("b"));
  assert.equal(editor.selectedText, "b");
  assert.ok(!editor.key("Alt+Shift+F5"));
  assert.ok(!editor.key("Alt+x"));
});
