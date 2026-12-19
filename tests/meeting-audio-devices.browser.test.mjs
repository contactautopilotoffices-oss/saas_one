import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';
import { createServer } from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('video call device switching, presentation layout and guest admissions', async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { RoomContext } from '@livekit/components-react';
        import { Room, Track } from 'livekit-client';
        import { CallScreen } from './frontend/components/task-manager/meetings/CallScreen';

        const room = new Room();
        const switchDevice = room.switchActiveDevice.bind(room);
        room.switchActiveDevice = async (kind, id, exact) => {
          if (id === 'blocked') throw new Error('Output unavailable');
          return switchDevice(kind, id, exact);
        };
        window.room = room;
        const staff = location.search === '?staff';
        async function render() {
          if (staff) {
            await room.simulateParticipants({ participants: { count: 2, video: false }, publish: { audio: false, video: true } });
            room.localParticipant.setPermissions({ canPublishData: true });
            room.localParticipant.name = 'Sahil Gorde';
            room.remoteParticipants.values().next().value.name = 'Ananya Rao';
            room.localParticipant.getTrackPublication(Track.Source.Camera).source = Track.Source.ScreenShare;
          }
          createRoot(document.getElementById('root')).render(
          <RoomContext.Provider value={room}>
            <CallScreen title="Workspace review" connecting={false} isHost={staff} recordingProblem={null}
              admissionsUrl={staff ? '/join' : undefined} onEnd={() => { window.ended = true }} />
          </RoomContext.Provider>
          );
        }
        render();
      `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true, jsx: 'automatic', write: false, outfile: 'app.js', external: ['/call/*', '/guest-lobby/autopilot.png'],
    define: { 'process.env.NODE_ENV': '"production"', 'process.env': '{}' },
  });
  const css = await postcss([tailwind()]).process(readFileSync('app/globals.css', 'utf8'), { from: 'app/globals.css' });
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<!doctype html><style>${css.css}\n${bundle.outputFiles[1].text}</style>
      <div class="fixed inset-0 flex flex-col" id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
    browser = await chromium.launch({ executablePath });
    const page = await browser.newPage();
    await page.route('**/{call,guest-lobby}/*', route => route.fulfill({ path: 'public' + new URL(route.request().url()).pathname }));
    page.setDefaultTimeout(7_000);
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
    await page.addInitScript(() => {
      window.audioDevices = [
        { kind: 'audioinput', deviceId: 'default', label: 'Built-in microphone' },
        { kind: 'audioinput', deviceId: 'usb-mic', label: 'USB microphone' },
        { kind: 'videoinput', deviceId: 'built-in', label: 'Built-in camera' },
        { kind: 'videoinput', deviceId: 'usb-camera', label: 'USB camera' },
        { kind: 'audiooutput', deviceId: 'headphones', label: 'USB headphones' },
        { kind: 'audiooutput', deviceId: 'blocked', label: 'Unavailable speakers' },
      ];
      navigator.mediaDevices.enumerateDevices = async () => window.audioDevices;
      navigator.mediaDevices.getUserMedia = async () => { throw new Error('Unexpected permission prompt'); };
    });
    const url = `http://127.0.0.1:${server.address().port}`;
    await page.goto(url);
    const audioButton = page.getByRole('button', { name: 'Audio devices' });
    await audioButton.click();
    const dialog = page.getByRole('dialog', { name: 'Audio devices' });
    const mic = dialog.getByLabel('Microphone', { exact: true });
    const output = dialog.getByLabel('Speakers or headphones', { exact: true });
    await mic.selectOption('usb-mic');
    assert.equal(await page.evaluate(() => window.room.getActiveDevice('audioinput')), 'usb-mic');
    assert.equal(await page.getByRole('button', { name: 'Turn on microphone' }).isVisible(), true);
    const camera = dialog.getByLabel('Camera', { exact: true });
    await camera.selectOption('usb-camera');
    assert.equal(await page.evaluate(() => window.room.getActiveDevice('videoinput')), 'usb-camera');
    await camera.selectOption('default');
    assert.equal(await page.evaluate(() => window.room.getActiveDevice('videoinput')), 'built-in');
    assert.equal(await page.getByRole('button', { name: 'Turn on camera' }).isVisible(), true);
    await output.selectOption('headphones');
    assert.equal(await page.evaluate(() => window.room.getActiveDevice('audiooutput')), 'headphones');
    await output.selectOption('blocked');
    await dialog.getByRole('alert').getByText(/Could not switch/).waitFor();
    assert.equal(await output.inputValue(), 'headphones');
    await output.selectOption('default');
    assert.equal(await page.evaluate(() => window.room.getActiveDevice('audiooutput')), '');
    await page.evaluate(() => {
      window.audioDevices.push({ kind: 'audiooutput', deviceId: 'bluetooth', label: 'Bluetooth headset' });
      navigator.mediaDevices.dispatchEvent(new Event('devicechange'));
    });
    await output.getByRole('option', { name: 'Bluetooth headset' }).waitFor({ state: 'attached' });
    await page.keyboard.press('Escape');
    await dialog.waitFor({ state: 'hidden' });
    assert.equal(await audioButton.evaluate(button => button === document.activeElement), true);

    await page.addInitScript(() => { delete HTMLMediaElement.prototype.setSinkId; });
    await page.reload();
    await audioButton.click();
    await dialog.getByText('This browser uses the system default speakers or headphones.').waitFor();
    assert.equal(await mic.isEnabled(), true);
    assert.equal(await page.getByRole('button', { name: 'Raise hand' }).count(), 0);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      window.room.localParticipant.setScreenShareEnabled = async (enabled, capture, publish) => {
        window.shareOptions = { enabled, capture, publish };
      };
    });
    await page.getByRole('button', { name: 'Present now' }).click();
    const share = await page.evaluate(() => window.shareOptions);
    assert.equal(share.enabled, true);
    assert.deepEqual(share.capture.resolution, { width: 2560, height: 1440, frameRate: 30 });
    assert.equal(share.capture.contentHint, 'text');
    assert.equal(share.publish.screenShareEncoding.maxBitrate, 8_000_000);
    assert.equal(share.publish.screenShareEncoding.maxFramerate, 30);
    assert.equal(share.publish.degradationPreference, 'maintain-resolution');

    const waiting = ['Aarav Mehta', 'Nisha Patel', 'Rohan Kapoor'].map((name, i) => ({
      name, id: String(i), state: 'waiting', askedAt: new Date(Date.now() - 200000 + i * 7000).toISOString(),
    }));
    const decisions = [];
    await page.route('**/join', route => {
      if (route.request().method() === 'GET') return route.fulfill({ json: { success: true, guests: { list: waiting, path: '/guest/test' } } });
      const body = route.request().postDataJSON();
      decisions.push(body);
      const changed = body.guestIds ?? [body.guestId];
      for (const g of waiting) if (changed.includes(g.id)) g.state = body.decision === 'deny' ? 'denied' : 'admitted';
      return route.fulfill({ json: { success: true, changed } });
    });
    await page.goto(url + '?staff');
    const button = name => page.getByRole('button', { name, exact: true });
    await button('Show waiting list').waitFor();
    assert.ok(await page.getByRole('img', { name: 'Autopilot' }).evaluate(el =>
      getComputedStyle(el).backgroundImage.includes('/guest-lobby/autopilot.png')));
    await page.locator('.mc-strip .mc-thumbnail').nth(1).waitFor();
    for (const [width, height] of [[1917, 886], [1280, 586], [1024, 768], [768, 1024], [390, 844], [320, 568]]) {
      await page.setViewportSize({ width, height });
      await page.evaluate(() => document.fonts.ready);
      assert.ok(await page.locator('.mc-room').evaluate(el => el.scrollHeight === el.clientHeight && el.scrollWidth === el.clientWidth), String(width));
    }
    await page.setViewportSize({ width: 1917, height: 886 });
    const view = page.getByRole('region', { name: /Shared screen/ });
    const zoom = page.getByLabel('Zoom level', { exact: true });
    await page.waitForFunction(() => document.querySelector('.mc-presentation video')?.style.width);
    await view.hover();
    await button('Zoom in').click();
    assert.equal(await zoom.inputValue(), '110');
    await zoom.selectOption('200');
    const box = await view.boundingBox();
    const offset = () => view.evaluate(el => [el.scrollLeft, el.scrollTop]);
    const [x, y] = await offset();
    assert.ok(x > 0 && y > 0);
    await page.mouse.move(box.x + 200, box.y + 200);
    await page.mouse.down();
    await page.mouse.move(box.x + 100, box.y + 120, { steps: 4 });
    await page.mouse.up();
    assert.deepEqual(await offset(), [x + 100, y + 80]);
    await view.press('ArrowDown');
    await page.waitForFunction(top => document.querySelector('.mc-presentation').scrollTop > top, y + 80);
    await page.waitForFunction(() => getComputedStyle(document.querySelector('.mc-zoom')).opacity === '0');
    await view.press('0');
    assert.deepEqual(await offset(), [0, 0]);
    await view.press('+');
    assert.equal(await zoom.inputValue(), '110');
    await button('Zoom out').click();
    assert.equal(await zoom.inputValue(), '100');
    await zoom.selectOption('500');
    assert.ok(await button('Zoom in').isDisabled());
    await page.setViewportSize({ width: 390, height: 844 });
    await view.hover();
    assert.ok(await view.evaluate(el => el.scrollWidth > el.clientWidth && el.scrollHeight > el.clientHeight));
    await button('Fit to screen').click();
    await page.waitForFunction(() => {
      const el = document.querySelector('.mc-presentation');
      return el.scrollWidth === el.clientWidth && el.scrollHeight === el.clientHeight;
    });
    await page.setViewportSize({ width: 1917, height: 886 });
    await button('Show waiting list').click();
    await button('Collapse waiting list').waitFor();
    await page.keyboard.press('Escape');
    await button('Show waiting list').waitFor();
    await button('Show waiting list').click();
    await button('Let everyone in').click();
    await page.getByRole('dialog', { name: 'Let all 3 guests in?' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(decisions.length, 0);
    await button('Open People').click();
    await page.locator('.mc-panel').waitFor();
    assert.equal(await button('Let in').count(), 3);
    await button('Let everyone in').click();
    waiting.push({ ...waiting[0], id: '3', name: 'New arrival' });
    await button('Let all in').click();
    await page.getByText('New arrival', { exact: true }).waitFor();
    assert.deepEqual(decisions, [{ action: 'guest_admit_many', guestIds: ['0', '1', '2'] }]);
    await button('Close panel').click();
    await page.setViewportSize({ width: 390, height: 844 });
    await button('1 waiting, New arrival').click();
    await button('Decline').click();
    await page.getByRole('dialog').getByText('Decline', { exact: true }).click();
    await page.getByText('Declined New arrival').waitFor();
    assert.deepEqual(decisions[1], { action: 'guest_decide', guestId: '3', decision: 'deny' });
    await button('More options').click();
    await page.getByRole('menuitem', { name: 'End call for everyone' }).click();
    await button('Cancel').click();
    assert.equal(await page.evaluate(() => window.ended), undefined);
    await button('More options').click();
    await page.getByRole('menuitem', { name: 'End call for everyone' }).click();
    await button('End for everyone').click();
    assert.equal(await page.evaluate(() => window.ended), true);
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
