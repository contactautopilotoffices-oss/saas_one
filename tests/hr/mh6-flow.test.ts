import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { exitFixture } from './mh6-fixture';

test('employee resignation through clearance, access removal, payment, documents and alumni, including adjustments and permissions', async () => {
  const x = await exitFixture();
  const {
    db,
    org,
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
    act,
    read,
    scalar,
    day,
  } = x;
  try {
    const today = await day(0), last = await day(-9), asset = randomUUID();
    await db.query(
      "insert into assets values($1,$2,'LT01','Laptop',null,$3,(select id from asset_categories where code='IT'))",
      [asset, org, x.site],
    );
    await x.admin(it, { action: 'custody', employee: profile, asset, valuePaise: 4500000 });
    await assert.rejects(
      x.start(employee, { route: 'resignation', employee: randomUUID(), date: today, reason: 'Moving' }),
      { code: '42501' },
    );
    const id = await x.start(employee, { route: 'resignation', date: await day(30), reason: 'Moving' });
    assert.equal(
      await x.start(employee, { route: 'resignation', date: await day(30), reason: 'Moving' }),
      id,
    );
    assert.equal((await read(employee, id)).proposed, await day(30));
    // Age this synthetic resignation so the actual worker can run every due step without a clock override in production.
    await db.query('update hr_exit_cases set submitted_on=$2::date-30 where id=$1', [id, last]);
    await act(ops, id, { action: 'ack' });
    await act(ops, id, { action: 'confirm', date: last });
    await act(hod, id, { action: 'schedule', at: last + 'T10:00:00+05:30' });
    assert.equal((await read(employee, id)).letters.length, 1);
    assert.equal((await read(ops, id)).letters.filter((l: { issued: string | null }) => !l.issued).length, 2);
    await act(employee, id, {
      action: 'handover',
      subject: 'Site operations',
      documents: 'Register A',
      openItems: 'Monthly report',
      user: owner,
    });
    await act(manager, id, { action: 'sign' });
    await act(hr, id, {
      action: 'interview',
      code: 'Career',
      themes: ['Growth'],
      reason: 'Private interview notes',
    });
    const managerView = await read(manager, id);
    assert.equal(managerView.interview, undefined);
    assert.ok(!JSON.stringify(managerView).includes('Private interview'));
    assert.deepEqual(managerView.statements, []);
    await act(ops, id, {
      action: 'inputs',
      through: last,
      attendanceDays: 21,
      leaveDays: 6,
      basicPaise: 3000000,
      grossPaise: 6000000,
      reference: 'Approved attendance and leave report',
    });
    await assert.rejects(act(ops, id, { action: 'generate' }), /Finance clearance/);
    assert.equal(
      await scalar<number>('select count(*)::int v from mh6_statements where case_id=$1', [id]),
      0,
    );
    await db.query('select mh6_tick()');
    const queued = await scalar<string[]>(
      'select array_agg(event_key) v from mh6_delivery where case_id=$1',
      [id],
    );
    for (
      const prefix of [
        'owner:',
        'hod:',
        'director:',
        'settlement:1:50',
        'settlement:1:75',
        'settlement:1:90',
        'recovery:',
      ]
    ) assert.ok(queued.some((k) => k.startsWith(prefix)), prefix);
    assert.equal((await scalar<{ risks: number }>('select mh6_workspace($1,$2) v', [org, head])).risks, 1);
    const detail = await read(ops, id), lines = detail.lines, assetId = detail.assets[0].id;
    const finLine = lines.find((l: { label: string }) => l.label === 'Finance clearance')!.id,
      itLine = lines.find((l: { label: string }) => l.label === 'IT clearance')!.id;
    await assert.rejects(act(ops, id, { action: 'clear', item: finLine, reason: 'Ok', amountPaise: 0 }), {
      code: '42501',
    });
    await act(owner, id, { action: 'hold', item: finLine, reason: 'Check advance', amountPaise: 2000 });
    await act(director, id, {
      action: 'escalated_hold',
      item: finLine,
      reason: 'Approved resolution. Owner to verify the advance.',
    });
    await act(owner, id, { action: 'clear', item: finLine, reason: 'Advance confirmed', amountPaise: 2000 });
    await act(ops, id, { action: 'generate' });
    await assert.rejects(act(ops, id, { action: 'letters' }), /IT clearance/);
    let statement = (await read(ops, id)).statements[0];
    assert.equal(statement.input.current.assetsPaise, 4500000);
    assert.equal(statement.input.current.encashmentPaise, 600000);
    await act(it, id, { action: 'asset', item: assetId, state: 'returned' });
    await assert.rejects(act(ops, id, { action: 'release', item: statement.id }), /changed/);
    await act(it, id, { action: 'clear', item: itLine, reason: 'Returned', amountPaise: 0 });
    await act(ops, id, { action: 'generate' });
    statement = (await read(ops, id)).statements[0];
    assert.equal(statement.input.current.assetsPaise, 0);
    await act(ops, id, { action: 'release', item: statement.id });
    await assert.rejects(act(ops, id, { action: 'release', item: statement.id }), /review/);
    assert.equal(
      (await scalar<{ rows: unknown[][] }>('select mh6_payroll_export($1,$2,$3,$4) v', [
        org,
        finance,
        id,
        statement.id,
      ])).rows.length,
      1,
    );
    await assert.rejects(
      db.query('select mh6_payroll_export($1,$2,$3,$4)', [org, manager, id, statement.id]),
      { code: '42501' },
    );
    await act(finance, id, { action: 'pay', item: statement.id, date: today, reason: 'Payment 001' });
    await act(ops, id, { action: 'generate' });
    const adjustment = (await read(ops, id)).statements[0];
    assert.equal(adjustment.input.kind, 'adjustment');
    assert.equal(adjustment.input.deltaPaise, 0);
    await act(ops, id, { action: 'release', item: adjustment.id });
    await assert.rejects(
      act(finance, id, { action: 'pay', item: adjustment.id, date: today, reason: 'Duplicate payment' }),
      /unpaid/,
    );
    await act(ops, id, {
      action: 'inputs',
      through: last,
      attendance: [{ employee_code: 'T01', work_date: last, paid_days: 1 }],
      leaveDays: 7,
      basicPaise: 3000000,
      grossPaise: 6000000,
      reference: 'Reconciled signed extract',
    });
    await act(ops, id, { action: 'generate' });
    const changed = (await read(ops, id)).statements[0];
    assert.equal(changed.input.deltaPaise, 100000);
    await act(ops, id, { action: 'release', item: changed.id });
    assert.equal((await read(ops, id)).paymentStatus, 'Released');
    await assert.rejects(act(ops, id, { action: 'letters' }), /Finance must confirm/);
    await act(finance, id, { action: 'pay', item: changed.id, date: today, reason: 'Adjustment 002' });
    const vendor = await scalar<
      {
        id: string;
        claim: string;
        recipient: string;
        packet: { rows: unknown[][]; clearances: { signedBy: string }[] };
      }
    >('select mh6_vendor_claim() v');
    assert.equal(vendor.recipient, 'vendor@example.test');
    assert.ok(vendor.packet.clearances.every((l) => l.signedBy));
    assert.equal(vendor.packet.rows.length, 1);
    await db.query('select mh6_vendor_done($1,$2)', [vendor.id, vendor.claim]);
    assert.equal(await scalar<number>('select count(*)::int v from mh6_vendor_mail'), 2);
    const personal = await scalar<{ id: string; claim: string; recipient: string }>(
      'select mh6_personal_claim() v',
    );
    assert.equal(personal.recipient, 'asha@example.test');
    await db.query('select mh6_personal_done($1,$2)', [personal.id, personal.claim]);
    await act(it, id, { action: 'it_confirm', reason: 'IT verified removal' });
    await act(ops, id, { action: 'letters' });
    await act(head, id, { action: 'eligibility', kind: 'conditional', reason: 'Eligible for other sites' });
    await db.exec(
      "create function fixture_delay_recruitment() returns trigger language plpgsql as $$begin raise exception 'Synthetic recruitment outage';end $$;create trigger fixture_delay_recruitment before insert on recruitment_requisitions for each row execute function fixture_delay_recruitment()",
    );
    await db.query('update mh6_flow set next_scan=now() where case_id=$1', [id]);
    await db.query('select mh6_tick()');
    assert.equal(await scalar<number>('select count(*)::int v from mh6_alumni'), 0);
    assert.ok(
      await scalar<boolean>(
        "select exists(select from mh6_delivery where case_id=$1 and event_key like 'retry:%') v",
        [id],
      ),
    );
    await db.exec('drop trigger fixture_delay_recruitment on recruitment_requisitions');
    await db.query('update mh6_flow set next_scan=now() where case_id=$1', [id]);
    await db.query('select mh6_tick()');
    assert.equal((await read(head, id)).stage, 'closed');
    assert.equal(
      (await scalar<{ rows: unknown[] }>("select mh6_workspace($1,$2,'',0,true) v", [org, head])).rows.length,
      0,
    );
    assert.equal(
      await scalar<boolean>('select is_active v from employee_profiles where id=$1', [profile]),
      false,
    );
    const limited = await scalar<{ letters: object[]; caseId: string }[]>('select mh6_limited($1) v', [
      employee,
    ]);
    assert.equal(limited[0].caseId, id);
    assert.equal(limited[0].letters.length, 3);
    await assert.rejects(read(employee, id), { code: '42501' });
    assert.equal(await scalar<number>('select count(*)::int v from mh6_alumni'), 1);
    await db.query(
      'update mh6_flow set limited_until=current_date-1,retain_until=current_date-1 where case_id=$1',
      [id],
    );
    assert.equal((await scalar<unknown[]>('select mh6_limited($1) v', [employee])).length, 0);
    await assert.rejects(
      db.query("select mh6_document($1,$2,$3,$4,'letter')", [
        org,
        employee,
        id,
        (await read(ops, id)).letters[0].id,
      ]),
      { code: '42501' },
    );
    await db.query('select mh6_tick()');
    assert.equal(
      await scalar<number>(
        "select count(*)::int v from mh6_delivery where case_id=$1 and event_key='retention-review'",
        [id],
      ),
      1,
    );
    await act(head, id, { action: 'reopen', reason: 'Settlement dispute' });
    await act(director, id, { action: 'decide', approve: true, reason: 'Review permitted' });
    assert.equal((await read(head, id)).stage, 'dispute');
    const candidate = randomUUID();
    await db.query(
      "insert into candidates(id,organization_id,full_name,email,phone) values($1,$2,'Asha','asha@example.test','9888888888')",
      [candidate, org],
    );
    assert.equal(
      (await scalar<{ eligibility: string }[]>('select mh6_recruitment($1,$2,$3) v', [org, ops, candidate]))[
        0
      ]?.eligibility,
      'conditional',
    );
  } finally {
    await db.close();
  }
});
test('notice approvals, revision, withdrawal and evidenced abandonment', async () => {
  const x = await exitFixture();
  const { db, employee, manager, ops, hod, head, director, profile, owner, act, read, day, scalar } = x;
  try {
    const id = await x.start(employee, { route: 'resignation', date: await day(3), reason: 'Resigning' });
    await act(ops, id, { action: 'ack' });
    await act(ops, id, {
      action: 'variation',
      date: await day(4),
      kind: 'waiver',
      amountPaise: -1000,
      reason: 'Early release',
    });
    assert.equal((await read(hod, id)).request?.amountPaise, -1000);
    assert.deepEqual((await read(hod, id)).statements, []);
    await act(hod, id, { action: 'decide', approve: true, reason: 'Department agrees' });
    await act(head, id, { action: 'decide', approve: true, reason: 'HR agrees' });
    await assert.rejects(act(ops, id, { action: 'confirm', date: await day(4) }), /approval/);
    await act(director, id, { action: 'decide', approve: true, reason: 'Threshold signed' });
    await act(ops, id, { action: 'confirm', date: await day(4) });
    await act(hod, id, { action: 'schedule', at: await day(4) + 'T18:00:00+05:30' });
    await act(ops, id, { action: 'revise', date: await day(18), reason: 'Handover extension' });
    await act(hod, id, { action: 'decide', approve: true, reason: 'Confirmed' });
    assert.equal((await read(hod, id)).noticeEffect, -1000);
    const revised = await read(ops, id);
    assert.equal(revised.deadline, await day(28));
    assert.equal(revised.lines[0].due, await day(18));
    assert.equal(revised.revokeAt.slice(0, 10), await day(18));
    await act(employee, id, { action: 'withdraw', reason: 'Staying' });
    await act(manager, id, { action: 'recommend', reason: 'Retain employee' });
    await act(hod, id, { action: 'decide', approve: true, reason: 'Replacement reviewed' });
    await act(head, id, { action: 'decide', approve: true, reason: 'Accepted' });
    const closed = await read(head, id);
    assert.equal(closed.stage, 'withdrawn');
    assert.equal(closed.revokeAt, null);
    assert.ok(closed.lines.every((l: { state: string }) => l.state === 'cancelled'));
    const abandon = await x.start(head, {
      route: 'abandonment',
      employee: profile,
      date: await day(-8),
      reason: 'Unexplained absence',
      reference: 'Attendance investigation',
    });
    await assert.rejects(act(head, abandon, { action: 'declare', reason: 'Absent' }), /evidenced/);
    for (const n of [-7, -4, -1]) {
      await act(ops, abandon, {
        action: 'contact',
        at: await day(n) + 'T10:00:00+05:30',
        channel: 'Email',
        reason: 'Recorded delivery ' + n,
      });
    }
    await act(head, abandon, { action: 'declare', date: await day(2), reason: 'No response' });
    assert.equal((await read(head, abandon)).contacts?.length, 3);
    await assert.rejects(read(owner, abandon), { code: '42501' });
    await act(ops, abandon, { action: 'ack' });
    await act(ops, abandon, { action: 'confirm', date: await day(2) });
    await act(x.hr, abandon, {
      action: 'interview_unavailable',
      code: 'Career',
      reason: 'Contact attempts exhausted and documented.',
    });
    assert.equal((await read(head, abandon)).interview?.outcome, 'unreachable');
    assert.equal(
      await x.start(head, {
        route: 'abandonment',
        employee: profile,
        date: await day(-8),
        reason: 'Repeat',
        reference: 'Attendance investigation',
      }),
      abandon,
    );
    assert.equal(
      await scalar<boolean>(
        "select has_function_privilege('authenticated','mh6_command(uuid,uuid,uuid,int,jsonb)','execute') v",
      ),
      false,
    );
    assert.equal((await scalar<unknown[]>('select mh6_limited($1) v', [manager])).length, 0);
  } finally {
    await db.close();
  }
});

test('approved upstream events survive failed handoffs and keep their original case and source', async () => {
  const x = await exitFixture(), { db, org, head, employee, profile, day, scalar } = x;
  try {
    const last = await day(4);
    const accept = (actor: string, ref: string) =>
      scalar<string>("select mh6_accept_outcome($1,$2,'performance',$3,$4,$5,'Signed outcome') v", [
        org,
        actor,
        ref,
        profile,
        last,
      ]);
    await assert.rejects(accept(employee, 'PLAN-A'), { code: '42501' });
    const job = await accept(head, 'PLAN-A');
    assert.equal(await accept(head, 'PLAN-A'), job);
    await db.query('update employee_profiles set is_active=false where id=$1', [profile]);
    assert.equal(await scalar<number>('select mh6_run_inbound() v'), 0);
    assert.equal(await scalar<number>('select attempts v from mh6_inbound where id=$1', [job]), 1);
    assert.equal(
      await scalar<number>(
        "select count(*)::int v from notifications where title='Approved separation needs attention'",
      ),
      1,
    );
    await db.query('update employee_profiles set is_active=true where id=$1', [profile]);
    await db.query('update mh6_inbound set due_at=now() where id=$1', [job]);
    assert.equal(await scalar<number>('select mh6_run_inbound() v'), 1);
    assert.equal(await scalar<number>('select mh6_run_inbound() v'), 0);
    const id = await scalar<string>('select case_id v from mh6_inbound where id=$1', [job]);
    await x.act(x.ops, id, { action: 'ack' });
    await x.act(x.ops, id, { action: 'confirm', date: last });
    assert.equal(await scalar<string>("select case_id v from mh6_sources where source_ref='PLAN-A'"), id);
    await assert.rejects(
      db.query("select mh6_accept_outcome($1,$2,'performance','PLAN-A',$3,$4,'Conflicting source')", [
        org,
        head,
        profile,
        last,
      ]),
      { code: 'P4090' },
    );
  } finally {
    await db.close();
  }
});

test('clearance and statutory clock alerts fire at their own thresholds once, to the named recipients', async () => {
  const x = await exitFixture();
  const { db, org, head, hod, ops, director, owner, employee, profile, act, day, scalar } = x;
  try {
    await x.admin(head, { action: 'policy', revision: 1, rules: { settlementDays: 20 } });
    const id = await x.start(ops, {
      route: 'contract',
      employee: profile,
      reference: 'Fixed term',
      date: await day(0),
      reason: 'Term ended',
    });
    await act(ops, id, { action: 'ack' });
    await act(ops, id, { action: 'confirm', date: await day(0) });
    const events = (prefix: string) =>
      scalar<string[]>(
        "select coalesce(array_agg(distinct recipient::text),'{}') v from mh6_delivery where case_id=$1 and event_key like $2",
        [id, prefix],
      );
    const scan = async (elapsed: number) => {
      await db.query(
        'update mh6_flow set confirmed=$2,deadline=$2::date+20,next_scan=now() where case_id=$1',
        [id, await day(-elapsed)],
      );
      await db.query('update mh6_lines set due_on=$2 where case_id=$1', [id, await day(-elapsed)]);
      await db.query('select mh6_tick()');
    };
    await scan(0);
    assert.ok((await events('owner:%')).includes(owner));
    assert.deepEqual(await events('hod:%'), []);
    await scan(3);
    assert.deepEqual(await events('hod:%'), [hod]);
    assert.deepEqual(await events('director:%'), []);
    await scan(7);
    assert.deepEqual(await events('director:%'), [director]);
    assert.deepEqual(await events('settlement:%'), []);
    await scan(10);
    assert.deepEqual(await events('settlement:%:50'), [ops]);
    assert.deepEqual(await events('settlement:%:75'), []);
    await scan(15);
    assert.deepEqual(await events('settlement:%:75'), [head]);
    assert.deepEqual(await events('settlement:%:90'), []);
    await scan(18);
    await scan(18);
    assert.deepEqual(await events('settlement:%:90'), [director]);
    const queue = await scalar<{ rows: { id: string; remaining: number }[] }>(
      "select mh6_workspace($1,$2,'',0,true) v",
      [org, head],
    );
    assert.equal(queue.rows[0].remaining, 2);
    assert.equal(queue.rows[0].id, id);
    assert.equal((await x.read(employee, id)).interview, undefined);
  } finally {
    await db.close();
  }
});
test('approved last-day extension restores only the memberships removed by the due worker and reschedules IT', async () => {
  const x = await exitFixture();
  const { db, org, site, employee, head, ops, hod, act, day, profile, scalar } = x;
  try {
    const other = randomUUID();
    await db.query('insert into organizations(id) values($1)', [other]);
    await db.query(
      "insert into organization_memberships(organization_id,user_id,role) values($1,$2,'staff')",
      [other, employee],
    );
    await db.query(
      "insert into property_memberships(property_id,user_id,organization_id,role,is_active) values($1,$2,$3,'staff',true)",
      [site, employee, org],
    );
    const id = await x.start(ops, {
      route: 'contract',
      employee: profile,
      date: await day(-1),
      reference: 'Contract 2',
      reason: 'Expiry',
    });
    await act(ops, id, { action: 'ack' });
    await act(ops, id, { action: 'confirm', date: await day(-1) });
    await act(hod, id, { action: 'schedule', at: await day(-1) + 'T10:00:00+05:30' });
    await db.query('select mh6_tick()');
    assert.equal(
      await scalar<boolean>(
        'select is_active v from organization_memberships where organization_id=$1 and user_id=$2',
        [org, employee],
      ),
      false,
    );
    assert.equal(
      await scalar<boolean>(
        'select is_active v from organization_memberships where organization_id=$1 and user_id=$2',
        [other, employee],
      ),
      true,
    );
    await act(ops, id, {
      action: 'revise',
      date: await day(13),
      reason: 'Extension approved by the business',
    });
    await act(hod, id, { action: 'decide', approve: true, reason: 'Confirmed' });
    assert.equal(
      await scalar<boolean>(
        'select is_active v from property_memberships where property_id=$1 and user_id=$2',
        [site, employee],
      ),
      true,
    );
    assert.equal((await x.read(employee, id)).confirmed, await day(13));
    assert.equal((await x.read(head, id)).itConfirmed, null);
  } finally {
    await db.close();
  }
});
