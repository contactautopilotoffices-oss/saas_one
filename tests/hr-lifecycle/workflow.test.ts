import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { freshDb } from '../candidates/db-stub';
import { clearanceItems, documentItems, exitTasks, indiaDate, transitionCase, type CaseAction, type LifecycleCase } from '../../backend/lib/hr/lifecycle';

const org = '11111111-1111-4111-8111-111111111111';
const otherOrg = '22222222-2222-4222-8222-222222222222';
const actor = '33333333-3333-4333-8333-333333333333';
const today = '2026-12-04';
const migration = readFileSync('supabase/migrations/20261204000001_hr_lifecycle.sql', 'utf8');
const joining = readFileSync('supabase/migrations/20261129000005_recruitment_joining.sql', 'utf8');
const hr = readFileSync('supabase/migrations/20260910000001_hr_ticketing_module.sql', 'utf8');

it('enforces document, HR decision, and time gates in the India business timezone', () => {
    assert.equal(indiaDate(new Date('2026-12-03T19:00:00Z')), today);
    const record = { kind: 'onboarding', stage: 'prejoining', data: { employmentType: 'intern', documents: {}, plannedDate: '2026-12-02' } } as LifecycleCase;
    assert.throws(() => transitionCase(record, { action: 'join', date: today }, false, today), /Verify required documents/);
    assert.throws(() => transitionCase(record, { action: 'no_show', reason: 'No response' }, false, today), /seven days/);
    if (record.kind !== 'onboarding') assert.fail();
    record.data.documents = Object.fromEntries(documentItems('intern').map(item => [item, 'verified']));
    record.data.verification = 'discrepancy';
    assert.throws(() => transitionCase(record, { action: 'verification', outcome: 'approved', reason: 'Reviewed' }, false, today), { status: 403 });
    assert.throws(() => transitionCase(record, { action: 'join', date: today }, true, today), /Background verification/);
    record.data.verification = 'approved';
    const next = transitionCase(record, { action: 'join', date: today }, true, today);
    assert.equal(next.stage, 'induction');
    assert.match(JSON.stringify(next.data), /"pfEligible":false/);
});

it('persists one same-organisation case and atomically links joining, probation separation, and exit', async () => {
    const db = await freshDb();
    try {
        await db.exec('create role service_role');
        const employeeTable = /CREATE TABLE IF NOT EXISTS public\.employee_profiles \([\s\S]+?\n\);/.exec(hr);
        assert.ok(employeeTable);
        await db.exec(employeeTable[0]);
        await db.exec(joining);
        await db.exec(migration);
        await db.query('insert into organizations (id) values ($1),($2)', [org, otherOrg]);
        await db.query('insert into auth.users (id) values ($1)', [actor]);
        const [candidate] = (await db.query<{ id: string }>(`insert into candidates (organization_id, full_name) values ($1, 'Sample Joiner') returning id`, [org])).rows;
        const [position] = (await db.query<{ id: string }>(`insert into candidate_positions (organization_id, title)
            values ($1, 'Engineer') returning id`, [org])).rows;
        await db.query(`insert into recruitment_interviews (id, organization_id, candidate_id, position_id, status, at, at_local)
            values (gen_random_uuid(), $1, $2, $3, 'done', '2026-11-20T05:30:00Z', '2026-11-20T11:00')`, [org, candidate.id, position.id]);
        const [offer] = (await db.query<{ id: string }>(`insert into recruitment_offers (organization_id, candidate_id, position_id, proposed_ctc, status, joining_date)
            values ($1, $2, $3, 600000, 'accepted', $4) returning id`, [org, candidate.id, position.id, today])).rows;
        await db.query(`insert into recruitment_handovers (organization_id, offer_id, candidate_id, joining_date, snapshot)
            values ($1, $2, $3, $4, '{}')`, [org, offer.id, candidate.id, today]);
        const docStatus = Object.fromEntries(documentItems('on-roll').map(item => [item, 'verified']));
        const [started] = (await db.query<LifecycleCase>(`insert into hr_lifecycle_cases
            (organization_id, kind, person_name, location, stage, source_offer_id, data, history)
            values ($1, 'onboarding', 'Sample Joiner', 'Mumbai', 'prejoining', $2, $3, '[]') returning *`,
            [org, offer.id, JSON.stringify({ email: 'joiner@example.test', phone: '9999911111', jobTitle: 'Engineer', department: 'IT',
                employmentType: 'on-roll', plannedDate: today, documents: docStatus, verification: 'clear', tasks: {} })])).rows;
        const apply = async (record: LifecycleCase, command: CaseAction, authOrg = org, date = today) => {
            const next = transitionCase(record, command, true, date);
            const event = { action: command.action, detail: next.detail, at: `${date}T09:00:00Z`, by: 'HR' };
            const { rows } = await db.query<LifecycleCase>('select * from hr_update_lifecycle_case($1,$2,$3,$4,$5,$6,$7,$8)',
                [authOrg, record.id, record.version, next.stage, JSON.stringify(next.data), JSON.stringify(event), actor, next.employee]);
            return rows[0];
        };
        const [privileges] = (await db.query<{ read: boolean; write: boolean }>(`select
            has_table_privilege('authenticated', 'hr_lifecycle_cases', 'SELECT') as read,
            has_table_privilege('service_role', 'hr_lifecycle_cases', 'UPDATE') as write`)).rows;
        assert.deepEqual(privileges, { read: false, write: false });
        await assert.rejects(apply(started, { action: 'join', date: today }, otherOrg), /case changed/);
        const joined = await apply(started, { action: 'join', date: today, probationEnd: '2026-12-21' });
        assert.ok(joined.employee_id);
        assert.equal((await db.query<{status: string}>('select status from recruitment_offers where id = $1', [offer.id])).rows[0].status, 'joined');
        assert.equal((await db.query<{status: string}>('select status from recruitment_onboarding_cases where offer_id = $1', [offer.id])).rows[0].status, 'taken');
        await assert.rejects(apply(started, { action: 'join', date: today }), /case changed/);
        await apply(joined, { action: 'probation', outcome: 'separation', reason: 'HR approval ref' });
        let [exit] = (await db.query<LifecycleCase>("select * from hr_lifecycle_cases where kind = 'offboarding'")).rows;
        const duplicate = db.query(`insert into hr_lifecycle_cases(organization_id, kind, person_name, location, stage, employee_id, data, history)
            values ($1, 'offboarding', 'Same person', 'Mumbai', 'notice', $2, '{}', '[]')`, [org, joined.employee_id]);
        await assert.rejects(duplicate, { code: '23505' });
        exit = await apply(exit, { action: 'notice', days: 0, decision: 'Served', reason: 'Notice terms approved' });
        exit = await apply(exit, { action: 'last_day', date: today, reason: 'Confirmed' });
        const settlement: CaseAction = { action: 'settlement', attendanceDays: 4, leaveDays: 0, basis: 'Approved', recoveries: 0, assetRecoveries: 0, noticeAdjustment: 0 };
        assert.throws(() => transitionCase(exit, settlement, true, today), /Clearance pending/);
        for (const item of clearanceItems) exit = await apply(exit, { action: 'clearance', item, status: 'cleared', reason: 'Owner confirmed' });
        assert.throws(() => transitionCase(exit, settlement, true, today), /confirmed settlement timeline/);
        for (const item of exitTasks) exit = await apply(exit, { action: 'exit_task', item, reason: 'Evidence recorded' });
        exit = await apply(exit, { action: 'settlement_deadline', days: 10, reason: 'Test policy reference' });
        exit = await apply(exit, settlement);
        exit = await apply(exit, { action: 'clearance', item: 'IT', status: 'hold', reason: 'Asset return disputed' });
        assert.equal(exit.stage, 'clearance');
        assert.throws(() => transitionCase(exit, { action: 'release', reason: 'Payroll reference' }, true, today), /mandatory clearance/);
        exit = await apply(exit, { action: 'clearance', item: 'IT', status: 'cleared', reason: 'Resolved' });
        exit = await apply(exit, settlement);
        exit = await apply(exit, { action: 'release', reason: 'Payroll reference' });
        assert.throws(() => transitionCase(exit, { action: 'release', reason: 'Payroll reference' }, true, today), /Prepare settlement/);
        exit = await apply(exit, { action: 'paid', date: today, reason: 'Finance reference' });
        exit = await apply(exit, { action: 'exit_letters', reason: 'Letter references' });
        exit = await apply(exit, { action: 'close_exit', rehire: 'Eligible', reason: 'HR approval reference' });
        assert.equal(exit.stage, 'closed');
        assert.equal(exit.history.length, exit.version + 1);
        assert.deepEqual((await db.query('select is_active from employee_profiles where id = $1', [joined.employee_id])).rows, [{ is_active: false }]);
    } finally {
        await db.close();
    }
});

it('restricts settlement amounts, changes, handoff, and payment to the authorised roles', async () => {
    const { canRunSettlementAction, settlementPermissions, visibleLifecycleCase } = await import('../../backend/lib/hr/lifecycleAccess');
    const record = { kind: 'offboarding', stage: 'released', data: { reason: 'Private interview reference', clearance: {}, tasks: {},
        settlement: { recoveries: 12500 }, assetRecoveries: { laptop: { title: 'Laptop', status: 'missing', recovery: 4200 } }, employeeCode: 'TEST-1' },
        history: [{ action: 'release', detail: 'Payroll note INR 12500', at: today, by: 'HR' }] } as LifecycleCase;
    const executive = settlementPermissions(['hr_executive']);
    const executiveCase = visibleLifecycleCase(record, { ...executive, isHr: true });
    assert.ok(!JSON.stringify(executiveCase).includes('12500'));
    assert.doesNotMatch(JSON.stringify(executiveCase), /4200/);
    for (const action of ['settlement', 'release', 'paid', 'settlement_deadline'] as const) {
        assert.equal(canRunSettlementAction(action, executive), false);
    }
    const finance = settlementPermissions(['accounts']);
    const financeSnapshot = JSON.stringify(visibleLifecycleCase(record, { ...finance, isHr: false }));
    assert.match(financeSnapshot, /12500/);
    assert.match(financeSnapshot, /4200/);
    assert.doesNotMatch(financeSnapshot, /Private interview|Payroll note/);
    assert.equal(canRunSettlementAction('paid', finance), true);
    assert.equal(canRunSettlementAction('release', finance), false);
    assert.equal(canRunSettlementAction('release', settlementPermissions(['hr_ops'])), true);
    assert.equal(canRunSettlementAction('paid', settlementPermissions(['hr_head'])), false);
    assert.equal(settlementPermissions(['director']).canReadSettlement, true);
});

it('requires separate, sequential approvals with a Director checkpoint for a large notice waiver', async () => {
    const { proposeLifecycleApproval, reviewLifecycleApproval } = await import('../../backend/lib/hr/lifecycleApprovals');
    const record = { kind: 'offboarding', stage: 'notice', version: 0, data: { clearance: {}, tasks: {} } } as LifecycleCase;
    const proposal = { action: 'notice', days: 20, decision: 'Waived', reason: 'Test policy exception' } as const;
    const approvers = { hod: 'hod', hrHeads: ['requestor', 'backup'], directors: ['director'] };
    const data = proposeLifecycleApproval(record, proposal, 'requestor', approvers, today);
    assert.deepEqual(data.approval.steps.map(step => step.userId), ['hod', 'backup', 'director']);
    assert.equal(data.approval.requestVersion, 1);
    let pending = { ...record, data } as LifecycleCase;
    const decision = { action: 'review_approval', decision: 'approve', reason: 'Approved' } as const;
    assert.throws(() => reviewLifecycleApproval(pending, decision, 'requestor', today), { status: 403 });
    assert.throws(() => reviewLifecycleApproval(pending, decision, 'director', today), { status: 403 });
    pending = { ...pending, data: reviewLifecycleApproval(pending, decision, 'hod', today).data } as LifecycleCase;
    assert.equal(pending.data.approval?.currentApproverId, 'backup');
    pending = { ...pending, data: reviewLifecycleApproval(pending, decision, 'backup', today).data } as LifecycleCase;
    assert.equal(pending.data.approval?.currentApproverId, 'director');
    const approved = reviewLifecycleApproval(pending, decision, 'director', today);
    assert.equal(approved.data.approval?.status, 'approved');
    assert.equal('notice' in approved.data && approved.data.notice?.days, 20);
});

it('uses the assigned clearance due date and settlement policy thresholds in reminders', async () => {
    const { lifecycleNoticeId, lifecycleNotices } = await import('../../backend/lib/hr/lifecycleReminders');
    const record = { kind: 'offboarding', stage: 'clearance', version: 1, data: {
        lastDay: '2026-11-27', deadlineDays: 9, clearance: { HR: 'pending', IT: 'cleared' }, tasks: {},
        clearancePlan: { HR: { ownerId: 'owner', date: '2026-12-01', mandatory: true } }, accessSchedule: { date: today, time: '17:30' },
    } } as LifecycleCase;
    const notices = lifecycleNotices(record, today);
    assert.ok(notices.some(item => item.key === 'clearance:HR:2026-12-01:3' && item.role === 'hod'));
    assert.ok(!notices.some(item => item.key.includes(':IT:')));
    assert.ok(notices.some(item => item.key === 'settlement:2026-11-27:9:75' && item.role === 'hr_head'));
    assert.ok(!notices.some(item => item.key.startsWith('access:')));
    assert.ok(lifecycleNotices(record, today, '17:30').some(item => item.key.startsWith('access:')));
    assert.equal(lifecycleNoticeId('org', 'case', 'event', 'member'), lifecycleNoticeId('org', 'case', 'event', 'member'));
    assert.notEqual(lifecycleNoticeId('org', 'case', 'event', 'member'), lifecycleNoticeId('org', 'case', 'second event', 'member'));
});
