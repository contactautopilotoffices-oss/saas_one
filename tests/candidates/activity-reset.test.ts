import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { listActions } from '../../backend/lib/candidates/actions';
import { personalLink, publicForm } from '../../backend/lib/candidates/applications';
import { addMembers, createPosition, listMembers } from '../../backend/lib/candidates/positions';
import { createRecord, getRecord } from '../../backend/lib/candidates/records';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

test('clears a candidate’s recruitment activity, allows a new start, and preserves profiles and resumes', async () => {
  const db = await freshDb();
  try {
    await db.exec(`create role service_role;
      create table employee_profiles(id uuid primary key);
      create table proctor_tests(id uuid primary key);
      create table meeting_notes(id uuid primary key, purpose text, status text);`);
    for (const migration of [
      '20260731000002_email_action_tokens', '20261122000002_recruitment_mail', '20261122000003_recruitment_email',
      '20261122000005_candidate_assessments', '20261126000004_interview_analysis_consent', '20261129000005_recruitment_joining',
      '20261201000002_recruitment_candidate_approval', '20261201000007_recruitment_salary_meetings',
      '20261204000001_recruitment_hr_onboarding', '20261204000003_recruitment_removal_enrichment',
      '20261204000006_recruitment_candidate_reset',
    ]) await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
    const org = randomUUID();
    const otherOrg = randomUUID();
    const hr = { id: randomUUID(), name: 'HR' };
    await db.query('insert into organizations(id) values ($1),($2)', [org, otherOrg]);
    await db.query('insert into auth.users(id) values ($1)', [hr.id]);
    const client = pgliteSupabase(db);
    const { record } = await createRecord(client, org, hr.id, { fullName: 'Start Again', email: 'again@example.test' });
    const { record: other } = await createRecord(client, otherOrg, hr.id, { fullName: 'Keep Activity' });
    const position = await createPosition(client, org, hr, { title: 'Designer' });
    const secondPosition = await createPosition(client, org, hr, { title: 'UI/UX Designer', location: 'Mumbai' });
    await addMembers(client, org, hr, position.id, [record.id]);
    await addMembers(client, org, hr, secondPosition.id, [record.id]);
    await db.query("update candidate_positions set status='closed' where id=$1", [secondPosition.id]);
    const [member] = await listMembers(client, org, position.id);
    const link = await personalLink(client, org, { candidateId: record.candidateId, applicationId: record.id, positionId: position.id, createdBy: hr.id });
    assert.ok(await publicForm(client, link.token));
    await db.query(`update candidate_applications set status = 'interview' where id=$1`, [record.id]);
    await db.query(`insert into candidate_resume_files (organization_id,candidate_id,sha256,file_name,file_type,file_size,storage_path,status)
      values ($1,$2,repeat('b',64),'resume.pdf','application/pdf',1,$3,'ready')`, [org, record.candidateId, `${org}/resume.pdf`]);
    const meeting = randomUUID();
    const approval = randomUUID();
    await db.query(`insert into meeting_notes values ($1,'interview','scheduled')`, [meeting]);
    await db.query(`insert into recruitment_candidate_approvals(id,organization_id,member_id,state,details,review_hash,salary_meeting_id)
      values ($1::uuid,$2,$3,'approved','{}',$1::uuid::text,$4)`, [approval, org, member.id, meeting]);
    await db.query(`insert into recruitment_offers(organization_id,candidate_id,position_id,status,proposed_ctc,candidate_approval_id)
      values ($1,$2,$3,'accepted',500000,$4)`, [org, record.candidateId, position.id, approval]);
    await db.query(`insert into candidate_actions(organization_id,candidate_id,action,remark) values ($1,$2,'remark','Keep this')`, [otherOrg, other.candidateId]);
    const reset = (orgId: string, candidateId: string, positionIds: string[] | null) => client.rpc('recruitment_reset_candidate', {
      p_org: orgId, p_candidate: candidateId, p_actor: hr.id, p_actor_name: hr.name,
      p_expected_positions: positionIds,
    });
    assert.equal((await reset(otherOrg, record.candidateId, null)).error?.code, 'P4040');
    await db.query('update candidates set removed_at=now() where id=$1', [other.candidateId]);
    assert.equal((await reset(otherOrg, other.candidateId, null)).error?.code, 'P4090');
    await db.query(`update candidate_applications set status='joined' where id=$1`, [record.id]);
    assert.equal((await reset(org, record.candidateId, [position.id, secondPosition.id])).error?.code, 'P4090');
    await db.query(`update candidate_applications set status='interview' where id=$1`, [record.id]);
    const preview = await reset(org, record.candidateId, null);
    assert.equal(preview.error, null);
    assert.deepEqual(preview.data, { positions: [
      { id: position.id, title: 'Designer', location: null },
      { id: secondPosition.id, title: 'UI/UX Designer', location: 'Mumbai' },
    ] });
    assert.ok(await publicForm(client, link.token));
    const addedLater = await createPosition(client, org, hr, { title: 'Design Lead' });
    await addMembers(client, org, hr, addedLater.id, [record.id]);
    const stale = await reset(org, record.candidateId, [position.id, secondPosition.id]);
    assert.equal(stale.error?.code, 'P4090');
    assert.match(stale.error!.message, /positions changed/);
    assert.equal((await listMembers(client, org, addedLater.id)).length, 1);
    assert.equal((await getRecord(client, org, record.id)).status, 'interview');
    assert.ok(await publicForm(client, link.token));
    const result = await reset(org, record.candidateId, [secondPosition.id, addedLater.id, position.id]);
    assert.equal(result.error, null);
    assert.ok(result.data.cleared > 0);
    assert.deepEqual(await listActions(client, org, record.candidateId), []);
    assert.equal((await listActions(client, otherOrg, other.candidateId)).length, 1);
    assert.equal(await publicForm(client, link.token), null);
    assert.deepEqual(await listMembers(client, org, position.id), []);
    assert.deepEqual(await listMembers(client, org, secondPosition.id), []);
    assert.deepEqual(await listMembers(client, org, addedLater.id), []);
    assert.deepEqual((await reset(org, record.candidateId, null)).data, { positions: [] });
    assert.equal((await getRecord(client, org, record.id)).status, 'new');
    assert.equal((await getRecord(client, org, record.id)).email, record.email);
    assert.deepEqual((await db.query('select file_name from candidate_resume_files where candidate_id=$1', [record.candidateId])).rows, [{ file_name: 'resume.pdf' }]);
    assert.deepEqual((await db.query('select status from meeting_notes where id=$1', [meeting])).rows, [{ status: 'discarded' }]);
    assert.deepEqual((await db.query('select id from recruitment_offers where candidate_id=$1', [record.candidateId])).rows, []);
    assert.deepEqual((await db.query(`select user_id from recruitment_audit_log where action='activity_reset'`)).rows, [{ user_id: hr.id }]);
    await addMembers(client, org, hr, position.id, [record.id]);
    assert.equal((await listMembers(client, org, position.id))[0].stage, 'sourced');
  } finally {
    await db.close();
  }
});
