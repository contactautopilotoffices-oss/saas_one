import { recordAction } from '../../backend/lib/candidates/actions';
import { listInterviews } from '../../backend/lib/candidates/interviews';
import assert from 'node:assert/strict';
import { PGlite } from '@electric-sql/pglite';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { approvalAction, approvalLetter, candidateApprovalOverview, openApprovalLink, respondToApprovalLink, type ApprovalWorkflowDeps } from '../../backend/lib/candidates/candidate-approval';
import { APPROVAL_FIELDS, DEFAULT_APPROVAL_FORM, type ApprovalDetails } from '../../backend/lib/candidates/candidate-approval-types';
import { DEFAULT_CTC_FORM, ctcTotals } from '../../backend/lib/candidates/ctc-calculator';
import { attachOfferPdf, decideOffer, instantToIst, publicOffer, publicOfferPdf, respondOnPage, sendFinalOfferEmail, staffOfferPdf, type FlowDeps } from '../../backend/lib/candidates/hiring';
import { addMembers, createPosition, listMembers, moveMember } from '../../backend/lib/candidates/positions';
import { DEFAULT_STAGES, defaultInterviewRound } from '../../backend/lib/candidates/stage-list';
import { CandidateActionError, createRecord } from '../../backend/lib/candidates/records';
import { loadRecruitmentConfig, saveCandidateApprovalForm, saveCtcForm, saveDepartmentHeads } from '../../backend/lib/candidates/requisitions';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const org = '11111111-1111-4111-8111-111111111111';
const manager = { id: '22222222-2222-4222-8222-222222222222', name: 'Hiring Manager' };
const hr = { id: '33333333-3333-4333-8333-333333333333', name: 'Recruiter' };
const tech = { id: '44444444-4444-4444-8444-444444444444', name: 'Tech Reviewer' };
const tech2 = { id: '55555555-5555-4555-8555-555555555555', name: 'Second Tech Reviewer' };

it('repairs missing offer approval functions and can replay on an existing approvals table', async () => {
  const db = await freshDb();
  try {
    await db.exec('create role service_role');
    for (const name of ['20261129000005_recruitment_joining', '20261201000002_recruitment_candidate_approval']) {
      await db.exec(readFileSync(`supabase/migrations/${name}.sql`, 'utf8'));
    }
    await db.exec('alter table recruitment_offers drop column profile_approved_revision');
    const repair = readFileSync('scripts/recruitment/repair_candidate_approval.sql', 'utf8');
    await db.exec(repair);
    await db.exec(repair);
    await db.exec(readFileSync('supabase/migrations/20261206000017_recruitment_profile_offer_approval.sql', 'utf8'));
    const result = await db.query(`select
      to_regprocedure('recruitment_prepare_profile_offer(uuid,uuid,uuid,uuid,text,uuid,numeric,text,date,uuid)') is not null as offer,
      to_regprocedure('recruitment_candidate_hods(uuid,uuid[])') is not null as hod,
      not has_function_privilege('anon', 'recruitment_candidate_step(uuid,uuid,uuid,text,uuid,text,jsonb)', 'execute') as restricted,
      exists(select from pg_attribute where attrelid='recruitment_offers'::regclass and attname='profile_approved_revision' and not attisdropped) as revision`);
    assert.deepEqual(result.rows, [{ offer: true, hod: true, restricted: true, revision: true }]);
  } finally { await db.close(); }
});

it('routes approval to the department HOD, revises candidate approval, moves stages on replies, and sends the editable LOI through the selected channel', async t => {
  const db = await freshDb();
  try {
    await db.exec('create role service_role');
    await db.exec(readFileSync('supabase/migrations/20261129000005_recruitment_joining.sql', 'utf8'));
    await db.query('insert into organizations(id) values ($1)', [org]);
    await db.query("insert into recruitment_stages(organization_id,key,name,column_name,kind,sort_order) values ($1,'sourced','Sourced','Sourced','progress',10),($1,'salary_pending','Salary discussion pending','Salary discussion','progress',20),($1,'offer','Offer','Offer','progress',30)", [org]);
    await db.exec(readFileSync('supabase/migrations/20261201000002_recruitment_candidate_approval.sql', 'utf8'));
    const hodMigration = readFileSync('supabase/migrations/20261207000001_recruitment_candidate_hod.sql', 'utf8');
    await assert.rejects(db.exec(hodMigration), /20261206000017_recruitment_profile_offer_approval/);
    await db.exec('rollback');
    await db.exec(readFileSync('supabase/migrations/20261201000003_recruitment_offer_letter_stage.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261201000005_recruitment_offer_letter_email.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261202000001_recruitment_approval_test_reviews.sql', 'utf8'));
    await db.exec('create table if not exists task_assignments (id uuid primary key); alter table recruitment_scorecards add column if not exists panel_profile_id uuid; alter table call_analyses add column if not exists meeting_id uuid; alter table candidate_positions add column if not exists interview_rounds text[] not null default array[]::text[]');
    for (const migration of ['20261029100001_meeting_notes', '20261029100005_meeting_notes_spaces', '20261118000001_meeting_notes_online', '20261201000007_recruitment_salary_meetings', '20261203000001_recruitment_salary_drafts', '20261203000002_recruitment_testing_stage_progression', '20261203000003_recruitment_restore_live_stage_gates','20261206000008_recruitment_scorecard_gates','20261206000009_recruitment_match_jobs','20261206000017_recruitment_profile_offer_approval','20261207000001_recruitment_candidate_hod']) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
    }
    await db.exec(readFileSync('supabase/migrations/20261207000007_recruitment_loi_budget.sql', 'utf8'));
    const stages = (await db.query<{ key: string }>('select key from recruitment_stages where organization_id=$1 order by sort_order', [org])).rows;
    assert.deepEqual(stages.map(x => x.key), ['sourced', 'pending_approval', 'approval_granted', 'salary_pending', 'salary_completed', 'offer']);
    for (const [user, role, email] of [[manager, 'manager', 'manager@example.test'], [hr, 'hr', 'hr@example.test'], [tech, 'tech', 'tech@example.test'], [tech2, 'staff', 'tech2@example.test']] as const) {
      await db.query('insert into auth.users(id) values ($1)', [user.id]);
      await db.query("insert into users(id,full_name,email,phone) values ($1,$2,$3,$4)", [user.id, user.name, email, user.id === manager.id ? '9876500003' : '9876500001']);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)', [org, user.id, role]);
    }
    const client = pgliteSupabase(db);
    const assignHod = (userId: string) => saveDepartmentHeads(client, org, { heads: [
      { department: 'Site Operations', userId }, { department: 'Finance', userId: hr.id },
    ] });
    await assignHod(manager.id);
    assert.equal(DEFAULT_APPROVAL_FORM.length, 20);
    const fields = [...DEFAULT_APPROVAL_FORM].reverse().map(field => field.key === 'reason' ? { ...field, label: 'Hiring reason', required: true }
      : field.key === 'billingAmount' ? { ...field, visible: false } : field);
    await assert.rejects(saveCandidateApprovalForm(client, org, fields.map(field => ({ ...field, visible: false }))), /show at least one field/);
    await saveCandidateApprovalForm(client, org, fields);
    const calculatorFields = DEFAULT_CTC_FORM.map(field => field.key === 'esi' ? { ...field, label: 'ESIC' } : field);
    await saveCtcForm(client, org, calculatorFields);
    assert.deepEqual((await loadRecruitmentConfig(client, org)).candidateApprovalForm, fields);
    assert.deepEqual((await loadRecruitmentConfig(client, org)).ctcForm, calculatorFields);
    const position = await createPosition(client, org, hr, { title: 'Engineer', location: 'Noida' });
    await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,raised_by,raised_by_name,department,status,budget_max_ctc) values ($1,$2,'Engineer',$3,$4,' SITE   OPERATIONS ','approved',650000)", [org, position.id, tech.id, tech.name]);
    const { record } = await createRecord(client, org, hr.id, { fullName: 'Candidate Name', email: 'candidate@example.test', phone: '9876500002' });
    await db.query('update candidate_positions set requisition_id=(select id from recruitment_requisitions where position_id=$1) where id=$1', [position.id]);
    await addMembers(client, org, hr, position.id, [record.id]);
    const [member] = await listMembers(client, org, position.id);
    const email: { to: string; subject: string; html: string; files?: Parameters<FlowDeps['sendEmail']>[3] }[] = [];
    const wa: string[][] = [];
    const whatsappRecipients: string[] = [];
    const notified: string[] = [];
    const deps: ApprovalWorkflowDeps = {
      appUrl: 'https://app.test', async scorecardLink() { return null; },
      async sendEmail(to, subject, html, files) { email.push({ to, subject, html, files }); },
      async sendWhatsApp(input) { whatsappRecipients.push(input.phone); wa.push(input.templateParams); return { success: true }; },
      async notifyInApp(users) { notified.push(...users); },
      async createMeeting(userId, input) {
        assert.equal(input.kind, 'online');
        assert.equal(input.confidential, true);
        const id = randomUUID();
        await db.query("insert into meeting_notes(id,title,created_by,kind,workspace,status,scheduled_for) values ($1,$2,$3,'online','hr','scheduled',$4)",
          [id, input.title, userId, input.scheduledFor]);
        return { id, joinPath: `/guest/${id}` };
      },
      async discardMeeting(_userId, meetingId) {
        await db.query("update meeting_notes set status='discarded' where id=$1", [meetingId]);
      },
    };
    const overview = async () => (await candidateApprovalOverview(client, org, record.candidateId))[0];
    const details = { ...Object.fromEntries(Object.keys(APPROVAL_FIELDS).map(key => [key, ''])), candidateName: record.fullName,
      profile: position.title, department: 'Finance', location: 'Noida', previousSalary: '22000', proposedSalary: '44950', previousCtc: '480000', proposedCtc: '600000',
      joiningCtcMonthly: '50000', joiningGrossMonthly: '45000', performanceBonus: '15000', joiningBonus: '5004',
      reason: 'Growth', budgetMax: '650000', joiningDate: '2026-12-15', remarks: 'Internal note' } as ApprovalDetails;
    const request = { action: 'request', memberId: member.id, details, channels: { email: true, whatsapp: false } };
    assert.equal((await overview()).hod, manager.name, 'the requisition was raised by a different employee');
    await assert.rejects(approvalAction(client, org, hr, request, deps), /Pending Approval/);
    await assert.rejects(moveMember(client, org, hr, position.id, member.id, 'approval_granted', null), /automatically/);
    const move = (target: string) => moveMember(client, org, hr, position.id, member.id, target, null);
    async function feedback(positionId:string) {
      const interview=randomUUID();
      await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,round,at,at_local,status,interviewer_ids) values($1,$2,$3,$4,'L1',now(),'2026-11-25T10:00','done',$5)",[interview,org,record.candidateId,positionId,[manager.id,hr.id]]);
      await db.query("insert into recruitment_scorecards(organization_id,interview_id,panel_user_id,panel_name) values($1,$2,$3,'Hiring Manager')",[org,interview,manager.id]);
      await db.query("insert into recruitment_scorecards(organization_id,interview_id,panel_user_id,panel_name,submitted_at,overall) values($1,$2,$3,'HR',now(),5)",[org,interview,hr.id]);
      const cards = async(user:string,hrAccess:boolean) => (await db.query<{panel_name:string}>('select panel_name from recruitment_hiring_interviews($1,$2,$3) where interview_id=$4',[org,user,hrAccess,interview])).rows.map(row=>row.panel_name);
      assert.deepEqual(await cards(manager.id,true),['Hiring Manager'], 'own pending feedback keeps a submitted peer scorecard private');
      assert.deepEqual(await cards(tech2.id,false),[], 'an unrelated employee cannot see the interview');
      assert.deepEqual(await cards(hr.id,true),['HR']);
      const [entry]=(await listMembers(client,org,positionId));
      await assert.rejects(moveMember(client,org,hr,positionId,entry.id,'pending_approval',null),/Waiting for Hiring Manager/);
      await db.query("update recruitment_scorecards set submitted_at=now(),overall=4 where interview_id=$1 and submitted_at is null",[interview]);
      assert.deepEqual((await cards(manager.id,true)).sort(),['HR','Hiring Manager']);
    }
    await assert.rejects(move('pending_approval'),/collect their scorecards/);
    await feedback(position.id);
    await move('pending_approval');
    // This candidate reached approval before rollout, with only a historical L1.
    await db.exec(readFileSync('supabase/migrations/20261207000005_recruitment_required_interview_rounds.sql', 'utf8'));
    await assert.rejects(approvalAction(client, org, hr, { ...request, details: { ...details, reason: '' } }, deps), /Fill in Hiring reason/);
    await approvalAction(client, org, hr, { ...request, channels: { email: true, whatsapp: true } }, deps);
    assert.equal(email.at(-1)?.to, 'manager@example.test');
    assert.ok(!email.at(-1)?.html.includes('Internal note'));
    const getToken = (html: string) => /href="[^\"]+\/([\w-]+)"/.exec(html)?.[1] ?? '';
    const reviewToken = getToken(email.at(-1)!.html);
    await db.exec(readFileSync('scripts/recruitment/repair_candidate_approval.sql', 'utf8'));
    assert.deepEqual(whatsappRecipients, ['919876500003']);
    assert.deepEqual(wa.shift(), ['Hiring', record.fullName, position.title, `https://app.test/api/recruitment/candidate-approval/${reviewToken}`]);
    const review = (await openApprovalLink(client, reviewToken, 'review'))!;
    assert.deepEqual([review.row.details.performanceBonus, review.row.details.joiningBonus], ['15000', '5004']);
    assert.equal(review.row.details.percentageHike, '104');
    assert.deepEqual(review.row.details._form, fields);
    assert.match(email.at(-1)!.subject, /Candidate Name.*Engineer/);
    assert.equal(email.at(-1)!.html.split(reviewToken).length - 1, 3);
    assert.equal(review.row.reviewer_id, manager.id);
    const originalEmailCount = email.length;
    for (const override of [{ target: 'raiser' }, { target: 'tech', reviewerId: tech.id }, { reviewerId: hr.id }]) {
      await assert.rejects(approvalAction(client, org, hr, { ...request, latestId: review.row.id, ...override }, deps), /directly to the department HOD/);
    }
    assert.equal(email.length, originalEmailCount);
    assert.equal(await openApprovalLink(client, 'test-' + reviewToken, 'review'), null);
    const stepArgs = { p_org: org, p_member: member.id, p_latest: review.row.id, p_by: tech.id, p_name: tech.name };
    assert.ok((await client.rpc('recruitment_candidate_step', { ...stepArgs, p_action: 'review_test', p_values: {} })).error);
    assert.match((await client.rpc('recruitment_candidate_step', { ...stepArgs, p_action: 'request',
      p_values: { reviewer: tech.id, requisition: review.row.requisition_id } })).error!.message, /department HOD/);
    await assignHod(tech2.id);
    const reassigned = await overview();
    assert.equal(reassigned.hod, tech2.name);
    assert.equal(reassigned.requiresResend, true);
    assert.equal(await openApprovalLink(client, reviewToken, 'review'), null, 'a previous HOD cannot open the approval');
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'approved', reason: '' }, deps), /department HOD/);
    await assignHod(manager.id);
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', tech, { decision: 'approved', reason: '' }, deps), { status: 409 });
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'rejected', reason: '' }, deps), /Enter a reason/);
    await respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'changes', reason: 'Explain the joining date' }, deps);
    assert.equal((await overview()).packet?.reviewReason, 'Explain the joining date');
    assert.equal((await overview()).packet?.details.remarks, 'Internal note');
    assert.equal((await overview()).packet?.details.joiningGrossMonthly, '45000');
    assert.deepEqual(notified, [hr.id]);
    assert.equal(email.at(-1)?.to, 'hr@example.test');
    assert.match(email.at(-1)!.html, /Explain the joining date/);

    await approvalAction(client, org, hr, { ...request, latestId: review.row.id, details: { ...details, remarks: 'Date confirmed' } }, deps);
    assert.equal(email.at(-1)?.to, 'manager@example.test');
    assert.equal(await openApprovalLink(client, reviewToken, 'review'), null, 'a previous revision cannot approve');
    const secondToken = getToken(email.at(-1)!.html);
    const second = (await openApprovalLink(client, secondToken, 'review'))!;
    await respondToApprovalLink(client, second, secondToken, 'review', manager, { decision: 'approved', reason: 'Approved as revised' }, deps);
    assert.match(email.at(-1)!.html, /Approved as revised/);
    assert.equal((await overview()).stage, 'approval_granted');
    assert.ok((await overview()).responses.some(response => response.reason === 'Explain the joining date'));
    const meetingAt = instantToIst(new Date(Date.now() + 20 * 86_400_000));
    const inputs = { state: 'Uttar Pradesh', basicFloor: 15876, vda: 992, pf: true, esi: 'auto', mediclaim: 408,
      maharashtraExemption: false, statutoryBonus: false, payrollMonth: 11, otherDeductions: 0, performanceBonus: 15000, joiningBonus: 5004 } as const;
    const save = (target: number, draftId?: string, overrides?: { employeePfOverride?: number; employeeEsiOverride?: number }) =>
      approvalAction(client, org, hr, { action: 'draft', memberId: member.id, latestId: second.row.id,
        draftId, compensation: { skill: 'Skilled', scenario: { mode: 'gross', target }, inputs: { ...inputs, ...overrides } } }, deps);
    await assert.rejects(save(10000), /wage floor/);
    await assert.rejects(save(45000, undefined, { employeePfOverride: -1 }), { status: 400 });
    const overrides = { employeePfOverride: 0, employeeEsiOverride: 50 };
    const firstDraft = (await save(45000, undefined, overrides)).draft!;
    assert.equal((await overview()).packet?.details.proposedCtc, '600000');
    assert.equal(ctcTotals(firstDraft.lines).annual, 600000);
    assert.equal(ctcTotals(firstDraft.lines).net, 44950);
    assert.deepEqual((await overview()).packet?.salaryDraft?.inputs, { ...inputs, ...overrides });
    assert.deepEqual((await overview()).packet?.salaryDraft?.lines, firstDraft.lines);
    await t.test('sends an LOI from an existing HOD approval and advances only on acceptance', async () => {
      const copy = new PGlite({ loadDataDir: await db.dumpDataDir() });
      try {
        for (const migration of ['20261207000005_recruitment_required_interview_rounds', '20261208000005_recruitment_free_stage_moves',
          '20261208000008_recruitment_salary_before_approval', '20261209000001_recruitment_scorecard_sent_gate', '20261209000002_recruitment_loi_after_approval']) {
          await copy.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
        }
        const migrated = pgliteSupabase(copy);
        const status = async () => (await candidateApprovalOverview(migrated, org, record.candidateId))[0];
        const preview = await approvalLetter(migrated, org, member.id, hr);
        assert.equal(preview.approvalId, second.row.id);
        let link = '';
        const delivery = { ...deps, async sendWhatsApp(input: Parameters<NonNullable<FlowDeps['sendWhatsApp']>>[0]) {
          link = input.templateParams.find(p => p.includes('/offer/')) ?? '';
          return { success: true };
        } };
        const send = () => approvalAction(migrated, org, hr, { action: 'loi', memberId: member.id, latestId: preview.approvalId,
          draftId: preview.draftId, letter: 'Dear candidate, your joining date is {{joining_date}}.', joiningDate: '2026-12-15',
          channels: { email: false, whatsapp: true }, allowDirect: true }, delivery);
        assert.deepEqual((await send()).warnings, []);
        assert.equal((await status()).stage, 'approval_granted');
        assert.equal((await status()).loi?.status, 'released');
        await assert.rejects(send(), /already been sent/);
        await respondOnPage(migrated, link.split('/').at(-1)!, { response: 'accepted', joiner: {
          dateOfBirth: '1995-01-20', gender: 'Male', currentAddress: '4 Hill View, Bandra West, Mumbai', phone: '9820011224', noticePeriodDays: 15,
        } }, delivery);
        const accepted = await status();
        assert.equal(accepted.stage, 'offer');
        assert.equal(accepted.loi?.status, 'accepted');
        assert.equal(accepted.packet?.id, second.row.id);
        assert.equal(accepted.packet?.state, 'approved');
      } finally { await copy.close(); }
    });
    const salary = { action: 'share', memberId: member.id, latestId: second.row.id, meetingAt, draftId: firstDraft.id, email: true, payrollConfirmed: true };
    await assert.rejects(approvalAction(client, org, hr, { ...salary, payrollConfirmed: undefined }, deps), /Confirm payroll/);
    await assert.rejects(approvalAction(client, org, hr, { ...salary, meetingAt: '2020-01-01T10:00' }, deps), /future date and time/);
    assert.deepEqual((await db.query('select id from meeting_notes')).rows, []);
    const booking = await Promise.allSettled([approvalAction(client, org, hr, salary, deps), approvalAction(client, org, hr, salary, deps)]);
    assert.equal(booking.filter(outcome => outcome.status === 'fulfilled').length, 1);
    assert.match(email.at(-1)!.html, /View salary annexure and join the meeting/);
    assert.equal(email.at(-1)!.files?.[0].filename, 'salary-discussion.ics');
    const savedMeeting = (await db.query<{ id: string }>("select id from meeting_notes where status='scheduled'")).rows;
    assert.equal(savedMeeting.length, 1, 'only one active meeting remains after concurrent scheduling');
    for (const [round, days] of [['Earlier interview', 5], ['Past interview', -10], ['Later interview', 30]] as const) {
      await recordAction(client, org, hr, { candidateId: record.candidateId, applicationId: record.id, positionId: member.positionId,
        action: 'remark', meta: { kind: 'interview', round, at: instantToIst(new Date(Date.now() + days * 86_400_000)) } });
    }
    const scheduled = await listInterviews(client, org, record.candidateId, deps.appUrl);
    assert.equal(scheduled.filter(i => i.kind === 'salary').length, 1);
    assert.deepEqual(scheduled.map(i => i.round), ['Later interview', 'Salary discussion', 'Earlier interview', 'Past interview']);
    assert.equal(scheduled[1].joinUrl, (await overview()).packet?.meetingUrl);
    const shared = await approvalAction(client, org, hr, { ...salary, meetingAt: undefined, email: false }, deps);
    const salaryToken = shared.url!.split('/').at(-1)!;
    const link = (await openApprovalLink(client, salaryToken, 'salary'))!;
    assert.equal(link.row.breakup?.['Basic pay'], firstDraft.lines['Basic pay']);
    assert.equal(link.row.breakup?.['Employee PF'], 0);
    assert.equal(link.row.breakup?.['Employee ESI'], 50);
    assert.equal(link.row.breakup?.['CTC wage category'], 2);
    assert.equal(link.row.meeting_url, `https://app.test/guest/${savedMeeting[0].id}`);
    assert.equal(instantToIst(new Date(link.row.salary_meeting_at!)), meetingAt);
    assert.ok(Date.parse(link.row.salary_expires_at!) > Date.parse(link.row.salary_meeting_at!));
    assert.deepEqual((await db.query("select id from meeting_notes where status='scheduled'")).rows, savedMeeting);
    await assert.rejects(move('salary_completed'), /must agree/);
    await respondToApprovalLink(client, link, salaryToken, 'salary', null, { decision: 'agreed', reason: '' }, deps);
    assert.equal((await overview()).stage, 'salary_pending');
    assert.equal((await overview()).packet?.salaryResponse, 'agreed');
    await assert.rejects(approvalLetter(client, org, member.id, hr), /Complete the salary discussion/);
    await move('salary_completed');

    const edited = (await save(48000, firstDraft.id)).draft!;
    await assert.rejects(save(50000, firstDraft.id), /draft changed/);
    assert.equal(ctcTotals((await openApprovalLink(client, salaryToken, 'salary'))!.row.breakup!).gross, 45000, 'a saved private edit does not rewrite the shared annexure');
    await assert.rejects(approvalLetter(client,org,member.id,hr),/approved amount/);
    const beforeMismatch=[email.length,wa.length];
    await assert.rejects(approvalAction(client,org,hr,{action:'loi',memberId:member.id,latestId:second.row.id,draftId:edited.id,letter:'Here is your proposed offer letter.',joiningDate:'2026-12-15',channels:{email:true,whatsapp:true}},deps),/approved amount/);
    assert.deepEqual([email.length,wa.length],beforeMismatch);
    const corrected=(await save(45000,edited.id,overrides)).draft!;
    const draft = await approvalLetter(client, org, member.id, hr);
    assert.match(draft.letter, /Candidate Name/);
    assert.equal(draft.annexure.gross, 45000);
    const letter = 'Dear Candidate Name, your agreed terms include the joining date {{joining_date}}.';
    await assert.rejects(approvalAction(client, org, hr, { action: 'loi', memberId: member.id, latestId: second.row.id,
      draftId: firstDraft.id, letter, joiningDate: '2026-12-15', channels: { email: false, whatsapp: true } }, deps), /draft changed/);
    const loiInput = { action: 'loi', memberId: member.id, latestId: second.row.id, draftId: corrected.id,
      letter, joiningDate: '2026-12-15', channels: { email: false, whatsapp: true }, allowDirect: true };
    const submit = (draftId = corrected.id) => approvalAction(client, org, hr, { ...loiInput, draftId }, deps);
    const annual = ctcTotals(corrected.lines).annual;
    const setBudget = (target: PGlite, cap: number | null) => target.query('update recruitment_requisitions set budget_max_ctc=$1 where id=$2', [cap, second.row.requisition_id]);
    async function checkDirect(cap: number, existingOffer?: string) {
      const copy = new PGlite({loadDataDir: await db.dumpDataDir()});
      const copyClient = pgliteSupabase(copy);
      const send = () => approvalAction(copyClient, org, hr, loiInput, deps);
      try {
        await setBudget(copy, cap);
        const emailCount = email.length;
        assert.deepEqual((await send()).warnings, []);
        const offers = (await copy.query<{id:string;status:string}>('select id,status from recruitment_offers')).rows;
        assert.equal(offers.length, 1);
        assert.equal(offers[0].status, 'released');
        if (existingOffer) assert.equal(offers[0].id, existingOffer);
        assert.equal(email.length, emailCount);
        assert.equal(wa.length, 1);
        await assert.rejects(send(), /already been sent/);
        assert.equal(wa.length, 1);
      } finally { await copy.close(); wa.length = 0; }
    }
    await checkDirect(annual + 1);
    await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,'hr_head')", [org, manager.id]);
    await db.query("update organization_settings set recruitment_config=recruitment_config || jsonb_build_object('hrHead',jsonb_build_object('userId',$2::text)) where organization_id=$1", [org,manager.id]);
    await setBudget(db, null);
    assert.equal('awaitingApproval' in await submit(), true);
    assert.equal(wa.length, 0);
    const waiting = (await db.query<{id:string;current_level:string}>('select id,current_level from recruitment_offers where candidate_approval_id=$1',[second.row.id])).rows[0];
    assert.equal(waiting.current_level, 'hr_head');
    await checkDirect(annual, waiting.id);
    await decideOffer(client,org,manager,waiting.id,{decision:'approve'},deps);
    // Editing pay after approval invalidates the revision, even when HR restores the agreed amount.
    const changed=(await save(48000, corrected.id)).draft!;
    await assert.rejects(submit(changed.id), /approved amount/);
    const restored=(await save(45000, changed.id, overrides)).draft!;
    await db.query("update recruitment_requisitions set budget_max_ctc=400000 where organization_id=$1 and position_id=$2",[org,position.id]);
    await db.query("insert into organization_memberships(organization_id,user_id,role) values ($1,$2,'director')",[org,tech2.id]);
    await db.query("update organization_settings set recruitment_config=recruitment_config || jsonb_build_object('director',jsonb_build_object('userId',$2::text)) where organization_id=$1",[org,tech2.id]);
    assert.equal('awaitingApproval' in await submit(restored.id), true);
    const higher = await decideOffer(client,org,manager,waiting.id,{decision:'approve'},deps);
    assert.equal(higher.currentLevel,'director');
    assert.equal('awaitingApproval' in await submit(restored.id),true);
    assert.equal(wa.length,0);
    await decideOffer(client,org,tech2,waiting.id,{decision:'approve'},deps);
    await db.query("update organization_settings set recruitment_config=recruitment_config-'director' where organization_id=$1",[org]);
    await db.query("delete from organization_memberships where organization_id=$1 and user_id=$2 and role='director'",[org,tech2.id]);
    const afterApproval = email.length;
    const sent = await submit(restored.id);
    assert.deepEqual(sent.warnings, []);
    assert.equal(email.length, afterApproval);
    const candidateLinks=wa.flat().filter(value=>value.includes('/offer/'));
    assert.equal(candidateLinks.length, 1);
    const loiToken = candidateLinks[0].split('/').at(-1)!;
    const publicLoi = (await publicOffer(client, loiToken))!;
    assert.match(publicLoi.letter, /2026-12-15/);
    assert.equal(publicLoi.breakup.gross, 45000);
    assert.deepEqual(publicLoi.breakup.bonuses, [['Performance bonus', 15000], ['Joining bonus (one-time)', 5004]]);
    assert.equal(publicLoi.breakup.annualCtc, ctcTotals(corrected.lines).annual);
    assert.deepEqual(publicLoi.breakup.other, [], 'internal payroll details stay out of the public annexure');
    assert.equal((await overview()).stage, 'salary_completed');
    assert.equal((await overview()).loi?.status, 'released');
    await assert.rejects(save(49000, restored.id), /delivered/);
    assert.equal((await overview()).offerLetter, null);
    const [offer] = (await db.query<{ id: string }>('select id from recruitment_offers where candidate_approval_id=$1', [second.row.id])).rows;
    const pdf = Buffer.from('%PDF-1.7\n% Offer letter');
    await assert.rejects(attachOfferPdf(client, org, hr, offer.id, 'Offer Letter.pdf', pdf, true), /must accept the LOI/);
    await assert.rejects(move('offer'), /must accept the LOI/);
    await db.exec('begin');
    try {
      await db.query("update recruitment_offers set status='declined', response_reason='Accepted another position' where id=$1", [offer.id]);
      assert.equal((await db.query<{ stage: string }>('select stage from candidate_position_members where id=$1', [member.id])).rows[0].stage, 'backout');
    } finally { await db.exec('rollback'); }
    await respondOnPage(client, loiToken, { response: 'accepted', joiner: { dateOfBirth: '1995-01-20', gender: 'Male', currentAddress: '4 Hill View, Bandra West, Mumbai', phone: '9820011224', noticePeriodDays: 15 } }, deps);
    assert.equal((await overview()).stageName, 'Offer Letter');
    assert.deepEqual((await overview()).offerLetter, { offerId: offer.id, fileName: null, emailState: null, emailedAt: null });
    const mail = { email: 'candidate@example.test', subject: 'Your Engineer offer letter', message: 'Please review the attached offer letter.' };
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, mail, deps), /Upload the offer letter PDF/);
    await attachOfferPdf(client, org, hr, offer.id, 'Offer Letter.pdf', pdf, true);
    assert.equal((await overview()).offerLetter?.fileName, 'Offer Letter.pdf');
    assert.deepEqual((await staffOfferPdf(client, org, offer.id, true))?.content, pdf);
    assert.equal(await publicOfferPdf(client, loiToken), null);
    assert.equal((await publicOffer(client, loiToken))?.letterFileName, null);
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, { ...mail, email: 'other@example.test' }, deps), /contact permissions have changed/);
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, mail, { ...deps, async sendEmail() {
      throw new CandidateActionError(409, 'Reconnect the company mailbox.');
    } }), /Reconnect/);
    assert.equal((await overview()).offerLetter?.emailState, null);
    await sendFinalOfferEmail(client, org, hr, offer.id, mail, deps);
    assert.equal(email.at(-1)?.to, mail.email);
    assert.equal(email.at(-1)?.subject, mail.subject);
    assert.match(email.at(-1)!.html, /Salary annexure/);
    assert.match(email.at(-1)!.html, /before TDS/);
    assert.deepEqual(email.at(-1)?.files?.[0], { filename: 'Offer Letter.pdf', content: pdf, contentType: 'application/pdf' });
    assert.equal((await overview()).offerLetter?.emailState, 'sent');
    assert.ok((await overview()).offerLetter?.emailedAt);
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, mail, deps), /already been emailed/);

    const direct = await createPosition(client, org, hr, { title: 'Standalone position' });
    await addMembers(client, org, hr, direct.id, [record.id]);
    const [directMember] = await listMembers(client, org, direct.id);
    await t.test('enforces all five named interviews and every panel scorecard before approval', async () => {
      const advance = (stage: string) => moveMember(client, org, hr, direct.id, directMember.id, stage, null);
      const schedule = async (round: string, panel = [hr.id]) => {
        const id = randomUUID();
        await db.query("insert into recruitment_interviews(id,organization_id,candidate_id,position_id,round,at,at_local,interviewer_ids) values ($1,$2,$3,$4,$5,now(),'2026-12-07T11:00',$6)", [id, org, record.candidateId, direct.id, round, panel]);
        return id;
      };
      const done = (id: string) => db.query("update recruitment_interviews set status='done' where id=$1", [id]);
      const score = (id: string) => db.query('insert into recruitment_scorecards(organization_id,interview_id,panel_user_id,submitted_at,overall) values ($1,$2,$3,now(),4)', [org,id,hr.id]);
      await db.query('update recruitment_stages set sort_order=sort_order*1000 where organization_id=$1', [org]);
      const stages = DEFAULT_STAGES.filter(s => ['l1_pending','l1_select','l2_pending','l3_pending','director_pending','final_select'].includes(s.key));
      stages.push({ ...DEFAULT_STAGES.find(s => s.key === 'pending_approval')!, key: 'approval_23bcec' });
      for (const [index, stage] of stages.entries()) {
        await db.query("insert into recruitment_stages(organization_id,key,name,column_name,kind,sort_order) select $1,$2,$3,$4,'progress',sort_order+$5 from recruitment_stages where organization_id=$1 and key='sourced'",
          [org, stage.key, stage.name, stage.column, index+1]);
      }
      const second = await createRecord(client, org, hr.id, { fullName: 'New applicant' });
      await assert.rejects(db.query("insert into candidate_position_members(organization_id,position_id,candidate_id,stage) values ($1,$2,$3,'approval_23bcec')",
        [org,direct.id,second.record.candidateId]), /Complete the L1 interview/);
      await advance('l1_pending');
      await assert.rejects(advance('l1_select'), /Complete the L1 interview/);
      await feedback(direct.id);
      await advance('l1_select');
      await advance('l2_pending');
      for (const [round, next] of [['L2','l3_pending'], ['L3','director_pending']]) {
        await assert.rejects(advance(next), new RegExp('Complete the '+round+' interview'));
        const id = await schedule(round);
        await done(id);
        await score(id);
        await advance(next);
      }
      await assert.rejects(advance('pending_approval'), /Complete the Director interview/);
      const director = await schedule('Director Round');
      await assert.rejects(advance('final_select'), /Mark the Director Round interview Done/);
      await done(director);
      await assert.rejects(advance('final_select'), /submit a scorecard/);
      await score(director);
      const guest = randomUUID();
      const final = await schedule('Final', [hr.id, guest]);
      await advance('final_select');
      assert.equal(defaultInterviewRound(stages, 'final_select', ['Functional']), 'Final');
      await assert.rejects(advance('approval_23bcec'), /Mark the Final interview Done/);
      await db.query("update recruitment_interviews set status='cancelled' where id=$1", [final]);
      await assert.rejects(advance('pending_approval'), /Complete the Final interview/);
      const replacement = await schedule('Final', [hr.id, guest]);
      await done(replacement);
      await score(replacement);
      await assert.rejects(advance('pending_approval'), /submit a scorecard for Final/);
      await db.query('insert into recruitment_scorecards(organization_id,interview_id,panel_profile_id,submitted_at,overall) values ($1,$2,$3,now(),4)', [org,replacement,guest]);
      await db.query("update candidate_positions set interview_rounds=array['Functional'] where id=$1", [direct.id]);
      await assert.rejects(advance('pending_approval'), /Complete the Functional interview/);
      const extra = await schedule('Functional');
      await done(extra);
      await score(extra);
      await advance('pending_approval');
    });
    await t.test('the migration switch lets HR skip interview rounds held before the platform, but not approvals', async () => {
      if (!(await db.query<{ p: string | null }>("select to_regprocedure('public.recruitment_internal_roles(uuid,uuid)') p")).rows[0].p) {
        await db.exec(readFileSync('supabase/migrations/20261206000001_recruitment_org_workflow.sql', 'utf8'));
      }
      await db.exec(readFileSync('supabase/migrations/20261208000005_recruitment_free_stage_moves.sql', 'utf8'));
      const switchMoves = (on: boolean) => db.query("update organization_settings set recruitment_config=coalesce(recruitment_config,'{}')||jsonb_build_object('freeStageMoves',$2::boolean) where organization_id=$1", [org, on]);
      const migrated = await createRecord(client, org, hr.id, { fullName: 'Migrated candidate' });
      const staffMoved = await createRecord(client, org, hr.id, { fullName: 'Staff moved candidate' });
      await addMembers(client, org, hr, direct.id, [migrated.record.id, staffMoved.record.id]);
      const members = await listMembers(client, org, direct.id);
      const id = (name: string) => members.find(m => m.record?.fullName === name)!.id;
      const waived = async (memberId: string) => (await db.query<{ at: string | null }>('select interview_gate_waived_at at from candidate_position_members where id=$1', [memberId])).rows[0].at;
      await assert.rejects(moveMember(client, org, hr, direct.id, id('Migrated candidate'), 'director_pending', null), /Complete the L1 interview/, 'off: the gates apply');
      await switchMoves(true);
      await assert.rejects(moveMember(client, org, tech2, direct.id, id('Staff moved candidate'), 'director_pending', null), /Complete the L1 interview/, 'only HR users may skip');
      assert.equal(await waived(id('Staff moved candidate')), null);
      await moveMember(client, org, hr, direct.id, id('Migrated candidate'), 'director_pending', null);
      assert.ok(await waived(id('Migrated candidate')), 'the candidate is marked as moved from the old records');
      await switchMoves(false);
      await db.query('select recruitment_require_interviews($1,$2,$3)', [org, direct.id, migrated.record.candidateId]);
      await assert.rejects(db.query('select recruitment_require_interviews($1,$2,$3)', [org, direct.id, staffMoved.record.candidateId]), /interview/, 'the LOI check still applies to everyone else');
      await moveMember(client, org, hr, direct.id, id('Migrated candidate'), 'pending_approval', null);
      await assert.rejects(moveMember(client, org, hr, direct.id, id('Migrated candidate'), 'approval_granted', null), /automatically/, 'approvals still apply');
    });
    const directRequest = { ...request, memberId: directMember.id };
    const sentBeforeDirect = email.length;
    await assert.rejects(approvalAction(client, org, hr, directRequest, deps), /Record the hiring department/);
    await db.query("update candidate_positions set department='Site Operations' where id=$1", [direct.id]);
    await db.query('update organization_memberships set is_active=false where user_id=$1 and organization_id=$2', [manager.id, org]);
    await assert.rejects(approvalAction(client, org, hr, directRequest, deps), /Assign an active department HOD/);
    assert.equal(email.length, sentBeforeDirect);
    assert.equal((await candidateApprovalOverview(client, org, record.candidateId)).find(p => p.memberId === directMember.id)?.packet, null);
    await db.query("insert into property_memberships(organization_id,user_id,role,is_active) values ($1,$2,'manager',true)", [org, manager.id]);
    await approvalAction(client, org, hr, directRequest, deps);
    assert.equal(email.at(-1)?.to, 'manager@example.test');
    const directToken = getToken(email.at(-1)!.html);
    const directReview = (await openApprovalLink(client, directToken, 'review'))!;
    assert.equal(directReview.row.requisition_id, null);
    await respondToApprovalLink(client, directReview, directToken, 'review', manager, { decision: 'approved', reason: '' }, deps);
    await assert.rejects(moveMember(client, org, hr, direct.id, directMember.id, 'salary_completed', null), /must agree/);
    await assert.rejects(moveMember(client, org, hr, direct.id, directMember.id, 'offer', null), /must accept the LOI/);
  } finally { await db.close(); }
});
