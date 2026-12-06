import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type AddressInfo, createServer } from 'node:net';
import { test } from 'node:test';
import { installMh6 } from '../hr/mh6-fixture';
import { database, fixtureConnection } from './mh2-fixture';

const bin = process.env.MH2_TEST_PG_BIN || 'C:/Program Files/PostgreSQL/18/bin';
const executable = (name: string) => join(bin, name + (process.platform === 'win32' ? '.exe' : ''));
test('PostgreSQL sessions serialize offer admission and actual joining, and the synthetic backup restores', {
  timeout: 150000,
  skip: existsSync(executable('initdb'))
    ? false
    : 'Set MH2_TEST_PG_BIN to an installed PostgreSQL bin directory.',
}, async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'mh2-native-')),
    cluster = join(scratch, 'database'),
    passfile = join(scratch, 'password');
  const server = createServer();
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as AddressInfo).port;
  await new Promise<void>((ok) => server.close(() => ok()));
  const pass = randomBytes(32).toString('hex'),
    env = {
      ...process.env,
      PGUSER: 'mh2test',
      PGDATABASE: 'postgres',
      PGHOST: '127.0.0.1',
      PGPORT: String(port),
      PGPASSWORD: pass,
      PGCLIENTENCODING: 'UTF8',
    };
  const run = (command: string, args: string[]) =>
    promisify(execFile)(executable(command), args, {
      env,
      windowsHide: true,
      maxBuffer: 4 * 1024 * 1024,
      timeout: 60000,
    });
  const sql = async (statement: string, database = 'postgres') =>
    (await run('psql', ['-X', '-Atq', '-v', 'ON_ERROR_STOP=1', '-d', database, '-c', statement])).stdout
      .trim();
  let started = false;
  try {
    await writeFile(passfile, pass + '\n', { mode: 0o600 });
    await run('initdb', [
      '--no-sync',
      '-D',
      cluster,
      '-U',
      'mh2test',
      '--pwfile=' + passfile,
      '--auth=scram-sha-256',
      '--locale=C',
      '--encoding=UTF8',
    ]);
    await run('pg_ctl', [
      '-D',
      cluster,
      '-l',
      join(scratch, 'postgres.log'),
      '-o',
      '-h 127.0.0.1 -p ' + port,
      '-w',
      '-t',
      '25',
      'start',
    ]);
    started = true;
    const recorder = fixtureConnection(), statements: string[] = [], exec = recorder.exec.bind(recorder);
    recorder.exec = (...args) => {
      statements.push(args[0]);
      return exec(...args);
    };
    try {
      await database(recorder);
      await installMh6(recorder);
    } finally {
      await recorder.close();
    }
    const script = join(scratch, 'fixture.sql');
    await writeFile(script, statements.join('\n;\n'));
    await run('psql', ['-X', '-q', '-v', 'ON_ERROR_STOP=1', '-f', script]);
    const [org, site, ops, execId, manager, hod, candidate, position, offer] = Array.from(
      { length: 9 },
      () => randomUUID(),
    );
    // All interpolated values below are local fixture UUIDs, roles or static test literals.
    await sql(
      `insert into organizations(id) values('${org}'); insert into properties(id,organization_id,name) values('${site}','${org}','Native Test');`,
    );
    for (const [user, role] of [[ops, 'hr_ops'], [execId, 'hr'], [manager, 'staff'], [hod, 'hod']]) {
      await sql(
        `insert into auth.users values('${user}'); insert into users(id,full_name,email) values('${user}','${role}','${user}@example.test');
     insert into organization_memberships(organization_id,user_id,role) values('${org}','${user}','${role}');
     insert into property_memberships(organization_id,user_id,property_id,is_active) values('${org}','${user}','${site}',true);`,
      );
    }
    await sql(
      `insert into organization_settings(organization_id,recruitment_config) values('${org}','{"departmentHeads":[{"department":"Test","userId":"${hod}"}]}');
     insert into candidates(id,organization_id,full_name,email,phone) values('${candidate}','${org}','Concurrent Hire','race@example.test','9000011111');
     insert into candidate_positions(id,organization_id,title,department,location) values('${position}','${org}','Tester','Test','Native Test');
     insert into recruitment_interviews(id,organization_id,candidate_id,position_id,status,at,at_local) values(gen_random_uuid(),'${org}','${candidate}','${position}','done',now(),'2024-12-01T09:00');
     insert into recruitment_offers(id,organization_id,candidate_id,position_id,status,proposed_ctc,joining_date,created_by,released_at) values('${offer}','${org}','${candidate}','${position}','accepted',600000,'2025-01-01','${ops}',now());
     insert into recruitment_handovers(organization_id,offer_id,candidate_id,position_id,snapshot) values('${org}','${offer}','${candidate}','${position}','{}');`,
    );
    const race = async (statement: string) => Promise.all(Array.from({ length: 4 }, () => sql(statement)));
    await race(`select recruitment_open_onboarding('${org}','${offer}',now());`);
    assert.equal(await sql('select count(*) from mh2_intakes'), '1');
    assert.equal(await sql('select count(*) from recruitment_onboarding_cases'), '0');
    const profile = JSON.stringify({
      address: 'Synthetic address',
      dob: '1992-01-01',
      gender: 'female',
      grade: 'G1',
      site,
      manager,
      noticeServed: '10',
      employmentType: 'onroll',
      salaryTemplate: 'Annual',
      requisition: 'R1',
      requisitionType: 'new',
      source: 'Test',
    });
    const intake = await sql('select id from mh2_intakes');
    await race(`select mh2_update_intake('${org}','${ops}','${intake}',0,'${profile}',null);`);
    assert.equal(await sql('select count(*) from recruitment_onboarding_cases'), '1');
    const id = await sql('select case_id from mh2_intakes');
    // Establish a ready case here. File receipt, encryption and approval are independently exercised by the full browser journey.
    await sql(
      `update recruitment_onboarding_cases set checklist='[]' where id='${id}';update mh2_lifecycle set phase='ready',verification='clear' where case_id='${id}';`,
    );
    const rev = await sql('select revision from mh2_lifecycle');
    await race(
      `select mh2_command('${org}','${ops}','${id}',${rev},'{"action":"join","date":"2025-01-02"}');`,
    );
    assert.equal(await sql('select count(*) from employee_profiles'), '1');
    assert.equal(await sql('select count(*) from hr_payroll_joiners'), '1');
    assert.equal(await sql("select count(*) from mh2_tasks where kind='it'"), '1');
    await assert.rejects(
      sql(`set role authenticated; select mh2_command('${org}','${ops}','${id}',0,'{}');`),
      /permission denied/,
    );
    const employeeLogin = randomUUID();
    await sql(
      `insert into auth.users values('${employeeLogin}');insert into users(id,full_name,email) values('${employeeLogin}','Employee','native@example.test');
      insert into organization_memberships(organization_id,user_id,role) values('${org}','${employeeLogin}','staff');
      update employee_profiles set user_id='${employeeLogin}' where organization_id='${org}'`,
    );
    const references = await race(
      `select mh6_command('${org}','${employeeLogin}',null,null,jsonb_build_object('action','start','route','resignation','reason','Leaving','date',current_date+30))`,
    );
    assert.equal(new Set(references).size, 1);
    assert.equal(await sql('select count(*) from mh6_flow'), '1');
    const backup = join(scratch, 'synthetic.dump');
    await run('pg_dump', ['-Fc', '-f', backup, 'postgres']);
    await sql('create database mh2_restored');
    await run('pg_restore', ['-e', '-d', 'mh2_restored', backup]);
    assert.equal(
      await sql("select employee_code||'/'||effective_date from hr_payroll_joiners", 'mh2_restored'),
      'E001/2025-01-02',
    );
    assert.equal(await sql("select count(*) from mh2_history where event='joined'", 'mh2_restored'), '1');
    assert.equal(await sql('select case_id from mh6_flow', 'mh2_restored'), references[0]);
  } finally {
    if (started) await run('pg_ctl', ['-D', cluster, '-m', 'fast', '-w', 'stop']);
    if (dirname(resolve(scratch)) === resolve(tmpdir()) && basename(scratch).startsWith('mh2-native-')) {
      await rm(scratch, { force: true, recursive: true });
    }
  }
});
