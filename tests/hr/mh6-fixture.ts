import type { ExitDetail } from '../../frontend/components/hr/ExitCase';
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { database } from '../candidates/mh2-fixture';
export async function installMh6(db: Awaited<ReturnType<typeof database>>) {
  await db.exec(
    "create table public.asset_categories(id uuid primary key default gen_random_uuid(),code text);insert into public.asset_categories(code) values('IT');create table public.assets(id uuid primary key,organization_id uuid,asset_code text,name text,deleted_at timestamptz,property_id uuid,category_id uuid);",
  );
  await db.exec(readFileSync('supabase/migrations/20261206000006_mh6_exit_workflow.sql', 'utf8'));
  await db.exec(readFileSync('supabase/migrations/20261216000001_mh6_workspace_summary.sql', 'utf8'));
}
export async function exitFixture() {
  const db = await database();
  await installMh6(db);
  const org = randomUUID(), site = randomUUID();
  await db.query('insert into organizations(id) values($1)', [org]);
  await db.query("insert into properties(id,organization_id,name,code) values($1,$2,'Mumbai','MUM')", [
    site,
    org,
  ]);
  async function user(role: string) {
    const u = randomUUID();
    await db.query('insert into auth.users(id) values($1)', [u]);
    await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [u, role, u + '@example.test']);
    await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [
      org,
      u,
      role,
    ]);
    return u;
  }
  const employee = await user('staff'),
    manager = await user('staff'),
    hr = await user('hr'),
    ops = await user('hr_ops'),
    hod = await user('hod'),
    head = await user('hr_head'),
    director = await user('director'),
    it = await user('it'),
    finance = await user('finance'),
    owner = await user('staff'),
    profile = randomUUID();
  await db.query(
    'insert into property_memberships(user_id,property_id,organization_id,role) values($1,$2,$3,$4)',
    [hr, site, org, 'hr'],
  );
  await db.query(
    "insert into employee_profiles(id,organization_id,user_id,employee_code,first_name,last_name,email,phone,department,location,designation,reporting_manager_id,onboarding_grade,is_active) values($1,$2,$3,'T01','Asha','Test','asha@example.test','9888888888','Operations','Mumbai','Officer',$4,'G1',true)",
    [profile, org, employee, manager],
  );
  await db.query('insert into organization_settings(organization_id,recruitment_config) values($1,$2)', [
    org,
    JSON.stringify({ departmentHeads: [{ department: 'Operations', userId: hod }] }),
  ]);
  const rules = {
    settlementDays: 10,
    ackDays: 2,
    itHours: 24,
    retainDays: 365,
    limitedDays: 90,
    waiverDays: 15,
    abandonDays: 7,
    attempts: 3,
    vendorEmail: 'vendor@example.test',
    grades: { G1: { noticeDays: 30, belowAM: true, basis: 'gross', divisor: 30 } },
    clearances: [{
      site,
      department: 'Operations',
      owner,
      label: 'Finance clearance',
      mandatory: true,
      offset: 0,
    }, { site, department: '', owner: it, label: 'IT clearance', mandatory: false, offset: 0 }],
    reasonCodes: ['Career'],
    templates: {
      acknowledgement: 'We acknowledge {{name}} on {{submitted}}.',
      relieving: '{{name}} relieved {{lastDay}}',
      experience: 'Service for {{employeeCode}} ended {{lastDay}}',
    },
  };
  const admin = (u: string, p: object) => db.query('select mh6_admin($1,$2,$3)', [org, u, JSON.stringify(p)]);
  await admin(head, { action: 'policy', revision: 0, rules });
  await admin(ops, {
    action: 'terms',
    employee: profile,
    grade: 'G1',
    days: 30,
    reference: 'Approved appointment 01',
  });
  async function scalar<T>(sql: string, params: unknown[] = []) {
    return (await db.query<{ v: T }>(sql, params)).rows[0].v;
  }
  const day = (offset: number) =>
    scalar<string>("select ((now() at time zone 'Asia/Kolkata')::date+$1::integer)::text v", [offset]);
  const start = (u: string, p: object) =>
    scalar<string>('select mh6_command($1,$2,null,null,$3) v', [
      org,
      u,
      JSON.stringify({ action: 'start', ...p }),
    ]);
  const act = (u: string, id: string, p: object) =>
    scalar<string>('select mh6_command($1,$2,$3,(select revision from hr_exit_cases where id=$3),$4) v', [
      org,
      u,
      id,
      JSON.stringify(p),
    ]);
  const read = (u: string, id: string) => scalar<ExitDetail>('select mh6_read($1,$2,$3) v', [org, u, id]);
  return {
    db,
    org,
    site,
    employee,
    manager,
    hr,
    ops,
    hod,
    head,
    director,
    it,
    finance,
    owner,
    profile,
    rules,
    admin,
    scalar,
    day,
    start,
    act,
    read,
    user,
  };
}
