import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import ExitManagementPage from '../../app/(dashboard)/[orgId]/exit-management/page';
import { exitInput, writeExit } from '../../backend/lib/hr-exit/workflow';
import { pgliteSupabase } from '../candidates/pglite-supabase';

const sql = (name: string) => readFileSync(`supabase/migrations/${name}`, 'utf8');
const hrSchema = sql('20260910000001_hr_ticketing_module.sql');
const employeeProfiles = hrSchema.slice(hrSchema.indexOf('CREATE TABLE IF NOT EXISTS public.employee_profiles'), hrSchema.indexOf('-- 2. HR Ticket Categories Master'));
const auditSchema = sql('20260707000000_user_management_audit.sql').split('-- Enable RLS')[0];

test('old exit links forward the selected tab and case to Recruitment', async () => {
    const orgId = randomUUID();
    const exitId = randomUUID();
    await assert.rejects(ExitManagementPage({ params: Promise.resolve({ orgId }), searchParams: Promise.resolve({ tab: 'tasks', case: exitId }) }), {
        digest: `NEXT_REDIRECT;replace;/${orgId}/recruitment?view=exit-management&exitTab=tasks&exitCase=${exitId};307;`,
    });
});

test('exit approvals, handovers and letter gates protect organization access and settlement records', async () => {
    const db = new PGlite();
    try {
        await db.exec(`
            create role anon; create role authenticated; create role service_role;
            create schema storage;
            create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
            create table organizations (id uuid primary key);
            create table users (id uuid primary key, is_master_admin boolean not null default false, deleted_at timestamptz);
            create table organization_memberships (organization_id uuid, user_id uuid, role text, is_active boolean default true);
            create table properties (id uuid primary key, organization_id uuid);
            create table property_memberships (property_id uuid, user_id uuid, role text, is_active boolean default true);
            create table notifications (id uuid primary key, organization_id uuid, property_id uuid not null, user_id uuid,
                notification_type text, title text, message text, deep_link text);
        `);
        await db.exec(employeeProfiles);
        await db.exec(auditSchema);
        await db.exec(sql('20261204000002_hr_exit_management.sql'));
        const [grants] = (await db.query(`select
            has_table_privilege('authenticated', 'hr_exit_cases', 'select') as cases,
            has_function_privilege('authenticated', 'hr_exit_run_due(date)', 'execute') as cron`)).rows;
        assert.deepEqual(grants, { cases: false, cron: false });
        assert.deepEqual((await db.query("select public from storage.buckets where id='hr-exit-letters'")).rows, [{ public: false }]);

        const org = randomUUID(), other = randomUUID(), property = randomUUID(), otherProperty = randomUUID();
        const admin = randomUUID(), hr = randomUUID(), employee = randomUUID(), manager = randomUUID();
        const assetOwner = randomUUID(), signer = randomUUID(), successor = randomUUID(), reportUser = randomUUID(), master = randomUUID();
        await db.query('insert into organizations values ($1), ($2)', [org, other]);
        await db.query('insert into properties values ($1,$2), ($3,$4)', [property, org, otherProperty, other]);
        for (const [id, role] of [[admin, 'org_super_admin'], [hr, 'hr'], [employee, 'staff'], [manager, 'staff'],
            [assetOwner, 'staff'], [signer, 'staff'], [successor, 'staff'], [reportUser, 'staff'], [master, 'staff']]) {
            await db.query('insert into users (id, is_master_admin) values ($1,$2)', [id, id === master]);
            await db.query('insert into organization_memberships (organization_id,user_id,role) values ($1,$2,$3)', [org, id, role]);
        }
        await db.query("insert into organization_memberships (organization_id,user_id,role) values ($1,$2,'staff')", [other, employee]);
        await db.query("insert into property_memberships (property_id,user_id,role) values ($1,$2,'staff'),($3,$2,'staff')", [property, employee, otherProperty]);
        const profile = randomUUID(), report = randomUUID(), adminProfile = randomUUID();
        await db.query(`insert into employee_profiles (id,organization_id,user_id,employee_code,first_name,last_name,reporting_manager_id)
            values ($1,$2,$3,'E001','Asha','Rao',$4),($5,$2,$6,'E002','Dev','Shah',$3),($7,$2,$8,'E003','Lead','Admin',$4)`,
        [profile, org, employee, manager, report, reportUser, adminProfile, admin]);
        const [dates] = (await db.query<{ today: string; yesterday: string; earlier: string }>(`with d as (select (now() at time zone 'Asia/Kolkata')::date as day)
            select day::text as today, (day-1)::text as yesterday, (day-2)::text as earlier from d`)).rows;
        const rpc = async (actor: string, isHr: boolean, input: Record<string, unknown>, orgId = org) =>
            (await db.query<{ id: string }>('select hr_exit_write($1,$2,$3,$4) as id', [orgId, actor, isHr, JSON.stringify(input)])).rows[0].id;
        const caseData = async (id: string) => (await db.query<{ status: string; revision: number; access_error: string | null }>(
            'select status,revision,access_error from hr_exit_cases where id=$1', [id])).rows[0];
        const due = async (date: string) => (await db.query<{ result: { handovers: number; notified: number; revoked: number } }>(
            'select hr_exit_run_due($1) as result', [date])).rows[0].result;

        const resignation = { action: 'resign', profileId: profile, resignation: {
            letter: 'Notice of resignation', fullNotice: false, answers: [], shortAnswers: [{ question: 'Why?', answer: 'Earlier start date' }],
        } };
        await assert.rejects(rpc(employee, false, resignation), /Only HR can initiate/);
        const caseId = await rpc(hr, true, resignation);
        assert.deepEqual((await db.query('select user_id from notifications where id=$1', [caseId])).rows, [{ user_id: manager }]);
        await assert.rejects(rpc(hr, true, resignation), /already has an open exit/);
        await assert.rejects(rpc(hr, true, { action: 'decide', caseId, approve: true }), /assigned manager/);
        await assert.rejects(rpc(manager, false, { action: 'decide', caseId, approve: true }, other), /not found/);
        const change = { action: 'details', caseId, revision: 0, reason: 'Resignation', lastWorkingDay: dates.yesterday,
            noticeType: 'waiver', noticeDays: 30, waivedDays: 5, accessThrough: dates.yesterday };
        await assert.rejects(rpc(hr, true, change), /exit must be active/);
        await rpc(manager, false, { action: 'decide', caseId, approve: true });
        await db.query('update hr_exit_cases set submitted_on=$2 where id=$1', [caseId, dates.earlier]);
        const write = async (actor: string, isHr: boolean, input: Record<string, unknown>) =>
            rpc(actor, isHr, { ...input, caseId, revision: (await caseData(caseId)).revision });
        await write(hr, true, change);
        await assert.rejects(rpc(hr, true, change), /exit changed/);
        await assert.rejects(write(hr, true, { action: 'authorize_access' }), /account administrator/);
        await write(admin, true, { action: 'authorize_access' });
        await write(hr, true, { action: 'cancel_access' });
        assert.equal((await due(dates.today)).revoked, 0);
        await write(admin, true, { action: 'authorize_access' });

        const handover = randomUUID(), asset = randomUUID(), letter = randomUUID();
        const task = (id: string, kind: string, assigneeId: string, extra: Record<string, unknown> = {}) => write(hr, true, {
            action: 'task_add', taskId: id, kind, label: kind, assigneeId, notifyOn: dates.today, dueOn: dates.today, ...extra,
        });
        await task(handover, 'handover', successor, { reportId: report });
        await task(asset, 'asset', assetOwner);
        await task(letter, 'letter', signer, { filePath: 'draft.docx', fileName: 'draft.docx' });
        await assert.rejects(write(hr, true, { action: 'settle' }), /required clearances/);
        assert.deepEqual(await due(dates.yesterday), { handovers: 0, notified: 0, revoked: 0 });
        assert.deepEqual(await due(dates.today), { handovers: 1, notified: 3, revoked: 1 });
        assert.deepEqual(await due(dates.today), { handovers: 0, notified: 0, revoked: 0 });
        assert.deepEqual((await db.query('select reporting_manager_id from employee_profiles where id=$1', [report])).rows, [{ reporting_manager_id: successor }]);
        for (const [table, key, ours, theirs] of [['organization_memberships', 'organization_id', org, other], ['property_memberships', 'property_id', property, otherProperty]]) {
            const active = async (id: string) => (await db.query<{ is_active: boolean }>(`select is_active from ${table} where user_id=$1 and ${key}=$2`, [employee, id])).rows[0].is_active;
            assert.equal(await active(ours), false);
            assert.equal(await active(theirs), true);
        }
        assert.deepEqual((await db.query('select admin_user_id from user_management_audit_logs where target_user_id=$1', [employee])).rows, [{ admin_user_id: admin }]);
        await assert.rejects(write(manager, false, { action: 'task_done', taskId: asset }), /permission/);
        const client = pgliteSupabase(db);
        const assetUpdate = { action: 'task_done', caseId, taskId: asset, revision: (await caseData(caseId)).revision, outcome: 'lost', note: 'Laptop not returned' };
        await assert.rejects(writeExit(client, { orgId: org, userId: assetOwner, canManage: false, canManageAccess: false }, exitInput.parse(assetUpdate), null), /recovery amount/);
        await writeExit(client, { orgId: org, userId: assetOwner, canManage: false, canManageAccess: false },
            exitInput.parse({ ...assetUpdate, chargePaise: 12550 }), null);
        assert.deepEqual((await db.query('select result from hr_exit_tasks where id=$1', [asset])).rows, [{
            result: { note: 'Laptop not returned', outcome: 'lost', chargePaise: 12550 },
        }]);
        const sign = { action: 'task_done', taskId: letter, signedPath: 'signed.pdf', signedName: 'signed.pdf' };
        await assert.rejects(write(hr, true, sign), /signing authority/);
        await write(signer, false, sign);
        await assert.rejects(write(hr, true, { action: 'release', taskId: letter }), /Settle the exit/);
        await write(hr, true, { action: 'settle' });
        await assert.rejects(write(hr, true, { action: 'finish' }), /required clearances/);
        await write(hr, true, { action: 'release', taskId: letter });
        await write(hr, true, { action: 'finish' });
        assert.equal((await caseData(caseId)).status, 'relieved');
        assert.deepEqual((await db.query('select is_active from employee_profiles where id=$1', [profile])).rows, [{ is_active: false }]);

        const elevatedExit = await rpc(hr, true, { action: 'start', profileId: adminProfile });
        await rpc(hr, true, { ...change, caseId: elevatedExit });
        await rpc(master, true, { action: 'authorize_access', caseId: elevatedExit, revision: 1 });
        assert.equal((await due(dates.today)).revoked, 0, 'keep the last organization administrator active');
        assert.match((await caseData(elevatedExit)).access_error ?? '', /Account or approval needs review/);
    } finally {
        await db.close();
    }
});
