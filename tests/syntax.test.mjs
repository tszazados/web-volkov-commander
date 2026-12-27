import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { COMMENT, Highlighter, KEY, languageOf, NAME, NUMBER, scan, STRING, TEXT } from "../commander/js/syntax.js";

const ROOT = new URL("..", import.meta.url).pathname;
const NAMES = { [COMMENT]: "comment", [STRING]: "string", [NUMBER]: "number", [KEY]: "key", [NAME]: "name" };

/** A színes darabok, pl. "key:return"; az egymás mellettiek egyben. @param {string} path @param {string} text */
function pieces(path, text) {
  const lines = text.split("\n");
  let state = languageOf(path, lines[0]);
  const found = [];
  for (const line of lines) {
    let [last, end] = [TEXT, -1];
    state = scan(line, state, (from, to, kind) => {
      const words = line.slice(from, to);
      if (kind === TEXT || !words.trim()) return;
      if (kind === last && from === end) found[found.length - 1] += words;
      else found.push(`${NAMES[kind]}:${words.trimStart()}`);
      [last, end] = [kind, to];
    });
  }
  return { found: found.map((piece) => piece.trim()), depth: state.depth };
}
/** @param {string} path @param {string} text @param {string[]} wanted @param {number} [depth] a végén nyitva maradt módok */
function check(path, text, wanted, depth = 0) {
  const got = pieces(path, text);
  assert.deepEqual(got.found, wanted, text);
  assert.equal(got.depth, depth, `${text}: nem zárult le`);
}

test("a nyelvet a név vagy az első sor adja meg", () => {
  for (const path of ["a.php", "/x/B.HTML", "a.mjs", "a.ts", "composer.lock", "/etc/php.ini", "/home/x/.env", ".env.local", "/w/.htaccess", "docker-compose.yml", "/root/.bashrc", "C:\\x\\a.py", "a.xml", "a.scss"]) assert.ok(languageOf(path, ""), path);
  for (const path of ["a.txt", "README", "php", "a.php.bak", "a.docx", "a.log"]) assert.equal(languageOf(path, "hello"), null, path);
  const named = (/** @type {string} */ first) => languageOf("/usr/bin/tool", first)?.mode;
  assert.equal(named("#!/usr/bin/env python3"), languageOf("a.py", "")?.mode);
  assert.equal(named("#!/bin/sh -e"), languageOf("a.sh", "")?.mode);
  assert.equal(named("#!/usr/bin/env node"), languageOf("a.js", "")?.mode);
  assert.equal(named("<?php"), languageOf("a.php", "")?.mode);
  assert.equal(named("push"), undefined);
});

test("JavaScript", () => {
  check("a.js", "return a.delete / 2; // x", ["key:return", "number:2", "comment:// x"]);
  check("a.js", "const x = 'it\\'s' + \"a\" ;", ["key:const", "string:'it\\'s'", "string:\"a\""]);
  check("a.js", "`a ${b ? `c${{ d: 1 }}` : '`'} e`", ["string:`a", "string:`c", "number:1", "string:`", "string:'`'", "string:e`"]);
  check("a.js", "`a\n// b`\nif", ["string:`a", "string:// b`", "key:if"]);
  check("a.js", "x = /[/'\"]+/g; y = a / b / c; return /'/", ["string:/[/'\"]+/g", "key:return", "string:/'/"]);
  check("a.js", "`<?php '` if", ["string:`<?php '`", "key:if"]); // PHP csak HTML-ben kezdődik
  check("a.js", "/* a\n'b */ null", ["comment:/* a", "comment:'b */", "number:null"]);
});

test("PHP, HTML és ami benne van", () => {
  check("a.php", "<b title='<?= $x ?>'>it's</b><?php // vége ?><i>", ["key:<b", "name:title", "string:'", "key:<?=", "name:$x", "key:?>", "string:'", "key:>", "key:</b><?php", "comment:// vége", "key:?><i>"]);
  check("a.php", "<?php\n$q = \"SELECT\n it's $id\"; $a->list; #[Attr]", ["key:<?php", "name:$q", "string:\"SELECT", "string:it's", "name:$id", "string:\"", "name:$a"], 1);
  check("a.php", "<?php\nf(<<<'X'\n don't \"\n X, TRUE);", ["key:<?php", "key:<<<'X'", "string:don't \"", "key:X", "number:TRUE"], 1);
  check("a.html", "<script>if (a) '</b>'</script><!-- 'x\n --><style>a:hover{color:#fff}</style>it's", [
    "key:<script>if", "string:'</b>'", "key:</script>", "comment:<!-- 'x", "comment:-->", "key:<style>", "name:color", "number:#fff", "key:</style>"]);
  check("a.xml", "<?xml version='1.0'?>\n<a:b c=\"d\n e\"/>&amp;", ["comment:<?xml version='1.0'?>", "key:<a:b", "name:c", "string:\"d", "string:e\"", "key:/>", "number:&amp;"]);
});

test("a többi nyelv", () => {
  check("a.json", '{"a": "b", "c": [-1.5, true]}', ['name:"a"', 'string:"b"', 'name:"c"', "number:-1.5", "number:true"]);
  check("a.css", "a:hover, #b1 { margin: 0 -2px !important; --x: url(//y) }", ["name:margin", "number:0", "number:-2px", "key:!important", "name:--x", "string:url(//y)"]);
  check("a.sql", "SELECT `a` FROM b -- it's\nWHERE c = 'x''y\nz' AND 1", ["key:SELECT", "name:`a`", "key:FROM", "comment:-- it's", "key:WHERE", "string:'x''y", "string:z'", "key:AND", "number:1"]);
  check("a.sh", "a=\"$(echo \"b ${c:-\"d\"}\")\" # it's\ncat <<EOF; exit 1\ndon't $x\nEOF\nfi", [
    "name:a", 'string:"', 'string:"b', "name:${c:-", 'string:"d"', "name:}", 'string:"', 'string:"', "comment:# it's", "key:<<EOF", "key:exit", "number:1", "string:don't", "name:$x", "key:EOF", "key:fi"]);
  check("a.sh", "echo it\\'s a#b $# ${#x} if", ["name:$#", "name:${#x}", "key:if"]);
  check("a.py", "@x.y\ndef f(self): '''a\n# b''' # c", ["name:@x.y", "key:def", "number:self", "string:'''a", "string:# b'''", "comment:# c"]);
  check("a.ini", "[a b]\n; c\nd.e = 12 ; f\ng = \"h\" on", ["key:[a b]", "comment:; c", "name:d.e", "number:12", "comment:; f", "name:g", 'string:"h"', "number:on"]);
  check("a.yml", "a b: don't # c\n- d: 'e' \n  - 12\nurl: http://x#y", ["name:a b", "comment:# c", "name:- d", "string:'e'", "number:12", "name:url"]);
});

test("a saját forráskódunk végén minden lezárul", () => {
  const files = ["commander", "tools", "tests", "demo", ".github"].flatMap((folder) => readdirSync(ROOT + folder, { recursive: true }).map((name) => `${folder}/${name}`))
    .filter((name) => /\.(js|mjs|php|sh|css|html|yml|json)$/.test(name) && !name.includes("/pdf/"));
  assert.ok(files.length > 100);
  for (const name of files) {
    const text = readFileSync(ROOT + name, "utf8");
    const { depth } = pieces(name, text);
    assert.equal(depth, name.endsWith(".php") && !/\?>\s*$/.test(text) ? 1 : 0, name); // a PHP a végéig PHP marad
  }
});

test("a szerkesztőben a változás utáni sorok színe is követi a szöveget", () => {
  const lines = ["a", "b", "if"];
  const painter = new Highlighter(languageOf("a.js", ""));
  assert.deepEqual([...painter.kinds(lines, 2)], [KEY, KEY]);
  lines[0] = "/* a";
  painter.changed(0);
  assert.deepEqual([...painter.kinds(lines, 2)], [COMMENT, COMMENT]);
  lines.splice(1, 1, "*/");
  painter.changed(1);
  assert.deepEqual([...painter.kinds(lines, 2)], [KEY, KEY]);
});

test("a túl hosszú sor sima marad, és nem lassít", () => {
  const start = performance.now();
  for (const [path, unit] of [["a.js", "/[a"], ["a.css", "a:"], ["a.sh", "${"], ["a.html", "<a "], ["a.yml", "a b:"], ["a.ini", " "]]) {
    scan(unit.repeat(Math.floor(4900 / unit.length)), languageOf(path, ""), () => {});
    const first = languageOf(path, "");
    assert.equal(scan(unit.repeat(100_000), first, () => assert.fail("kiszínezte")), first);
  }
  assert.ok(performance.now() - start < 1500);
});
