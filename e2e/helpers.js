const { expect } = require('@playwright/test');
const AxeBuilder = require('@axe-core/playwright').default;

const OWNER = { username: 'owner', password: 'e2e-password-long-enough' };

async function signIn(page) {
  await page.goto('/');
  // isVisible() doesn't wait. Sign-in, first run, and the app all render a
  // <main> once the session check is done, so wait for that first.
  await page.locator('main').first().waitFor();
  if (await page.getByLabel('Username').isVisible()) {
    await page.getByLabel('Username').fill(OWNER.username);
    await page.getByLabel('Password').fill(OWNER.password);
    await page.getByRole('button', { name: 'Sign In' }).click();
  }
}

/** WCAG 2.1 AA, as the Phase 7 audit ran it. Fails with the rule and the elements. */
async function expectAccessible(page, label) {
  // Let transitions finish so contrast is measured on final colors.
  await page.addStyleTag({ content: '*,*::before,*::after{transition:none!important;animation:none!important}' });
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa']).analyze();
  const problems = results.violations.map(v => `${v.id}: ${v.nodes.slice(0, 3).map(n => n.target.join(' ')).join(' | ')}`);
  expect(problems, `accessibility problems on ${label}`).toEqual([]);
}

/**
 * Every theme and mode the owner can pick: forced themes once, the others in
 * light and dark. Kept in step with client/src/lib/themes.js.
 */
const THEME_MODES = [
  ['ford-racing', false], ['ford-racing', true],
  ['fordraptorforum', true],
  ['raptor-assault', false], ['raptor-assault', true],
  ['baja-light', false],
  ['baja-dark', true],
];

/** Pick a theme the way the app stores it, then reload so it applies from the first paint. */
async function useTheme(page, theme, dark) {
  await page.evaluate(([t, d]) => { localStorage.setItem('theme', t); localStorage.setItem('darkMode', String(d)); }, [theme, dark]);
  await page.reload();
  await page.locator('main').first().waitFor();
}

module.exports = { OWNER, signIn, expectAccessible, THEME_MODES, useTheme };
