import { NextResponse } from 'next/server';
import { z } from 'zod';
import { CTC_MODES, CTC_SKILLS, CTC_STATES } from '@/backend/lib/candidates/ctc-calculator';
import { errorResponse, readJson, requireCandidateAccess } from '../_lib/auth';

const amount = z.string().max(48).refine(value => value === '' || Number.isFinite(Number(value)));
const draftSchema = z.strictObject({
    scenario: z.strictObject({
        mode: z.string().refine(mode => Object.hasOwn(CTC_MODES, mode)),
        target: z.number().nullable(), previousGross: z.number().optional(), previousAnnual: z.number().optional(),
        hikePercent: z.number().optional(), ctcIncrease: z.number().optional(),
    }),
    state: z.enum(['', ...CTC_STATES]), skill: z.enum(['', ...CTC_SKILLS]), basicFloor: amount, vda: amount,
    pf: z.boolean(), esi: z.enum(['auto', 'off']), gender: z.enum(['Male', 'Female', 'Other']).optional(),
    statutoryBonus: z.boolean(), maharashtraExemption: z.boolean(), mediclaim: z.number(),
    payrollMonth: z.number().int().min(1).max(12), employeePfOverride: amount.optional(),
    employeeEsiOverride: amount.optional(), ptOverride: amount.optional(), otherDeductions: amount,
    performanceBonus: amount, joiningBonus: amount,
});
const scope = z.object({ orgId: z.uuid(), candidateId: z.uuid() });
const write = scope.extend({ version: z.number().int().min(0).max(2147483646), draft: draftSchema });

export async function GET(request: Request) {
    const parsed = scope.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!parsed.success) return NextResponse.json({ error: 'Invalid candidate or organization.' }, { status: 400 });
    const { orgId, candidateId } = parsed.data;
    const auth = await requireCandidateAccess(orgId, 'hr');
    if (auth.error) return auth.error;
    try {
        const { data, error } = await auth.admin.from('candidates').select('id,candidate_ctc_drafts(version,draft)')
            .eq('organization_id', orgId).eq('id', candidateId).is('removed_at', null).maybeSingle();
        if (error) throw error;
        if (!data) return NextResponse.json({ error: 'Candidate unavailable.' }, { status: 404 });
        const related = data.candidate_ctc_drafts;
        return NextResponse.json((Array.isArray(related) ? related[0] : related) ?? { version: 0, draft: null });
    } catch (error) { return errorResponse(error, 'Could not load the calculator.'); }
}

export async function PUT(request: Request) {
    const body = await readJson(request);
    if (body instanceof NextResponse) return body;
    const parsed = write.safeParse(body);
    if (!parsed.success) return NextResponse.json({ error: 'Invalid calculator inputs.' }, { status: 400 });
    const { orgId, candidateId, version, draft } = parsed.data;
    const auth = await requireCandidateAccess(orgId, 'hr');
    if (auth.error) return auth.error;
    try {
        const { data, error } = await auth.admin.rpc('save_candidate_ctc_draft', {
            p_org: orgId, p_candidate: candidateId, p_version: version, p_draft: draft,
        });
        if (error?.code === 'P4090') return NextResponse.json({ error: 'Another HR user saved changes. Reload the shared values before editing again.' }, { status: 409 });
        if (error?.code === 'P4040') return NextResponse.json({ error: 'Candidate unavailable.' }, { status: 404 });
        if (error) throw error;
        return NextResponse.json({ version: data });
    } catch (error) { return errorResponse(error, 'Could not save the calculator.'); }
}
