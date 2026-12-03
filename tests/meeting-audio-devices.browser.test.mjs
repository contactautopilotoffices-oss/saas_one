import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { createServer } from 'node:http';
import test from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright';

test('video call switches audio devices without unmuting the microphone', async () => {
  const bundle = await build({
    stdin: {
      contents: `
        import { createRoot } from 'react-dom/client';
        import { RoomContext } from '@livekit/components-react';
        import { Room } from 'livekit-client';
        import { CallScreen } from './frontend/components/task-manager/meetings/CallScreen';

        const room = new Room();
        const switchDevice = room.switchActiveDevice.bind(room);
        room.switchActiveDevice = async (kind, id, exact) => {
          if (id === 'blocked') throw new Error('Output unavailable');
          return switchDevice(kind, id, exact);
        };
        window.room = room;
        createRoot(document.getElementById('root')).render(
          <RoomContext.Provider value={room}>
            <CallScreen title="Interview" connecting={false} isHost={false} recordingProblem={null} />
          </RoomContext.Provider>
        );
      `,
      loader: 'tsx',
      resolveDir: process.cwd(),
    },
    bundle: true, jsx: 'automatic', write: false,
  });
  const server = createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end(`<div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
  });
  let browser;
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE
      || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync);
    browser = await chromium.launch({ executablePath });
    const page = await browser.newPage();
    page.setDefaultTimeout(7_000);
    const errors = [];
    page.on('pageerror', error => { errors.push(error.message); console.error(error.stack); });
    await page.addInitScript(() => {
      window.audioDevices = [
        { kind: 'audioinput', deviceId: 'default', label: 'Built-in microphone' },
        { kind: 'audioinput', deviceId: 'usb-mic', label: 'USB microphone' },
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
    assert.deepEqual(errors, []);
  } finally {
    await browser?.close();
    await new Promise(resolve => server.close(resolve));
  }
});
