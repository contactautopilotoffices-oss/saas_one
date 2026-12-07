import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { freshDb } from './db-stub';

test('vendor submissions enter the real pipeline, with isolated stage visibility and revocable access', async () => {
  const db = await freshDb();
  try {
    await db.exec(
      "create role service_role; alter table candidates add column if not exists do_not_contact_at timestamptz, add column if not exists consent_status text default 'pending', add column if not exists consent_evidence text;",
    );
    for (const file of [
      '20261206000014_recruitment_director_overview',
      '20261206000015_recruitment_vendor_portal',
    ])
      await db.exec(readFileSync('supabase/migrations/' + file + '.sql', 'utf8'));
    const [org, otherOrg, hr, a, b, pos, grant, other] = Array.from({ length: 8 }, () => randomUUID());
    await db.query('insert into organizations(id) values($1),($2)', [org, otherOrg]);
    await db.query('insert into auth.users values($1),($2),($3)', [hr, a, b]);
    await db.query("insert into candidate_positions(id,organization_id,title) values($1,$2,'Engineer')", [
      pos,
      org,
    ]);
    await db.query(
      "insert into recruitment_vendor_jobs(id,organization_id,position_id,agency,email,shared_jd,updated_by) values($1,$3,$4,'Agency A','a@example.com','Shared A',$5),($2,$3,$4,'Agency B','b@example.com','Shared B',$5)",
      [grant, other, org, pos, hr],
    );
    const portal = async (user: string, email: string) =>
      (
        await db.query<{ jobs: { jd: string; submissions: { name: string; stage: string }[] }[] }>(
          'select recruitment_vendor_portal($1,$2) jobs',
          [user, email],
        )
      ).rows[0].jobs;
    const submit = (job: string, user: string, email: string, id: string, name = 'Asha Rao', candidateEmail = 'asha@example.com', sha = 'a'.repeat(64)) =>
      db.query(
        "select recruitment_vendor_submit($1,$2,$3,$4,$5,$6,'cv.pdf','application/pdf',15,'sourced')",
        [
          job,
          user,
          email,
          id,
          JSON.stringify({ full_name: name, email: candidateEmail, email_key: candidateEmail }),
          sha,
        ],
      );
    assert.equal((await portal(a, 'a@example.com'))[0].jd, 'Shared A');
    assert.deepEqual(await portal(a, 'unknown@example.com'), []);
    await assert.rejects(submit(other, a, 'a@example.com', randomUUID()));
    const id = randomUUID();
    await submit(grant, a, 'a@example.com', id);
    await submit(grant, a, 'a@example.com', id);
    assert.equal((await portal(a, 'a@example.com'))[0].submissions.length, 1);
    await db.query("update candidate_position_members set stage='screening_pending' where position_id=$1", [
      pos,
    ]);
    assert.match((await portal(a, 'a@example.com'))[0].submissions[0].stage, /screen/i);
    assert.deepEqual((await portal(b, 'b@example.com'))[0].submissions, []);
    await submit(other, b, 'b@example.com', randomUUID());
    assert.equal((await portal(b, 'b@example.com'))[0].submissions[0].stage, 'Received');
    assert.equal((await db.query('select id from candidate_position_members')).rows.length, 1);
    assert.equal((await db.query('select id from candidate_resume_files')).rows.length, 1);
    const overview = await db.query<{ data: { positions: unknown[]; pipeline: { total: number }[] } }>(
      'select recruitment_director_overview($1,90) data',
      [org],
    );
    assert.equal(overview.rows[0].data.positions.length, 1);
    assert.equal(overview.rows[0].data.pipeline[0].total, 1);
    assert.deepEqual(
      (
        await db.query<{ data: { positions: unknown[] } }>(
          'select recruitment_director_overview($1,90) data',
          [otherOrg],
        )
      ).rows[0].data.positions,
      [],
    );
    const secondId = randomUUID();
    await submit(grant, a, 'a@example.com', secondId, 'Mira Rao', 'mira@example.com', 'b'.repeat(64));
    await submit(grant, a, 'a@example.com', secondId, 'Mira Rao', 'mira@example.com', 'b'.repeat(64));
    assert.deepEqual((await portal(a, 'a@example.com'))[0].submissions.map(row => row.name).sort(), ['Asha Rao', 'Mira Rao']);
    assert.equal((await portal(b, 'b@example.com'))[0].submissions.length, 1);
    assert.equal((await db.query('select id from candidate_position_members where position_id=$1', [pos])).rows.length, 2);
    assert.equal((await db.query('select id from candidate_resume_files')).rows.length, 2);
    await db.query("update candidate_positions set status='closed' where id=$1", [pos]);
    await assert.rejects(submit(grant, a, 'a@example.com', randomUUID()), /Role is closed/);
    await db.query('update recruitment_vendor_jobs set active=false where id=$1', [grant]);
    assert.deepEqual(await portal(a, 'a@example.com'), []);
    await assert.rejects(submit(grant, a, 'a@example.com', randomUUID()));
    await db.exec('set role authenticated');
    await assert.rejects(portal(a, 'a@example.com'));
  } finally {
    await db.close();
  }
});
