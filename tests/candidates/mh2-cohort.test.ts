import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { database } from './mh2-fixture';

test('scopes 500 joiners across two locations and two years for search, dashboard and exports', async (t) => {
  const db = await database();
  try {
    const org = randomUUID(),
      other = randomUUID(),
      bangalore = randomUUID(),
      mumbai = randomUUID(),
      ops = randomUUID(),
      head = randomUUID();
    await db.query('insert into organizations values($1),($2)', [org, other]);
    for (const [site, name] of [[bangalore, 'Bangalore'], [mumbai, 'Mumbai']]) {
      await db.query('insert into properties(id,organization_id,name) values($1,$2,$3)', [site, org, name]);
    }
    for (const [id, role] of [[ops, 'hr_ops'], [head, 'hr_head']]) {
      await db.query('insert into auth.users(id) values($1)', [id]);
      await db.query('insert into users(id,full_name) values($1,$2)', [id, role]);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [
        org,
        id,
        role,
      ]);
    }
    await db.query(
      'insert into property_memberships(organization_id,property_id,user_id,is_active) values($1,$2,$3,true)',
      [org, bangalore, ops],
    );
    await db.query('select mh2_configure($1,$2,$3)', [
      org,
      head,
      JSON.stringify({ kind: 'settings', revision: 0, config: { exportUsers: [ops] } }),
    ]);
    await db.exec(
      "create temp table cohort as select n,gen_random_uuid() id,gen_random_uuid() employee,('2024-01-01'::date+(n*729/500)::int) as joined from generate_series(1,500) n",
    );
    await db.query(
      "insert into employee_profiles(id,organization_id,employee_code,first_name,last_name) select employee,$1,'TEST-'||n,'Synthetic',n::text from cohort",
      [org],
    );
    await db.query(
      "insert into recruitment_onboarding_cases(id,organization_id,manual_hire,joining_date,activated_at,employee_profile_id) select id,$1,jsonb_build_object('name','Synthetic '||n),joined,now(),employee from cohort",
      [org],
    );
    await db.query(
      "insert into mh2_intakes(organization_id,case_id,property_id,profile,admitted_at) select $1,id,case when n%2=0 then $2::uuid else $3::uuid end,jsonb_build_object('name','Synthetic '||n,'location',case when n%2=0 then 'Bangalore' else 'Mumbai' end,'department','Operations','joiningDate',joined),now() from cohort",
      [org, bangalore, mumbai],
    );
    await db.query(
      "insert into mh2_lifecycle(case_id,organization_id,phase,original_joining_date) select id,$1,'closed',joined from cohort",
      [org],
    );
    await db.query(
      "insert into hr_payroll_joiners(onboarding_case_id,organization_id,employee_profile_id,employee_code,effective_date,confirmed_by) select id,$1,employee,'TEST-'||n,joined,$2 from cohort",
      [org, ops],
    );
    await db.query(
      "insert into mh2_history(organization_id,case_id,event,occurred_at) select $1,c.id,'synthetic_history',joined+make_interval(days=>n1) from cohort c,generate_series(0,23) n1",
      [org],
    );
    const search = async (actor: string, s: string, offset = 0) =>
      (await db.query<
        {
          v: {
            total: number;
            rows: { id: string; location: string }[];
            dashboard: { cohorts: { month: string }[] };
          };
        }
      >('select mh2_workspace($1,$2,$3,$4) v', [org, actor, s, offset])).rows[0].v;
    let start = performance.now();
    const list = await search(ops, 'Synthetic');
    const searchMs = performance.now() - start;
    assert.equal(list.total, 250);
    assert.ok(list.rows.every((r) => r.location === 'Bangalore'));
    assert.equal((await search(ops, 'Mumbai')).total, 0);
    start = performance.now();
    const dashboard = await search(head, '');
    const dashboardMs = performance.now() - start;
    assert.equal(dashboard.total, 500);
    assert.equal(new Set(dashboard.dashboard.cohorts.map((c) => c.month)).size, 24);
    const csv = (await db.query<{ v: unknown[][] }>('select mh2_export($1,$2) v', [org, ops])).rows[0].v;
    assert.equal(csv.length, 250);
    assert.ok(csv.every((r) => r[2] === 'Bangalore'));
    const target = (await search(head, 'Mumbai')).rows[0];
    await assert.rejects(db.query('select mh2_detail($1,$2,$3)', [org, ops, target.id]), { code: '42501' });
    await assert.rejects(db.query('select mh2_detail($1,$2,$3)', [other, head, target.id]), {
      code: '42501',
    });
    await assert.rejects(db.query('select mh2_workspace($1,$2)', [other, head]), { code: '42501' });
    const audit = (await db.query<{ rows: number }>(
      "select (details->>'rows')::int rows from mh2_history where event='export' and actor_id=$1",
      [ops],
    )).rows[0];
    assert.equal(audit.rows, 250);
    t.diagnostic(
      '500 employees / 24 months / 12,000 history entries: search ' + Math.round(searchMs) +
        ' ms, dashboard ' + Math.round(dashboardMs) + ' ms (local PGlite)',
    );
    assert.ok(searchMs < 3000);
    assert.ok(dashboardMs < 5000);
  } finally {
    await db.close();
  }
});
