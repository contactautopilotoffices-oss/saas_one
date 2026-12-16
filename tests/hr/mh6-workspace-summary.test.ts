import assert from 'node:assert/strict';
import { test } from 'node:test';
import { randomUUID } from 'node:crypto';
import { exitFixture } from './mh6-fixture';

type Line = { label: string; state: string; mandatory: boolean; mine: boolean };
type Row = {
  id: string;
  site: string | null;
  revision: number;
  route: string;
  stage: string;
  settlement: string;
  interviewed: boolean | null;
  eligibility: string | null;
  contacts: number | null;
  letters: number | null;
  assetsDue: number;
  acknowledged: boolean;
  signed: boolean;
  request: { action: string; next: string; kind?: string } | null;
  lines: Line[];
};

test('the exit list carries each screen summary, scoped per person and without amounts', async () => {
  const x = await exitFixture();
  const { db, org, employee, manager, ops, hod, head, it, hr, owner, profile, act, day } = x;
  try {
    const asset = randomUUID(), last = await day(-9);
    await db.query(
      "insert into assets values($1,$2,'LT01','Laptop',null,$3,(select id from asset_categories where code='IT'))",
      [asset, org, x.site],
    );
    await x.admin(it, { action: 'custody', employee: profile, asset, valuePaise: 4500000 });
    const id = await x.start(employee, { route: 'resignation', date: await day(30), reason: 'Moving' });
    await db.query('update hr_exit_cases set submitted_on=$2::date-30 where id=$1', [id, last]);
    await act(ops, id, { action: 'ack' });
    await act(ops, id, { action: 'confirm', date: last });
    await act(hr, id, { action: 'interview', code: 'Career', themes: ['Growth'], reason: 'Private interview notes' });
    await act(owner, id, { action: 'hold', item: (await x.read(owner, id)).lines[0].id, reason: 'Check advance', amountPaise: 2000 });

    const rows = async (u: string) =>
      (await x.scalar<{ rows: Row[] }>('select mh6_workspace($1,$2) v', [org, u])).rows;
    const one = async (u: string) => (await rows(u)).find((r) => r.id === id)!;

    const h = await one(head);
    assert.equal(h.site, 'Mumbai');
    assert.equal(typeof h.revision, 'number');
    assert.equal(h.route, 'resignation');
    assert.equal(h.acknowledged, true);
    assert.equal(h.interviewed, true);
    assert.equal(h.settlement, 'pending');
    assert.equal(h.letters, 0);
    assert.equal(h.assetsDue, 1);
    assert.deepEqual(h.lines.map((l) => l.label).sort(), ['Finance clearance', 'IT clearance']);
    assert.equal(h.lines.find((l) => l.label === 'Finance clearance')!.state, 'hold');

    // The manager sees clearance status but not whether HR held the interview, and no HR-only counts.
    const m = await one(manager);
    assert.equal(m.interviewed, null);
    assert.equal(m.contacts, null);
    assert.equal(m.letters, null);
    assert.equal(m.lines.length, 2);

    // A clearance owner with no other role sees only their own line.
    const o = await one(owner);
    assert.deepEqual(o.lines.map((l) => [l.label, l.mine]), [['Finance clearance', true]]);
    assert.equal(o.interviewed, null);

    // IT sees its own line and the asset it holds custody of.
    const i = await one(it);
    assert.deepEqual(i.lines.map((l) => l.label), ['IT clearance']);
    assert.equal(i.assetsDue, 1);

    // The employee sees their own letters count and clearance, not HR fields.
    const e = await one(employee);
    assert.equal(e.letters, 0);
    assert.equal(e.interviewed, null);

    for (const u of [head, ops, manager, owner, it, employee, hod]) {
      const text = JSON.stringify(await rows(u));
      assert.ok(!/amount|Paise|Private interview|Check advance/i.test(text), 'no amounts or notes in the list');
    }
  } finally {
    await db.close();
  }
});
