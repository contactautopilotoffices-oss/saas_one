import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { database } from './mh2-fixture';

// Making someone HR in the user directory switches off their property memberships, so MH2 lets the HR roles
// cover every property of the organisation (20261208000002). Everyone else still needs a membership.
test('HR covers all sites: an HR Executive with no property membership can own any location', async () => {
  const db = await database();
  try {
    const org = randomUUID(), other = randomUUID(), site = randomUUID(), elsewhere = randomUUID();
    await db.query('insert into organizations(id) values ($1),($2)', [org, other]);
    await db.query(
      "insert into properties(id,organization_id,name,code) values ($1,$2,'D Mafatlal Chambers','DMC'),($3,$4,'Other company site','OTH')",
      [site, org, elsewhere, other],
    );
    const addUser = async (role: string) => {
      const user = randomUUID();
      await db.query('insert into auth.users(id) values($1)', [user]);
      await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [user, role, user + '@example.test']);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [org, user, role]);
      return user;
    };
    const head = await addUser('hr_head'), hr = await addUser('hr'), staff = await addUser('staff');
    const access = async (user: string, property: string) =>
      (await db.query<{ v: boolean }>('select mh2_site_access($1,$2,$3) v', [org, user, property])).rows[0].v;

    assert.equal(await access(hr, site), true, 'HR reaches every property of its organisation');
    assert.equal(await access(hr, elsewhere), false, 'but not another organisation’s property');
    assert.equal(await access(staff, site), false, 'other roles still need a property membership');
    await db.query(
      'insert into property_memberships(organization_id,property_id,user_id,is_active) values($1,$2,$3,true)',
      [org, site, staff],
    );
    assert.equal(await access(staff, site), true);

    await db.query('select mh2_configure($1,$2,$3)', [org, head, JSON.stringify({ kind: 'owner', site, owner: hr })]);
    assert.equal(
      (await db.query<{ owner_id: string }>('select owner_id from mh2_locations where property_id=$1', [site])).rows[0].owner_id,
      hr,
    );
    await assert.rejects(
      db.query('select mh2_configure($1,$2,$3)', [org, head, JSON.stringify({ kind: 'owner', site, owner: staff })]),
      /Choose an active HR Executive/,
      'only the HR Executive role can own a location',
    );
  } finally {
    await db.close();
  }
});

// The user directory cannot assign HR Ops, so HR Head also sees the matches and decides (20261208000003).
test('HR Head sees a possible duplicate and records the identity decision', async () => {
  const db = await database();
  try {
    const org = randomUUID(), site = randomUUID();
    await db.query('insert into organizations(id) values ($1)', [org]);
    await db.query("insert into properties(id,organization_id,name,code) values ($1,$2,'D Mafatlal Chambers','DMC')", [site, org]);
    const addUser = async (role: string) => {
      const user = randomUUID();
      await db.query('insert into auth.users(id) values($1)', [user]);
      await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [user, role, user + '@example.test']);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [org, user, role]);
      return user;
    };
    const head = await addUser('hr_head'), manager = await addUser('staff'), hod = await addUser('hod');
    const hr = await addUser('hr'); // an HR Executive exists too; the location's owner is still the HR Head chosen below
    const staff = await addUser('staff');
    await db.query('insert into organization_settings(organization_id,recruitment_config) values($1,$2)', [
      org,
      JSON.stringify({ departmentHeads: [{ department: 'Operations', userId: hod }] }),
    ]);
    // HR Heads can own a location too (20261208000004).
    await db.query('select mh2_configure($1,$2,$3)', [org, head, JSON.stringify({ kind: 'owner', site, owner: head })]);
    const profile = (name: string, ref: string) => ({
      name, email: ref.toLowerCase() + '@example.test', phone: '+91 98200 11111', dob: '1995-05-05', gender: 'Male',
      address: '1 Test Road, Mumbai', role: 'Associate', department: 'Operations', location: 'Mumbai', site, manager,
      employmentType: 'onroll', grade: 'A1', ctc: '400000', salaryTemplate: 'Annual', offerDate: '2026-11-01',
      offerRef: ref, approvalRef: 'APP-' + ref, joiningDate: '2026-12-15', noticeServed: '0', probationMonths: '6',
      requisition: 'REQ-' + ref, requisitionType: 'new', source: 'Direct',
    });
    const save = async (id: string, revision: number, body: object, decision: object | null = null) =>
      (await db.query<{ v: { id?: string; duplicate?: boolean } }>('select mh2_update_intake($1,$2,$3,$4,$5,$6) v', [
        org, head, id, revision, JSON.stringify(body), decision && JSON.stringify(decision),
      ])).rows[0].v;
    assert.ok((await save(randomUUID(), 0, profile('First Joiner', 'ONE'))).id, 'the first handoff opens a case');

    // A second handoff with the same mobile is held for an identity decision.
    const second = randomUUID();
    assert.equal((await save(second, 0, profile('Second Joiner', 'TWO'))).duplicate, true);
    const detail = (await db.query<{ v: { issues: string[]; matches: { match: string }[]; revision: number } }>(
      'select mh2_detail($1,$2,$3) v', [org, head, second],
    )).rows[0].v;
    assert.deepEqual(detail.issues, ['Identity review required']);
    assert.equal(detail.matches[0]?.match, 'mobile', 'HR Head now sees who it matched');

    const decided = await save(second, detail.revision, {}, { kind: 'different', reason: 'Shares a family phone number' });
    assert.ok(decided.id, 'HR Head’s "different person" decision opens the case');
    assert.equal(
      (await db.query<{ owner_id: string }>('select owner_id from mh2_intakes where id=$1', [second])).rows[0].owner_id,
      head,
      'the HR Head configured for the location owns the case',
    );
    const owned = (await db.query<{ v: { permissions: { executive: boolean } } }>(
      'select mh2_detail($1,$2,$3) v', [org, head, decided.id],
    )).rows[0].v;
    assert.equal(owned.permissions.executive, true, 'and gets the owner’s case actions');

    // Nobody can be given HR Ops, so every HR role does the HR Ops case work (20261208000006):
    // appointment letter, document review, join and payroll input.
    const ops = async (user: string) =>
      (await db.query<{ v: boolean }>('select mh2_ops(i,$2) v from mh2_intakes i where i.case_id=$1', [decided.id, user])).rows[0].v;
    assert.equal(await ops(head), true, 'HR Head does the HR Ops work');
    assert.equal(await ops(hr), true, 'an HR Executive does the HR Ops work');
    assert.equal(await ops(staff), false, 'other roles still do not');
    const seen = (await db.query<{ v: { permissions: { ops: boolean } } }>(
      'select mh2_detail($1,$2,$3) v', [org, hr, decided.id],
    )).rows[0].v;
    assert.equal(seen.permissions.ops, true, 'so the case shows the HR user the appointment letter and review buttons');
  } finally {
    await db.close();
  }
});
