import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';
import { defaultRules, ruleSchema, type OrgSnapshot } from '../../backend/lib/candidates/org-workflow';
import { DEFAULT_OUTREACH } from '../../backend/lib/candidates/outreach-settings';
import {
  createRequisition,
  decideRequisition,
  getRequisition, updateRequisition, pendingRequestCount, submitRequisition,
  requisitionAccess,
  listRequisitions,
  recruitmentWorkspaceAccess,
  saveOutreachSettings,
  saveRecruitmentConfig,
} from '../../backend/lib/candidates/requisitions';
import { requisitionNotifier, type NotifyDeps } from '../../backend/lib/candidates/requisition-notify';

test('organisation saves are atomic and scoped, and an in-flight request keeps its reporting chain', async () => {
  const db = await freshDb();
  try {
    const secondHr = randomUUID(),
      thirdHr = randomUUID();
    const org = randomUUID(),
      other = randomUUID();
    const [staff, manager, head, hr, director, secondDirector, outsider] = Array.from({ length: 7 }, () =>
      randomUUID(),
    );
    await db.query('insert into organizations values ($1),($2)', [org, other]);
    for (const [id, name, role, company] of [
      [staff, 'Employee', 'staff', org],
      [manager, 'Manager', 'staff', org],
      [head, 'HOD', 'manager', org],
      [hr, 'Roohi', 'hr_head', org],
      [secondHr, 'Sanil', 'hr_manager', org],
      [thirdHr, 'Third reviewer', 'hr_head', org],
      [director, 'Director', 'director', org],
      [secondDirector, 'Second director', 'director', org],
      [outsider, 'Other company', 'manager', other],
    ]) {
      await db.query('insert into auth.users values($1)', [id]);
      await db.query('insert into users(id,full_name,email) values($1,$2,$3)', [id, name, id + '@example.test']);
      await db.query('insert into organization_memberships(user_id,organization_id,role) values($1,$2,$3)', [
        id,
        company,
        role,
      ]);
      await db.query(
        "insert into employee_profiles(id,user_id,organization_id,employee_code,first_name,last_name,department) values($1,$1,$2,$3,$3,'','Tech')",
        [id, company, name],
      );
    }
    const property = randomUUID();
    await db.query('insert into properties(id,organization_id) values($1,$2)', [property, org]);
    await db.query('delete from organization_memberships where user_id=$1', [manager]);
    await db.query("insert into property_memberships(user_id,property_id,role) values($1,$2,'manager')", [
      manager,
      property,
    ]);
    const client = pgliteSupabase(db);
    await saveRecruitmentConfig(client, org, {
      hrHead: { userId: hr },
      director: { userId: director },
      directorCtcLevel: 1000000,
    });
    await saveOutreachSettings(client, org, {
      ...DEFAULT_OUTREACH,
      companyName: 'Example Company',
      templates: DEFAULT_OUTREACH.templates.map(t => t.id === 'email_request_awaiting'
        ? { ...t, subject: 'Review {{role}}', buttonLabel: 'Open assigned review' } : t),
    });
    await db.query("update employee_profiles set department='Human Resources' where user_id=$1",[staff]);
    const choices = (await db.query<{id:string}>('select id from position_recruiters($1)',[org])).rows.map(p=>p.id);
    assert.ok(choices.includes(staff) && choices.includes(secondHr) && !choices.includes(outsider));
    await db.query("update employee_profiles set department='Tech' where user_id=$1",[staff]);
    const snapshot = async () =>
      (await db.query<{ snapshot: OrgSnapshot }>('select recruitment_org_snapshot($1) snapshot', [org])).rows[0]
        .snapshot;
    const save = async (revision: string, changes: unknown) =>
      (
        await db.query<{ snapshot: OrgSnapshot }>('select save_recruitment_org($1,$2,$3,$4) snapshot', [
          org,
          hr,
          revision,
          JSON.stringify(changes),
        ])
      ).rows[0].snapshot;
    const original = await snapshot();
    assert.equal(original.people.length, 8);
    assert.deepEqual(original.hrReviewerIds, [hr]);
    await assert.rejects(save(original.revision, { hrReviewerIds: [outsider] }), /active HR reviewer/);
    await assert.rejects(save(original.revision, { hrReviewerIds: [staff] }), /active HR reviewer/);
    const rules = defaultRules();
    rules.review.director = ['app'];
    rules.review.manager = [];
    rules.raised.director = ['app'];
    assert.equal(ruleSchema.safeParse({ ...rules, review: { ...rules.review, director: [] } }).success, false);
    const saved = await save(original.revision, {
      people: [
        { id: staff, managerId: manager, canRaise: true },
        { id: manager, managerId: head },
      ],
      heads: [{ department: 'Tech', userId: head }],
      hrReviewerIds: [hr, secondHr, thirdHr],
      rules,
    });
    assert.equal(saved.people.find((p) => p.id === staff)?.manager_id, manager);
    assert.deepEqual(saved.grants, [staff]);
    await assert.rejects(
      db.query(
        "update organization_settings set recruitment_config = recruitment_config - 'raisers' where organization_id=$1",
        [org],
      ),
      /organisation changed/,
    );
    await assert.rejects(
      save(original.revision, { people: [{ id: staff, canRaise: false }] }),
      /organisation changed/,
    );
    await assert.rejects(
      save(saved.revision, {
        people: [
          { id: staff, canRaise: false },
          { id: head, managerId: staff },
        ],
      }),
      /loop/,
    );
    await assert.rejects(
      save(saved.revision, { people: [{ id: staff, managerId: outsider }] }),
      /Unknown reporting manager/,
    );
    assert.equal((await snapshot()).revision, saved.revision);
    assert.equal((await requisitionAccess(client, staff, org)).canRaise, true);
    assert.equal((await requisitionAccess(client, manager, org)).canRaise, false);
    const bells: string[][] = [],
      mails: { to: string; subject: string; html: string }[] = [];
    const links: string[] = [];
    const deps: NotifyDeps = {
      appUrl: 'https://example.test',
      sendEmail: async (to, subject, html) => {
        mails.push({ to, subject, html });
      },
      sendWhatsApp: async () => {},
      decisionLink: async (_org, _request, user) => {
        links.push(user);
        return 'https://example.test/review/' + user;
      },
      matrixRecipients: async () => ({ emails: [], users: [] }),
      notifyInApp: async (_org, ids) => {
        bells.push(ids);
      },
    };
    const notify = requisitionNotifier(client, org, deps);
    const form = {
      roleTitle: 'Engineer',
      department: 'Tech',
      location: 'Mumbai',
      positions: 1,
      requestType: 'new',
      budgetMinCtc: 300000,
      budgetMaxCtc: 1000000,
      requiredSkills: ['Design'],
      minExperienceYears: 1,
      qualification: 'B.E.',
      targetJoiningDate: '2027-02-01',
      justification: 'New office',
      reportingManager: 'Manager',
      requestedInPlan: true,
      internalMobility: false,
      submit: true,
    };
    const actor = (id: string) => ({ id, name: id });
    const request = await createRequisition(client, org, actor(staff), form, { notify });
    assert.deepEqual([request.currentLevel, request.currentApproverId], ['manager', manager]);
    assert.ok(bells.flat().includes(director) && bells.flat().includes(secondDirector));
    assert.ok(!mails.some(m => m.to === director + '@example.test'));
    const managerMail = mails.find(m => m.to === manager + '@example.test');
    assert.equal(managerMail?.subject, 'Review Engineer');
    assert.match(managerMail.html, /Example Company · Recruitment/);
    assert.match(managerMail.html, /Open assigned review/);
    assert.ok(managerMail.html.includes('https://example.test/review/' + manager));
    assert.ok(mails.every(m => m === managerMail || !m.html.includes('https://example.test/review/')));
    const correction = await createRequisition(client, org, actor(staff), form);
    const edit = {action:'department_edit', budgetMaxCtc:800000, expectedUpdatedAt:correction.updatedAt};
    await assert.rejects(updateRequisition(client,org,actor(hr),correction.id,edit),{status:403});
    await updateRequisition(client,org,actor(manager),correction.id,edit);
    assert.ok((await getRequisition(client,org,correction.id)).approvals.some(a => a.action === 'edited' && a.reason?.includes('800000')));
    await assert.rejects(updateRequisition(client,org,actor(manager),correction.id,edit),{status:409});
    const count = async (user:string) => pendingRequestCount(client,org,user,await requisitionAccess(client,user,org));
    await decideRequisition(client,org,actor(manager),correction.id,{decision:'approve'});
    await decideRequisition(client,org,actor(head),correction.id,{decision:'approve'});
    assert.equal(await count(secondHr),1);
    const disabled = {request_sent_back:['email','app','whatsapp']};
    await db.query('select save_hrms_notifications($1,0,$2)',[org,JSON.stringify(disabled)]);
    await assert.rejects(db.query('select save_hrms_notifications($1,0,$2)',[org,'{}']),/changed/);
    const deliveries = [mails.length,bells.length];
    const back = (id:string) => decideRequisition(client,org,actor(id),correction.id,{decision:'send_back',reason:'Please confirm the budget'}, {notify});
    assert.equal((await back(secondHr)).currentApproverId,head);
    assert.equal(await count(secondHr),0);
    assert.equal(await count(head),1);
    assert.equal(await count(staff),0);
    await assert.rejects(submitRequisition(client,org,actor(staff),correction.id),{status:409});
    assert.equal((await back(head)).currentApproverId,manager);
    assert.deepEqual([mails.length,bells.length],deliveries);
    await db.query('select save_hrms_notifications($1,1,$2)',[org,JSON.stringify({request_sent_back:['app','whatsapp']})]);
    assert.equal((await back(manager)).currentApproverId,staff);
    assert.ok(mails.slice(deliveries[0]).some(m=>m.to===staff+'@example.test' && m.html.includes('Please confirm the budget') && m.html.includes('Pending with Employee')));
    assert.equal(bells.length,deliveries[1]);
    assert.equal(await count(staff),1);
    await db.query('select save_hrms_notifications($1,2,$2)',[org,'{}']);
    assert.equal((await submitRequisition(client,org,actor(staff),correction.id)).currentApproverId,manager);
    await save(saved.revision, { people: [{ id: staff, managerId: head, canRaise: false }], hrReviewerIds: [] });
    assert.equal((await requisitionAccess(client, staff, org)).canRaise, false);
    await assert.rejects(decideRequisition(client, org, actor(head), request.id, { decision: 'approve' }), {
      status: 403,
    });
    const moved = await decideRequisition(
      client,
      org,
      actor(manager),
      request.id,
      { decision: 'approve' },
      { notify },
    );
    assert.deepEqual([moved.currentLevel, moved.currentApproverId], ['hod', head]);
    const reviewed = await decideRequisition(
      client,
      org,
      actor(head),
      request.id,
      { decision: 'approve' },
      { notify },
    );
    assert.equal(reviewed.currentApproverId, hr);
    assert.equal(reviewed.currentApproverName, 'Roohi or Sanil or Third reviewer');
    for (const id of [hr, secondHr, thirdHr]) {
      assert.ok(links.includes(id));
      const approvals = mails.filter(m => m.html.includes('https://example.test/review/' + id));
      assert.deepEqual(approvals.map(m => [m.to, m.subject]), [[id + '@example.test', 'Review Engineer']]);
    }
    const thirdAccess = await requisitionAccess(client, thirdHr, org);
    assert.equal(thirdAccess.canRaise, false);
    assert.equal((await recruitmentWorkspaceAccess(client, thirdHr, org)).requests, true);
    assert.ok(
      (await listRequisitions(client, org, { ...thirdAccess, userId: thirdHr })).some(
        (r) => r.id === request.id && r.canDecide,
      ),
    );
    const decisions = await Promise.allSettled(
      [secondHr, thirdHr].map((user) =>
        decideRequisition(
          client,
          org,
          actor(user),
          request.id,
          { decision: 'approve', expectedLevel: 'hr_head', inPlan: true },
          { notify },
        ),
      ),
    );
    const successes = decisions.filter((result) => result.status === 'fulfilled');
    assert.equal(successes.length, 1);
    assert.equal(successes[0].value.status, 'approved');
    assert.equal(
      (
        await db.query(
          "select id from recruitment_requisition_approvals where requisition_id=$1 and level='hr_head' and action='approved'",
          [request.id],
        )
      ).rows.length,
      1,
    );
    await assert.rejects(
      decideRequisition(client, org, actor(hr), request.id, {
        decision: 'approve',
        expectedLevel: 'hr_head',
        inPlan: true,
      }),
      { status: 409 },
    );
    for (const recipients of bells)
      assert.ok(recipients.includes(director) && recipients.includes(secondDirector));
  } finally {
    await db.close();
  }
});
