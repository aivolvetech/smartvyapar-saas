import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';

const clientUrl = process.env.CLIENT_URL ?? 'http://127.0.0.1:5173';
const adminUrl = process.env.ADMIN_URL ?? 'http://127.0.0.1:5174';
const outDir = path.resolve(process.env.SCREENSHOT_DIR ?? 'docs/evidence/qa-browser-audit');
fs.mkdirSync(outDir, { recursive: true });

const viewports = [
  { name: 'desktop-1920', width: 1920, height: 1080 },
  { name: 'laptop-1366', width: 1366, height: 768 },
  { name: 'tablet-768', width: 768, height: 1024 },
  { name: 'mobile-390', width: 390, height: 844 }
];

const executablePath = process.env.CHROMIUM_EXECUTABLE_PATH || undefined;
const browser = await chromium.launch({ headless: true, executablePath });

try {
  const results = [];
  for (const target of [
    { label: 'client-portal', url: clientUrl },
    { label: 'platform-admin', url: adminUrl }
  ]) {
    for (const vp of viewports) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      const consoleErrors = [];
      const pageErrors = [];
      const serverErrors = [];
      page.on('console', (msg) => {
        if (msg.type() === 'error') consoleErrors.push(msg.text());
      });
      page.on('pageerror', (err) => pageErrors.push(err.message));
      page.on('response', (res) => {
        if (res.status() >= 500) serverErrors.push(`${res.status()} ${res.url()}`);
      });

      try {
        await page.goto(target.url, { waitUntil: 'networkidle', timeout: 30_000 });
        const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
        const shotPath = path.join(outDir, `${target.label}-${vp.name}.png`);
        await page.screenshot({ path: shotPath, fullPage: false });
        results.push({
          target: target.label,
          viewport: vp.name,
          status: 'OK',
          overflow,
          consoleErrors: consoleErrors.length,
          pageErrors: pageErrors.length,
          serverErrors: serverErrors.length
        });
      } catch (err) {
        results.push({
          target: target.label,
          viewport: vp.name,
          status: 'UNREACHABLE_OR_ERROR',
          error: err instanceof Error ? err.message : String(err)
        });
      } finally {
        await context.close();
      }
    }
  }
  console.info(JSON.stringify({ results }, null, 2));
} finally {
  await browser.close();
}
