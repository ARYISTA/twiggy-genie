// The address after # names the page, so Back and links work.
export const here = () => location.hash.replace(/^#\/?/, "");
/** @param {string} path */
export function go(path) {
  if (here() === path) return;
  location.hash = `#/${path}`;
}
// The home page has its own place. The app behind it stays as it is, so a running answer or an order is not disturbed.
export const home = /** @type {HTMLElement} */ (document.getElementById("home"));
export const isHome = () => !home.hidden;
