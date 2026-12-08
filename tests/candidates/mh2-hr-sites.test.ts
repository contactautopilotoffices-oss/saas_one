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
