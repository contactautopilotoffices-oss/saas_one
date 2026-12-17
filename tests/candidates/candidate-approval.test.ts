import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { approvalAction, approvalLetter, approvalTeams, candidateApprovalOverview, openApprovalLink, respondToApprovalLink, type ApprovalWorkflowDeps } from '../../backend/lib/candidates/candidate-approval';
import { APPROVAL_FIELDS, DEFAULT_APPROVAL_FORM, type ApprovalDetails } from '../../backend/lib/candidates/candidate-approval-types';
import { DEFAULT_CTC_FORM, ctcTotals } from '../../backend/lib/candidates/ctc-calculator';
import { attachOfferPdf, instantToIst, publicOffer, publicOfferPdf, respondOnPage, sendFinalOfferEmail, staffOfferPdf, type FlowDeps } from '../../backend/lib/candidates/hiring';
import { addMembers, createPosition, listMembers, moveMember } from '../../backend/lib/candidates/positions';
import { CandidateActionError, createRecord } from '../../backend/lib/candidates/records';
import { loadRecruitmentConfig, saveCandidateApprovalForm, saveCtcForm } from '../../backend/lib/candidates/requisitions';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const org = '11111111-1111-4111-8111-111111111111';
const manager = { id: '22222222-2222-4222-8222-222222222222', name: 'Hiring Manager' };
const hr = { id: '33333333-3333-4333-8333-333333333333', name: 'Recruiter' };
const tech = { id: '44444444-4444-4444-8444-444444444444', name: 'Tech Reviewer' };
const tech2 = { id: '55555555-5555-4555-8555-555555555555', name: 'Second Tech Reviewer' };

it('revises candidate approval, moves stages on replies, and sends the editable LOI through the selected channel', async () => {
  const db = await freshDb();
  try {
    await db.exec('create role service_role');
    await db.exec(readFileSync('supabase/migrations/20261129000005_recruitment_joining.sql', 'utf8'));
    await db.query('insert into organizations(id) values ($1)', [org]);
    await db.query("insert into recruitment_stages(organization_id,key,name,column_name,kind,sort_order) values ($1,'sourced','Sourced','Sourced','progress',10),($1,'salary_pending','Salary discussion pending','Salary discussion','progress',20),($1,'offer','Offer','Offer','progress',30)", [org]);
    await db.exec(readFileSync('supabase/migrations/20261201000002_recruitment_candidate_approval.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261201000003_recruitment_offer_letter_stage.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261201000005_recruitment_offer_letter_email.sql', 'utf8'));
    await db.exec(readFileSync('supabase/migrations/20261202000001_recruitment_approval_test_reviews.sql', 'utf8'));
    await db.exec('create table if not exists task_assignments (id uuid primary key)');
    for (const migration of ['20261029100001_meeting_notes', '20261029100005_meeting_notes_spaces', '20261118000001_meeting_notes_online', '20261201000007_recruitment_salary_meetings', '20261203000001_recruitment_salary_drafts', '20261203000002_recruitment_testing_stage_progression', '20261203000003_recruitment_restore_live_stage_gates','20261214000004_generated_offer_letters','20261214000005_recruitment_approval_before_salary','20261217000005_recruitment_group_approval']) {
      await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
    }
    const stages = (await db.query<{ key: string }>('select key from recruitment_stages where organization_id=$1 order by sort_order', [org])).rows;
    assert.deepEqual(stages.map(x => x.key), ['sourced', 'pending_approval', 'approval_granted', 'salary_pending', 'salary_completed', 'offer']);
    for (const [user, role, email] of [[manager, 'manager', 'manager@example.test'], [hr, 'hr', 'hr@example.test'], [tech, 'tech', 'tech@example.test'], [tech2, 'staff', 'tech2@example.test']] as const) {
      await db.query('insert into auth.users(id) values ($1)', [user.id]);
      await db.query("insert into users(id,full_name,email,phone) values ($1,$2,$3,'9876500001')", [user.id, user.name, email]);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)', [org, user.id, role]);
    }
    await db.exec('create table if not exists departments (id uuid primary key default gen_random_uuid(), code text, is_active boolean default true)');
    await db.query("insert into employee_profiles(organization_id,user_id,department,employee_code,first_name,last_name) values ($1,$2,'Tech','STAFF','Test','Reviewer')", [org, tech2.id]);
    const client = pgliteSupabase(db);
    assert.deepEqual((await approvalTeams(client, org)).tech.map(person => person.id), [tech2.id, tech.id]);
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
    await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,raised_by,raised_by_name,status,budget_max_ctc) values ($1,$2,'Engineer',$3,$4,'approved',650000)", [org, position.id, manager.id, manager.name]);
    const { record } = await createRecord(client, org, hr.id, { fullName: 'Candidate Name', email: 'candidate@example.test', phone: '9876500002' });
    await addMembers(client, org, hr, position.id, [record.id]);
    const [member] = await listMembers(client, org, position.id);
    const email: { to: string; subject: string; html: string; files?: Parameters<FlowDeps['sendEmail']>[3] }[] = [];
    const wa: string[][] = [];
    const notified: string[] = [];
    const deps: ApprovalWorkflowDeps = {
      appUrl: 'https://app.test', async scorecardLink() { return null; },
      async sendEmail(to, subject, html, files) { email.push({ to, subject, html, files }); },
      async sendWhatsApp(input) { wa.push(input.templateParams); return { success: true }; },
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
      profile: position.title, location: 'Noida', previousSalary: '22000', proposedSalary: '45120', previousCtc: '480000', proposedCtc: '638340',
      joiningCtcMonthly: '53195', joiningGrossMonthly: '48000', performanceBonus: '15000', joiningBonus: '5004',
      reason: 'Growth', budgetMax: '650000', joiningDate: '2026-12-15', remarks: 'Internal note' } as ApprovalDetails;
    const request = { action: 'request', target: 'raiser', memberId: member.id, details, channels: { email: true, whatsapp: false } };
    assert.equal((await overview()).raiser, manager.name);
    await assert.rejects(approvalAction(client, org, hr, request, deps), /Pending Approval/);
    await assert.rejects(moveMember(client, org, hr, position.id, member.id, 'approval_granted', null), /automatically/);
    const move = (target: string) => moveMember(client, org, hr, position.id, member.id, target, null);
    await move('pending_approval');
    {
      await db.query("update users set email='rushabh@worksquare.in' where id=$1", [tech.id]);
      await db.query("insert into employee_profiles(organization_id,user_id,reporting_manager_id,employee_code,first_name,last_name) values ($1,$2,$3,cast($2 as uuid)::text,'Test','Employee')", [org, manager.id, tech.id]);
      await db.query("update recruitment_requisitions set department='Operations' where position_id=$1", [position.id]);
      await db.query('insert into recruitment_hr_rules(organization_id,revision,routes) values($1,1,$2)',[org,JSON.stringify({operations:{approvers:[manager.id,tech.id],overrides:[]}})]);
      const group=(await overview()).routing!;
      assert.equal(group.choose,false);
      assert.match(group.options[0].name,/Hiring/);
      const from=email.length;
      await approvalAction(client,org,hr,{...request,target:'route',reviewerId:manager.id},deps);
      assert.equal(email.length-from,2);
      const groupToken=/candidate-approval\/([\w-]+)/.exec(email.at(-1)!.html)![1];
      const groupLink=(await openApprovalLink(client,groupToken,'review'))!;
      const accept=(actor:typeof tech)=>respondToApprovalLink(client,groupLink,groupToken,'review',actor,{decision:'approved',reason:''},deps);
      await assert.rejects(accept(tech2));
      await accept(tech);
      await assert.rejects(accept(manager));
      assert.equal((await overview()).stage,'approval_granted');
      await db.query("delete from recruitment_hr_rules where organization_id=$1",[org]);
      await db.query("delete from recruitment_candidate_approvals where member_id=$1",[member.id]);
      await db.query("update candidate_position_members set stage='pending_approval' where id=$1",[member.id]);
      email.length=from;
      notified.length=0;
      const withoutHead = (await overview()).routing!;
      assert.equal(withoutHead.missingHod, true);
      assert.deepEqual(withoutHead.options.map(o => o.id), [tech.id]);
      await db.query("update organization_settings set recruitment_config=jsonb_set(recruitment_config,'{departmentHeads}',$1::jsonb) where organization_id=$2", [JSON.stringify([{ department:'Operations', userId: manager.id }]), org]);
      const choice = (await overview()).routing!;
      assert.equal(choice.choose, true);
      assert.deepEqual(choice.options.map(o => o.id), [manager.id, tech.id]);
      await assert.rejects(approvalAction(client, org, hr, request, deps), /approval route/);
      await assert.rejects(approvalAction(client, org, hr, { ...request, target:'route', reviewerId:tech2.id }, deps), /eligible reviewer/);
      await approvalAction(client, org, hr, { ...request, target:'route', reviewerId:tech.id }, deps);
      assert.equal(email.at(-1)?.to, 'rushabh@worksquare.in');
      const route = { steps: [{ level: 'manager', id: tech.id, name: tech.name }], directorChoice: false, candidateHod: false,
        businessApprover: { id: tech2.id, level: 'hod' } };
      await db.query('update recruitment_requisitions set approval_route=$1 where position_id=$2', [JSON.stringify(route), position.id]);
      const regular = (await overview()).routing!;
      assert.equal(regular.choose, false);
      assert.deepEqual(regular.options.map(o => o.id), [tech2.id]);
      await db.query('update recruitment_requisitions set approval_route=null where position_id=$1', [position.id]);
      await db.query("delete from recruitment_candidate_approvals where member_id=$1", [member.id]);
      await db.query("delete from employee_profiles where user_id=$1", [manager.id]);
      await db.query("update users set email='tech@example.test' where id=$1", [tech.id]);
    }
    await assert.rejects(approvalAction(client, org, hr, { ...request, details: { ...details, reason: '' } }, deps), /Fill in Hiring reason/);
    await approvalAction(client, org, hr, { ...request, channels: { email: true, whatsapp: true } }, deps);
    assert.equal(email.at(-1)?.to, 'manager@example.test');
    assert.ok(!email.at(-1)?.html.includes('Internal note'));
    const getToken = (html: string) => /href="[^\"]+\/([\w-]+)"/.exec(html)?.[1] ?? '';
    const reviewToken = getToken(email.at(-1)!.html);
    assert.deepEqual(wa.shift(), ['Hiring', record.fullName, position.title, `https://app.test/api/recruitment/candidate-approval/${reviewToken}`]);
    const review = (await openApprovalLink(client, reviewToken, 'review'))!;
    assert.deepEqual([review.row.details.performanceBonus, review.row.details.joiningBonus], ['15000', '5004']);
    assert.equal(review.row.details.percentageHike, '105');
    assert.deepEqual(review.row.details._form, fields);
    const countBeforeTest = email.length;
    await assert.rejects(approvalAction(client, org, hr, { ...request, target: 'tech', latestId: review.row.id }, deps), /individual/);
    await assert.rejects(approvalAction(client, org, hr, { ...request, target: 'tech', reviewerId: hr.id, latestId: review.row.id }, deps), /active HR or Tech/);
    await approvalAction(client, org, hr, { ...request, target: 'tech', reviewerId: tech2.id, latestId: review.row.id,
      channels: { email: true, whatsapp: true }, details: { ...details, profile: 'Edited profile', reason: 'Test hiring reason' } }, deps);
    assert.deepEqual(email.slice(countBeforeTest).map(mail => mail.to), ['tech2@example.test']);
    const testToken = getToken(email.at(-1)!.html);
    assert.deepEqual(wa.shift(), ['Second', record.fullName, position.title, `https://app.test/api/recruitment/candidate-approval/${testToken}`]);
    const testLink = (await openApprovalLink(client, testToken, 'review'))!;
    assert.equal(testLink.test, true);
    assert.equal(testLink.row.details.joiningCtcMonthly, '53195');
    assert.equal(testLink.row.details.proposedCtc, '638340');
    assert.equal(await openApprovalLink(client, testToken, 'salary'), null);
    await assert.rejects(respondToApprovalLink(client, testLink, testToken, 'review', tech, { decision: 'approved', reason: '' }, deps), /assigned account/);
    await respondToApprovalLink(client, testLink, testToken, 'review', tech2, { decision: 'changes', reason: 'Confirm <test> budget' }, deps);
    await assert.rejects(respondToApprovalLink(client, testLink, testToken, 'review', tech2, { decision: 'approved', reason: '' }, deps), /already been answered/);
    assert.equal((await overview()).stage, 'pending_approval');
    assert.equal((await overview()).packet?.id, review.row.id);
    assert.equal((await overview()).packet?.state, 'pending');
    await db.query("update recruitment_approval_test_reviews set review_expires_at = now() - interval '1 day' where id=$1", [testLink.row.id]);
    const testRevision = (await overview()).testReviews?.find(item => item.reviewer_name === tech2.name && item.state === 'changes');
    assert.equal(testRevision?.revision?.details.reason, 'Test hiring reason');
    assert.equal(testRevision?.revision?.details.profile, 'Edited profile');
    assert.equal(testRevision?.revision?.reviewerId, tech2.id);
    assert.equal(email.at(-1)?.to, 'hr@example.test');
    assert.match(email.at(-1)!.subject, /Test candidate approval returned for changes/);
    assert.match(email.at(-1)!.html, /Confirm &lt;test&gt; budget/);
    assert.deepEqual(notified, []);
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', tech, { decision: 'approved', reason: '' }, deps), { status: 409 });
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'rejected', reason: '' }, deps), /Enter a reason/);
    await respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'changes', reason: 'Explain the joining date' }, deps);
    assert.equal((await overview()).packet?.reviewReason, 'Explain the joining date');
    assert.equal((await overview()).packet?.details.remarks, 'Internal note');
    assert.equal((await overview()).packet?.details.joiningGrossMonthly, '48000');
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
    assert.equal((await overview()).packet?.details.proposedCtc, '638340');
    assert.equal(ctcTotals(firstDraft.lines).annual, 600000);
    assert.equal(ctcTotals(firstDraft.lines).net, 44950);
    assert.deepEqual((await overview()).packet?.salaryDraft?.inputs, { ...inputs, ...overrides });
    assert.deepEqual((await overview()).packet?.salaryDraft?.lines, firstDraft.lines);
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
    const draft = await approvalLetter(client, org, member.id, hr);
    assert.match(draft.letter, /Candidate Name/);
    assert.equal(draft.annexure.gross, 48000);
    const letter = 'Dear Candidate Name, your agreed terms include the joining date {{joining_date}}.';
    const beforeLoi = email.length;
    await assert.rejects(approvalAction(client, org, hr, { action: 'loi', memberId: member.id, latestId: second.row.id,
      draftId: firstDraft.id, letter, joiningDate: '2026-12-15', channels: { email: false, whatsapp: true } }, deps), /draft changed/);
    const sent = await approvalAction(client, org, hr, { action: 'loi', memberId: member.id, latestId: second.row.id,
      draftId: edited.id, letter, joiningDate: '2026-12-15', channels: { email: false, whatsapp: true } }, deps);
    assert.deepEqual(sent.warnings, []);
    assert.equal(email.length, beforeLoi);
    assert.equal(wa.length, 1);
    const loiToken = wa[0].find(value => value.includes('/offer/'))!.split('/').at(-1)!;
    const publicLoi = (await publicOffer(client, loiToken))!;
    assert.match(publicLoi.letter, /2026-12-15/);
    assert.equal(publicLoi.breakup.gross, 48000);
    assert.deepEqual(publicLoi.breakup.bonuses, [['Performance bonus', 15000], ['Joining bonus (one-time)', 5004]]);
    assert.equal(publicLoi.breakup.annualCtc, ctcTotals(edited.lines).annual);
    assert.deepEqual(publicLoi.breakup.other, [], 'internal payroll details stay out of the public annexure');
    assert.equal((await overview()).stage, 'salary_completed');
    assert.equal((await overview()).loi?.status, 'released');
    await assert.rejects(save(49000, edited.id), /delivered/);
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
    assert.deepEqual((await overview()).offerLetter, { offerId: offer.id, fileName: null, generatedRevision: null, uploadedRevision: null, emailState: null, emailedAt: null });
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

    const generated = Buffer.from('%PDF-1.7 generated and reviewed');
    const revision = randomUUID();
    await db.query("update recruitment_offers set generated_offer_pdf=$2, generated_offer_revision=$3 where id=$1", [offer.id, generated.toString('base64'), revision]);
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, mail, deps), /Choose the uploaded or generated/);
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, {...mail, source:'generated',revision:randomUUID()}, deps), /PDF changed/);
    assert.deepEqual((await staffOfferPdf(client, org, offer.id, true))?.content, pdf);
    await sendFinalOfferEmail(client, org, hr, offer.id, {...mail,source:'generated',revision}, deps);
    assert.deepEqual(email.at(-1)?.files?.[0]?.content, generated);
    assert.doesNotMatch(email.at(-1)!.html, /<h2>Salary annexure/);

    const alternatePosition = await createPosition(client, org, hr, { title: 'Test Engineer' });
    await addMembers(client, org, hr, alternatePosition.id, [record.id]);
    const [alternateMember] = await listMembers(client, org, alternatePosition.id);
    const alternateStage = (stage: string) => moveMember(client, org, hr, alternatePosition.id, alternateMember.id, stage, null);
    await alternateStage('pending_approval');
    await assert.rejects(alternateStage('salary_pending'), /automatically/);
    const approvals = [];
    for (const [reviewer, target] of [[hr, 'hr'], [tech, 'tech']] as const) {
      await approvalAction(client, org, hr, { ...request, memberId: alternateMember.id, target, reviewerId: reviewer.id,
        details: { ...details, profile: alternatePosition.title } }, deps);
      const token = getToken(email.at(-1)!.html);
      approvals.push({ reviewer, token, link: (await openApprovalLink(client, token, 'review'))! });
    }
    const results = await Promise.all(approvals.map(({ reviewer, token, link: approval }) =>
      respondToApprovalLink(client, approval, token, 'review', reviewer, { decision: 'approved', reason: '' }, deps)));
    assert.equal(results.filter(result => result.includes('moved to Approval Granted')).length, 1);
    const alternate = (await candidateApprovalOverview(client, org, record.candidateId)).find(row => row.memberId === alternateMember.id)!;
    assert.equal(alternate.raiser, null);
    assert.equal(alternate.stage, 'approval_granted');
    assert.equal(alternate.packet?.state, 'approved');
    assert.equal(alternate.packet?.details.profile, alternatePosition.title);
    assert.equal(alternate.testReviews?.filter(review => review.state === 'approved').length, 2);
    await assert.rejects(alternateStage('salary_completed'), /must agree/);
    await assert.rejects(alternateStage('offer'), /must accept the LOI/);
  } finally { await db.close(); }
});
