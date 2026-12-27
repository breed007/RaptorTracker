#!/usr/bin/env node
// Retake the README and landing-page screenshots from the sample truck, so
// they never show anyone's real records. Run: npm run screenshots
// (needs `npx playwright install chromium` once).
const { spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('@playwright/test');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'screenshots');
const PORT = 3620;
const BASE = `http://127.0.0.1:${PORT}`;
const data = fs.mkdtempSync(path.join(os.tmpdir(), 'raptortracker-shots-'));

// theme: a theme id from client/src/lib/themes.js; the default is Ford Racing.
const SHOTS = [
  { file: 'dashboard.png', path: '/' },
  { file: 'aux-panel.png', path: '/aux' },
  { file: 'fuel-log.png', path: '/fuel' },
  { file: 'maintenance.png', path: '/maintenance' },
  { file: 'reports.png', path: '/reports' },
  { file: 'baja-light.png', path: '/', theme: 'baja-light' },
  { file: 'baja-dark.png', path: '/fuel', theme: 'baja-dark' },
  { file: 'integrations.png', path: '/settings/integrations', theme: 'baja-light', scrollToBottom: true },
];

const setTheme = (page, theme) => page.evaluate(t => {
  localStorage.setItem('theme', t || 'ford-racing');
  localStorage.setItem('darkMode', 'false');
}, theme);

const hideSampleBanner = page => page.evaluate(() => document.querySelectorAll('main .border-l-raptor-accent')
  .forEach(el => { if (/sample truck/i.test(el.textContent)) el.remove() }));

// The hero image: the Baja Light dashboard in a browser window, with the
// offline Quick Add on a phone in front of it.
async function composeMockup(browser) {
  const img = f => `data:image/png;base64,${fs.readFileSync(path.join(OUT, f)).toString('base64')}`;
  const html = `<!doctype html><html><head><style>
    html,body{margin:0}
    body{width:1600px;height:1000px;background:linear-gradient(135deg,#0b1f3a 0%,#003478 55%,#1a3d6e 100%);position:relative;overflow:hidden;font-family:sans-serif}
    .glow{position:absolute;right:-180px;bottom:-220px;width:720px;height:720px;border-radius:50%;background:radial-gradient(circle,rgba(255,107,0,.45),rgba(255,107,0,0) 65%)}
    .win{position:absolute;left:50px;top:90px;width:1150px;border-radius:14px;overflow:hidden;background:#fff;box-shadow:0 30px 80px rgba(0,0,0,.45)}
    .bar{height:38px;background:#e9eef6;display:flex;align-items:center;gap:8px;padding:0 16px}
    .dot{width:12px;height:12px;border-radius:50%}
    .url{margin-left:18px;flex:1;height:22px;border-radius:11px;background:#fff;color:#5f6368;font-size:13px;line-height:22px;padding-left:14px}
    .win img{display:block;width:100%}
    .phone{position:absolute;left:1150px;top:140px;width:330px;padding:12px;border-radius:52px;background:#111;box-shadow:0 30px 80px rgba(0,0,0,.55),inset 0 0 0 2px #333}
    .phone img{display:block;width:100%;border-radius:40px}
  </style></head><body><div class="glow"></div>
    <div class="win"><div class="bar"><span class="dot" style="background:#ff5f57"></span><span class="dot" style="background:#febc2e"></span><span class="dot" style="background:#28c840"></span><span class="url">raptortracker.local</span></div><img src="${img('baja-light.png')}"></div>
    <div class="phone"><img src="${img('quick-add-offline.png')}"></div>
  </body></html>`;
  const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1.5 });
  await page.setContent(html, { waitUntil: 'load' });
  await page.screenshot({ path: path.join(OUT, 'mockup.png') });
  await page.close();
}

(async () => {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: ROOT, stdio: 'ignore',
    env: { ...process.env, PORT: String(PORT), DATA_DIR: data, UPLOAD_DIR: path.join(data, 'uploads'), NODE_ENV: 'test',
      ADMIN_USERNAME: 'owner', ADMIN_PASSWORD: 'screenshots-password', SESSION_SECRET: 'screenshots-'.padEnd(48, 'x'), UPDATE_CHECK: 'false' },
  });
  try {
    let up = false;
    for (let i = 0; i < 120 && !up; i++) {
      try { up = (await fetch(`${BASE}/api/health`)).ok; } catch (_) { /* not listening yet */ }
      if (!up) await new Promise(r => setTimeout(r, 250));
    }
    if (!up) throw new Error(`the server did not answer on ${BASE} within 30 seconds`);
    const browser = await chromium.launch();
    const page = await browser.newPage({ viewport: { width: 1280, height: 820 }, deviceScaleFactor: 1.5, colorScheme: 'light' });
    await page.goto(BASE);
    await page.getByLabel('Username').fill('owner');
    await page.getByLabel('Password').fill('screenshots-password');
    await page.getByRole('button', { name: 'Sign In' }).click();
    await page.getByRole('button', { name: 'Look around with a sample truck' }).click();
    await page.getByRole('heading', { name: 'Sample Raptor' }).waitFor();
    // The sample banner explains itself in the app; in a screenshot it's noise.
    const noMotion = '*,*::before,*::after{transition:none!important;animation:none!important}';

    // A Home Assistant token that has sent a reading, for the Integrations shot.
    const { token } = await (await page.request.post(`${BASE}/api/api-tokens`, {
      data: { name: 'Home Assistant', scopes: ['readings:write', 'status:read'] },
    })).json();
    const [truck] = await (await page.request.get(`${BASE}/api/user-vehicles`)).json();
    await fetch(`${BASE}/api/ingest/odometer`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ odometer: truck.current_mileage + 42, source: 'home-assistant' }),
    });

    for (const s of SHOTS) {
      await setTheme(page, s.theme);
      await page.goto(BASE + s.path);
      await page.waitForLoadState('networkidle');
      await page.addStyleTag({ content: noMotion });
      await hideSampleBanner(page);
      await page.waitForTimeout(600); // charts finish drawing
      if (s.scrollToBottom) await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await page.screenshot({ path: path.join(OUT, s.file) });
      console.log('saved', s.file);
    }

    // Quick Add on a phone with no signal: a fill-up waiting to sync.
    const phone = await browser.newContext({
      viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, isMobile: true, hasTouch: true,
      storageState: await page.context().storageState(),
    });
    const p = await phone.newPage();
    await p.goto(BASE);
    await setTheme(p, 'baja-dark');
    await p.goto(`${BASE}/quick`);
    await p.getByRole('heading', { name: 'Quick Add' }).waitFor();
    await p.addStyleTag({ content: noMotion });
    await phone.setOffline(true);
    await p.evaluate(() => window.dispatchEvent(new Event('offline')));
    await p.getByLabel(/^Odometer/).fill(String(truck.current_mileage + 310));
    await p.getByLabel(/^Gallons/).fill('24.6');
    await p.getByLabel('$/gal').fill('3.459');
    await p.getByLabel(/^Station/).fill('Maverik').catch(() => {});
    await p.getByRole('button', { name: 'Log Fill-up' }).click();
    await p.getByText('Saved on this phone, will sync.').waitFor();
    await p.screenshot({ path: path.join(OUT, 'quick-add-offline.png') });
    console.log('saved quick-add-offline.png');
    await phone.close();

    await composeMockup(browser);
    console.log('saved mockup.png');
    await browser.close();
  } finally {
    server.kill();
    fs.rmSync(data, { recursive: true, force: true });
  }
})().catch(e => { console.error(e); process.exit(1); });
