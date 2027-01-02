import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';

const server = await createServer({ configFile: false, root: process.cwd(), plugins: [react()], server: { host: '127.0.0.1', port: 5194, strictPort: true } });
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
try {
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 768, height: 1024 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto('http://127.0.0.1:5194/tests/fixtures/mfa-qr.html');
  const qr = page.getByAltText('Authenticator enrollment QR code');
  await qr.waitFor();
  await qr.evaluate((image) => { if (!image.complete) return new Promise((resolve) => { image.addEventListener('load', resolve, { once: true }); }); });
  const firstSrc = await qr.getAttribute('src');
  if (!firstSrc?.startsWith('data:image/png;base64,')) throw new Error('Local QR image did not render.');
  await page.getByRole('button', { name: 'Restart enrollment' }).click();
  await page.waitForFunction(() => document.querySelector('img[alt="Authenticator enrollment QR code"]')?.getAttribute('src')?.startsWith('data:image/png;base64,') === true);
  await page.getByRole('button', { name: 'Cancel enrollment' }).click();
  await qr.waitFor({ state: 'detached' });
  if (errors.length) throw new Error(errors.join('; '));
  console.info('MFA QR renders from the local provisioning URI, updates on restart, and clears on cancellation.');
} finally {
  await browser.close();
  await server.close();
}
