// @ts-check
/**
 * Választható színek. A program a DOS színbájtjaival rajzol, és a háttér száma megmondja, mi az: 1 a panelek, a nézőke és a
 * szerkesztő, 3 a kurzor, a menü és az alsó sor, 4 a hibák ablaka. Egy színösszeállítás ezeket cseréli le; a szürke ablakok
 * és a parancsok kimenete mindig a régi.
 *
 * @typedef {{ paper: string, inks: Record<number, string> }} Tones az inks a betűszín DOS-os száma szerint
 * @typedef {{ id: string, name: string, papers: Record<number, Tones> }} Scheme
 */

/**
 * @param {string} id @param {string} name
 * @param {[paper: string, text: string, mark: string, dim: string]} panel mark: a kijelölt fájlok és a címek
 * @param {[paper: string, text: string, mark: string, bright: string]} bar
 * @param {string} [error]
 * @returns {Scheme}
 */
const scheme = (id, name, panel, bar, error = "#aa0000") => ({
  id, name, papers: {
    1: { paper: panel[0], inks: { 11: panel[1], 14: panel[2], 7: panel[3] } },
    3: { paper: bar[0], inks: { 0: bar[1], 14: bar[2], 15: bar[3] } },
    4: { paper: error, inks: {} },
  },
});

/** Az első az eredeti. */
export const SCHEMES = [
  /** @type {Scheme} */ ({ id: "blue", name: "Blue (original)", papers: {} }),
  scheme("navy", "Dark blue", ["#00003a", "#8ab8ff", "#ffff55", "#9a9ac0"], ["#4a80c0", "#000000", "#ffff80", "#ffffff"]),
  scheme("azure", "Azure", ["#00528a", "#dcf6ff", "#ffff55", "#a8cfe8"], ["#3a9cd0", "#000000", "#ffff80", "#ffffff"]),
  scheme("green", "Green", ["#004a1a", "#90ffa0", "#ffff55", "#98c098"], ["#2f9a50", "#000000", "#ffff70", "#ffffff"]),
  scheme("red", "Red", ["#8c0000", "#ffd0c0", "#ffff55", "#e0a0a0"], ["#d86c78", "#000000", "#ffff80", "#ffffff"], "#3c0000"),
  scheme("burgundy", "Burgundy", ["#4a0018", "#ffb8c8", "#ffff55", "#c090a0"], ["#c05a78", "#000000", "#ffff80", "#ffffff"]),
  scheme("purple", "Purple", ["#34085e", "#dcbcff", "#ffff55", "#ac98c0"], ["#9a70d0", "#000000", "#ffff80", "#ffffff"]),
  scheme("gold", "Gold", ["#4c3700", "#ffdf80", "#80ffff", "#c4b080"], ["#b08428", "#000000", "#ffff80", "#ffffff"]),
  scheme("silver", "Silver", ["#b8bcc4", "#10204a", "#900000", "#485060"], ["#46566e", "#c8d0dc", "#ffe860", "#ffffff"]),
  scheme("black", "Black", ["#000000", "#b8c4c4", "#ffff55", "#8c8c8c"], ["#6c8c8c", "#000000", "#ffff80", "#ffffff"]),
];
