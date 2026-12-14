import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { installMh6 } from '../hr/mh6-fixture';
import { database } from './mh2-fixture';
import { test } from 'node:test';

import { pgliteSupabase } from './pglite-supabase';
import {
  candidateDocuments,
  documentInvite,
  onboardingFile,
  openOnboardingValue,
  sealVerificationReport,
} from '../../backend/lib/candidates/onboarding-documents';
import { deliverWorkflowNotice } from '../../backend/lib/candidates/onboarding-workflow';
import { deliverDocumentMail } from '../../backend/lib/candidates/onboarding-document-mail';
import { publicOffer, respondOnPage, retryHandover } from '../../backend/lib/candidates/hiring';
import { createPosition } from '../../backend/lib/candidates/positions';
import { createRecord } from '../../backend/lib/candidates/records';

test('runs MH2 from an accepted LOI or manual handoff through joining, probation and closure, including exceptions', async () => {
  const db = await database();
  try {
    const org = randomUUID(), site = randomUUID(), id = randomUUID();
    await db.query('insert into organizations(id) values ($1)', [org]);
    await db.query("insert into properties(id,organization_id,name,code) values ($1,$2,'Mumbai','MUM')", [
      site,
      org,
    ]);
    const addUser = async (role: string) => {
      const user = randomUUID();
      await db.query('insert into auth.users(id) values($1)', [user]);
      await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [
        user,
        role,
        user + '@example.test',
      ]);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [
        org,
        user,
        role,
      ]);
      return user;
    };
    const ops = await addUser('hr_ops'),
      head = await addUser('hr_head'),
      hr = await addUser('hr'),
      manager = await addUser('staff'),
      hod = await addUser('hod');
    for (const user of [ops, hr]) {
      await db.query(
        'insert into property_memberships(organization_id,property_id,user_id,is_active) values($1,$2,$3,true)',
        [org, site, user],
      );
    }
    await db.query('insert into organization_settings(organization_id,recruitment_config) values($1,$2)', [
      org,
      JSON.stringify({ departmentHeads: [{ department: 'Engineering', userId: hod }] }),
    ]);
    const profile = {
      name: 'Synthetic Joiner',
      email: 'joiner@example.test',
      phone: '+91 90000 00001',
      dob: '1998-01-01',
      gender: 'female',
      address: 'Test address',
      role: 'Engineer',
      department: 'Engineering',
      site,
      location: 'Mumbai',
      manager,
      employmentType: 'onroll',
      grade: 'G2',
      ctc: '600000',
      salaryTemplate: 'Annual A',
      offerDate: '2024-05-01',
      offerRef: 'LOI-TEST-1',
      approvalRef: 'APP-1',
      joiningDate: '2024-07-02',
      noticeServed: '30',
      probationMonths: '6',
      requisition: 'REQ-1',
      requisitionType: 'new',
      source: 'Direct',
    };
    const packs = ['policy', 'training'].map((kind) => ({
      kind,
      label: 'Company ' + kind,
      version: '2024.1',
      url: 'https://kb.example.test/' + kind,
      mandatory: true,
    }));
    await db.query('select mh2_configure($1,$2,$3)', [
      org,
      head,
      JSON.stringify({ kind: 'settings', revision: 0, config: { packs } }),
    ]);
    const apply = async (payload: object, revision: number) =>
      (await db.query<{ v: { id?: string; issues?: string[] } }>(
        'select mh2_update_intake($1,$2,$3,$4,$5,null) v',
        [org, ops, id, revision, JSON.stringify(payload)],
      )).rows[0].v;
    const incomplete = await apply({ ...profile, address: '' }, 0);
    assert.ok(incomplete.issues?.includes('address'));
    assert.equal((await db.query('select id from recruitment_onboarding_cases')).rows.length, 0);
    const result = await apply({ address: profile.address }, 1);
    assert.ok(result.id);
    const caseId = result.id!;
    const client = pgliteSupabase(db);
    process.env.MH2_DOCUMENT_KEY = Buffer.alloc(32, 17).toString('base64');
    const pdf = Buffer.from('%PDF-1.4\nsynthetic onboarding test\n%%EOF');
    const state = async () =>
      (await db.query<{ phase: string; revision: number; probation_end: string }>(
        'select phase,revision,probation_end::text from mh2_lifecycle where case_id=$1',
        [caseId],
      )).rows[0];
    const act = async (actor: string, input: object) =>
      db.query('select mh2_command($1,$2,$3,$4,$5)', [
        org,
        actor,
        caseId,
        (await state()).revision,
        JSON.stringify(input),
      ]);
    const checklist = async () =>
      (await db.query<
        {
          revision: number;
          checklist: { id: string; code: string; originalId?: string; required: boolean }[];
        }
      >('select checklist,revision from recruitment_onboarding_cases where id=$1', [caseId])).rows[0];
    assert.equal((await state()).phase, 'documents');
    await assert.rejects(act(ops, { action: 'join', date: '2024-07-02' }), /verification/);
    for (const item of (await checklist()).checklist.filter((v) => v.required)) {
      if (item.code === 'appointment') {
        await onboardingFile(client, {
          org,
          id: caseId,
          item: item.id,
          actor: ops,
          email: null,
          purpose: 'appointment',
        }, pdf);
      }
      const latest = (await checklist()).checklist.find((v) => v.id === item.id)!;
      await onboardingFile(
        client,
        {
          org,
          id: caseId,
          item: item.id,
          actor: null,
          email: profile.email,
          purpose: 'submission',
          original: latest.originalId,
        },
        pdf,
        item.code === 'pan'
          ? { code: 'pan', value: 'ABCDE1234F' }
          : item.code === 'bank'
          ? { code: 'bank', value: '0123456789' }
          : undefined,
      );
      await db.query('select recruitment_write_onboarding($1,$2,$3,$4)', [
        org,
        ops,
        'HR Operations',
        JSON.stringify({
          action: 'review',
          id: caseId,
          itemId: item.id,
          status: 'verified',
          revision: (await checklist()).revision,
        }),
      ]);
    }
    assert.equal((await state()).phase, 'verification');
    await act(ops, { action: 'verification', outcome: 'discrepancy', report: 'synthetic-encrypted-report' });
    await act(head, { action: 'verification_head', outcome: 'conditional', reason: 'Evidence received' });
    await assert.rejects(act(ops, { action: 'join', date: '2024-07-02' }), /verification/);
    await act(hod, {
      action: 'verification_hod',
      outcome: 'conditional',
      reason: 'Department approved conditions',
    });
    await act(ops, { action: 'join', date: '2024-07-01' });
    await act(ops, { action: 'join', date: '2024-07-01' });
    assert.equal((await state()).probation_end, '2025-01-01');
    assert.equal(
      (await db.query('select employee_code from employee_profiles where actual_joining_date is not null'))
        .rows.length,
      1,
    );
    assert.equal(
      (await db.query<Record<string, string>>('select effective_date::text from hr_payroll_joiners')).rows[0]
        .effective_date,
      '2024-07-01',
    );
    assert.equal((await db.query('select code from mh2_tasks where case_id=$1', [caseId])).rows.length, 10);
    const detail = async (actor: string) =>
      (await db.query<
        {
          v: {
            profile: Record<string, string>;
            tasks: { kind: string; canAct: boolean }[];
            flow: { verification?: string };
          };
        }
      >('select mh2_detail($1,$2,$3) v', [org, actor, caseId])).rows[0].v;
    assert.equal((await detail(manager)).profile.ctc, undefined);
    assert.equal((await detail(ops)).profile.ctc, '600000');
    const protection = await db.query<{ sealed: boolean; logged: boolean }>(
      `select pay_cipher is not null and not (profile ?| array['ctc','salaryTemplate','salaryBreakup']) as sealed,
       exists(select from mh2_history where case_id=$1 and actor_id=$2 and event='salary_read') as logged
       from mh2_intakes where case_id=$1`,
      [caseId, ops],
    );
    assert.deepEqual(protection.rows[0], { sealed: true, logged: true });
    assert.equal((await detail(hod)).flow.verification, 'discrepancy');
    await assert.rejects(db.query('select mh2_read_report($1,$2,$3)', [org, manager, caseId]), {
      code: '42501',
    });
    await assert.rejects(db.query('select mh2_export($1,$2)', [org, manager]), { code: '42501' });
    const staff = await addUser('staff'), it = await addUser('it'), admin = await addUser('admin');
    await db.query('update employee_profiles set user_id=$1 where actual_joining_date is not null', [staff]);
    await db.query(
      "insert into employee_profiles(organization_id,user_id,employee_code,first_name,last_name,email,department,location,is_active) values($1,$2,'B001','Test','Buddy','buddy@example.test','Engineering','Mumbai',true)",
      [org, manager],
    );
    await act(hr, { action: 'buddy', userId: manager });
    assert.ok((await detail(it)).tasks.every((t) => t.kind === 'it' && t.canAct));
    await db.query('select mh2_tick()');
    assert.equal((await state()).phase, 'probation');
    assert.equal(
      (await db.query<Record<string, string>>('select default_outcome from mh2_lifecycle where case_id=$1', [
        caseId,
      ])).rows[0].default_outcome,
      'pending_review',
    );
    await act(manager, { action: 'recommend', outcome: 'confirm', reason: 'Goals met' });
    await act(hod, { action: 'hod_review', outcome: 'confirm', reason: 'Department approved' });
    await act(head, { action: 'head_review', outcome: 'confirm', reason: 'Approved' });
    await assert.rejects(act(ops, { action: 'release_letter' }), /placeholder/);
    await act(ops, { action: 'save_letter', body: 'Signed by {{manager_name}}' });
    await assert.rejects(act(ops, { action: 'release_letter' }), /manager_name/);
    await act(ops, { action: 'save_letter', body: 'Your appointment is confirmed.' });
    await act(ops, { action: 'release_letter' });
    await assert.rejects(act(ops, { action: 'close' }), /mandatory/);
    const tasks = (await db.query<{ id: string; kind: string; code: string }>(
      'select * from mh2_tasks where case_id=$1',
      [caseId],
    )).rows;
    for (const task of tasks) {
      const assignee = ({
        it,
        admin,
        feedback: staff,
        checkin: manager,
        policy: staff,
        training: staff,
        induction: task.code === 'hr-induction' ? hr : hod,
      })[task.kind as 'it'];
      if (task.kind === 'it') await act(it, { action: 'ack_ticket', taskId: task.id });
      await act(assignee, { action: 'task', taskId: task.id, reason: 'Completed' });
    }
    await assert.rejects(act(ops, { action: 'close' }), /cut-off/);
    const configure = async (input: object) =>
      db.query('select mh2_configure($1,$2,$3)', [org, head, JSON.stringify(input)]);
    // The July fixture represents a timely July confirmation entered before its cycle closed.
    await db.query(
      "update hr_payroll_joiners set confirmed_at='2024-07-20T10:00:00+05:30' where onboarding_case_id=$1",
      [caseId],
    );
    await configure({ kind: 'cutoff', date: '2024-07-25' });
    await act(ops, { action: 'close' });
    assert.equal((await state()).phase, 'closed');
    assert.equal(
      (await db.query<Record<string, string>>('select payroll_month::text from hr_payroll_joiners')).rows[0]
        .payroll_month,
      '2024-07-01',
    );
    await assert.rejects(act(ops, { action: 'reopen', reason: 'Review requested' }), { code: '42501' });
    await act(head, { action: 'reopen', reason: 'Review requested' });
    assert.equal((await state()).phase, 'probation');
    await db.query("delete from mh2_history where case_id=$1 and event='head_review'", [caseId]);
    assert.equal(
      (await db.query("select event from mh2_history where event in ('head_review','audit_edit_denied')"))
        .rows.length,
      2,
    );
    await configure({ kind: 'settings', revision: 1, config: { exportUsers: [ops] } });
    const file = (await db.query<{ v: { rows: unknown[][]; count: number } }>(
      "select mh2_payroll($1,$2,'2024-07-01',true) v",
      [org, ops],
    )).rows[0].v;
    assert.equal(file.count, 1);
    assert.equal(file.rows[0][2], '2024-07-01');
    assert.equal(file.rows[0][4], '600000');
    const repeated = await db.query<{ v: { rows: unknown[][] } }>(
      "select mh2_payroll($1,$2,'2024-07-01',true) v",
      [org, ops],
    );
    assert.deepEqual(repeated.rows[0].v.rows, file.rows);
    const sealedPayroll = await db.query<{ sealed: boolean }>(
      "select released_input is not null and pg_typeof(released_input)='bytea'::regtype as sealed from hr_payroll_joiners where onboarding_case_id=$1",
      [caseId],
    );
    assert.equal(sealedPayroll.rows[0].sealed, true);
    assert.equal(
      (await db.query<{ v: unknown[] }>('select mh2_export($1,$2) v', [org, ops])).rows[0].v.length,
      1,
    );
    const other = await addUser('hr_ops');
    assert.equal(
      (await db.query<{ v: { total: number } }>('select mh2_workspace($1,$2) v', [org, other])).rows[0].v
        .total,
      0,
    );
    await assert.rejects(db.query('select mh2_detail($1,$2,$3)', [org, other, caseId]), { code: '42501' });
    const alerts =
      (await db.query("select event_key from mh2_deliveries where title='Overdue onboarding task'")).rows;
    assert.ok(alerts.length > 0);
    const snapshots = await db.query<{ v: { rows: object[] } }>('select mh2_workspace($1,$2) v', [org, head]);
    assert.equal(snapshots.rows[0].v.rows.length, 1);

    // Exercise the real accepted-LOI entry and the Recruitment vacancy transitions.
    const role = await createPosition(client, org, { id: ops, name: 'HR' }, {
      title: 'Engineer',
      department: 'Engineering',
      location: 'Mumbai',
      openings: 1,
    });
    // The request form stores the city as location and the picked property and manager in form_details
    // (20261206000011); the handoff takes all three from there.
    await db.exec('alter table recruitment_requisitions add column if not exists form_details jsonb');
    const [req] = (await db.query<{ id: string }>(
      "insert into recruitment_requisitions(organization_id,position_id,role_title,status,raised_by,positions,location,form_details) values($1,$2,'Engineer','approved',$3,1,'Mumbai',$4) returning id",
      [org, role.id, ops, JSON.stringify({ property: { id: site, name: 'Mumbai' }, manager: { id: manager, name: 'staff' } })],
    )).rows;
    const deps = {
      sendEmail: async () => {},
      scorecardLink: async () => null,
      appUrl: 'https://example.test',
    };
    process.env.NEXT_PUBLIC_APP_URL = deps.appUrl;
    async function accepted(suffix: string) {
      const email = suffix + '@example.test', token = randomUUID().replaceAll('-', ''), offer = randomUUID();
      const { record } = await createRecord(client, org, ops, { fullName: 'Candidate ' + suffix, email });
      await db.query(
        "insert into recruitment_interviews(id,organization_id,candidate_id,position_id,status,at,at_local) values(gen_random_uuid(),$1,$2,$3,'done',now(),'2024-06-01T09:00')",
        [org, record.candidateId, role.id],
      );
      await db.query(
        "insert into recruitment_offers(id,organization_id,candidate_id,position_id,requisition_id,proposed_ctc,status,joining_date,public_token,created_by,released_at) values($1,$2,$3,$4,$5,700000,'released','2024-07-01',$6,$7,now())",
        [offer, org, record.candidateId, role.id, req.id, token, ops],
      );
      // A candidate added with only a name and email: the page asks for every detail only they can give.
      assert.deepEqual((await publicOffer(client, token))?.needs, ['dateOfBirth', 'gender', 'phone', 'currentAddress', 'noticePeriodDays']);
      const joiner = { dateOfBirth: '1994-03-09', gender: 'Prefer not to say', phone: '+91 91234 56' + suffix.slice(-3), currentAddress: '21 Marine Drive, Churchgate, Mumbai', permanentAddress: '7 Temple Road, Nashik', noticePeriodDays: '30' };
      assert.deepEqual(await respondOnPage(client, token, { response: 'accepted', joiner }, deps), {
        status: 'accepted',
      });
      const [pending] =
        (await db.query<{ id: string; case_id: string | null; revision: number; issues: string[]; profile: Record<string, string> }>(
          'select * from mh2_intakes where offer_id=$1',
          [offer],
        )).rows;
      assert.equal(pending.case_id, null);
      // The candidate's own details reach the handoff, so HR is only asked for what Recruitment lacks.
      for (const field of ['dob', 'gender', 'phone', 'address', 'noticeServed', 'valid mobile']) assert.ok(!pending.issues.includes(field), field);
      assert.deepEqual(
        [pending.profile.dob, pending.profile.gender, pending.profile.phone, pending.profile.address, pending.profile.permanentAddress, pending.profile.noticeServed],
        [joiner.dateOfBirth, joiner.gender, joiner.phone, joiner.currentAddress, joiner.permanentAddress, joiner.noticePeriodDays],
      );
      // City, property and reporting manager come from the requisition, so HR need not pick them again.
      assert.deepEqual([pending.profile.location, pending.profile.site, pending.profile.manager], ['Mumbai', site, manager]);
      for (const field of ['registered site', 'active reporting manager']) assert.ok(!pending.issues.includes(field), field);
      const completed =
        (await db.query<{ v: { id: string } }>('select mh2_update_intake($1,$2,$3,$4,$5,null) v', [
          org,
          ops,
          pending.id,
          pending.revision,
          JSON.stringify({
            ...profile,
            name: 'Candidate ' + suffix,
            phone: '9100000' + suffix.slice(-3),
            email,
            offerRef: offer,
            source: 'Recruitment',
            site,
          }),
        ])).rows[0].v;
      assert.ok(completed.id, 'admit the completed accepted offer');
      await retryHandover(client, org, offer, deps);
      assert.equal(
        (await db.query('select id from recruitment_onboarding_cases where offer_id=$1', [offer])).rows
          .length,
        1,
      );
      await assert.rejects(db.query("update recruitment_offers set status='joined' where id=$1", [offer]), {
        code: 'P4090',
      });
      const id = completed.id;
      const cmd = async (actor: string, input: object) =>
        db.query('select mh2_command($1,$2,$3,(select revision from mh2_lifecycle where case_id=$3),$4)', [
          org,
          actor,
          id,
          JSON.stringify(input),
        ]);
      return { id, email, offer, cmd };
    }
    const absent = await accepted('absent101');
    await absent.cmd(ops, { action: 'no_show', reason: 'No reply to HR follow-ups', noResponse: true });
    assert.equal(
      (await db.query<{ fulfilment_status: string }>(
        'select fulfilment_status from recruitment_requisitions where id=$1',
        [req.id],
      )).rows[0].fulfilment_status,
      'reopened',
    );
    assert.equal(
      (await db.query<{ status: string }>('select status from recruitment_offers where id=$1', [
        absent.offer,
      ])).rows[0].status,
      'dropped',
    );
    await assert.rejects(
      candidateDocuments(client, documentInvite(org, absent.id, absent.email).split('#')[1]),
      { status: 404 },
    );
    const normal = await accepted('normal102');
    const response = (action: string, note: string) =>
      db.query('select mh2_candidate_response($1,$2,$3,$4,$5)', [org, normal.id, normal.email, action, note]);
    await response('contact', 'Please move the date.');
    await normal.cmd(ops, {
      action: 'date_request',
      date: '2024-07-09',
      reason: 'Candidate requested later start',
    });
    await normal.cmd(hod, { action: 'date_decision', outcome: 'approve', reason: 'Site agreed' });
    const [dates] = (await db.query<{ original_joining_date: string; joining_date: string }>(
      'select l.original_joining_date::text,c.joining_date::text from mh2_lifecycle l join recruitment_onboarding_cases c on c.id=l.case_id where c.id=$1',
      [normal.id],
    )).rows;
    assert.deepEqual(dates, { original_joining_date: '2024-07-01', joining_date: '2024-07-09' });
    await response('confirm', '');
    const welcome = async () =>
      db.query('update mh2_document_mail set due_at=now() where case_id=$1 and item_id is null', [normal.id]);
    await db.query("update mh2_document_mail set due_at=now()+interval '30 days' where case_id<>$1", [
      normal.id,
    ]);
    for (let n = 0; n < 3; n++) {
      await welcome();
      assert.equal(await deliverDocumentMail(client, async () => {}), 'sent');
    }
    assert.equal(
      (await db.query(
        "select recipient from mh2_deliveries where case_id=$1 and title='Documents still outstanding' and recipient=$2",
        [normal.id, hr],
      )).rows.length,
      1,
    );
    async function verifyAll(id: string, email: string) {
      const get = async () =>
        (await db.query<
          {
            revision: number;
            checklist: { id: string; code: string; required: boolean; originalId?: string }[];
          }
        >('select checklist,revision from recruitment_onboarding_cases where id=$1', [id])).rows[0];
      for (const item of (await get()).checklist.filter((d) => d.required)) {
        if (item.code === 'appointment') {
          await onboardingFile(client, {
            org,
            id,
            item: item.id,
            actor: ops,
            email: null,
            purpose: 'appointment',
          }, pdf);
        }
        const original = (await get()).checklist.find((d) => d.id === item.id)?.originalId;
        const scope = {
          org,
          id,
          item: item.id,
          actor: null,
          email,
          purpose: 'submission' as const,
          original,
        };
        if (item.code === 'pan') {
          await assert.rejects(onboardingFile(client, scope, pdf, { code: 'pan', value: 'invalid' }), {
            status: 400,
          });
        }
        await onboardingFile(
          client,
          scope,
          pdf,
          item.code === 'pan'
            ? { code: 'pan', value: 'ABCDE1234F' }
            : item.code === 'bank'
            ? { code: 'bank', value: '0000123456' }
            : undefined,
        );
        await db.query('select recruitment_write_onboarding($1,$2,$3,$4)', [
          org,
          ops,
          'Ops',
          JSON.stringify({
            action: 'review',
            id,
            itemId: item.id,
            status: 'verified',
            revision: (await get()).revision,
          }),
        ]);
      }
    }
    await verifyAll(normal.id, normal.email);
    await normal.cmd(ops, {
      action: 'verification',
      outcome: 'clear',
      report: sealVerificationReport(org, normal.id, pdf),
    });
    const secret =
      (await db.query<{ v: string }>('select mh2_read_report($1,$2,$3) v', [org, head, normal.id])).rows[0].v;
    assert.deepEqual(
      openOnboardingValue(Buffer.from([org, normal.id, 'verification'].join('/')), secret),
      pdf,
    );
    await normal.cmd(ops, { action: 'join', date: '2024-07-12' });
    assert.equal(
      (await db.query<{ fulfilment_status: string }>(
        'select fulfilment_status from recruitment_requisitions where id=$1',
        [req.id],
      )).rows[0].fulfilment_status,
      'filled',
    );
    assert.equal(
      (await db.query<{ probation_end: string }>(
        'select probation_end::text from mh2_lifecycle where case_id=$1',
        [normal.id],
      )).rows[0].probation_end,
      '2025-01-12',
    );
    // An unacknowledged IT ticket survives a missed dispatch and has one stable identity.
    await db.query(
      "update recruitment_onboarding_cases set activated_at=now()-interval '3 days' where id=$1",
      [normal.id],
    );
    await db.query('select mh2_tick()');
    assert.equal(
      (await db.query("select id from mh2_tasks where case_id=$1 and kind='it'", [normal.id])).rows.length,
      1,
    );
    await normal.cmd(manager, {
      action: 'recommend',
      outcome: 'extend',
      date: '2099-01-01',
      reason: 'More training',
    });
    await normal.cmd(hod, {
      action: 'hod_review',
      outcome: 'extend',
      date: '2099-01-01',
      reason: 'Approved',
    });
    await normal.cmd(head, {
      action: 'head_review',
      outcome: 'extend',
      date: '2099-01-01',
      reason: 'Approved',
    });
    await normal.cmd(ops, { action: 'save_letter', body: 'Extension to 2099-01-01' });
    await normal.cmd(ops, { action: 'release_letter' });
    assert.equal(
      (await db.query<{ round: number }>('select review_round as round from mh2_lifecycle where case_id=$1', [
        normal.id,
      ])).rows[0].round,
      2,
    );
    const withdrawn = await accepted('withdraw103');
    await verifyAll(withdrawn.id, withdrawn.email);
    await withdrawn.cmd(ops, {
      action: 'verification',
      outcome: 'unable',
      report: sealVerificationReport(org, withdrawn.id, pdf),
    });
    await withdrawn.cmd(head, {
      action: 'verification_head',
      outcome: 'withdraw',
      reason: 'Verification unsuccessful',
    });
    await assert.rejects(withdrawn.cmd(ops, { action: 'withdraw', reason: 'Withdrawal requested' }), {
      code: 'P4090',
    });
    await withdrawn.cmd(hod, {
      action: 'verification_hod',
      outcome: 'withdraw',
      reason: 'Unable to proceed',
    });
    await withdrawn.cmd(ops, { action: 'withdraw', reason: 'Both approvals received' });
    assert.equal(
      (await db.query<{ phase: string }>('select phase from mh2_lifecycle where case_id=$1', [withdrawn.id]))
        .rows[0].phase,
      'withdrawn',
    );
    await act(manager, {
      action: 'recommend',
      outcome: 'separate',
      date: '2026-12-10',
      reason: 'Approved business reason',
    });
    await act(hod, { action: 'hod_review', outcome: 'separate', date: '2026-12-10', reason: 'Reviewed' });
    await act(head, {
      action: 'head_review',
      outcome: 'separate',
      date: '2026-12-10',
      reason: 'Approved separation',
    });
    await installMh6(db);
    await act(ops, { action: 'separate' });
    assert.equal(
      (await db.query<{ kind: string }>(
        'select s.kind from mh6_sources s join mh2_lifecycle l on l.case_id::text=s.source_ref and l.exit_case_id=s.case_id',
      )).rows[0].kind,
      'probation',
    );
    assert.equal((await db.query('select id from hr_exit_cases')).rows.length, 1);
    const old = randomUUID();
    await db.query(
      "insert into employee_profiles(id,organization_id,employee_code,first_name,last_name,email,phone,is_active) values($1,$2,'OLD17','Past','Employee','old@example.test','9000000017',false)",
      [old, org],
    );
    const rehire = randomUUID(),
      rehireProfile = {
        ...profile,
        email: 'new@example.test',
        phone: '+91 9000000017',
        offerRef: 'REHIRE17',
        employmentType: 'intern',
        probationMonths: '0',
      };
    const resolve = (rev: number, p: object, decision: object | null) =>
      db.query<{ v: { id?: string; duplicate?: boolean } }>('select mh2_update_intake($1,$2,$3,$4,$5,$6) v', [
        org,
        ops,
        rehire,
        rev,
        JSON.stringify(p),
        decision && JSON.stringify(decision),
      ]);
    assert.equal((await resolve(0, rehireProfile, null)).rows[0].v.duplicate, true);
    const matched = await resolve(1, {}, {
      kind: 'rehire',
      matchId: old,
      reason: 'Verified prior employment',
    });
    const linked = matched.rows[0].v.id!;
    await verifyAll(linked, rehireProfile.email);
    const rehireAction = (actor: string, input: object) =>
      db.query('select mh2_command($1,$2,$3,(select revision from mh2_lifecycle where case_id=$3),$4)', [
        org,
        actor,
        linked,
        JSON.stringify(input),
      ]);
    await rehireAction(ops, {
      action: 'verification',
      outcome: 'clear',
      report: sealVerificationReport(org, linked, pdf),
    });
    // An employee-master outage rolls back the code, joiner and tasks. Retry the authorized command after recovery.
    await db.exec(
      "create function simulate_master_unavailable() returns trigger language plpgsql as $$ begin raise exception 'Synthetic master outage'; end $$;create trigger simulate_master_unavailable before insert on employee_profiles for each row execute function simulate_master_unavailable();",
    );
    await assert.rejects(
      rehireAction(ops, { action: 'join', date: '2024-08-01' }),
      /Synthetic master outage/,
    );
    assert.equal(
      (await db.query('select employee_profile_id from hr_payroll_joiners where onboarding_case_id=$1', [
        linked,
      ])).rows.length,
      0,
    );
    await db.query(
      'select mh2_queue_retry($1,$2,$3,(select revision from mh2_lifecycle where case_id=$3),$4)',
      [org, ops, linked, JSON.stringify({ action: 'join', date: '2024-08-01' })],
    );
    await db.exec('drop trigger simulate_master_unavailable on employee_profiles');
    assert.equal((await db.query<{ v: boolean }>('select mh2_retry_handoff() v')).rows[0].v, true);
    await rehireAction(ops, { action: 'join', date: '2024-08-01' });
    const [newHire] = (await db.query<{ employee_code: string; pf_eligible: boolean }>(
      'select employee_code,pf_eligible from employee_profiles where previous_employee_id=$1',
      [old],
    )).rows;
    assert.notEqual(newHire.employee_code, 'OLD17');
    assert.equal(newHire.pf_eligible, false);
    await rehireAction(head, { action: 'pf_override', eligible: true, reason: 'Recorded HR approval' });
    // A previously finalized in-flight case keeps its reference and issued appointment PDF when HR adopts it.
    const historic = randomUUID(), historicItem = randomUUID(), historicEmail = 'legacy@example.test';
    await db.query(
      "insert into recruitment_onboarding_cases(id,organization_id,manual_hire,joining_date,started_at,checklist) values($1,$2,$3,'2024-09-01',now(),$4)",
      [
        historic,
        org,
        JSON.stringify({ name: 'Legacy Active', email: historicEmail, location: 'Mumbai' }),
        JSON.stringify([{
          id: historicItem,
          label: 'Signed appointment letter',
          kind: 'document',
          required: true,
          appointmentLetter: true,
          status: 'pending',
        }]),
      ],
    );
    await db.query('update recruitment_onboarding_cases set finalized_at=now() where id=$1', [historic]);
    await onboardingFile(client, {
      org,
      id: historic,
      item: historicItem,
      actor: ops,
      email: null,
      purpose: 'appointment',
    }, pdf);
    const adopted =
      (await db.query<{ v: string }>('select mh2_adopt($1,$2,$3) v', [org, ops, historic])).rows[0].v;
    const rev =
      (await db.query<{ revision: number }>('select revision from mh2_intakes where id=$1', [adopted]))
        .rows[0].revision;
    const saved = (await db.query<{ v: { id: string } }>('select mh2_update_intake($1,$2,$3,$4,$5,null) v', [
      org,
      ops,
      adopted,
      rev,
      JSON.stringify({
        ...profile,
        name: 'Legacy Active',
        email: historicEmail,
        phone: '9000033344',
        offerRef: 'LEG001',
      }),
    ])).rows[0].v;
    assert.equal(saved.id, historic);
    const retained = (await db.query<{ v: { hasOriginal: boolean; id: string } }>(
      "select d v from recruitment_onboarding_cases c,jsonb_array_elements(c.checklist) d where c.id=$1 and d->>'code'='appointment'",
      [historic],
    )).rows[0].v;
    assert.equal(retained.id, historicItem);
    assert.equal(retained.hasOriginal, true);
    await assert.rejects(db.query('select mh2_remove_scoped($1,$2,$3)', [org, ops, historic]), {
      code: 'P4090',
    });

    // Late confirmation keeps its original effective date and enters the next open input with an arrear flag.
    await db.query(
      "update hr_payroll_joiners set confirmed_at='2024-07-28T11:00:00+05:30' where onboarding_case_id=$1",
      [normal.id],
    );
    await configure({ kind: 'cutoff', date: '2024-08-25' });
    const backdated =
      (await db.query<{ v: { rows: unknown[][] } }>("select mh2_payroll($1,$2,'2024-08-01',false) v", [
        org,
        ops,
      ])).rows[0].v.rows;
    const late = backdated.find((r) => r[1] === 'Candidate normal102');
    assert.equal(late?.[2], '2024-07-12');
    assert.equal(late?.[3], '2024-08-01');
    assert.equal(late?.[8], true);
    // Fail a delivery while joining is committed. Recover the same job and keep the original ticket.
    await db.query("update mh2_deliveries set due_at=now()+interval '2 days' where sent_at is null");
    await db.query('update mh2_deliveries set due_at=now() where case_id=$1 and event_key=$2', [
      normal.id,
      normal.id + ':manager-email',
    ]);
    await assert.rejects(
      deliverWorkflowNotice(client, async () => {
        throw new Error('Synthetic provider outage');
      }),
      /Synthetic provider outage/,
    );
    await db.query('update mh2_deliveries set due_at=now() where case_id=$1 and event_key=$2', [
      normal.id,
      normal.id + ':manager-email',
    ]);
    let recovered = 0;
    assert.equal(
      await deliverWorkflowNotice(client, async () => {
        recovered++;
      }),
      'sent',
    );
    assert.equal(recovered, 1);
    const [ticket] = (await db.query<{ id: string }>(
      "select d.id from mh2_deliveries d join mh2_tasks t on d.event_key=t.id||':assigned' where t.case_id=$1 and t.kind='it' and d.recipient=$2",
      [normal.id, it],
    )).rows;
    await db.query('update mh2_deliveries set due_at=now() where id=$1', [ticket.id]);
    await db.exec(
      "create function simulate_it_outage() returns trigger language plpgsql as $$ begin raise exception 'Synthetic IT outage'; end $$;create trigger simulate_it_outage before insert on notifications for each row execute function simulate_it_outage();",
    );
    assert.equal(await deliverWorkflowNotice(client, async () => {}), 'deferred');
    assert.equal(
      (await db.query('select id from mh2_tasks where case_id=$1 and kind=$2', [normal.id, 'it'])).rows
        .length,
      1,
    );
    await db.exec('drop trigger simulate_it_outage on notifications');
    await db.query('update mh2_deliveries set due_at=now() where id=$1', [ticket.id]);
    assert.equal(await deliverWorkflowNotice(client, async () => {}), 'sent');
    assert.equal((await db.query('select id from notifications where id=$1', [ticket.id])).rows.length, 1);
    await db.query('update mh2_deliveries set due_at=now() where sent_at is null');
    let sent = 0;
    for (let n = 0; n < 350; n++) {
      const result = await deliverWorkflowNotice(client, async () => {
        sent++;
      });
      if (result === 'empty') break;
    }
    assert.ok(sent > 0);
    assert.ok(
      (await db.query("select id from notifications where notification_type='HR_ONBOARDING'")).rows.length >
        0,
    );
    const delegate = await addUser('hr_executive');
    const [datesNow] = (await db.query<{ today: string; yesterday: string }>(
      'select current_date::text today,(current_date-1)::text yesterday',
    )).rows;
    await configure({ kind: 'delegate', owner: hr, delegate, starts: datesNow.today, ends: datesNow.today });
    await rehireAction(delegate, { action: 'buddy', userId: manager });
    assert.equal(
      (await db.query<{ delegated_by: string }>(
        "select delegated_by from mh2_history where actor_id=$1 and event='buddy'",
        [delegate],
      )).rows[0].delegated_by,
      hr,
    );
    await db.query('update mh2_delegations set starts=$1,ends=$1 where delegate_id=$2', [
      datesNow.yesterday,
      delegate,
    ]);
    // HR covers all sites (20261208000002), so the covering HR Executive still sees the case as HR;
    // what ends with the window is acting for the owner.
    assert.equal(
      (await db.query<{ v: string | null }>('select mh2_delegator($1,$2,$3) v', [org, delegate, hr])).rows[0].v,
      null,
    );
    const grants = await db.query<{ ok: boolean }>(
      "select not has_function_privilege('authenticated','mh2_command(uuid,uuid,uuid,int,jsonb)','execute') and not has_table_privilege('anon','mh2_intakes','select') and not has_function_privilege('authenticated','mh2_read_identifier(uuid,uuid,uuid,uuid)','execute') as ok",
    );
    assert.equal(grants.rows[0].ok, true);
    await act(head, { action: 'reopen', reason: 'Prior separation was recorded in error' });
    assert.equal(
      (await db.query<{ status: string }>('select status from hr_exit_cases')).rows[0].status,
      'declined',
    );
    // Two HR Executives now cover the site, so the "only HR user there" fallback no longer applies:
    // the location's HR owner is set explicitly, as HR does in Settings → Location HR owner.
    await configure({ kind: 'owner', site, owner: hr });
    const manualAbsent = randomUUID();
    const m = (await db.query<{ v: { id: string } }>('select mh2_update_intake($1,$2,$3,0,$4,null) v', [
      org,
      ops,
      manualAbsent,
      JSON.stringify({
        ...profile,
        name: 'Portal Reopen',
        email: 'reopen@example.test',
        phone: '9000076543',
        offerRef: 'REOPEN17',
      }),
    ])).rows[0].v;
    const oldToken = documentInvite(org, m.id, 'reopen@example.test', Date.now() - 60000).split('#')[1];
    const caseAction = (actor: string, input: object) =>
      db.query('select mh2_command($1,$2,$3,(select revision from mh2_lifecycle where case_id=$3),$4)', [
        org,
        actor,
        m.id,
        JSON.stringify(input),
      ]);
    await caseAction(ops, { action: 'no_show', noResponse: true, reason: 'No candidate response' });
    await caseAction(head, { action: 'reopen', reason: 'Incorrect declaration' });
    await assert.rejects(candidateDocuments(client, oldToken), { status: 404 });
    assert.ok(
      (await candidateDocuments(client, documentInvite(org, m.id, 'reopen@example.test').split('#')[1])).items
        .length > 0,
    );
  } finally {
    await db.close();
  }
});
