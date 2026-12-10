import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import test from 'node:test';
import ffmpeg from 'ffmpeg-static';
import { WHISPER_MAX_BYTES, type AudioFile, type TranscriptLine } from '../meetings/MeetingTranscriber';
import { whisperWindow, type WhisperCursor } from '../meetings/WhisperWindow';

function fixture(seconds: number, format = 'wav'): AudioFile {
    const bytes = execFileSync(ffmpeg!, ['-v', 'error', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=16000',
        '-t', String(seconds), '-f', format, 'pipe:1'], { maxBuffer: 32 * 1024 * 1024, windowsHide: true });
    return { name: 'meeting.' + format, mimeType: 'audio/' + format, bytes };
}

test('a browser-style WebM yields playable WAV with the original sample count', async () => {
    const window = await whisperWindow(fixture(2, 'webm'), 0);
    assert.equal(window.file.bytes.toString('ascii', 0, 4), 'RIFF');
    assert.equal(window.file.bytes.readUInt32LE(40), window.samples * 2);
    assert.equal(window.samples, 32000);
    assert.equal(window.last, true);
});

test('a large recording resumes after throttling, keeps silence on the timeline, and writes notes', async t => {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'http://127.0.0.1:54321';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'offline-test';
    process.env.GROQ_WHISPER = 'test-speech';
    process.env.GROQ_API_KEY = 'test-notes';
    delete process.env.SARVAM_API_KEY;
    const original = fixture(840);
    const restart = fixture(2);
    assert.ok(original.bytes.length > WHISPER_MAX_BYTES);
    const row = { id: 'meeting-test', status: 'uploaded', lease_until: null as string | null, attempts: 0,
        stt: null as { split?: WhisperCursor } | null, transcript: null as TranscriptLine[] | null,
        title: 'Test meeting', meeting_date: '2026-12-10', attendee_ids: [], extra_names: [],
        duration_seconds: null, summary: null as { summary: string } | null };
    let speech: 'opening' | 'throttled' | 'silence' | 'resize' | 'closing' = 'opening';
    let requests = 0;
    let deleted = 0;
    const notes = 'The opening and closing were discussed.';
    t.mock.method(globalThis, 'fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (url.pathname.endsWith('/audio/transcriptions')) {
            requests++;
            if (speech === 'throttled') return new Response(null, { status: 429 });
            if (speech === 'resize') return new Response(null, { status: 413 });
            const file = (init!.body as FormData).get('file') as Blob;
            assert.ok(file.size < WHISPER_MAX_BYTES);
            assert.equal(file.size, 44 + (speech === 'closing' ? 1 : 420) * 32000);
            assert.equal(new Headers(init!.headers).get('authorization'), 'Bearer test-speech');
            return Response.json({ segments: speech === 'silence' ? [] : [{ start: 0, end: 1, text: speech }] });
        }
        if (url.pathname.endsWith('/chat/completions')) {
            assert.match(String(init?.body), /opening/);
            assert.match(String(init?.body), /closing/);
            return Response.json({ choices: [{ message: { content: JSON.stringify({ summary: notes, tasks: [] }) } }] });
        }
        if (url.hostname !== '127.0.0.1') throw Error('Unexpected external request: ' + url.host);
        if (url.pathname.endsWith('/meeting_note_tasks')) return new Response(null, { status: 204 });
        assert.ok(url.pathname.endsWith('/meeting_notes'));
        const filter = url.searchParams;
        const matches = (!filter.has('lease_until') || filter.get('lease_until') === 'eq.' + row.lease_until)
            && (!filter.has('or') || !row.lease_until || Date.parse(row.lease_until) < Date.now())
            && (!filter.has('status') || filter.get('status')!.includes(row.status));
        if (matches) Object.assign(row, JSON.parse(String(init?.body)));
        return Response.json(matches ? [row] : []);
    });

    const { MeetingService } = await import('../meetings/MeetingService');
    const { TaskDatabaseService } = await import('../TaskDatabaseService');
    const worker = MeetingService as unknown as {
        readAudio(id: string, segment?: string): Promise<AudioFile[]>;
        audioPieces(id: string): Promise<{ seg: string; names: string[] }[]>;
        people(): Promise<never[]>;
        deleteAudio(id: string): Promise<void>;
    };
    t.mock.method(worker, 'people', async () => []);
    t.mock.method(worker, 'readAudio', async (_id: string, seg?: string) => seg ? [seg === 's0' ? original : restart] : [original, restart]);
    t.mock.method(worker, 'audioPieces', async () => ['s0', 's1'].map(seg => ({ seg, names: ['c00000.wav'] })));
    t.mock.method(worker, 'deleteAudio', async () => { assert.equal(row.status, 'extracting'); deleted++; });
    t.mock.method(TaskDatabaseService, 'logAudit', async () => {});
    const advance = () => MeetingService.advance(row.id);

    await advance();
    assert.equal(row.status, 'transcribing');
    assert.equal(requests, 0);
    await advance();
    assert.equal(row.stt?.split?.lines[0]?.text, 'opening');
    speech = 'throttled';
    await advance();
    assert.equal(row.stt?.split?.sample, 420 * 16000);
    assert.equal(row.attempts, 0);
    assert.equal(row.transcript, null);
    assert.equal(deleted, 0);
    const afterFailure = requests;
    await advance();
    assert.equal(requests, afterFailure);
    row.lease_until = null; // Simulate the next cron tick after the backoff expires.
    speech = 'silence';
    await advance();
    assert.equal(row.stt?.split?.index, 1);
    assert.equal(row.stt?.split?.sample, 0);
    assert.equal(row.stt?.split?.failures, 0);
    speech = 'resize';
    await advance();
    assert.equal(row.stt?.split?.sample, 0);
    assert.equal(row.stt?.split?.windowSamples, 16000);
    speech = 'closing';
    await advance();
    assert.equal(deleted, 0);
    await advance();
    assert.equal(row.status, 'extracting');
    assert.equal(deleted, 1);
    assert.equal(row.duration_seconds, 842);
    assert.deepEqual((row.transcript as TranscriptLine[] | null)?.map(l => [l.text, l.start]), [['opening', 0], ['closing', 840], ['closing', 841]]);
    await advance();
    assert.equal(row.status, 'ready');
    assert.equal(row.summary?.summary, notes);
});
