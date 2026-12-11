import { NextRequest, NextResponse } from 'next/server';
import { requireMeetingSpace } from '../../_shared/meetingGuard';
import { meetingFail } from '../../_shared/meetingFail';
import { MeetingService } from '@/task-manager/meetings/MeetingService';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function POST(request: NextRequest) {
    const guard = await requireMeetingSpace(request);
    if (!guard.ok) return guard.response;
    try {
        const body = await request.json().catch(() => ({}));
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            return NextResponse.json({ success: false, error: 'Enter a question to search meetings.' }, { status: 400 });
        }
        const input = body as Record<string, unknown>;
        const result = await MeetingService.ask(guard.userId, guard.space, {
            question: input.question,
            scope: input.scope,
            meetingId: input.meetingId,
            history: input.history,
        });
        return NextResponse.json({ success: true, ...result });
    } catch (err) {
        return meetingFail(err, 'MeetingAskAPI');
    }
}
