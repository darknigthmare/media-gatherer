const fs = require('node:fs');

function findBrowserBinary() {
  const candidates = [
    process.env.CHROME_BIN,
    process.env.BROWSER_BIN,
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
    'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser'
  ].filter(Boolean);
  const binary = candidates.find(bin => fs.existsSync(bin) && fs.statSync(bin).isFile());
  if (!binary) throw new Error('Chrome, Chromium ou Edge requis. Définissez CHROME_BIN avec le chemin du navigateur.');
  return binary;
}

module.exports = findBrowserBinary;
