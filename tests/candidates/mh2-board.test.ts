import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { database } from './mh2-fixture';

type Board = {
  rows: { caseId: string; phase: string; documents?: { total: number; uploaded: number; verified: number }; assets?: { items: string[] } }[];
  total: number;
  tabs: Record<string, number>;
};
type Setup = {
  documents: { id: string; code: string; label: string; required: boolean; waived?: boolean }[];
  removed: { id: string; label: string }[];
  catalog: { code: string }[];
  assets: string[];
  docRevision: number;
  finalized: boolean;
};

test('onboarding board: task setup, waivers, reminders, asset list and activation email are additive', async () => {
  const db = await database();
  try {
    const org = randomUUID(), site = randomUUID(), id = randomUUID();
    await db.query('insert into organizations(id) values ($1)', [org]);
    await db.query("insert into properties(id,organization_id,name,code) values ($1,$2,'Mumbai','MUM')", [site, org]);
    const addUser = async (role: string) => {
      const user = randomUUID();
      await db.query('insert into auth.users(id) values($1)', [user]);
      await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [user, role, user + '@example.test']);
      await db.query('insert into organization_memberships(organization_id,user_id,role) values($1,$2,$3)', [org, user, role]);
      return user;
    };
    const ops = await addUser('hr_ops'), head = await addUser('hr_head'), hr = await addUser('hr'),
      manager = await addUser('staff'), hod = await addUser('hod'), admin = await addUser('admin');
    await db.query(
      'insert into property_memberships(organization_id,property_id,user_id,is_active) values($1,$2,$3,true)',
      [org, site, ops],
    );
    await db.query('insert into organization_settings(organization_id,recruitment_config) values($1,$2)', [
      org,
      JSON.stringify({ departmentHeads: [{ department: 'Engineering', userId: hod }] }),
    ]);
    await db.query('select mh2_configure($1,$2,$3)', [
      org,
      head,
      JSON.stringify({
        kind: 'settings',
        revision: 0,
        config: { provisioning: { Engineer: { it: ['Email'], admin: ['Laptop'] } }, adminOwners: [admin] },
      }),
    ]);
    const profile = {
      name: 'Board Joiner', email: 'board@example.test', phone: '+91 90000 00009', dob: '1998-01-01', gender: 'female',
      address: 'Test address', role: 'Engineer', department: 'Engineering', site, location: 'Mumbai', manager,
      employmentType: 'onroll', grade: 'G2', ctc: '600000', salaryTemplate: 'Annual A', offerDate: '2024-05-01',
      offerRef: 'LOI-BOARD-1', approvalRef: 'APP-1', joiningDate: '2030-07-02', noticeServed: '30', probationMonths: '6',
      requisition: 'REQ-1', requisitionType: 'new', source: 'Direct',
    };
    const admitted = (await db.query<{ v: { id: string } }>('select mh2_update_intake($1,$2,$3,0,$4,null) v', [
      org, ops, id, JSON.stringify(profile),
    ])).rows[0].v;
    const caseId = admitted.id;
    assert.ok(caseId);

    const board = async (actor: string, tab: string) =>
      (await db.query<{ v: Board }>('select mh2_board($1,$2,$3,$4,0) v', [org, actor, tab, ''])).rows[0].v;
    const setup = async (actor = ops) =>
      (await db.query<{ v: Setup }>('select mh2_setup_detail($1,$2,$3) v', [org, actor, caseId])).rows[0].v;
    const change = async (actor: string, input: object, revision?: number) =>
      db.query('select mh2_setup_case($1,$2,$3,$4,$5)', [
        org, actor, caseId, revision ?? (await setup()).docRevision, JSON.stringify(input),
      ]);
    const deliveries = async (like: string) =>
      (await db.query<{ recipient: string; title: string }>(
        'select recipient,title from mh2_deliveries where case_id=$1 and event_key like $2 order by id',
        [caseId, like],
      )).rows;

    // A newly admitted case waits in Onboarding Task, with counters and the job-title asset default.
    const tasks = await board(ops, 'tasks');
    assert.equal(tasks.total, 1);
    assert.equal(tasks.tabs.tasks, 1);
    const row = tasks.rows[0];
    assert.equal(row.caseId, caseId);
    assert.ok(row.documents!.total >= 8);
    assert.equal(row.documents!.uploaded, 0);
    assert.deepEqual(row.assets!.items, ['Laptop']);
    assert.equal((await board(ops, 'status')).total, 0);
    await assert.rejects(board(manager, 'tasks'), /permission|privilege/i);

    // FRD 5.4: a mandatory document cannot be unticked. HR adds an optional extra one, unticks it and ticks it again.
    const before = await setup();
    assert.ok(!before.catalog.some((c) => c.code === 'pan'));
    const pan = before.documents.find((d) => d.code === 'pan')!;
    await assert.rejects(change(ops, { remove: [pan.id] }), /mandatory/);
    await change(ops, { add: [{ code: 'custom', label: 'Passport copy', required: false }] });
    const passport = (await setup()).documents.find((d) => d.label === 'Passport copy')!;
    assert.equal(passport.required, false);
    await assert.rejects(change(ops, { add: [{ code: 'custom', label: 'passport  copy' }] }), /already on the checklist/);
    await change(ops, { remove: [passport.id] });
    assert.ok((await setup()).removed.some((r) => r.id === passport.id));
    await change(ops, { restore: [passport.id] });
    assert.ok((await setup()).documents.some((d) => d.id === passport.id));
    await assert.rejects(change(ops, { remove: [passport.id] }, 0), /Refresh/);

    // Only an HR Head can waive a mandatory document, with a reason; then it can be unticked.
    await assert.rejects(change(hr, { waive: { itemId: pan.id, reason: 'Not issued yet' } }), /permission|privilege/i);
    await assert.rejects(change(head, { waive: { itemId: pan.id } }), /reason/);
    await change(head, { waive: { itemId: pan.id, reason: 'Applied, awaiting card' } });
    const waived = (await setup()).documents.find((d) => d.id === pan.id)!;
    assert.equal(waived.required, false);
    assert.equal(waived.waived, true);

    // Per-candidate assets, then Finalize: the case moves to Onboarding Status and the candidate hears the list changed.
    await change(ops, { assets: ['Laptop', 'Mobile', ' Laptop '] });
    assert.deepEqual((await setup()).assets, ['Laptop', 'Mobile']);
    await change(ops, { finalize: true });
    assert.equal((await setup()).finalized, true);
    assert.equal((await board(ops, 'tasks')).total, 0);
    assert.equal((await board(ops, 'status')).rows[0].caseId, caseId);
    const updated = await deliveries('%:portal-link:setup:%');
    assert.equal(updated.length, 1);
    assert.equal(updated[0].recipient, profile.email);
    assert.equal(updated[0].title, 'Your private onboarding checklist');

    // A reminder for one outstanding document goes to the candidate with their private link.
    await db.query('select mh2_document_reminder($1,$2,$3,$4)', [org, ops, caseId, passport.id]);
    assert.equal((await deliveries('%:portal-link:item:' + passport.id + '%')).length, 1);
    await assert.rejects(db.query('select mh2_document_reminder($1,$2,$3,$4)', [org, manager, caseId, passport.id]), /permission|privilege/i);

    // The selected assets replace the job-title default on the "Issue employee assets" request.
    await db.query(
      "insert into mh2_tasks(case_id,code,kind,label,due_on) values($1,'assets','admin','Issue employee assets',current_date)",
      [caseId],
    );
    const requested = (await db.query<{ v: string[] }>(
      "select request_details->'requested' v from mh2_tasks where case_id=$1 and code='assets'",
      [caseId],
    )).rows[0].v;
    assert.deepEqual(requested, ['Laptop', 'Mobile']);
    await db.query('select mh2_asset_reminder($1,$2,$3)', [org, ops, caseId]);
    assert.ok((await deliveries('%:asset-reminder:%')).some((d) => d.recipient === admin));

    // The activation email needs a confirmed joining.
    await assert.rejects(db.query('select mh2_activation_email($1,$2,$3)', [org, ops, caseId]), /Confirm the joining/);

    // The portal welcome message comes from Settings.
    const welcome = async () => (await db.query<{ v: string | null }>('select mh2_portal_welcome($1) v', [org])).rows[0].v;
    assert.equal(await welcome(), null);
    await db.query('select mh2_configure($1,$2,$3)', [
      org, head, JSON.stringify({ kind: 'settings', revision: 1, config: { welcomeMessage: 'Welcome onboard!' } }),
    ]);
    assert.equal(await welcome(), 'Welcome onboard!');
  } finally {
    await db.close();
  }
});
