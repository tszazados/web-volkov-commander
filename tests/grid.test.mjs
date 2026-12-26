import test from "node:test";
import assert from "node:assert/strict";
import { DENSITIES, gridFor } from "../commander/js/grid.js";

const heightOf = (width) => Math.ceil(width * 2.32); // a Victor Mono aránya
const modes = [[160, "auto"], [80, 25], [160, 25]];
const screens = [[1280, 720], [1366, 650], [1536, 730], [1600, 900], [1920, 950], [1920, 1080], [2560, 1300], [3840, 2100]];

test("every step of Shift+F11 has smaller letters and more of them", () => {
  for (const [width, height] of screens) {
    for (const [cols, rows] of modes) {
      const grids = DENSITIES.map((_, step) => gridFor(width, height, cols, rows, step, heightOf));
      const name = `${width}x${height}, ${cols}x${rows}: ${JSON.stringify(grids)}`;
      for (const grid of grids) {
        assert.equal(grid.cols % 2, 0, name);
        assert.ok(grid.cols * grid.cellW <= width, name);
      }
      if (rows === "auto" || grids[0].cellW > 6) {
        assert.ok(grids[1].cellW < grids[0].cellW && grids[2].cellW < grids[1].cellW, name);
        assert.ok(grids[1].cols > grids[0].cols && grids[2].cols > grids[1].cols, name);
        assert.ok(grids[1].rows > grids[0].rows && grids[2].rows > grids[1].rows, name);
      }
    }
  }
});

test("without it the columns are the ones asked for", () => {
  assert.deepEqual(gridFor(1920, 950, 160, "auto", 0, heightOf), { cellW: 12, cols: 160, rows: 33 });
  assert.deepEqual(gridFor(1920, 950, 80, 25, 0, heightOf), { cellW: 16, cols: 80, rows: 25 });
});
