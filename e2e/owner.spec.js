// An owner's first session, start to finish. The tests run in order against
// one install, the way a person would use it.
const { test, expect } = require('@playwright/test');
const { signIn, expectAccessible, THEME_MODES, useTheme } = require('./helpers');

test.describe.configure({ mode: 'serial' });

test('a wrong password is refused, and the sign-in page is accessible', async ({ page }) => {
  await page.goto('/');
  await expect(page).toHaveTitle(/Sign in/);
  await expectAccessible(page, 'sign in');
  await page.getByLabel('Username').fill('owner');
  await page.getByLabel('Password').fill('not-the-password');
  await page.getByRole('button', { name: 'Sign In' }).click();
  await expect(page.getByText(/invalid|incorrect|wrong/i)).toBeVisible();
});

test('first run offers a sample truck, which fills the dashboard', async ({ page }) => {
  await signIn(page);
  await expect(page.getByRole('button', { name: 'Look around with a sample truck' })).toBeVisible();
  await expectAccessible(page, 'first run');
  await page.getByRole('button', { name: 'Look around with a sample truck' }).click();
  await expect(page.getByRole('heading', { name: 'Sample Raptor' })).toBeVisible();
  await expect(page.getByText('This is a sample truck.')).toBeVisible();
  await expect(page.getByText(/Roof Bar draws more than any AUX switch/)).toBeVisible();
  await expectAccessible(page, 'dashboard');
});

test('a fill-up logged from Quick Add shows in the fuel log', async ({ page }) => {
  await signIn(page);
  await page.goto('/quick');
  await page.getByLabel(/^Odometer/).fill('40000');
  await page.getByLabel(/^Gallons/).fill('24.5');
  await page.getByLabel('$/gal').fill('3.599');
  await page.getByRole('button', { name: 'Log Fill-up' }).click();
  await expect(page.getByText(/Logged|Saved/i)).toBeVisible();
  await page.goto('/fuel');
  await expect(page.getByText('40,000 mi').first()).toBeVisible();
  await expectAccessible(page, 'fuel log');
});

test('a fill-up logged with no signal waits on the phone, then syncs once', async ({ page, context }) => {
  await signIn(page);
  await page.goto('/quick');
  // Let the service worker take control, so the next load can come from its cache.
  await page.evaluate(() => navigator.serviceWorker.ready);
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Quick Add' })).toBeVisible();

  await context.setOffline(true);
  // Opening the app with no signal lands in the app, not on the sign-in page.
  await page.goto('/quick');
  await expect(page.getByRole('heading', { name: 'Quick Add' })).toBeVisible();
  await expect(page.getByText('Offline. Showing what this phone last loaded.')).toBeVisible();

  await page.getByLabel(/^Odometer/).fill('41000');
  await page.getByLabel(/^Gallons/).fill('22.5');
  await page.getByLabel('$/gal').fill('3.499');
  await page.getByRole('button', { name: 'Log Fill-up' }).click();
  await expect(page.getByText('Saved on this phone, will sync.')).toBeVisible();
  const pending = page.getByRole('region', { name: 'Not synced yet' });
  await expect(pending.getByText(/Fill-up · 41,000 mi/)).toBeVisible();
  await expect(page.getByRole('link', { name: /1 entry not synced/ })).toBeVisible();
  await page.getByRole('button', { name: 'Capture', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Take Photo' })).toBeDisabled();
  await expectAccessible(page, 'quick add (offline, pending)');

  await context.setOffline(false);
  // Fire every replay trigger at once; the queue and the server must still add one row.
  await page.evaluate(() => {
    window.dispatchEvent(new Event('online'));
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText(/Synced 1 entry/)).toBeVisible();
  await expect(pending).toHaveCount(0);

  const [truck] = await (await page.request.get('/api/user-vehicles')).json();
  const { entries } = await (await page.request.get(`/api/fuel?vehicle_id=${truck.id}`)).json();
  expect(entries.filter(e => e.odometer === 41000)).toHaveLength(1);
  await page.goto('/fuel');
  await expect(page.getByText('41,000 mi').first()).toBeVisible();
});

test('a new mod on an AUX switch appears on the AUX panel', async ({ page }) => {
  await signIn(page);
  await page.goto('/mods/new');
  await page.getByLabel('Part Name *').fill('E2E Chase Light');
  await page.getByLabel('Status').selectOption('Installed');
  await page.getByRole('button', { name: 'Assign an AUX Switch' }).click();
  await page.locator('#mod-detail-switch-0').selectOption('1');
  await page.locator('#mod-detail-switch-label-0').fill('Chase');
  await page.getByLabel(/Amp Draw/).fill('3');
  await page.getByRole('button', { name: 'Add Mod' }).click();
  await page.goto('/aux');
  await expect(page.getByText('E2E Chase Light').first()).toBeVisible();
  await expectAccessible(page, 'AUX panel');
});

test('a deleted record can be brought back with Undo', async ({ page }) => {
  await signIn(page);
  await page.goto('/fuel');
  const rows = page.getByRole('button', { name: 'Delete fill-up' });
  // count() doesn't wait; let the list load before taking it.
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  await rows.first().click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Cancel' })).toBeFocused();
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(rows).toHaveCount(before - 1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(rows).toHaveCount(before);
});

test('Escape closes a dialog and returns focus to what opened it', async ({ page }) => {
  await signIn(page);
  await page.goto('/fuel');
  const del = page.getByRole('button', { name: 'Delete fill-up' }).first();
  await del.focus();
  await page.keyboard.press('Enter');
  const cancel = page.getByRole('dialog').getByRole('button', { name: 'Cancel' });
  // The dialog moves focus to Cancel as it opens; Tab before that lands elsewhere.
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(cancel).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(del).toBeFocused();
});

test('switching to metric converts what the owner sees, and back', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings');
  await page.getByRole('button', { name: 'Metric' }).click();
  await page.getByRole('button', { name: 'Convert and save' }).click();
  await expect(page.getByText(/Units saved/)).toBeVisible();
  await page.goto('/fuel');
  await expect(page.getByText('64,374 km').first()).toBeVisible();
  await page.goto('/settings');
  await page.getByRole('button', { name: 'US' }).click();
  await page.getByRole('button', { name: 'Convert and save' }).click();
  await expect(page.getByText(/Units saved/)).toBeVisible();
  await page.goto('/fuel');
  await expect(page.getByText('40,000 mi').first()).toBeVisible();
});

test('the vehicle history report downloads as a PDF', async ({ page }) => {
  await signIn(page);
  await page.goto('/reports');
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download vehicle history' }).click(),
  ]);
  expect(download.suggestedFilename()).toMatch(/history.*\.pdf$/);
  await expectAccessible(page, 'reports');
});

// The contrast check runs on every theme, in each mode it offers.
for (const [theme, dark] of THEME_MODES) {
  const mode = dark ? 'dark' : 'light';
  test(`every main page passes the accessibility check in ${theme} (${mode})`, async ({ page }) => {
    await signIn(page);
    await useTheme(page, theme, dark);
    for (const path of ['/', '/aux', '/fuel', '/maintenance', '/mods', '/garage', '/settings', '/settings/backups']) {
      await page.goto(path);
      await page.locator('main h1').first().waitFor();
      await expect(page.locator('html')).toHaveAttribute('data-theme', theme);
      await expect(page.locator('html')).toHaveClass(dark ? /\bdark\b/ : /^(?!.*\bdark\b)/);
      await expectAccessible(page, `${path} (${theme}, ${mode})`);
    }
    // The sidebar's theme picker, open.
    await page.goto('/');
    const picker = page.getByRole('button', { name: 'Theme' }).first();
    await picker.click();
    await expect(picker).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByRole('button', { name: 'Baja Light' }).first()).toHaveAttribute('aria-pressed', String(theme === 'baja-light'));
    await expectAccessible(page, `theme picker (${theme}, ${mode})`);
  });
}

test('a Baja theme hides the dark-mode toggle and colors the browser toolbar', async ({ page }) => {
  await signIn(page);
  await useTheme(page, 'baja-light', true);
  // Baja Light stays light even when dark mode was on before.
  await expect(page.locator('html')).not.toHaveClass(/\bdark\b/);
  await expect(page.getByRole('button', { name: /Dark Mode|Light Mode/ })).toHaveCount(0);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', /^#f8fafd$/i);
  await page.getByRole('button', { name: 'Theme' }).first().click();
  await page.getByRole('button', { name: 'Baja Dark' }).first().click();
  await expect(page.locator('html')).toHaveClass(/\bdark\b/);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content', /^#1b1c1d$/i);
  // Back to the default for the tests that follow.
  await useTheme(page, 'ford-racing', false);
});

test('a Home Assistant token is shown once, then can be revoked', async ({ page }) => {
  await signIn(page);
  await page.goto('/settings/integrations');
  await page.getByRole('button', { name: 'Create Token' }).click();
  const value = page.getByLabel(/Token for/);
  await expect(value).toHaveValue(/^rt_/);
  await expectAccessible(page, 'integrations');
  await page.getByRole('button', { name: "I've saved it" }).click();
  await expect(page.getByLabel(/Token for/)).toHaveCount(0);
  await page.getByRole('button', { name: 'Revoke' }).click();
  await page.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByText(/never used · revoked/)).toBeVisible();
});

test('removing the sample truck returns to first run', async ({ page }) => {
  await signIn(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Remove sample truck' }).click();
  await expect(page.getByRole('button', { name: 'Look around with a sample truck' })).toBeVisible();
});
