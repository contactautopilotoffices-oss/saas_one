import { createHash } from 'node:crypto';
import { liveBrainModel } from '@/backend/lib/aiLayer/brain/providers/router';
import type { BrainModel, Msg, ToolDef } from '@/backend/lib/aiLayer/brain/types';
import type { PratikshaTicketReview } from './pratikshaTickets';

export type PratikshaAction = 'observe' | 'push' | 'ira';
export interface PratikshaDecision {
    action: PratikshaAction;
    reason: string;
    question: string;
    sourceIds: string[];
    model: string | null;
    error?: string;
}

const tools: ToolDef[] = [
    { name: 'look_up_past_cases', description: 'Read up to three resolved tickets from this property with the same category. Use when earlier work may explain this blocker. Prior cases are references, never proof that the current ticket is fixed.', input: { type: 'object', properties: {}, additionalProperties: false } },
    { name: 'choose_action', description: 'Choose the next safe step for this ticket. A push only asks for an update. Ira checks purchase mail when a vendor or material request is open. Cite only the source IDs provided.', input: { type: 'object', properties: {
        action: { type: 'string', enum: ['observe', 'push', 'ira'] }, reason: { type: 'string' }, question: { type: 'string' }, sourceIds: { type: 'array', items: { type: 'string' } },
    }, required: ['action', 'reason', 'question', 'sourceIds'], additionalProperties: false } },
];

export const pratikshaFingerprint = (values: unknown) => createHash('sha256').update(JSON.stringify(values)).digest('hex').slice(0, 24);

export function nextPratikshaCheck(reviewAt: string | null, minutes: number, now: Date, urgent = false) {
    const earliest = now.getTime() + (urgent ? 1 : 15) * 60_000;
    const usual = now.getTime() + minutes * 60_000;
    const desired = Date.parse(reviewAt ?? '');
    return new Date(Math.max(earliest, Number.isFinite(desired) ? Math.min(usual, desired) : usual)).toISOString();
}

export function checkedDecision(input: unknown, allowed: ReadonlySet<string>, hasDependency: boolean, model: string): PratikshaDecision | null {
    if (!input || typeof input !== 'object') return null;
    const raw = input as Record<string, unknown>;
    if (!['observe', 'push', 'ira'].includes(String(raw.action)) || typeof raw.reason !== 'string' || typeof raw.question !== 'string'
        || !Array.isArray(raw.sourceIds) || raw.sourceIds.some(id => typeof id !== 'string' || !allowed.has(id))) return null;
    if (raw.action !== 'observe' && raw.sourceIds.length === 0) return null;
    if (raw.action === 'ira' && !hasDependency) return null;
    const reason = raw.reason.trim().slice(0, 500);
    const question = raw.question.trim().slice(0, 240);
    if (!reason || (raw.action !== 'observe' && !question)) return null;
    return { action: raw.action as PratikshaAction, reason, question, sourceIds: raw.sourceIds as string[], model };
}

export async function decidePratiksha(input: {
    ticket: { number: string; title: string; status: string; categoryId: string | null; openHours: number; longOpenAfterHours: number; priorPushes: number; lastPushAt: string | null };
    review: PratikshaTicketReview;
    sources: { id: string; text: string }[];
    hasDependency: boolean;
    modelName: string | null;
    priorCases: () => Promise<{ number: string; title: string; resolution: string | null }[]>;
    model?: BrainModel;
}): Promise<PratikshaDecision> {
    const fallback: PratikshaDecision = { action: 'observe', reason: input.review.reason, question: input.review.followUp, sourceIds: [], model: null };
    if (!input.modelName) return { ...fallback, error: 'No AI model configured for Pratiksha.' };
    const model = input.model ?? liveBrainModel();
    const allowed = new Set(input.sources.map(source => source.id));
    const messages: Msg[] = [{ role: 'user', blocks: [{ type: 'text', text: JSON.stringify({ ticket: input.ticket, review: {
        sla: input.review.sla.label, reason: input.review.reason, blockers: input.review.blockers,
        owner: input.review.owner, followUp: input.review.followUp,
    }, evidence: input.sources, hasDependency: input.hasDependency }) }] }];
    try {
        for (let turn = 0; turn < 2; turn++) {
            let timeout: ReturnType<typeof setTimeout> | undefined;
            const response = await Promise.race([
                model.call({ model: input.modelName, system: 'You are Pratiksha, an FMS ticket operations agent. Decide one next action. Use only supplied ticket facts and source IDs. A prior resolved case is a reference, not proof of this ticket. For a long-open ticket or a recorded deadline at risk, request an update unless a recent reply gives a concrete next check. Respect prior contact history. Never assert an SLA applies when the recorded state is unverified or paused. Never assert a vendor visit or delivery happened without direct evidence. Never close, reassign, pause or change a ticket. When the person to contact is unknown, observe. Call choose_action to finish.', tools, messages, maxTokens: 450, effort: 'low' }),
                new Promise<never>((_, reject) => { timeout = setTimeout(() => reject(new Error('AI decision timed out')), 12_000); }),
            ]).finally(() => clearTimeout(timeout));
            const calls = response.blocks.filter(block => block.type === 'tool_use');
            const choice = calls.find(call => call.name === 'choose_action');
            if (choice) {
                const checked = checkedDecision(choice.input, allowed, input.hasDependency, response.model);
                return checked ?? { ...fallback, error: 'Model decision failed evidence validation.' };
            }
            const lookup = calls.find(call => call.name === 'look_up_past_cases');
            if (!lookup || turn === 1) return { ...fallback, error: 'Model did not choose an action.' };
            const cases = await input.priorCases();
            messages.push({ role: 'assistant', blocks: response.blocks, raw: response.raw });
            messages.push({ role: 'user', blocks: [{ type: 'tool_result', toolUseId: lookup.id, text: JSON.stringify(cases) }] });
        }
    } catch (error) {
        return { ...fallback, error: error instanceof Error ? error.message.slice(0, 120) : 'AI provider unavailable' };
    }
    return fallback;
}
