import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import ffmpeg from 'ffmpeg-static';
import { meetingAudioExtension, type AudioFile, type TranscriptLine } from './MeetingTranscriber';

const run = promisify(execFile);
const RATE = 16000;
const WINDOW_SAMPLES = 420 * RATE;
const demuxers: Record<string, string> = {
    webm: 'matroska', ogg: 'ogg', m4a: 'mov', mp4: 'mov', mp3: 'mp3', flac: 'flac', wav: 'wav',
};

/** A cursor is saved with its transcript in the same leased update. Counts include silence. */
export interface WhisperCursor {
    segments: string[];
    index: number;
    sample: number;
    windowSamples?: number;
    elapsedSamples: number;
    lines: TranscriptLine[];
    failures: number;
}

export async function whisperWindow(file: AudioFile, start: number, limit = WINDOW_SAMPLES) {
    const ext = meetingAudioExtension(file.mimeType);
    // Raw AAC and MP4-wrapped AAC both arrive from storage with an m4a extension.
    const adts = ext === 'm4a' && file.bytes[0] === 0xff && (file.bytes[1] & 0xf6) === 0xf0;
    const demuxer = adts ? 'aac' : demuxers[ext ?? ''];
    if (!ffmpeg || !demuxer) throw new Error('Audio decoder unavailable for this recording');
    const dir = await mkdtemp(join(tmpdir(), 'meeting-window-'));
    try {
        const input = join(dir, 'source');
        await writeFile(input, file.bytes);
        // MediaRecorder pieces need their original container header. Decode from that header even for unindexed WebM.
        // Streamed WAV uses an unknown RIFF length. Its audio ends at EOF.
        const streamedWav = demuxer === 'wav' && file.bytes.length >= 8 && file.bytes.readUInt32LE(4) === 0xffffffff;
        const { stdout } = await run(ffmpeg, ['-nostdin', '-v', 'error', ...(streamedWav ? [] : ['-xerror']), '-protocol_whitelist', 'file,pipe',
            '-f', demuxer, ...(streamedWav ? ['-ignore_length', '1'] : []), '-i', input, '-map', '0:a:0', '-af',
            `aresample=${RATE},aformat=channel_layouts=mono,atrim=start_sample=${start}:end_sample=${start + limit + 1}`,
            '-ac', '1', '-ar', String(RATE), '-c:a', 'pcm_s16le', '-f', 's16le', 'pipe:1'],
            { encoding: 'buffer', maxBuffer: (limit + 1) * 2 + 65536, timeout: 90000, windowsHide: true });
        const samples = Math.min(limit, stdout.length / 2);
        if (!samples || !Number.isInteger(samples)) throw new Error('No decodable audio in this recording section');
        const pcm = stdout.subarray(0, samples * 2);
        const header = Buffer.alloc(44);
        header.write('RIFF'); header.writeUInt32LE(36 + pcm.length, 4); header.write('WAVEfmt ', 8);
        header.writeUInt32LE(16, 16); header.writeUInt16LE(1, 20); header.writeUInt16LE(1, 22);
        header.writeUInt32LE(RATE, 24); header.writeUInt32LE(RATE * 2, 28);
        header.writeUInt16LE(2, 32); header.writeUInt16LE(16, 34);
        header.write('data', 36); header.writeUInt32LE(pcm.length, 40);
        return { file: { name: 'section.wav', mimeType: 'audio/wav', bytes: Buffer.concat([header, pcm]) },
            samples, last: stdout.length === pcm.length };
    } finally {
        await rm(dir, { recursive: true, force: true });
    }
}

export function advanceWindow(cursor: WhisperCursor, window: { samples: number; last: boolean }, lines: TranscriptLine[]): WhisperCursor {
    const offset = cursor.elapsedSamples / RATE;
    const duration = window.samples / RATE;
    const stamp = (seconds: number) => offset + Math.min(duration, Math.max(0, seconds));
    return { ...cursor, index: cursor.index + Number(window.last), sample: window.last ? 0 : cursor.sample + window.samples,
        elapsedSamples: cursor.elapsedSamples + window.samples, failures: 0,
        lines: [...cursor.lines, ...lines.map(line => ({ ...line, start: stamp(line.start), end: stamp(Math.max(line.start, line.end)) }))] };
}

export function windowDuration(cursor: WhisperCursor) { return Math.round(cursor.elapsedSamples / RATE); }
