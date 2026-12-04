// Standalone post page: the dashboard's own blog renderer and chart cards,
// without the tab router, the trace viewer or the benchmark dashboard.
import { getJSON } from './data.js';
import { initCharts, onThemeChange } from './charts.js';
import { route as blogRoute } from './blog.js';

const boot = window.__AB_BOOT__;
const mq = window.matchMedia('(prefers-color-scheme: dark)');

function savedMode() {
  try {
    const saved = localStorage.getItem('ab-theme');
    return saved === 'light' || saved === 'dark' ? saved : null;
  } catch (e) {
    return null; // no storage here: the page follows the device
  }
}

// the mode the page shows: html[data-theme], which the page's first script
// and the night switch set; failing that the kept choice, then the device's
function currentMode() {
  const shown = document.documentElement.dataset.theme;
  if (shown === 'light' || shown === 'dark') return shown;
  return savedMode() || (mq.matches ? 'dark' : 'light');
}

function applyMode(mode) {
  document.documentElement.dataset.theme = mode;
  onThemeChange(mode);
}

async function main() {
  document.documentElement.dataset.theme = currentMode();
  const themes = await getJSON(boot.theme);
  initCharts(themes, currentMode());

  // The night switch is the site header's: its script flips html[data-theme],
  // keeps the choice under 'ab-theme' and fires 'themechange'; the charts follow.
  document.addEventListener('themechange', (e) => onThemeChange(e.detail.theme));
  mq.addEventListener('change', () => {
    if (!savedMode()) applyMode(mq.matches ? 'dark' : 'light');
  });

  await blogRoute(location.hash, boot, { draft: false });
}

main();
