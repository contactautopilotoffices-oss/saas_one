import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { approvalAction, approvalLetter, candidateApprovalOverview, openApprovalLink, respondToApprovalLink, type ApprovalWorkflowDeps } from '../../backend/lib/candidates/candidate-approval';
import { APPROVAL_FIELDS, type ApprovalDetails } from '../../backend/lib/candidates/candidate-approval-types';
import { ctcTotals } from '../../backend/lib/candidates/ctc-calculator';
import { respondOnPage } from '../../backend/lib/candidates/hiring';
import { addMembers, createPosition, listMembers, moveMember } from '../../backend/lib/candidates/positions';
import { canManuallyMoveStage, DEFAULT_STAGES, interviewRoundOptions } from '../../backend/lib/candidates/stage-list';
import { createRecord } from '../../backend/lib/candidates/records';
import { saveDepartmentHeads } from '../../backend/lib/candidates/requisitions';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';
import { approvalReviewPreview } from '../../backend/lib/candidates/candidate-approval-review-page';

const org = '11111111-1111-4111-8111-111111111111';
const manager = { id: '22222222-2222-4222-8222-222222222222', name: 'Hiring Manager' };
const hr = { id: '33333333-3333-4333-8333-333333333333', name: 'Recruiter' };

it('lists Salary discussion before Approval and lets HR move only to the salary stages', () => {
  const order = DEFAULT_STAGES.map(stage => stage.key);
  assert.ok(order.indexOf('salary_completed') < order.indexOf('pending_approval'));
  assert.ok(order.indexOf('pending_approval') < order.indexOf('offer'));
  assert.equal(canManuallyMoveStage('final_select', 'salary_pending'), true);
  assert.equal(canManuallyMoveStage('salary_completed', 'pending_approval'), false, 'an accepted LOI moves the candidate');
  assert.equal(canManuallyMoveStage('pending_approval', 'approval_granted'), false);
  assert.equal(canManuallyMoveStage('final_select', 'salary_completed'), false);
  assert.ok(interviewRoundOptions(['L1', 'Final']).includes('Salary discussion'));
});

it('runs Final → salary discussion → LOI → HOD approval → Offer Letter, with scorecards only for scheduled interviews', async () => {
  const db = await freshDb();
  try {
    await db.exec('create role service_role');
    await db.exec(readFileSync('supabase/migrations/20261129000005_recruitment_joining.sql', 'utf8'));
    await db.query('insert into organizations(id) values ($1)', [org]);
    await db.query("insert into recruitment_stages(organization_id,key,name,column_name,kind,sort_order) values ($1,'sourced','Sourced','Sourced','progress',10),($1,'salary_pending','Salary Discussion Pending','Salary discussion','progress',20),($1,'offer','Offer Letter','Offer Letter','progress',30)", [org]);
    await db.exec(readFileSync('supabase/migrations/20261201000002_recruitment_candidate_approval.sql', 'utf8'));
    for (const migration of ['20261201000003_recruitment_offer_letter_stage', '20261201000005_recruitment_offer_letter_email', '20261202000001_recruitment_approval_test_reviews']) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
    }
    await db.exec('create table if not exists task_assignments (id uuid primary key); alter table recruitment_scorecards add column if not exists panel_profile_id uuid; alter table call_analyses add column if not exists meeting_id uuid; alter table candidate_positions add column if not exists interview_rounds text[] not null default array[]::text[]');
    for (const migration of ['20261029100001_meeting_notes', '20261029100005_meeting_notes_spaces', '20261118000001_meeting_notes_online', '20261201000007_recruitment_salary_meetings',
      '20261203000001_recruitment_salary_drafts', '20261203000002_recruitment_testing_stage_progression', '20261203000003_recruitment_restore_live_stage_gates',
      '20261206000008_recruitment_scorecard_gates', '20261206000009_recruitment_match_jobs', '20261206000017_recruitment_profile_offer_approval',
      '20261207000001_recruitment_candidate_hod', '20261207000005_recruitment_required_interview_rounds', '20261207000007_recruitment_loi_budget',
      '20261208000005_recruitment_free_stage_moves', '20261208000008_recruitment_salary_before_approval', '20261209000001_recruitment_scorecard_sent_gate',
      '20261209000002_recruitment_loi_after_approval']) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
    }
    const stages = (await db.query<{ key: string }>('select key from recruitment_stages where organization_id=$1 and deleted_at is null order by sort_order', [org])).rows;
    assert.deepEqual(stages.map(x => x.key), ['sourced', 'salary_pending', 'salary_completed', 'pending_approval', 'approval_granted', 'offer'], 'the Approval column moves after Salary discussion');
    await db.query("insert into recruitment_stages(organization_id,key,name,column_name,kind,sort_order) values ($1,'approval_23bcec','Approval Rejected','Approval','rejected',55)", [org]);

    for (const [user, role, email] of [[manager, 'manager', 'manager@example.test'], [hr, 'hr', 'hr@example.test']] as const) {
      await db.query('insert into auth.users(id) values ($1)', [user.id]);
      await db.query('insert into users(id,full_name,email,phone) values ($1,$2,$3,$4)', [user.id, user.name, email, user.id === manager.id ? '9876500003' : '9876500001']);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)', [org, user.id, role]);
    }
    const client = pgliteSupabase(db);
    await saveDepartmentHeads(client, org, { heads: [{ department: 'Site Operations', userId: manager.id }] });
    const position = await createPosition(client, org, hr, { title: 'Engineer', location: 'Noida' });
    await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,raised_by,raised_by_name,department,status,budget_max_ctc) values ($1,$2,'Engineer',$3,$4,'Site Operations','approved',650000)", [org, position.id, hr.id, hr.name]);
    await db.query('update candidate_positions set requisition_id=(select id from recruitment_requisitions where position_id=$1) where id=$1', [position.id]);
    const { record } = await createRecord(client, org, hr.id, { fullName: 'Candidate Name', email: 'candidate@example.test', phone: '9876500002' });
    await addMembers(client, org, hr, position.id, [record.id]);
    const [member] = await listMembers(client, org, position.id);
    const move = (stage: string) => moveMember(client, org, hr, position.id, member.id, stage, null);
    const email: { to: string; subject?: string; html: string }[] = [];
    const wa: string[][] = [];
    const deps: ApprovalWorkflowDeps = {
      appUrl: 'https://app.test', async scorecardLink() { return null; },
      async sendEmail(to, subject, html) { email.push({ to, subject, html }); },
      async sendWhatsApp(input) { wa.push(input.templateParams); return { success: true }; },
      async notifyInApp() {},
    };
    const overview = async () => (await candidateApprovalOverview(client, org, record.candidateId))[0];

    // No interview was scheduled, so HR can drag the candidate straight to Salary Discussion Pending.
    await move('salary_pending');
    await assert.rejects(move('pending_approval'), /after accepting the LOI/);

    // The CTC calculator is open at Salary Discussion Pending without any approval.
    const inputs = { state: 'Uttar Pradesh', basicFloor: 15876, vda: 992, pf: true, esi: 'auto', mediclaim: 408,
      maharashtraExemption: false, statutoryBonus: false, payrollMonth: 11, otherDeductions: 0, performanceBonus: 15000, joiningBonus: 5004,
      employeePfOverride: 0, employeeEsiOverride: 50 } as const;
    const save = (latestId: string | null, draftId?: string, target = 45000) => approvalAction(client, org, hr, { action: 'draft', memberId: member.id, latestId, draftId,
      compensation: { skill: 'Skilled', scenario: { mode: 'gross', target }, inputs } }, deps);
    const firstDraft = (await save(null)).draft!;
    const packet = (await overview()).packet!;
    assert.equal(packet.state, 'draft');
    assert.equal(packet.details.candidateName, 'Candidate Name');
    assert.equal(packet.salaryDraft?.id, firstDraft.id);
    const draft = (await save(packet.id, firstDraft.id)).draft!;
    assert.equal(ctcTotals(draft.lines).annual, 600000);

    // Owner 2026-12-09: a scheduled or conducted interview never blocks by itself; only a scorecard HR sent is mandatory.
    const interview = randomUUID();
    await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,round,at,at_local,status,interviewer_ids) values($1,$2,$3,$4,'Salary discussion',now(),'2026-12-08T10:00','scheduled',$5)", [interview, org, record.candidateId, position.id, [manager.id]]);
    await db.query("insert into recruitment_scorecards(organization_id,interview_id,panel_user_id,panel_name) values($1,$2,$3,'Hiring Manager')", [org, interview, manager.id]);
    await move('salary_completed');
    await move('salary_pending');
    await db.query("update recruitment_interviews set status='done' where id=$1", [interview]);
    await move('salary_completed');
    await move('salary_pending');
    await db.query('update recruitment_scorecards set requested_at=now() where interview_id=$1', [interview]);
    await assert.rejects(move('salary_completed'), /Waiting for Hiring Manager to submit a scorecard for Salary discussion/);
    await db.query('update recruitment_scorecards set submitted_at=now(),overall=4 where interview_id=$1', [interview]);
    await move('salary_completed');

    // The LOI carries the saved breakup; no salary-link agreement is needed.
    const letter = await approvalLetter(client, org, member.id, hr);
    assert.match(letter.letter, /Candidate Name/);
    assert.equal(letter.annexure.gross, 45000);
    const loi = { action: 'loi', memberId: member.id, latestId: packet.id, draftId: draft.id, joiningDate: '2026-12-15',
      letter: 'Dear Candidate Name, your joining date is {{joining_date}}.', channels: { email: false, whatsapp: true }, allowDirect: true };
    assert.deepEqual((await approvalAction(client, org, hr, loi, deps)).warnings, []);
    assert.equal((await overview()).loi?.status, 'released');
    await assert.rejects(save(packet.id, draft.id, 46000), /delivered/);
    const loiToken = wa.flat().find(value => value.includes('/offer/'))!.split('/').at(-1)!;
    await respondOnPage(client, loiToken, { response: 'accepted', joiner: { dateOfBirth: '1995-01-20', gender: 'Male', currentAddress: '4 Hill View, Bandra West, Mumbai', phone: '9820011224', noticePeriodDays: 15 } }, deps);

    // Accepting the LOI moves the candidate to Pending Approval, with the approval form filled from the LOI.
    const pending = await overview();
    assert.equal(pending.stage, 'pending_approval');
    assert.equal(pending.defaults.proposedCtc, '600000');
    assert.equal(pending.defaults.proposedSalary, String(ctcTotals(draft.lines).net));
    assert.equal(pending.defaults.joiningDate, '2026-12-15');
    await assert.rejects(move('offer'), /HOD must approve/);

    const details = { ...Object.fromEntries(Object.keys(APPROVAL_FIELDS).map(key => [key, ''])), ...pending.packet!.details, ...pending.defaults,
      previousSalary: '22000', previousCtc: '480000', reason: 'Growth', joiningGrossMonthly: '45000', performanceBonus: '15000', joiningBonus: '5004' } as ApprovalDetails;
    // Owner 2026-12-09: HR previews the HOD's email and page, can edit both, and nothing is sent or saved by the preview.
    const withNote = { ...details, hodNote: 'Strong finance background.\n\nPlease approve by Friday.' };
    const sentBefore = email.length;
    const ask = { memberId: member.id, latestId: packet.id, details: withNote, channels: { email: true, whatsapp: false } };
    const preview = await approvalAction(client, org, hr, { action: 'preview', ...ask }, deps) as unknown as {
      email: { subject: string; html: string; editable: { subject: string; body: string } }; page: { organizationId: string; details: ApprovalDetails & { _salaryDraft?: unknown } } };
    assert.equal(email.length, sentBefore, 'a preview sends nothing');
    assert.notEqual((await overview()).packet!.state, 'pending', 'a preview saves nothing');
    assert.match(preview.email.html, /candidate-approval\/preview/);
    assert.equal(preview.page.details.hodNote, withNote.hodNote);
    assert.ok(preview.page.details._salaryDraft, 'the page preview carries the salary annexure');
    const pageHtml = await approvalReviewPreview(client as never, preview.page.organizationId, preview.page.details as never);
    assert.match(pageHtml, /Note from HR/);
    assert.match(pageHtml, /Please approve by Friday/);
    assert.match(pageHtml, /Salary annexure/);
    assert.match(pageHtml, /<fieldset disabled>/, 'the HOD buttons are shown but switched off');
    await assert.rejects(approvalAction(client, org, hr, { action: 'request', ...ask, emailText: { subject: 'Hi', body: 'See {{no_such_value}}' } }, deps), /unknown placeholders/);
    const emailText = { subject: 'Please approve Candidate Name', body: `${preview.email.editable.body}\n\nThanks, HR team` };
    await approvalAction(client, org, hr, { action: 'request', ...ask, emailText }, deps);
    assert.equal(email.at(-1)!.subject, 'Please approve Candidate Name');
    assert.match(email.at(-1)!.html, /Thanks, HR team/);
    const requested = (await overview()).packet!;
    assert.equal(requested.id, packet.id, 'the approval request reuses the packet that carries the accepted LOI');
    assert.equal(requested.state, 'pending');
    assert.equal(requested.salaryDraft?.id, draft.id);
    const reviewToken = /href="[^"]+\/([\w-]+)"/.exec(email.at(-1)!.html)![1];
    const review = (await openApprovalLink(client, reviewToken, 'review'))!;

    // A rejection moves the candidate to the org's Approval rejected stage.
    const copy = new PGlite({ loadDataDir: await db.dumpDataDir() });
    try {
      const copyClient = pgliteSupabase(copy);
      const copyReview = (await openApprovalLink(copyClient, reviewToken, 'review'))!;
      await respondToApprovalLink(copyClient, copyReview, reviewToken, 'review', manager, { decision: 'rejected', reason: 'Budget is on hold' }, deps);
      assert.equal((await copy.query<{ stage: string }>('select stage from candidate_position_members where id=$1', [member.id])).rows[0].stage, 'approval_23bcec');
    } finally { await copy.close(); }

    await respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'approved', reason: '' }, deps);
    const done = await overview();
    assert.equal(done.stage, 'offer', 'the HOD approval moves an LOI-accepted candidate to Offer Letter');
    assert.equal(done.packet?.state, 'approved');
  } finally { await db.close(); }
});
