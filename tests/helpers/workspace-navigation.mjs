/** Navigate through the existing screen search, independent of submenu expansion. */
export async function navigateWorkspace(page, label) {
  const search = page.getByRole('textbox', { name: 'Global search', exact: true });
  if (label === 'Administration' || label === 'Client Setup') {
    await page.getByRole('button', { name: 'Open Setup', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Setup Home', exact: true }).click();
    return;
  }
  await search.fill(label);
  await page
    .locator('.rdms-search-results')
    .getByRole('button', { name: label, exact: true })
    .click();
}
