import type { InterviewSend, InterviewStatus } from '@/backend/lib/candidates/types';
import { api } from './api';

const eventType = 'recruitment-interview-updated';
type InterviewUpdate = { status?: InterviewStatus; at?: string; told?: number; sent?: InterviewSend; scorecardWarning?: string; warning?: string };

export async function updateInterview(orgId: string, id: string, change: Record<string, unknown>) {
    const result = await api<InterviewUpdate>('/api/candidates/interviews/follow-up', { method: 'PATCH', json: { orgId, id, ...change } });
    if (result.ok) window.dispatchEvent(new CustomEvent(eventType, { detail: { orgId, id, ...result.data } }));
    return result;
}

export function onInterviewUpdate(orgId: string, onUpdate: (change: InterviewUpdate & { id: string }) => void) {
    const listener = (event: Event) => {
        const { detail } = event as CustomEvent<InterviewUpdate & { orgId: string; id: string }>;
        if (detail.orgId === orgId) onUpdate(detail);
    };
    window.addEventListener(eventType, listener);
    return () => window.removeEventListener(eventType, listener);
}
