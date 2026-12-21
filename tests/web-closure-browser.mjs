// Reuse the real invitation, password, TOTP and tenant provisioning fixture.
// No synthetic sessions, permission aliases or production database access.
process.env.SV_TEST_WEB_CLOSURE = '1';
await import('./invitation-browser-acceptance.mjs');
