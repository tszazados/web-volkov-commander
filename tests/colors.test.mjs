import assert from "node:assert/strict";
import test from "node:test";
import { SCHEMES } from "../commander/js/colors.js";

const light = (css) => [1, 3, 5].map((at) => parseInt(css.slice(at, at + 2), 16) / 255)
  .map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
  .reduce((sum, part, i) => sum + part * [0.2126, 0.7152, 0.0722][i], 0);
const contrast = (a, b) => { const [x, y] = [light(a), light(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05); };
const apart = (a, b) => Math.max(...[1, 3, 5].map((at) => Math.abs(parseInt(a.slice(at, at + 2), 16) - parseInt(b.slice(at, at + 2), 16))));

test("minden színösszeállítás olvasható", () => {
  assert.equal(new Set(SCHEMES.map(({ id }) => id)).size, SCHEMES.length);
  for (const { id, papers } of SCHEMES.slice(1)) {
    const [panel, bar] = [papers[1], papers[3]];
    for (const [ink, least] of [[11, 7], [14, 4.5], [7, 4]]) assert.ok(contrast(panel.paper, panel.inks[ink]) >= least, `${id} panel ${ink}: ${contrast(panel.paper, panel.inks[ink])}`);
    // Az eredeti cián sávon a fehér 2,9, a sárga 2,6: ennél egyik se legyen rosszabb.
    for (const [ink, least] of [[0, 4.5], [15, 2.8], [14, 2.6]]) assert.ok(contrast(bar.paper, bar.inks[ink]) >= least, `${id} bar ${ink}: ${contrast(bar.paper, bar.inks[ink])}`);
    assert.ok(contrast(panel.paper, bar.paper) >= 2, `${id} cursor: ${contrast(panel.paper, bar.paper)}`); // a kurzor sora kitűnik
    assert.ok(apart(panel.inks[11], panel.inks[14]) >= 60, `${id}: a kijelölt fájl nem különbözik`);
    // A forráskódok és a fájlnevek színei: olvashatók, és egymástól is különböznek.
    const code = [11, 7, 10, 13, 15, 14, 6].map((ink) => panel.inks[ink]);
    code.forEach((ink, i) => {
      if (i > 1) assert.ok(contrast(panel.paper, ink) >= 4.5, `${id} code ${ink}: ${contrast(panel.paper, ink)}`);
      for (const other of code.slice(i + 1)) assert.ok(apart(ink, other) >= 40, `${id}: ${ink} és ${other} túl hasonló`);
    });
    assert.ok(contrast(papers[4].paper, "#ffffff") >= 7, id);
  }
});
