import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';

test('guest preview, slideshow, waiting and withdrawal on desktop and mobile', async () => {
    const { outputFiles } = await build({
        stdin: { loader: 'tsx', resolveDir: process.cwd(), contents: `
            import { createRoot } from 'react-dom/client';
            import GuestCall from './frontend/components/task-manager/meetings/GuestCall';
            import LobbySettings from './frontend/components/dashboard/LobbySettings';
            createRoot(document.getElementById('root')).render(location.pathname === '/settings' ? <LobbySettings /> : <GuestCall token="fixture" />);` },
        bundle: true, write: false, outfile: 'app.js', external: ['/call/*', '/guest-lobby/autopilot.png'], jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
    });
    const css = await postcss([tailwind()]).process(await readFile('app/globals.css', 'utf8'), { from: 'app/globals.css' });
    const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH,
        args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
    try {
        const page = await browser.newPage();
        page.setDefaultTimeout(6000);
        const actions = [], errors = [];
        let images = [];
        page.on('pageerror', e => { console.error(e); errors.push(e.message); });
        await page.route('**/*', route => {
            const req = route.request();
            const path = new URL(req.url()).pathname;
            if (path.startsWith('/guest-lobby/')) return route.fulfill({ path: 'public' + path });
            if (path === '/api/task-manager/meetings/lobby') {
                if (req.method() === 'POST') images.push({ name: 'photo.webp', url: '/guest-lobby/lounge.webp' });
                if (req.method() === 'DELETE') images = [];
                return route.fulfill({ json: { images } });
            }
            if (path.startsWith('/api/public/meetings/')) {
                if (req.method() === 'POST') actions.push(req.postDataJSON());
                return route.fulfill({ json: { success: true, ready: true, guestId: 'id', key: 'key', state: 'waiting', open: true,
                    meeting: { title: 'Workspace review and quarterly planning for the operations team', scheduledFor: '2026-12-19T05:00:00Z', hostName: 'Sahil Gorde', open: true } } });
            }
            if (path === '/app.js') return route.fulfill({ contentType: 'application/javascript', body: outputFiles[0].text });
            return route.fulfill({ contentType: 'text/html', body: `<style>${css.css}\n${outputFiles[1].text}</style><div id="root"></div><script src="/app.js"></script>` });
        });
        const button = name => page.getByRole('button', { name, exact: true });
        async function checkDesktopFit() {
            for (const [width, height] of [[1280, 586], [1024, 480], [800, 500], [960, 420], [1366, 640], [1440, 768], [1920, 880], [2560, 1440]]) {
                await page.setViewportSize({ width, height });
                const fits = await page.evaluate(() => {
                    const root = document.documentElement;
                    return root.scrollHeight <= innerHeight && root.scrollWidth <= innerWidth &&
                        ['.gl-info h1', '.gl-info > div', '.gl-card', '.gl-preview', '.gl-caption'].every(selector => {
                            const rect = document.querySelector(selector).getBoundingClientRect();
                            return rect.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight;
                        });
                });
                assert.ok(fits, `Lobby must fit at ${width} × ${height}`);
            }
        }
        await page.goto('http://localhost/guest/fixture');
        await button('Pause slideshow').click();
        await page.locator('video').waitFor();
        await page.getByLabel('Your name').fill('Aarav Mehta');
        await checkDesktopFit();
        for (const [width, height] of [[1672, 941], [1280, 586], [1024, 480], [390, 844], [320, 700]]) {
            await page.setViewportSize({ width, height });
            const card = page.locator('.gl-card');
            const layout = () => card.evaluate(el => [el.offsetTop, el.offsetLeft, el.offsetWidth, el.offsetHeight]);
            const before = await layout();
            await button('Device settings').click();
            await page.getByRole('combobox', { name: 'Camera' }).waitFor();
            assert.deepEqual(await layout(), before);
            if (width >= 700) {
                const menu = await page.locator('.gl-settings').boundingBox();
                const join = await button('Ask to join').boundingBox();
                assert.ok(menu.y + menu.height <= join.y, 'Device settings must leave the join button visible');
            }
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
            await page.keyboard.press('Escape');
        }
        await button('Test speaker').click();
        await button('Stop test').click();
        await button('Camera').click();
        await page.getByText('AM', { exact: true }).waitFor();
        await button('Ask to join').click();
        await button('Cancel request').waitFor();
        await checkDesktopFit();
        await button('Play slideshow').click();
        await page.locator('img[src$="boardroom.webp"]').waitFor({ timeout: 7000 });
        await page.reload();
        await page.getByText('AM', { exact: true }).waitFor();
        assert.equal(await button('Camera').getAttribute('aria-pressed'), 'false');
        await button('Cancel request').click();
        await button('Ask to join').waitFor();
        assert.deepEqual(actions[0], { action: 'ask', name: 'Aarav Mehta', consent: true });
        assert.deepEqual(actions.at(-1), { action: 'cancel', guestId: 'id', key: 'key' });

        await page.goto('http://localhost/settings');
        await button('Add photos').waitFor();
        await page.locator('input[type=file]').setInputFiles('public/guest-lobby/lounge.webp');
        await button('Remove photo 1').waitFor();
        await button('Preview lobby').click();
        await page.locator('.gl-backdrop img[src$="lounge.webp"]').waitFor();
        await checkDesktopFit();
        assert.equal(await button('Pause slideshow').count(), 0);
        await button('Exit preview').click();
        page.once('dialog', dialog => dialog.accept());
        await button('Remove photo 1').click();
        await page.getByText('The default office slideshow is active.').waitFor();
        assert.deepEqual(errors, []);
    } finally { await browser.close(); }
});
