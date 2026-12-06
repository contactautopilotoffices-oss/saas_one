import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

export async function verifyDirectorVendor(browser, port, folder) {
  if (folder) await mkdir(folder, { recursive: true });
  const base = 'http://127.0.0.1:' + port,
    now = Date.now(),
    day = (n) => new Date(now + n * 86400000).toISOString();
  const scope = { department: 'Operations', property: 'SS Plaza' },
    finance = { department: 'Finance', property: 'West Campus' };
  const hrReview = { level: 'hr_head', action: 'approved', by_name: 'Aditi Rao', created_at: day(-3) };
  const report = {
    holidays: [],
    inbox: [
      {
        ...scope,
        hrReview,
        id: 'offer-a',
        kind: 'Offer',
        title: 'Facility Manager',
        owner: 'Mira Rao',
        amount: 900000,
        limit: 800000,
        since: day(-3),
        reason: 'Offer above the approved band',
      },
      {
        ...finance,
        hrReview,
        id: 'request-b',
        kind: 'Request',
        title: 'Financial Analyst',
        owner: 'Dev Shah',
        amount: 750000,
        limit: 1000000,
        since: day(-1),
        reason: 'Outside the headcount plan',
      },
    ],
    positions: [
      'Facility Manager',
      'Financial Analyst',
      'Site Supervisor',
      'Operations Analyst',
      'Workplace Lead',
      'Accountant',
    ].map((title, i) => ({
      ...(i % 3 === 1 ? finance : scope),
      id: 'p' + i,
      title,
      target: 21,
      opened: day(-5 - i * 7),
    })),
    offers: [0, 1, 2, 3, 4, 5].map((i) => ({
      ...scope,
      id: 'o' + i,
      title: 'Facility Manager',
      status: ['released', 'accepted', 'joined'][i % 3],
      released_at: day(-i * 8 - 4),
      response_at: i % 3 ? day(-i * 8 - 2) : null,
      joined_at: i % 3 === 2 ? day(-i + 2) : null,
      joining_date: day(1 + i).slice(0, 10),
    })),
    plan: [
      { ...scope, in_plan: true, total: 6 },
      { ...scope, in_plan: false, total: 2 },
      { ...finance, in_plan: true, total: 3 },
    ],
    pipeline: ['Sourcing', 'Screening', 'Interviews', 'Offer'].map((stage, i) => ({
      ...scope,
      stage,
      total: [27, 19, 12, 4][i],
    })),
    waits: [
      {
        ...scope,
        id: 'w',
        title: 'Site Supervisor',
        owner: 'Ria Shah',
        task: 'Interview feedback',
        since: day(-4),
      },
    ],
    events: [
      { ...finance, title: 'Financial Analyst', event: 'submitted', actor: 'Dev Shah', at: day(-1) },
      { ...scope, title: 'Operations Analyst', event: 'approved', actor: 'Mira Rao', at: day(-2) },
    ],
  };
  const jobs = [
    {
      ...scope,
      id: 'job-a',
      agency: 'Meridian Talent',
      title: 'Facility Manager',
      location: 'Bengaluru',
      open: true,
      jd: 'Lead workplace operations at SS Plaza. Coordinate building services, guide the site team and oversee preventive maintenance.\\n\\nExperience with multi-site operations, vendor coordination and service reporting is required.'.replaceAll(
        '\\n',
        '\n',
      ),
      submissions: [
        { id: 'a', name: 'Asha Rao', stage: 'Interview scheduled', at: day(-5) },
        { id: 'b', name: 'Dev Kulkarni', stage: 'Screening pending', at: day(-2) },
      ],
    },
    {
      ...finance,
      id: 'job-b',
      agency: 'Meridian Talent',
      title: 'Financial Analyst',
      location: 'Mumbai',
      open: true,
      jd: 'Prepare monthly financial reports.',
      submissions: [],
    },
  ];
  for (const width of [1440, 390]) {
    const page = await browser.newPage({
      viewport: { width, height: width === 390 ? 844 : 1000 },
      reducedMotion: 'reduce',
    });
    page.setDefaultTimeout(12000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let signedIn = false;
    await page.route('**/api/**', async (route) => {
      const p = new URL(route.request().url());
      let json = {};
      if (p.pathname === '/api/recruitment/access')
        json = { hr: false, director: true, reports: true, requests: true };
      if (p.pathname === '/api/recruitment/director') json = report;
      if (p.pathname === '/api/recruitment-vendor') {
        if (!signedIn) return route.fulfill({ status: 401, json: { error: 'Sign in.' } });
        if (route.request().method() === 'POST') return route.fulfill({ json: { ok: true } });
        json = { email: 'agency@example.test', jobs };
      }
      return route.fulfill({ json });
    });
    if (width === 1440) {
      await page.goto(base + '/login');
      const signInLogo = page.getByRole('img', { name: 'Autopilot Logo' });
      await signInLogo.evaluate((img) => img.decode());
      assert.match(decodeURIComponent(await signInLogo.getAttribute('src')), /\/autopilot-logo-new\.png/);
      await page.waitForFunction(
        () => Number(getComputedStyle(document.querySelector('.enterprise-card')).opacity) >= 0.99,
      );
      if (folder) await page.screenshot({ path: resolve(folder, 'director-login.png') });
    }
    await page.goto(base + '/test-org/recruitment?view=director');
    await page.getByRole('heading', { level: 1, name: 'Overview', exact: true }).waitFor();
    assert.equal(
      await page.getByRole('button', { name: 'Overview', exact: true }).getAttribute('aria-current'),
      'page',
    );
    const logo = page
      .getByRole('navigation', { name: 'Recruitment sections' })
      .getByRole('img', { name: 'Autopilot' });
    await logo.evaluate((img) => img.decode());
    const logoBox = await logo.boundingBox();
    assert.ok(logoBox && logoBox.width <= 160 && logoBox.height <= 45);
    assert.equal(await logo.getAttribute('src'), '/autopilot-logo-new.png');
    await page.getByRole('heading', { name: 'Waiting for my approval' }).waitFor();
    if (folder)
      await page.screenshot({
        path: resolve(folder, width === 390 ? 'director-mobile.png' : 'director-dashboard.png'),
      });
    await page.getByLabel('Department', { exact: true }).selectOption('Finance');
    assert.equal(await page.getByRole('button', { name: 'Review Facility Manager' }).count(), 0);
    await page.getByRole('button', { name: 'Review Financial Analyst' }).waitFor();
    await page.getByRole('button', { name: /Open roles/ }).click();
    await page.getByRole('dialog').waitFor();
    await page.keyboard.press('Escape');
    await page.goto(base + '/recruitment-vendor');
    await page.getByRole('heading', { name: 'Vendor sign-in' }).waitFor();
    if (folder && width === 1440) await page.screenshot({ path: resolve(folder, 'vendor-login.png') });
    signedIn = true;
    await page.reload();
    await page.getByRole('heading', { name: 'Shared roles' }).waitFor();
    if (folder)
      await page.screenshot({
        path: resolve(folder, width === 390 ? 'vendor-mobile.png' : 'vendor-portal.png'),
      });
    await page.getByRole('button', { name: 'Submit candidate' }).click();
    const form = page.getByRole('dialog');
    await form.getByLabel('Candidate name').fill('Sam Patel');
    await form.getByLabel('Candidate email').fill('sam@example.test');
    await form.getByLabel(/Résumé/).setInputFiles({
      name: 'resume.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-fixture'),
    });
    await form.getByRole('checkbox').check();
    if (folder && width === 1440) await page.screenshot({ path: resolve(folder, 'vendor-submit.png') });
    await form.getByRole('button', { name: 'Submit candidate' }).click();
    await page.getByRole('status').filter({ hasText: 'Candidate submitted' }).waitFor();
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
    assert.deepEqual(errors, []);
    await page.close();
  }
}
