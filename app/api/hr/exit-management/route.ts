import { NextResponse } from 'next/server';
import { z } from 'zod';
import { isCallerError, isInternalOrgMember, orgRolesIn, resolveCaller } from '@/backend/lib/auth/callerAccess';
import { isHrAdmin } from '@/backend/lib/auth/hrAccess';
import { supabaseAdmin } from '@/backend/lib/supabase/admin';
import { isOrganizationUserManager } from '@/backend/lib/users/managementRoles';
import { ExitError, exitInput, readExit, readExitWorkspace, signedExitDownload, writeExit } from '@/backend/lib/hr-exit/workflow';
import { checkRateLimit } from '@/frontend/utils/rate-limiter';

export const runtime = 'nodejs';
const noStore = { headers: { 'Cache-Control': 'private, no-store' } };

async function access(request: Request, orgId: string | null) {
    if (!orgId || !z.uuid().safeParse(orgId).success) throw new ExitError(400, 'Choose an organization.');
    const caller = await resolveCaller(request);
    if (isCallerError(caller)) return caller;
    if (!await isInternalOrgMember(caller, orgId)) throw new ExitError(403, 'You do not have access to this organization.');
    const canManageAccess = caller.isMasterAdmin || orgRolesIn(caller, orgId).some(isOrganizationUserManager);
    return { userId: caller.userId, orgId, canManageAccess, canManage: canManageAccess || await isHrAdmin(caller, orgId) };
}

function failure(error: unknown) {
    if (error instanceof ExitError) return NextResponse.json({ error: error.message }, { status: error.status });
    console.error('[exit-management] request failed', error);
    return NextResponse.json({ error: 'Could not complete the exit management request.' }, { status: 500 });
}

export async function GET(request: Request) {
    const params = new URL(request.url).searchParams;
    try {
        const actor = await access(request, params.get('orgId'));
        if (actor instanceof NextResponse) return actor;
        const caseId = params.get('caseId');
        const taskId = params.get('file');
        if (caseId || taskId) {
            if (!caseId || !z.uuid().safeParse(caseId).success || (taskId && !z.uuid().safeParse(taskId).success)) {
                throw new ExitError(400, 'Choose a valid exit case.');
            }
            if (taskId) return NextResponse.redirect(await signedExitDownload(supabaseAdmin, actor, caseId, taskId), { status: 303, ...noStore });
            return NextResponse.json(await readExit(supabaseAdmin, actor, caseId), noStore);
        }
        return NextResponse.json(await readExitWorkspace(supabaseAdmin, actor), noStore);
    } catch (error) { return failure(error); }
}

export async function POST(request: Request) {
    try {
        const actor = await access(request, new URL(request.url).searchParams.get('orgId'));
        if (actor instanceof NextResponse) return actor;
        if (!checkRateLimit(`hr-exit:${actor.userId}`, { maxRequests: 60, windowMs: 60_000 }).allowed) {
            throw new ExitError(429, 'Too many requests. Please try again in a minute.');
        }
        let file: File | null = null;
        let body: unknown;
        try {
            if (request.headers.get('content-type')?.startsWith('multipart/form-data')) {
                const form = await request.formData();
                const attachment = form.get('file');
                file = attachment instanceof File ? attachment : null;
                body = JSON.parse(String(form.get('payload')));
            } else body = await request.json();
        } catch { throw new ExitError(400, 'Send valid exit details.'); }
        const result = exitInput.safeParse(body);
        if (!result.success) throw new ExitError(400, result.error.issues[0]?.message ?? 'Check the required fields.');
        return NextResponse.json({ caseId: await writeExit(supabaseAdmin, actor, result.data, file) }, noStore);
    } catch (error) { return failure(error); }
}
