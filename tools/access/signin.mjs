// The sign-in window: a visible Chromium on Canto's saved browser profile, opened at one address, so the user
// can sign in to a site once and the browser connector keeps the session afterwards.
//
//   node signin.mjs <profile folder> <address> <playwright package folder>
//
// This script only opens the page and waits. It never reads or fills in any field, and it never looks at what
// the user types: the sign-in is entirely the user's. It ends when the user closes the window.

import { createRequire } from 'node:module';

const [profile, address, playwrightDir] = process.argv.slice(2);
if (!profile || !address || !playwrightDir) {
  console.error('Usage: node signin.mjs <profile folder> <address> <playwright package folder>');
  process.exit(2);
}
if (!/^https?:\/\//i.test(address)) {
  console.error('Only http and https addresses can be opened.');
  process.exit(2);
}

const { chromium } = createRequire(import.meta.url)(playwrightDir);
const context = await chromium.launchPersistentContext(profile, { headless: false, viewport: null });
const page = context.pages()[0] ?? await context.newPage();
await page.goto(address).catch(() => {}); // A page that does not load still leaves the window open for the user.
await new Promise((resolve) => context.on('close', resolve)); // The user closes the window.
process.exit(0);
