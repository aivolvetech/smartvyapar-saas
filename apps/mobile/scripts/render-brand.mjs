import fs from 'node:fs/promises';
import { chromium } from 'playwright';

// Capture the unchanged, approved web logo for native platforms requiring a PNG splash asset.
// No generated illustration, external fonts, network assets or identity changes.
const svg = await fs.readFile(new URL('../assets/brand-logo.svg', import.meta.url), 'utf8');
const browser = await chromium.launch({
  headless: true,
  ...(process.env.CHROMIUM_EXECUTABLE_PATH
    ? { executablePath: process.env.CHROMIUM_EXECUTABLE_PATH }
    : {})
});
try {
  const page = await browser.newPage({
    viewport: { width: 520, height: 144 },
    deviceScaleFactor: 2
  });
  await page.route('**/*', (route) => route.abort());
  await page.setContent(
    `<html><head><style>html,body{margin:0;background:transparent}svg{display:block}</style></head><body>${svg}</body></html>`
  );
  await page
    .locator('svg')
    .screenshot({
      path: new URL('../assets/splash-logo.png', import.meta.url).pathname,
      omitBackground: true
    });
} finally {
  await browser.close();
}
