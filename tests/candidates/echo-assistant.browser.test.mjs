import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import { readFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { build } from 'esbuild';
import { chromium } from 'playwright';
import postcss from 'postcss';
import tailwind from '@tailwindcss/postcss';

// The real HR sign-in page and Recruitment workspace with stubbed API responses and browser speech recognition.

/** Two seconds of silence, so "Speaking" is on screen long enough to assert. */
function silentWav(seconds = 2, rate = 8000) {
 const data = Buffer.alloc(seconds * rate, 128), head = Buffer.alloc(44);
 head.write('RIFF', 0); head.writeUInt32LE(36 + data.length, 4); head.write('WAVEfmt ', 8); head.writeUInt32LE(16, 16);
 head.writeUInt16LE(1, 20); head.writeUInt16LE(1, 22); head.writeUInt32LE(rate, 24); head.writeUInt32LE(rate, 28);
 head.writeUInt16LE(1, 32); head.writeUInt16LE(8, 34); head.write('data', 36); head.writeUInt32LE(data.length, 40);
 return Buffer.concat([head, data]);
}

test('ECHO: sign-in briefing, wake word, voice controls, manual recording and phone layout', { timeout: 180000 }, async () => {
 const root = process.cwd();
 const bundle = await build({
  stdin: { contents: `import React from 'react'; import {createRoot} from 'react-dom/client'; import Workspace from './frontend/components/recruitment/workspace/RecruitmentWorkspace'; import Landing from './app/(dashboard)/[orgId]/hr-tickets/page'; import Otto from './frontend/components/hr-assistant/HrAssistantBot'; import {ThemeProvider} from './frontend/context/ThemeContext'; const params=Promise.resolve({orgId:'test-org'}); createRoot(document.getElementById('root')).render(<ThemeProvider>{location.pathname.endsWith('hr-tickets') ? <Landing params={params}/> : <Workspace orgId="test-org"/>}<Otto/></ThemeProvider>);`, loader: 'tsx', resolveDir: root },
  bundle: true, write: false, format: 'iife', platform: 'browser', tsconfig: resolve('tsconfig.json'), define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
  plugins: [{ name: 'test-host', setup(b) {
   b.onResolve({ filter: /^(next\/navigation|next\/link|.*\/context\/AuthContext|.*\/layout\/DashboardSidebar|.*\/hr\/HRTicketsContent|\.\/HrAssistantChat)$/ }, args => ({ path: args.path, namespace: 'host' }));
   b.onLoad({ filter: /.*/, namespace: 'host' }, args => ({ loader: 'jsx', resolveDir: root, contents:
    args.path.includes('AuthContext') ? `export const useAuth=()=>({user:{id:'user',email:'recruiter@example.com',user_metadata:{full_name:'Aditi Rao',role:'hr'}},session:{access_token:'test.'+btoa(JSON.stringify({session_id:sessionStorage.getItem('test-login')||'login-one'}))+'.test'},membership:{all_org_memberships:[{org_id:'test-org',role:'hr'}]},loading:false});` :
    args.path.includes('DashboardSidebar') ? `export const HR_SIDEBAR_ROLES=['hr'];` :
    args.path.includes('HRTicketsContent') ? `import React from 'react'; export default function Tickets(){return <h1>HR Console</h1>}` :
    args.path.includes('HrAssistantChat') ? `export const claimHrChat=()=>{}; export const useHrChatPending=()=>false; export const HrAssistantChat=()=>null;` :
    args.path === 'next/link' ? `import React from 'react'; export default function Link(p){return <a {...p}/>}` :
    `import {useSyncExternalStore} from 'react'; const sub=f=>{addEventListener('popstate',f);return()=>removeEventListener('popstate',f)}; const replace=history.replaceState.bind(history); history.replaceState=(...args)=>{replace(...args);dispatchEvent(new PopStateEvent('popstate'))}; const router={replace(url){history.replaceState(null,'',url)},push(url){this.replace(url)}}; export const useRouter=()=>router; export const usePathname=()=>location.pathname; export const useSearchParams=()=>new URLSearchParams(useSyncExternalStore(sub,()=>location.search)); export const useParams=()=>({orgId:'test-org'});` }));
  } }],
 });
 const css = (await postcss([tailwind()]).process((await readFile('app/globals.css', 'utf8')).replace('@import "tailwindcss";', '@import "tailwindcss" source(none);\n@source "../frontend/components";'), { from: resolve('app/globals.css') })).css;
 const manrope = await readFile('public/fonts/manrope/Manrope-Variable.ttf');
 const server = createServer((req, res) => {
  if (req.url === '/fonts/manrope/Manrope-Variable.ttf') { res.setHeader('content-type', 'font/ttf'); res.end(manrope); return; }
  res.setHeader('content-type', 'text/html'); res.end(`<style>${css}</style><div id="root"></div><script>${bundle.outputFiles[0].text.replace(/<\/script/gi, '<\\/script')}</script>`);
 });
 await new Promise(done => server.listen(0, '127.0.0.1', done));
 const url = `http://127.0.0.1:${server.address().port}/11111111-1111-1111-1111-111111111111/recruitment`;
 const shots = process.env.ECHO_SCREENSHOTS;
 if (shots) await mkdir(shots, { recursive: true });

 const BRIEF = 'Good morning, Aditi. Your next interview is with Rahul Mehta in 25 minutes. 2 scorecards are still pending.';
 const route0 = { view: null, kind: null, name: null, useSelected: false, query: null };
 /** Stubs the API on a page and records what ECHO asked for. */
 async function stub(page) {
  const seen = { turns: [], speak: 0, speech: 0, records: 0, otto: 0 };
  await page.route('**/api/**', async route => {
   const req = route.request(), path = new URL(req.url()).pathname;
   const json = body => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
   if (path === '/api/hr-assistant') { seen.otto++; return json({ canUse: true }); }
   if (path === '/api/candidates/assistant/speak') { seen.speak++; return route.fulfill({ status: 200, contentType: 'audio/wav', body: silentWav() }); }
   if (path === '/api/candidates/assistant/speech') { seen.speech++; return json({ text: 'Show me the pending scorecards' }); }
   if (path === '/api/candidates/assistant') {
    const turn = req.postDataJSON(); seen.turns.push(turn);
    const reply = more => json({ sources: [], spokenSig: 'sig', ...more });
    if (turn.resume?.tool === 'brief') return reply({ tool: 'brief', display: BRIEF, spoken: 'Good morning, Aditi. Your next interview starts in 25 minutes.', links: [{ label: '1 to go today', nav: { view: 'interviews' } }, { label: '2 scorecards pending', nav: { view: 'scorecards' } }] });
    if (turn.resume?.useSelected) return reply({ tool: 'open_record', display: 'Opened the offers for Rahul Mehta.', spoken: 'Opened.', navigate: { view: 'offers' }, selection: turn.context });
    if (/rahul/i.test(turn.text)) return reply({ tool: 'open_record', display: '2 candidates match "Rahul". Which one?', spoken: '2 candidates match that name.', choices: ['Rahul Mehta', 'Rahul Verma'].map((label, i) => ({ label, detail: 'Facilities Manager', resume: { ...route0, tool: 'open_record', kind: 'candidate', useSelected: true }, context: { candidate: { applicationId: `1000000${i}-0000-4000-8000-000000000001`, name: label } } })) });
    return reply({ tool: 'open_view', display: '2 scorecards are pending.', spoken: '2 scorecards are pending.', sources: [{ kind: 'candidate', title: 'Rahul Mehta', detail: 'Round 1', open: { view: 'candidates', applicationId: 'app-1' } }] });
   }
   if (path === '/api/recruitment/access') return json({ hr: true, configure: true, reports: true, audit: true, requests: true });
   if (path === '/api/candidates/app-1') { seen.records++; return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'Test record not found' }) }); }
   return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Not part of this test.' }) });
  });
  return seen;
 }
 const chip = page => page.getByRole('complementary', { name: 'ECHO conversation' }).getByRole('status').first();

 let browser;
 try {
  browser = await chromium.launch({
   headless: true, args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required'],
   executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE || ['C:/Program Files/Google/Chrome/Application/chrome.exe', '/usr/bin/chromium'].find(existsSync),
  });

  // ---- Desktop ----
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const page = await context.newPage();
  page.setDefaultTimeout(10_000);
  const errors = []; page.on('pageerror', e => { errors.push(e.message); console.error(e.stack); });
  const seen = await stub(page);
  await page.goto(url);
  const strip = page.getByRole('region', { name: 'ECHO briefing' });
  await strip.getByText(BRIEF).waitFor();

  // The greeting is spoken once per sign-in and remembered across workspaces.
  await strip.getByText('Speaking').waitFor();
  assert.equal(seen.speak, 1);
  assert.deepEqual(seen.turns[seen.turns.length - 1].resume.tool, 'brief', 'the greeting names its tool, so no model call is needed');
  await strip.getByRole('button', { name: 'Stop' }).click();
  await strip.getByText('Ready').waitFor();
  if (shots) await page.screenshot({ path: resolve(shots, 'echo-strip-1440.png') });

  // Same sign-in: reload preserves the speech state while loading fresh facts.
  await page.reload();
  await strip.getByText(BRIEF).waitFor();
  await strip.getByRole('button', { name: 'Play briefing' }).waitFor();
  assert.equal(seen.speak, 1, 'the greeting is not spoken twice in a day');

  // Mute ECHO: replies stay on screen and nothing is requested from the voice.
  const muteEcho = strip.getByRole('button', { name: 'Mute ECHO' });
  await muteEcho.click();
  assert.equal(await muteEcho.getAttribute('aria-pressed'), 'true');
  await strip.getByText('ECHO muted').waitFor();
  await strip.getByRole('button', { name: 'Ask ECHO' }).click();
  const drawer = page.getByRole('complementary', { name: 'ECHO conversation' });
  const input = drawer.getByLabel('Type to ECHO');
  await input.waitFor();
  assert.ok(await input.evaluate(el => el === document.activeElement), 'the drawer opens with the text box focused');
  assert.equal(await drawer.evaluate(el => getComputedStyle(el).position), 'sticky', 'beside the page on a desktop');

  // Two people share a name: nothing opens until one is picked, and the pick sends a registered tool, not free text.
  await input.fill('open Rahul');
  await input.press('Enter');
  await drawer.getByText('2 candidates match "Rahul". Which one?').waitFor();
  assert.equal(new URL(page.url()).search, '');
  await drawer.getByRole('button', { name: /Rahul Mehta/ }).click();
  await drawer.getByText('Opened the offers for Rahul Mehta.').waitFor();
  const pick = seen.turns[seen.turns.length - 1];
  assert.equal(pick.resume.tool, 'open_record');
  assert.equal(pick.context.candidate.name, 'Rahul Mehta');
  assert.match(new URL(page.url()).search, /view=offers/);
  assert.equal(seen.speak, 1, 'muted: no speech was requested for either reply');
  // The strip belongs to Home; the open drawer stays while ECHO shows another screen.
  await strip.waitFor({ state: 'hidden' });
  await drawer.waitFor();

  // Unmuted, the next reply is spoken. Its source card opens the candidate through the existing profile panel.
  await drawer.getByRole('button', { name: 'Mute ECHO' }).click();
  await input.fill('show pending scorecards');
  await input.press('Enter');
  await drawer.getByText('2 scorecards are pending.').waitFor();
  await chip(page).getByText('Speaking').waitFor();
  assert.equal(seen.speak, 2);
  assert.equal(seen.turns[seen.turns.length - 1].context.candidate.name, 'Rahul Mehta', 'the selected person carries to the next turn');
  await drawer.getByRole('button', { name: /Rahul Mehta · Round 1/ }).click();
  await page.waitForTimeout(300);
  assert.equal(seen.records, 1);
  await page.locator('#recruitment-nav-home').click();
  await strip.getByText(BRIEF).waitFor();
  if (shots) await page.screenshot({ path: resolve(shots, 'echo-drawer-1440.png') });

  // Mute me: the talk button is off, typing still works.
  const muteMic = drawer.getByRole('button', { name: 'Mute my microphone' });
  const talk = drawer.getByRole('button', { name: 'Talk to ECHO' });
  await muteMic.click();
  assert.equal(await muteMic.getAttribute('aria-pressed'), 'true');
  assert.ok(await talk.isDisabled());
  await drawer.getByText('Unmute to talk').waitFor();
  await muteMic.click();

  // A spoken turn: tap, tap again to send, and the words go down the same path as typing.
  await talk.click();
  await chip(page).getByText('Listening').waitFor();
  await page.waitForTimeout(400);
  await drawer.getByRole('button', { name: 'Send what I said' }).click();
  await drawer.getByText('You · spoken').waitFor();
  await drawer.getByText('Show me the pending scorecards').waitFor();
  assert.equal(seen.speech, 1);
  assert.equal(seen.turns[seen.turns.length - 1].text, 'Show me the pending scorecards');

  // Muting myself while it listens drops the recording: nothing is sent.
  await drawer.getByRole('button', { name: 'Stop' }).click().catch(() => {});
  await talk.click();
  await chip(page).getByText('Listening').waitFor();
  await muteMic.click();
  await chip(page).getByText('Your mic is off').waitFor();
  await page.waitForTimeout(300);
  assert.equal(seen.speech, 1);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('echo:test-org:user')).micMuted), true, 'the mute is remembered for this person and organisation');

  // Escape closes the drawer and hands focus back.
  await input.press('Escape');
  await drawer.waitFor({ state: 'detached' });
  assert.ok(await strip.getByRole('button', { name: 'Ask ECHO' }).evaluate(el => el === document.activeElement));

  // A fresh sign-in and unrelated preference changes preserve ECHO's sound setting.
  const floatingMute = page.getByRole('group', { name: 'ECHO voice assistant' }).getByRole('button', { name: 'Mute ECHO' });
  await floatingMute.click();
  await strip.getByText('Text only', { exact: true }).waitFor();
  await page.getByRole('button', { name: 'Talk to ECHO', exact: true }).press('ArrowLeft');
  const beforeSignIn = seen.speak;
  await page.evaluate(() => sessionStorage.setItem('test-login', 'login-muted'));
  await page.goto(url.replace(/\/recruitment$/, '/hr-tickets'));
  await strip.getByText(BRIEF).waitFor();
  assert.equal(await muteEcho.getAttribute('aria-pressed'), 'true');
  assert.equal(seen.speak, beforeSignIn, 'the sign-in greeting remains silent');
  await page.goto(`${url}?view=offers`);
  await floatingMute.waitFor();
  assert.equal(await floatingMute.getAttribute('aria-pressed'), 'true');
  await floatingMute.click();
  await page.locator('#recruitment-nav-home').click();
  await strip.getByRole('button', { name: 'Play briefing' }).click();
  await strip.getByText('Speaking').waitFor();
  assert.equal(seen.speak, beforeSignIn + 1);
  await floatingMute.click();
  await strip.getByText('Text only', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  await context.close();

  // ---- Hands-free on the HR sign-in destination and Recruitment ----
  const voiceContext = await browser.newContext({ viewport: { width: 1440, height: 1000 }, reducedMotion: 'reduce' });
  const voice = await voiceContext.newPage();
  voice.setDefaultTimeout(10_000);
  const voiceErrors = []; voice.on('pageerror', e => voiceErrors.push(e.message));
  await voice.addInitScript(() => {
   let active = null;
   class LocalSpeech {
    processLocally = false;
    static async install(options) {
     window.installedSpeech = options;
     return true;
    }
    start() {
     if (!this.processLocally || !this.continuous || active) throw new Error('Expected a single on-device listener');
     active = this;
     this.onstart?.();
    }
    abort() { if (active === this) active = null; }
   }
   window.SpeechRecognition = LocalSpeech;
   window.sayToEcho = (words, isFinal = true) => active?.onresult?.({ resultIndex: 0, results: [{ isFinal, 0: { transcript: words } }] });
   window.echoListening = () => !!active;
   window.endRecognition = () => {
    const listener = active;
    active = null;
    listener?.onend?.();
   };
   window.setEchoVisibility = hidden => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: hidden });
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: hidden ? 'hidden' : 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
   };
   if (location.pathname.endsWith('hr-tickets')) {
    const play = HTMLMediaElement.prototype.play;
    let blocked = true;
    HTMLMediaElement.prototype.play = function () {
     if (blocked) { blocked = false; return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError')); }
     return play.call(this);
    };
   }
  });
  const voiceSeen = await stub(voice);
  await voice.goto(url.replace('/recruitment', '/hr-tickets'));
  const voiceStrip = voice.getByRole('region', { name: 'ECHO briefing' });
  await voiceStrip.getByText(BRIEF).waitFor();
  const otto = voice.getByRole('button', { name: 'Open Otto, the HR assistant' });
  await otto.waitFor();
  await voiceStrip.getByText(/browser paused the greeting/).waitFor();
  assert.equal(await voice.evaluate(() => window.echoListening()), false, 'the microphone opens only after opt-in');
  await voice.getByRole('heading', { name: 'HR Console' }).click();
  await voiceStrip.getByText('Speaking').waitFor();
  await voiceStrip.getByRole('button', { name: 'Stop' }).click();
  assert.equal(voiceSeen.speak, 1, 'the browser retries the prepared greeting on a trusted interaction');

  await voice.goto(url);
  await voiceStrip.getByText(BRIEF).waitFor();
  assert.equal(voiceSeen.speak, 1, 'opening Recruitment after HR sign-in does not replay the greeting');
  assert.equal(voiceSeen.otto, 1, 'Recruitment never asks the Otto service for access');
  assert.equal(await otto.count(), 0);
  await voice.evaluate(() => sessionStorage.setItem('test-login', 'login-two'));
  await voice.reload();
  await voiceStrip.getByText('Speaking').waitFor();
  assert.equal(voiceSeen.speak, 2, 'a fresh sign-in gets a new greeting on the same day');
  const handsFree = voiceStrip.getByRole('button', { name: 'Hands-free voice' });
  await handsFree.click();
  await voice.waitForFunction(() => window.echoListening());
  assert.equal(await voice.evaluate(() => window.installedSpeech.processLocally), true);
  await voice.evaluate(() => window.sayToEcho('stop'));
  await voiceStrip.getByText('Say “Hey Echo”').waitFor();
  const before = voiceSeen.turns.length;
  await voice.evaluate(() => {
   window.sayToEcho('ordinary background conversation');
   window.sayToEcho('Hey Echo show scorecards', false);
  });
  assert.equal(voiceSeen.turns.length, before);
  const voiceDrawer = voice.getByRole('complementary', { name: 'ECHO conversation' });
  assert.equal(await voiceDrawer.count(), 0);
  const widget = voice.getByRole('group', { name: 'ECHO voice assistant' });
  await voice.locator('#recruitment-nav-search').click();
  const widgetPosition = await widget.boundingBox();
  await widget.getByRole('button', { name: 'Talk to ECHO' }).click();
  await widget.getByText('Listening for your request').waitFor();
  assert.deepEqual(await widget.boundingBox(), widgetPosition, 'voice feedback stays anchored above the launcher');
  assert.equal(await voiceDrawer.count(), 0, 'tapping the widget starts voice without opening chat');
  await widget.getByRole('button', { name: 'Cancel ECHO listening' }).click();

  await voice.evaluate(() => window.sayToEcho('Hey Echo'));
  await widget.getByText('Listening for your request').waitFor();
  assert.equal(await voiceDrawer.count(), 0, 'a wake phrase starts listening without opening chat');
  assert.equal(voiceSeen.turns.length, before, 'the wake phrase alone does not send a turn');
  await voice.evaluate(() => window.sayToEcho('Show pending scorecards'));
  await widget.getByText('2 scorecards are pending.').waitFor();
  await widget.getByText('Speaking').waitFor();
  assert.equal(voiceSeen.turns.at(-1).text, 'Show pending scorecards');
  assert.equal(voiceSeen.speech, 0, 'on-device recognition sends no audio to the speech endpoint');
  await voice.evaluate(() => window.sayToEcho('please stay quiet'));
  await widget.getByText('ECHO muted').waitFor();
  await voice.evaluate(() => window.sayToEcho('Hey Echo, open Rahul'));
  await widget.getByText('2 candidates match "Rahul". Which one?').waitFor();
  assert.equal(voiceSeen.speak, 3, 'quiet mode suppresses the next spoken reply');
  await widget.getByRole('button', { name: /Rahul Mehta/ }).click();
  await widget.getByText('Opened the offers for Rahul Mehta.').waitFor();
  assert.match(new URL(voice.url()).search, /view=offers/);
  assert.equal(await voiceDrawer.count(), 0);

  await voice.evaluate(() => window.endRecognition());
  await voice.waitForFunction(() => window.echoListening());
  await voice.evaluate(() => window.setEchoVisibility(true));
  await voice.waitForFunction(() => !window.echoListening());
  await voice.evaluate(() => window.setEchoVisibility(false));
  await voice.waitForFunction(() => window.echoListening());
  await voice.evaluate(() => window.sayToEcho('Hey Echo, go to sleep'));
  await voice.waitForFunction(() => !window.echoListening());
  await voice.locator('#recruitment-nav-home').click();
  assert.equal(await handsFree.getAttribute('aria-pressed'), 'false');
  assert.equal(voiceSeen.turns.at(-1).resume.tool, 'open_record', 'voice controls were handled locally');
  assert.deepEqual(voiceErrors, []);
  await voiceContext.close();

  // ---- Phone, with the microphone refused ----
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  const small = await phone.newPage();
  small.setDefaultTimeout(10_000);
  const smallErrors = []; small.on('pageerror', e => smallErrors.push(e.message));
  await small.addInitScript(() => { navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')); });
  const smallSeen = await stub(small);
  await small.goto(url);
  const smallStrip = small.getByRole('region', { name: 'ECHO briefing' });
  await smallStrip.getByText(BRIEF).waitFor();
  const smallWidget = small.getByRole('group', { name: 'ECHO voice assistant' });
  await smallWidget.waitFor();
  assert.ok(await smallWidget.evaluate(el => {
   const box = el.getBoundingClientRect();
   return getComputedStyle(el).position === 'fixed' && box.right > innerWidth - 40 && box.bottom > innerHeight - 40;
  }), 'the floating launcher stays in the bottom-right corner on phones');
  await smallStrip.getByRole('button', { name: 'Ask ECHO' }).click();
  const sheet = small.getByRole('complementary', { name: 'ECHO conversation' });
  await sheet.waitFor();
  assert.equal(await sheet.evaluate(el => getComputedStyle(el).position), 'fixed', 'a bottom sheet on a phone');
  assert.ok(await sheet.evaluate(el => el.getBoundingClientRect().width <= 390 && el.scrollWidth <= el.clientWidth + 1), 'the sheet fits the phone without sideways scrolling');
  await small.evaluate(() => { window.SpeechRecognition = window.webkitSpeechRecognition = undefined; });
  await sheet.getByRole('button', { name: 'Hands-free voice' }).click();
  await sheet.getByText('On-device hands-free voice is unavailable in this browser. You can still tap to talk or type.').waitFor();
  await sheet.getByRole('button', { name: 'Talk to ECHO' }).click();
  await sheet.getByText('The microphone is blocked. You can type instead.').waitFor();
  await sheet.getByLabel('Type to ECHO').fill('show pending scorecards');
  await sheet.getByRole('button', { name: 'Send' }).click();
  await sheet.getByText('2 scorecards are pending.').first().waitFor();
  assert.equal(smallSeen.speech, 0);
  if (shots) await small.screenshot({ path: resolve(shots, 'echo-sheet-390.png') });
  assert.deepEqual(smallErrors, []);
 } finally {
  await browser?.close();
  await new Promise(done => server.close(done));
 }
});
