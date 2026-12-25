// @ts-check
/*
 * A Commander saját fájljainak címe. Az egyfájlos változatban a ?f= után jönnek (commander.php?f=js/main.js), mert ezt
 * minden webszerver átadja a PHP-nak; a külön fájlok a lap mellett vannak.
 */

/** @param {string} path */
export const fileURL = (path) => new URL((document.documentElement.dataset.files ?? "") + path, document.baseURI).href;

/** @param {string} [query] az api.php paraméterei a címben */
export function apiURL(query) {
  const url = fileURL("api.php");
  return query ? url + (url.includes("?") ? "&" : "?") + query : url;
}

/** Az egyfájlos változat-e: annak saját belépése van. */
export const isSingle = () => document.documentElement.dataset.files !== undefined;
