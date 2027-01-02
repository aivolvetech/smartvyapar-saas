import assert from 'node:assert/strict';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';
import { chromium } from 'playwright';

const server = await createServer({
  configFile: false,
  root: process.cwd(),
  plugins: [react()],
  server: { host: '127.0.0.1', port: 5193, strictPort: true }
});
const browser = await chromium.launch({ headless: true, executablePath: process.env.CHROMIUM_EXECUTABLE_PATH || undefined });
const pageErrors = [];
const consoleErrors = [];
const VIEWPORTS = [
  { name: '1920x1080', width: 1920, height: 1080 },
  { name: '1440x900', width: 1440, height: 900 },
  { name: '1366x768', width: 1366, height: 768 },
  { name: '1024x768', width: 1024, height: 768 },
  { name: '768x1024', width: 768, height: 1024 },
  { name: '390x844', width: 390, height: 844 }
];
try {
  await server.listen();
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }));
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // 1. Compact VyaparAiDrawer with legacy/BI payload missing `.steps` and `.navigationLinks`
  await page.goto('http://127.0.0.1:5193/tests/fixtures/unified-vyapar-ai.html?drawer=1');
  await page.getByLabel('Your question').fill('Drawer legacy response');
  await page.getByRole('button', { name: 'Ask Vyapar AI', exact: true }).click();
  await page.getByText('Synthetic server response for: Drawer legacy response', { exact: true }).waitFor();
  await page.getByText('Review setup readiness', { exact: true }).waitFor();
  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(overflow, false, `Compact drawer horizontal overflow at ${vp.name}`);
  }

  // 2. Expanded UnifiedVyaparAiWorkspace: legacy partial, guidance, clarification, BI, action & workflow confirmations
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('http://127.0.0.1:5193/tests/fixtures/unified-vyapar-ai.html');

  await page.getByLabel('Message Vyapar AI').fill('Legacy response');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Synthetic server response for: Legacy response', { exact: true }).last().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('How do I start?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Synthetic server response for: How do I start?', { exact: true }).last().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('Clarify report');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Please clarify which report or action you want.', { exact: true }).first().waitFor();
  await page.getByRole('button', { name: 'Show today KPI', exact: true }).first().click();
  await page.getByText('₹24,500 INR', { exact: false }).first().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('Create product');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm and execute', exact: true }).last().click();
  await page.getByText('Executed successfully', { exact: false }).first().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('Show workflow plan');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByRole('button', { name: 'Confirm workflow', exact: true }).last().click();
  await page.getByText('Workflow completed', { exact: false }).first().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('Diagnose error');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('[VERIFIED] No active Warehouse configured', { exact: true }).first().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('Show recommendations');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('[WARNING] 3 low-stock items detected', { exact: true }).first().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('What is our policy?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('Wholesale Credit SOP (v2)', { exact: true }).first().waitFor();

  await page.getByLabel('Message Vyapar AI').fill('Is e-invoice supported?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.getByText('GST E-Invoice Boundary', { exact: true }).first().waitFor();

  for (const vp of VIEWPORTS) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 2);
    assert.equal(overflow, false, `Unified AI workspace horizontal overflow at ${vp.name}`);
  }

  assert.deepEqual(pageErrors, [], `Unexpected page errors: ${pageErrors.join('; ')}`);
  assert.deepEqual(consoleErrors, [], `Unexpected console errors: ${consoleErrors.join('; ')}`);
  console.info('Compact AI drawer + Unified AI legacy/guidance/clarification/BI/action/workflow 6-viewport browser checks passed.');
} finally {
  await browser.close();
  await server.close();
}
