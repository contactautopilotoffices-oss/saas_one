import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import {
  directoryChoices,
  defaultForm,
  pastedOptions,
  settingsSchema,
} from '../../backend/lib/candidates/request-form';
import { readFormSettings, requisitionSites, resolveFormDetails } from '../../backend/lib/candidates/request-form-data';
import {
  createRequisition,
  decideRequisition,
  loadRecruitmentConfig,
  requisitionAccess,
  saveRecruitmentConfig,
} from '../../backend/lib/candidates/requisitions';
import { freshDb } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

test('the roster includes self and descendants, and nominations stay in department', () => {
  const people = [
    { id: 'manager', user_id: 'login', name: 'Manager', department: 'HR', manager_id: 'head' },
    { id: 'head', user_id: 'head-login', name: 'Head', department: 'HR', manager_id: null },
    { id: 'child', user_id: null, name: 'Child', department: 'hr', manager_id: 'manager' },
    { id: 'grandchild', user_id: null, name: 'Grandchild', department: 'Operations', manager_id: 'child' },
    { id: 'peer', user_id: null, name: 'Peer', department: 'HR', manager_id: 'head' },
  ];
  const choices = directoryChoices(people, 'login', 'HR');
  assert.deepEqual(
    choices.managers.map((p) => p.id),
    ['manager', 'child', 'grandchild'],
  );
  assert.deepEqual(
    choices.nominees.map((p) => p.id),
    ['manager', 'head', 'child', 'peer'],
  );
  assert.deepEqual(directoryChoices(people, 'missing', null), { managers: [], nominees: [] });
  assert.deepEqual(pastedOptions('Retail\r\n workplace \tWorkplace\n', ['retail']), {
    added: ['workplace'],
    duplicates: ['Retail', 'Workplace'],
  });
  assert.equal(
    settingsSchema.safeParse({
      ...defaultForm,
      fields: defaultForm.fields.map((f) => (f.key === 'budgetMax' ? { ...f, visible: false } : f)),
    }).success,
    false,
  );
});

test('saved form rules, directory boundaries and Management director decisions use the company records', async () => {
  const db = await freshDb();
  try {
    const org = randomUUID(),
      other = randomUUID(),
      management = randomUUID();
    const [raiser, hr, saniel, rushabh, external] = Array.from({ length: 5 }, () => randomUUID());
    await db.query('insert into organizations(id) values ($1),($2)', [org, other]);
    await db.query("insert into departments(id,name) values ($1,'Management')", [management]);
    for (const [id, name, role, dept, company] of [
      [raiser, 'Requester', 'staff', 'Operations', org],
      [hr, 'Reviewer', 'hr_head', 'HR', org],
      [saniel, 'Saniel Golechha', 'staff', 'Management', org],
      [rushabh, 'Rushabh Shah', 'staff', null, org],
      [external, 'Another company', 'staff', 'Management', other],
    ]) {
      await db.query('insert into auth.users(id) values ($1)', [id]);
      await db.query('insert into users(id,full_name) values ($1,$2)', [id, name]);
      await db.query('insert into organization_memberships(user_id,organization_id,role) values ($1,$2,$3)', [
        id,
        company,
        role,
      ]);
      await db.query(
        "insert into employee_profiles(id,user_id,organization_id,first_name,last_name,employee_code,department,department_id) values ($1,$1,$2,$3,'',$3,$4,$5)",
        [id, company, name, dept, id === rushabh ? management : null],
      );
    }
    const client = pgliteSupabase(db);
    const reviewers = await client.rpc('requisition_management_reviewers', { p_org: org, p_user: null });
    assert.equal(reviewers.error, null);
    assert.deepEqual(reviewers.data.map((p: { name: string }) => p.name).sort(), [
      'Rushabh Shah',
      'Saniel Golechha',
    ]);
    const people = (await client.rpc('requisition_form_people', { p_org: org })).data;
    assert.equal(people.find((p: { id: string }) => p.id === rushabh).department, 'Management');
    const site = randomUUID(),
      otherSite = randomUUID();
    const ctx = {
      settings: defaultForm,
      ...directoryChoices(people, raiser, 'Operations'),
      sites: [
        { id: site, name: 'SS Plaza', city: 'Bangalore' },
        { id: otherSite, name: 'Lower Parel Centre', city: 'Mumbai' },
      ],
    };
    const row = { location: 'Bangalore', internal_mobility: true };
    assert.throws(
      () => resolveFormDetails(ctx, row, { propertyId: otherSite }, false, false),
      /property in this city/,
    );
    assert.throws(() => resolveFormDetails(ctx, row, { managerId: saniel }, false, false), /reporting tree/);
    assert.throws(() => resolveFormDetails(ctx, row, { nomineeIds: [hr] }, false, false), /your department/);
    assert.throws(
      () => resolveFormDetails(ctx, row, { industry: 'Invented' }, false, false),
      /current industry/,
    );
    assert.throws(() => resolveFormDetails(ctx, row, {}, true, false), /Internal nominees/);
    assert.deepEqual((await readFormSettings(client, org)).settings, defaultForm);
    const settings = {
      ...defaultForm,
      fields: defaultForm.fields.map((f) => (f.key === 'jd' ? { ...f, visible: false } : f)),
    };
    const save = (v: number) =>
      client.rpc('save_requisition_form_settings', { p_org: org, p_version: v, p_settings: settings });
    assert.equal((await save(0)).data, 1);
    assert.equal((await save(0)).error?.code, '40001');
    assert.deepEqual(await readFormSettings(client, org), { settings, version: 1 });
    ctx.settings = settings;
    const actor = { id: raiser, name: 'Requester' };
    await saveRecruitmentConfig(client, org, { hrHead: { userId: hr }, director: { userId: hr } });
    await saveRecruitmentConfig(
      client,
      org,
      { director: { userId: saniel, backupUserId: rushabh } },
      undefined,
      { hr: [], directors: reviewers.data },
    );
    assert.equal(
      (await loadRecruitmentConfig(client, org)).director.userId,
      hr,
      'offer approval stays with the existing approver',
    );
    const deps = { requesterDepartment: 'Operations', formContext: ctx };
    assert.equal(
      (
        await createRequisition(
          client,
          org,
          actor,
          { roleTitle: 'Technician', department: 'Operations', requestType: 'replacement' },
          deps,
        )
      ).status,
      'draft',
    );
    const request = await createRequisition(
      client,
      org,
      actor,
      {
        roleTitle: 'Technician',
        department: 'Operations',
        positions: 1,
        location: 'Bangalore',
        propertyId: site,
        managerId: raiser,
        industries: ['Real Estate','Retail'],
        qualifications: ['Diploma','Any Graduate'],
        jdText: 'Hidden field',
        budgetMinCtc: 400000,
        budgetMaxCtc: 600000,
        requiredSkills: ['HVAC'],
        minExperienceYears: 0,
        maxExperienceYears: 1,
        targetJoiningDate: '2027-01-10',
        justification: 'New property',
        requestedInPlan: false,
        internalMobility: true,
        nomineeIds: [raiser],
        submit: true,
      },
      deps,
    );
    assert.deepEqual(request.formDetails, {
      property: { id: site, name: 'SS Plaza' },
      manager: { id: raiser, name: 'Requester' },
      industry: 'Real Estate, Retail',
      industries: ['Real Estate','Retail'],
      qualifications: ['Diploma','Any Graduate'],
      nominees: [{ id: raiser, name: 'Requester' }],
    });
    assert.equal(request.qualification, 'Diploma, Any Graduate');
    assert.equal(request.currentLevel, 'hr_head');
    assert.equal(request.jdText, null);
    const escalated = await decideRequisition(client, org, { id: hr, name: 'Reviewer' }, request.id, {
      decision: 'approve',
      inPlan: false,
    });
    assert.equal(escalated.currentApproverId, saniel);
    assert.ok((await requisitionAccess(client, rushabh, org)).approverLevels.includes('director'));
    const approved = await decideRequisition(client, org, { id: rushabh, name: 'Rushabh Shah' }, request.id, {
      decision: 'approve',
    });
    assert.equal(approved.status, 'approved');
  } finally {
    await db.close();
  }
});

test('requisition cities retain recorded values and resolve blank properties from linked sites or an explicit city name',()=>{
  const property=(id:string, name:string,city:string|null=null)=>({id,name,city,address:null});
  const sites=requisitionSites([property('r','Rabale','Mumbai'),property('p','RUPA SOLITAIRE'),property('d','Mahindra Finance - Delhi'),
    property('s','SS Plaza'),property('b','Bengaluru Annex'),property('n','Navi Mumbai office'),property('u','Unknown'),property('c','Ambiguous')],
    [{property_id:'r',city:'Navi Mumbai'},{property_id:'p',city:'Navi Mumbai'},{property_id:null,city:'Delhi'},
      {property_id:'s',city:'Bengaluru'},{property_id:'c',city:'Mumbai'},{property_id:'c',city:'Delhi'}]);
  assert.deepEqual(sites.map(p=>[p.name,p.city]),[['Rabale','Mumbai'],['RUPA SOLITAIRE','Navi Mumbai'],['Mahindra Finance - Delhi','Delhi'],
    ['SS Plaza','Bangalore'],['Bengaluru Annex','Bangalore'],['Navi Mumbai office','Navi Mumbai']]);
});
