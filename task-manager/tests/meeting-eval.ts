/**
 * Phase 0 Evaluation Harness — Meeting Assistant
 * Run: npx tsx task-manager/tests/meeting-eval.ts
 *
 * Usage:
 * 1. Record 5 real meetings (in-room or online)
 * 2. For each, create a JSON file in task-manager/tests/eval/meetings/ with:
 *    - transcript: TranscriptLine[] (from the meeting)
 *    - people: MeetingPerson[] (attendees + extra names)
 *    - title, meetingDate
 *    - expected: { tasks: ExpectedTask[], summary: string, decisions: string[], openQuestions: string[] }
 * 3. Run this script — it scores recall, precision, owner accuracy, due-date accuracy
 *
 * For CI/offline testing: set MOCK_EXTRACT=1 to use a fake extractor that returns the expected tasks.
 */

import { extractMeeting, type MeetingPerson, type TranscriptLine, type DraftTask } from '../meetings/MeetingExtractor';
import { readFileSync, readdirSync, existsSync } from 'fs';
import { join, dirname } from 'path';

// Mock extractor for offline/CI testing
async function mockExtractMeeting(input: { expected?: { summary?: string; decisions?: string[]; openQuestions?: string[]; tasks?: ExpectedTask[] } }) {
    // Return a result that matches expected for template testing
    const expected = input.expected || { tasks: [] };
    return {
        summary: {
            summary: expected.summary || 'Mock summary',
            notes: [],
            decisions: expected.decisions || [],
            openQuestions: expected.openQuestions || [],
        },
        tasks: (expected.tasks || []).map((t: ExpectedTask) => ({
            title: t.title,
            note: null,
            ownerUserId: t.ownerUserId || null,
            ownerName: t.ownerName || null,
            dueDate: t.dueDate || null,
            dueTime: t.dueTime || null,
            quote: t.quote || null,
            quoteAtSeconds: 0,
            quoteFound: true,
            askedByUserId: null,
        })),
        model: 'mock',
        tokensIn: 1000,
        tokensOut: 500,
        failures: [],
    };
}

interface ExpectedTask {
    title: string;
    ownerName?: string;
    ownerUserId?: string;
    dueDate?: string;
    dueTime?: string;
    quote?: string;
}

interface EvalMeeting {
    title: string;
    meetingDate: string;
    people: MeetingPerson[];
    lines: TranscriptLine[];
    expected: {
        tasks: ExpectedTask[];
        summary: string;
        decisions: string[];
        openQuestions: string[];
    };
}

interface Scores {
    recall: number;           // expected tasks found / total expected
    precision: number;        // correct tasks / total predicted
    ownerAccuracy: number;    // correct owner / total predicted with owner
    dueDateAccuracy: number;  // correct due date / total predicted with due date
    quoteAccuracy: number;    // quote found verbatim / total predicted with quote
    latencyMs: number;
    tokensIn: number;
    tokensOut: number;
    model: string;
}

const QUALITY_TARGETS = {
    recall: 0.8,
    precision: 0.8,
    ownerAccuracy: 0.9,
    dueDateAccuracy: 0.8,
    quoteAccuracy: 0.95,
} as const;

function normalise(s: string): string {
    return s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
}

function taskMatches(expected: ExpectedTask, actual: DraftTask): boolean {
    // Title fuzzy match (70% word overlap)
    const expWords = new Set(normalise(expected.title).split(' ').filter(w => w.length > 2));
    const actWords = new Set(normalise(actual.title).split(' ').filter(w => w.length > 2));
    const overlap = [...expWords].filter(w => actWords.has(w)).length;
    const titleMatch = overlap / Math.max(expWords.size, 1) >= 0.7;

    // Owner match
    const ownerMatch = expected.ownerUserId
        ? actual.ownerUserId === expected.ownerUserId
        : expected.ownerName
            ? normalise(actual.ownerName ?? '') === normalise(expected.ownerName)
            : true;

    // Due date match
    const dueDateMatch = expected.dueDate ? actual.dueDate === expected.dueDate : true;

    // Quote match (if expected has quote)
    const quoteMatch = expected.quote
        ? actual.quoteFound === true && normalise(actual.quote ?? '').includes(normalise(expected.quote).slice(0, 40))
        : true;

    return titleMatch && ownerMatch && dueDateMatch && quoteMatch;
}

async function evaluateMeeting(meeting: EvalMeeting): Promise<Scores> {
    const start = Date.now();
    const useMock = process.env.MOCK_EXTRACT === '1' || process.argv.includes('--mock');
    const result = useMock
        ? await mockExtractMeeting({ ...meeting, expected: meeting.expected })
        : await extractMeeting({
            title: meeting.title,
            meetingDate: meeting.meetingDate,
            people: meeting.people,
            lines: meeting.lines,
        });
    const latencyMs = Date.now() - start;

    const expected = meeting.expected.tasks;
    const predicted = result.tasks;

    let truePositives = 0;
    const matchedPredicted = new Set<number>();

    for (let i = 0; i < expected.length; i++) {
        for (let j = 0; j < predicted.length; j++) {
            if (matchedPredicted.has(j)) continue;
            if (taskMatches(expected[i], predicted[j])) {
                truePositives++;
                matchedPredicted.add(j);
                break;
            }
        }
    }

    const recall = expected.length ? truePositives / expected.length : 1;
    const precision = predicted.length ? truePositives / predicted.length : 1;

    const withOwner = predicted.filter(t => t.ownerUserId || t.ownerName);
    const ownerCorrect = withOwner.filter(t => {
        const exp = expected.find(e => taskMatches(e, t));
        return exp && (exp.ownerUserId ? t.ownerUserId === exp.ownerUserId : normalise(t.ownerName ?? '') === normalise(exp.ownerName ?? ''));
    }).length;
    const ownerAccuracy = withOwner.length ? ownerCorrect / withOwner.length : 1;

    const withDueDate = predicted.filter(t => t.dueDate);
    const dueDateCorrect = withDueDate.filter(t => {
        const exp = expected.find(e => taskMatches(e, t));
        return exp && (!exp.dueDate || t.dueDate === exp.dueDate);
    }).length;
    const dueDateAccuracy = withDueDate.length ? dueDateCorrect / withDueDate.length : 1;

    const withQuote = predicted.filter(t => t.quote);
    const quoteCorrect = withQuote.filter(t => t.quoteFound === true).length;
    const quoteAccuracy = withQuote.length ? quoteCorrect / withQuote.length : 1;

    return {
        recall,
        precision,
        ownerAccuracy,
        dueDateAccuracy,
        quoteAccuracy,
        latencyMs,
        tokensIn: result.tokensIn,
        tokensOut: result.tokensOut,
        model: result.model,
    };
}

function loadMeetings(): EvalMeeting[] {
    const dir = join(dirname(process.argv[1]), 'eval', 'meetings');
    if (!existsSync(dir)) {
        console.log(`No eval directory at ${dir}. Create it and add meeting JSON files.`);
        return [];
    }
    const files = readdirSync(dir).filter(f => f.endsWith('.json') && f !== 'template.json');
    return files.map(f => JSON.parse(readFileSync(join(dir, f), 'utf-8')));
}

async function main() {
    const enforce = process.argv.includes('--enforce');
    const mock = process.env.MOCK_EXTRACT === '1' || process.argv.includes('--mock');
    if (enforce && mock) throw new Error('Quality thresholds require real model output; --mock cannot be used with --enforce.');
    const meetings = loadMeetings();
    if (!meetings.length) {
        if (enforce) throw new Error('At least five hand-annotated real meetings are required to enforce the quality targets.');
        console.log('No evaluation meetings found. Add JSON files to task-manager/tests/eval/meetings/');
        console.log('See task-manager/tests/eval/meetings/template.json for format.');
        return;
    }
    if (enforce && meetings.length < 5) throw new Error(`Quality thresholds need at least five meetings; found ${meetings.length}.`);

    console.log(`Evaluating ${meetings.length} meetings...\n`);

    const allScores: Scores[] = [];
    for (const m of meetings) {
        console.log(`  ${m.title} (${m.meetingDate})...`);
        const scores = await evaluateMeeting(m);
        allScores.push(scores);
        console.log(`    recall: ${(scores.recall * 100).toFixed(1)}%  precision: ${(scores.precision * 100).toFixed(1)}%  owner: ${(scores.ownerAccuracy * 100).toFixed(1)}%  due: ${(scores.dueDateAccuracy * 100).toFixed(1)}%  quote: ${(scores.quoteAccuracy * 100).toFixed(1)}%  ${scores.latencyMs}ms  ${scores.model}`);
    }

    // Aggregate
    const avg = (arr: number[]) => arr.reduce((a, b) => a + b, 0) / arr.length;
    console.log('\n=== AGGREGATE ===');
    console.log(`Recall:           ${(avg(allScores.map(s => s.recall)) * 100).toFixed(1)}%`);
    console.log(`Precision:        ${(avg(allScores.map(s => s.precision)) * 100).toFixed(1)}%`);
    console.log(`Owner accuracy:   ${(avg(allScores.map(s => s.ownerAccuracy)) * 100).toFixed(1)}%`);
    console.log(`Due-date accuracy:${(avg(allScores.map(s => s.dueDateAccuracy)) * 100).toFixed(1)}%`);
    console.log(`Quote accuracy:   ${(avg(allScores.map(s => s.quoteAccuracy)) * 100).toFixed(1)}%`);
    console.log(`Avg latency:      ${Math.round(avg(allScores.map(s => s.latencyMs)))} ms`);
    console.log(`Total tokens in:  ${allScores.reduce((a, s) => a + s.tokensIn, 0)}`);
    console.log(`Total tokens out: ${allScores.reduce((a, s) => a + s.tokensOut, 0)}`);
    console.log(`Models used:      ${[...new Set(allScores.map(s => s.model))].join(', ')}`);
    if (enforce) {
        const aggregate = {
            recall: avg(allScores.map(s => s.recall)),
            precision: avg(allScores.map(s => s.precision)),
            ownerAccuracy: avg(allScores.map(s => s.ownerAccuracy)),
            dueDateAccuracy: avg(allScores.map(s => s.dueDateAccuracy)),
            quoteAccuracy: avg(allScores.map(s => s.quoteAccuracy)),
        };
        const failed = Object.entries(QUALITY_TARGETS).filter(([metric, minimum]) => aggregate[metric as keyof typeof aggregate] < minimum);
        for (const [metric, minimum] of Object.entries(QUALITY_TARGETS)) {
            console.log(`${metric} target: ${(minimum * 100).toFixed(0)}% — ${(aggregate[metric as keyof typeof aggregate] * 100).toFixed(1)}%`);
        }
        if (failed.length) {
            console.error(`Quality targets failed: ${failed.map(([metric]) => metric).join(', ')}`);
            process.exitCode = 1;
        }
    }
}

main().catch(err => { console.error(err); process.exit(1); });