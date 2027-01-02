import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { after, before, test } from "node:test";
import { skip, start } from "./browser.mjs";

/** @type {Awaited<ReturnType<typeof start>>} */
let t;
before(async () => {
  if (skip) return;
  t = await start();
  writeFileSync(`${t.files}/pages.pdf`, makePdf(5));
});
after(() => t?.stop());

/** Minden oldalon a száma. @param {number} pages */
function makePdf(pages) {
  const objects = ["<< /Type /Catalog /Pages 2 0 R >>", "", "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"];
  const kids = Array.from({ length: pages }, (_, i) => {
    const text = `BT /F1 90 Tf 60 500 Td (Page ${i + 1}) Tj ET`;
    objects.push(`<< /Length ${text.length} >>\nstream\n${text}\nendstream`);
    return `${objects.push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${objects.length} 0 R /Resources << /Font << /F1 3 0 R >> >> >>`)} 0 R`;
  });
  objects[1] = `<< /Type /Pages /Count ${pages} /Kids [${kids.join(" ")}] >>`;
  let out = "%PDF-1.4\n";
  const places = objects.map((object, i) => {
    const at = out.length;
    out += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(at).padStart(10, "0")} 00000 n \n`;
  });
  return `${out}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${places.join("")}trailer << /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${out.length}\n%%EOF\n`;
}

/** @param {number} x @param {number} y a képernyő cellája @param {number} deltaY */
async function wheel(x, y, deltaY) {
  const at = await t.run(`const { screen } = await import("./app.js"); const { left, top } = screen.cellBox(args[0], args[1], 1, 1); return { x: left + 2, y: top + 2 }`, x, y);
  await t.page("Input.dispatchMouseEvent", { type: "mouseWheel", ...at, deltaX: 0, deltaY });
}

/** @type {[key: string, page: number][]} */
const moves = [["PageDown", 2], ["ArrowRight", 3], [" ", 4], ["PageUp", 3], ["ArrowLeft", 2], ["End", 5], ["PageDown", 5], ["Home", 1]];

test("F3 turns the pages of a PDF", { skip }, async () => {
  await t.open();
  await t.press("End", "F3");
  await t.see("Page 1 of 5");
  for (const [key, page] of moves) {
    await t.press(key);
    await t.see(`Page ${page} of 5`);
  }
  await wheel(20, 10, 120);
  await t.see("Page 2 of 5");
  await t.press("Escape");
  assert.deepEqual(t.errors, []);
});

test("the quick view turns them too", { skip }, async () => {
  await t.open();
  await t.press("End", "Ctrl+q");
  await t.see("Page 1 of 5");
  await wheel(100, 10, 120); // az egérhez nem kell átmenni oda
  await t.see("Page 2 of 5");
  await wheel(100, 10, -120);
  await t.see("Page 1 of 5");
  await t.press("Tab");
  for (const [key, page] of moves) {
    await t.press(key);
    await t.see(`Page ${page} of 5`);
  }
  await t.press("PageDown", "PageDown", "PageDown");
  await t.see("Page 4 of 5");
  assert.match(await t.run(`return document.getElementById("picture").src`), /^blob:/);
  await t.press("Tab", "Home"); // a .. mappán nincs mit lapozni
  await t.see("Parent directory");
  await t.press("End");
  await t.see("Page 1 of 5");
  assert.deepEqual(t.errors, []);
});
