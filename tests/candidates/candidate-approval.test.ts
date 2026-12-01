import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { it } from 'node:test';
import { approvalAction, approvalLetter, candidateApprovalOverview, openApprovalLink, respondToApprovalLink } from '../../backend/lib/candidates/candidate-approval';
import { APPROVAL_FIELDS, type ApprovalDetails } from '../../backend/lib/candidates/candidate-approval-types';
import { attachOfferPdf, publicOffer, publicOfferPdf, respondOnPage, sendFinalOfferEmail, staffOfferPdf, type FlowDeps } from '../../backend/lib/candidates/hiring';
import { addMembers, createPosition, listMembers, moveMember } from '../../backend/lib/candidates/positions';
import { CandidateActionError, createRecord } from '../../backend/lib/candidates/records';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const org = '11111111-1111-4111-8111-111111111111';
const manager = { id: '22222222-2222-4222-8222-222222222222', name: 'Hiring Manager' };
const hr = { id: '33333333-3333-4333-8333-333333333333', name: 'Recruiter' };
const tech = { id: '44444444-4444-4444-8444-444444444444', name: 'Tech Reviewer' };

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
    const stages = (await db.query<{ key: string }>('select key from recruitment_stages where organization_id=$1 order by sort_order', [org])).rows;
    assert.deepEqual(stages.map(x => x.key), ['sourced', 'pending_approval', 'approval_granted', 'salary_pending', 'salary_completed', 'offer']);
    for (const [user, role, email] of [[manager, 'manager', 'manager@example.test'], [hr, 'hr', 'hr@example.test'], [tech, 'tech', 'tech@example.test']] as const) {
      await db.query('insert into auth.users(id) values ($1)', [user.id]);
      await db.query("insert into users(id,full_name,email,phone) values ($1,$2,$3,'9876500001')", [user.id, user.name, email]);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values ($1,$2,$3)', [org, user.id, role]);
    }
    const client = pgliteSupabase(db);
    const position = await createPosition(client, org, hr, { title: 'Engineer', location: 'Noida' });
    await db.query("insert into recruitment_requisitions(organization_id,position_id,role_title,raised_by,raised_by_name,status,budget_max_ctc) values ($1,$2,'Engineer',$3,$4,'approved',650000)", [org, position.id, manager.id, manager.name]);
    const { record } = await createRecord(client, org, hr.id, { fullName: 'Candidate Name', email: 'candidate@example.test', phone: '9876500002' });
    await addMembers(client, org, hr, position.id, [record.id]);
    const [member] = await listMembers(client, org, position.id);
    const email: { to: string; subject: string; html: string; files?: Parameters<FlowDeps['sendEmail']>[3] }[] = [];
    const wa: string[][] = [];
    const notified: string[] = [];
    const deps: FlowDeps = {
      appUrl: 'https://app.test', async scorecardLink() { return null; },
      async sendEmail(to, subject, html, files) { email.push({ to, subject, html, files }); },
      async sendWhatsApp(input) { wa.push(input.templateParams); return { success: true }; },
      async notifyInApp(users) { notified.push(...users); },
    };
    const overview = async () => (await candidateApprovalOverview(client, org, record.candidateId))[0];
    const details = { ...Object.fromEntries(Object.keys(APPROVAL_FIELDS).map(key => [key, ''])), candidateName: record.fullName,
      profile: position.title, location: 'Noida', previousCtc: '480000', proposedCtc: '600000', budgetMax: '650000', joiningDate: '2026-12-15', remarks: 'Internal note' } as ApprovalDetails;
    const request = { action: 'request', target: 'raiser', memberId: member.id, details, channels: { email: true, whatsapp: false } };
    assert.equal((await overview()).raiser, manager.name);
    await assert.rejects(approvalAction(client, org, hr, request, deps), /Pending Approval/);
    await assert.rejects(moveMember(client, org, hr, position.id, member.id, 'approval_granted', null), /automatically/);
    const move = (target: string) => moveMember(client, org, hr, position.id, member.id, target, null);
    await move('pending_approval');
    await assert.rejects(approvalAction(client, org, hr, { ...request, target: 'tech', reviewerId: manager.id }, deps), /active test reviewer/);
    await approvalAction(client, org, hr, request, deps);
    assert.equal(email.at(-1)?.to, 'manager@example.test');
    assert.ok(!email.at(-1)?.html.includes('Internal note'));
    const getToken = (html: string) => /href="[^\"]+\/([\w-]+)"/.exec(html)?.[1] ?? '';
    const reviewToken = getToken(email.at(-1)!.html);
    const review = (await openApprovalLink(client, reviewToken, 'review'))!;
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', tech, { decision: 'approved', reason: '' }, deps), { status: 409 });
    await assert.rejects(respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'rejected', reason: '' }, deps), /Enter a reason/);
    await respondToApprovalLink(client, review, reviewToken, 'review', manager, { decision: 'changes', reason: 'Explain the joining date' }, deps);
    assert.equal((await overview()).packet?.reviewReason, 'Explain the joining date');
    assert.deepEqual(notified, [hr.id]);
    assert.equal(email.at(-1)?.to, 'hr@example.test');

    await approvalAction(client, org, hr, { ...request, latestId: review.row.id, target: 'tech', reviewerId: tech.id, details: { ...details, remarks: 'Date confirmed' } }, deps);
    assert.equal(email.at(-1)?.to, 'tech@example.test');
    assert.equal(await openApprovalLink(client, reviewToken, 'review'), null, 'a previous revision cannot approve');
    const secondToken = getToken(email.at(-1)!.html);
    const second = (await openApprovalLink(client, secondToken, 'review'))!;
    await respondToApprovalLink(client, second, secondToken, 'review', tech, { decision: 'approved', reason: 'Approved as revised' }, deps);
    assert.equal((await overview()).stage, 'approval_granted');
    assert.ok((await overview()).responses.some(response => response.reason === 'Explain the joining date'));
    const salary = { action: 'share', memberId: member.id, latestId: second.row.id, meetingUrl: 'https://meet.example.test/meeting', breakup: { Basic: 50_000 }, email: false };
    await assert.rejects(approvalAction(client, org, hr, { ...salary, breakup: { Basic: 10_000 } }, deps), /match the approved CTC/);
    const shared = await approvalAction(client, org, hr, salary, deps);
    const salaryToken = shared.url!.split('/').at(-1)!;
    const link = (await openApprovalLink(client, salaryToken, 'salary'))!;
    assert.equal(link.row.meeting_url, salary.meetingUrl);
    await assert.rejects(move('salary_completed'), /must agree/);
    await respondToApprovalLink(client, link, salaryToken, 'salary', null, { decision: 'agreed', reason: '' }, deps);
    assert.equal((await overview()).stage, 'salary_pending');
    assert.equal((await overview()).packet?.salaryResponse, 'agreed');
    await assert.rejects(approvalLetter(client, org, member.id, hr), /Complete the salary discussion/);
    await move('salary_completed');

    const draft = await approvalLetter(client, org, member.id, hr);
    assert.match(draft.letter, /Candidate Name/);
    const letter = 'Dear Candidate Name, your agreed terms include the joining date {{joining_date}}.';
    const beforeLoi = email.length;
    const sent = await approvalAction(client, org, hr, { action: 'loi', memberId: member.id, latestId: second.row.id,
      letter, joiningDate: '2026-12-15', channels: { email: false, whatsapp: true } }, deps);
    assert.deepEqual(sent.warnings, []);
    assert.equal(email.length, beforeLoi);
    assert.equal(wa.length, 1);
    const loiToken = wa[0].find(value => value.includes('/offer/'))!.split('/').at(-1)!;
    assert.match((await publicOffer(client, loiToken))!.letter, /2026-12-15/);
    assert.equal((await overview()).stage, 'salary_completed');
    assert.equal((await overview()).loi?.status, 'released');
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
    await respondOnPage(client, loiToken, { response: 'accepted' }, deps);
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
    assert.deepEqual(email.at(-1)?.files?.[0], { filename: 'Offer Letter.pdf', content: pdf, contentType: 'application/pdf' });
    assert.equal((await overview()).offerLetter?.emailState, 'sent');
    assert.ok((await overview()).offerLetter?.emailedAt);
    await assert.rejects(sendFinalOfferEmail(client, org, hr, offer.id, mail, deps), /already been emailed/);
  } finally { await db.close(); }
});
