// Applies the saved theme before React mounts, so the page never flashes the
// wrong colors. Loaded as a blocking script from index.html; kept as a file
// rather than inline so the Content-Security-Policy can stay script-src 'self'.
(function () {
  // Theme id -> forced mode ('light', 'dark', or null when the owner's toggle
  // decides). A copy of client/src/lib/themes.js, which this plain script
  // can't import; the smoke test checks the two match.
  var THEMES = {
    'ford-racing': null,
    'fordraptorforum': 'dark',
    'raptor-assault': null,
    'baja-light': 'light',
    'baja-dark': 'dark'
  };
  var root = document.documentElement;
  var t = 'ford-racing';
  var pref = false;
  try {
    t = localStorage.getItem('theme') || t;
    pref = localStorage.getItem('darkMode') === 'true';
  } catch (e) { /* storage blocked */ }
  if (!Object.prototype.hasOwnProperty.call(THEMES, t)) t = 'ford-racing';
  var forced = THEMES[t];
  root.dataset.theme = t;
  if (forced === 'dark' || (forced !== 'light' && pref)) root.classList.add('dark');
  // The browser's toolbar color comes from the theme's stylesheet. The built
  // app's stylesheet loads before this script runs; in development it may not
  // have yet, and the app sets the color once it starts.
  var color = getComputedStyle(root).getPropertyValue('--rl-theme-color').trim();
  var meta = document.querySelector('meta[name="theme-color"]');
  if (color && meta) meta.setAttribute('content', color);
})();
