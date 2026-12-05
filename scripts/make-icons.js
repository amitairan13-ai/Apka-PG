// Renders apps/web/public/icon.svg to the PNG app icons. Run after changing the logo:
//   node scripts/make-icons.js
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const PUB = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../apps/web/public');
const svg = await readFile(path.join(PUB, 'icon.svg'), 'utf8');
const browser = await chromium.launch();
const page = await browser.newPage();
const shots = [
  ['icon-192.png', 192, 0, 'transparent'],
  ['icon-512.png', 512, 0, 'transparent'],
  ['apple-touch-icon.png', 180, 0.1, '#111'],
  ['icon-maskable-512.png', 512, 0.2, '#111'], // safe zone: logo inside the middle 80 %
];
for (const [file, size, pad, bg] of shots) {
  await page.setViewportSize({ width: size, height: size });
  const inner = Math.round(size * (1 - pad * 2));
  await page.setContent(
    `<body style="margin:0;display:grid;place-items:center;width:${size}px;height:${size}px;background:${bg}">` +
      `<div style="width:${inner}px;height:${inner}px">${svg.replace('<svg', '<svg width="100%" height="100%"')}</div></body>`,
  );
  await page.screenshot({ path: path.join(PUB, file), omitBackground: bg === 'transparent' });
}
await browser.close();
console.log('icons written to', PUB);
