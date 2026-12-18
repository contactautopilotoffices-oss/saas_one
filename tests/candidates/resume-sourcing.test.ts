import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { after, before, describe, it } from 'node:test';
import type { PGlite } from '@electric-sql/pglite';
import type { SupabaseClient } from '@supabase/supabase-js';
import { sourceFromResumeName } from '../../backend/lib/candidates/resume-source';
import { resumeReferrers } from '../../backend/lib/candidates/resume-referrals';
import { countSearchMatches, filterOptions, filterRecords, topOptions } from '../../backend/lib/candidates/filter-search';
import { rankFiltered } from '../../backend/lib/candidates/search';
import { RANK_POOL } from '../../backend/lib/candidates/config';
import type { JsonCaller } from '../../backend/lib/candidates/models';
import { EMPTY_FILTERS } from '../../backend/lib/candidates/filters';
import { listResumeFiles, parseResumeQuery, prepareResumeUploads, resumeManifest, resumeWorkbook, updateResumeMetadata, type ResumeStorage } from '../../backend/lib/candidates/resumes';
import { freshDb, RESUME_SOURCING_MIGRATION } from './db-stub';
import { pgliteSupabase } from './pglite-supabase';

const ORG = '00000000-0000-0000-0000-00000000000a';
const OTHER = '00000000-0000-0000-0000-00000000000b';
const USER = { id: '00000000-0000-0000-0000-000000000001', email: 'hr@example.com' };
const storage = {
    createSignedUploadUrl: async (path: string) => ({ data: { signedUrl: `https://storage.test/${path}`, token: 'test', path }, error: null }),
} as ResumeStorage;
const file = (index: number, name: string, extra = {}) => ({ index, name, size: 1000, sha256: createHash('sha256').update(name).digest('hex'), ...extra });
const query = (params = {}) => parseResumeQuery(new URLSearchParams(params));

it('finds 700 previously tagged candidates and follows later links and tag edits', async () => {
    const db = await freshDb();
    try {
        const client = pgliteSupabase(db);
        await db.query('insert into organizations(id) values ($1), ($2)', [ORG, OTHER]);
        await db.exec('create role service_role');
        await db.exec(readFileSync('supabase/migrations/20261130000003_recruitment_search_performance.sql', 'utf8'));
        await db.query(`insert into candidates(id, organization_id, full_name, email, email_key)
            select md5(n::text)::uuid, case when n=701 then $2::uuid else $1::uuid end, 'Applicant ' || n,
                   n || '@example.test', n || '@example.test' from generate_series(1,701) n`, [ORG, OTHER]);
        await db.exec(`insert into candidate_applications(organization_id,candidate_id,role,status)
            select organization_id,id,'Legacy role','new' from candidates;
            insert into candidate_resume_files(organization_id,candidate_id,sha256,file_name,file_type,file_size,storage_path,status,sourced_role)
            select organization_id,id,md5(id::text)||md5(id::text),'Profile.pdf','application/pdf',123,id::text,'ready','Facility Manager' from candidates`);
        const migration = readFileSync('supabase/migrations/20261210000002_recruitment_resume_role_search.sql', 'utf8');
        await db.exec(migration);
        await db.exec(migration);
        const filters = { ...EMPTY_FILTERS, roles: ['facility manager'] };
        assert.equal(await countSearchMatches(client, ORG, filters), 700);
        assert.equal((await filterRecords(client, ORG, filters, 7, 100, undefined, true)).records.length, 100);
        assert.equal((await filterRecords(client, ORG, filters, 1, 10)).total, 700);
        assert.deepEqual(await filterOptions(client, ORG, 'role', 'Facility'), [{text:'Facility Manager', kind:'Role', count:700}]);
        assert.ok((await topOptions(client, ORG, 'role')).some(o => o.text === 'Facility Manager'));
        const pick = await db.query<{id:string; candidate_id:string}>(`select id,candidate_id from candidate_resume_files where organization_id=$1 limit 1`, [ORG]);
        const {id, candidate_id} = pick.rows[0];
        await db.query('update candidate_resume_files set candidate_id=null where id=$1', [id]);
        assert.equal(await countSearchMatches(client, ORG, filters), 699);
        await db.query('update candidate_resume_files set candidate_id=$2, sourced_role=$3 where id=$1', [id, candidate_id, 'Building Manager']);
        assert.equal(await countSearchMatches(client, ORG, { ...EMPTY_FILTERS, role:'Building Manager' }), 1);
        assert.equal(await countSearchMatches(client, ORG, { ...EMPTY_FILTERS, roles:['Legacy role','Building Manager'] }), 700);
        assert.equal(await countSearchMatches(client, ORG, filters), 699);
        // 20261214000003 rewrote the filter function; 20261214000007 makes the role filter read uploaded resumes again.
        await db.exec(readFileSync('supabase/migrations/20261214000003_resume_designation_search.sql', 'utf8'));
        const restore = readFileSync('supabase/migrations/20261214000007_restore_resume_role_match.sql', 'utf8');
        await db.exec(restore);
        await db.exec(restore);
        assert.equal(await countSearchMatches(client, ORG, filters), 699);
        assert.equal((await filterRecords(client, ORG, filters, 1, 10, undefined, true)).total, 699);
        assert.equal(await countSearchMatches(client, ORG, { ...EMPTY_FILTERS, roles:['Legacy role'] }), 700);
        assert.equal(await countSearchMatches(client, ORG, { ...EMPTY_FILTERS, resumeSourcedRole:'building manager' }), 1);

        // Owner 2026-12-15: "Rank with AI" ranks all 699, one group of RANK_POOL at a time (15 from 2026-12-16), each person exactly once.
        const caller: JsonCaller = async (req) => ({ model: 'scripted', text: JSON.stringify({ ranking: [...req.user.matchAll(/^(c\d+) \|/gm)]
            .map(([, id]) => ({ id, role: 80, experience: 60, domain: 50, reasons: [], missing: [], summary: 'Fits' })) }) });
        const ranked = new Set<string>();
        let groups = 0;
        for (let group = 1; ; group++) {
            const res = await rankFiltered(client, ORG, USER.id, filters, {}, '', { caller }, group);
            assert.equal(res.matchingCount, 699);
            assert.equal(res.aiRanked, true);
            assert.ok(res.results.every(r => r.matchPercent !== null));
            for (const r of res.results) ranked.add(r.record.id);
            groups = group;
            if (group * res.topN >= res.matchingCount) { assert.equal(res.comparedCount, 699 - (group - 1) * RANK_POOL); break; }
            assert.equal(res.comparedCount, RANK_POOL);
        }
        assert.equal(groups, Math.ceil(699 / RANK_POOL));
        assert.equal(ranked.size, 699);
    } finally {
        await db.close();
    }
});

it('detects filename sources case-insensitively and leaves conflicting markers unknown', () => {
    assert.deepEqual(sourceFromResumeName('NAUKRI_Asha.pdf'), { kind: 'naukri', name: null });
    assert.deepEqual(sourceFromResumeName('Bilal_LinkedIn123.pdf'), { kind: 'portal', name: 'LinkedIn' });
    for (const name of ['CV.pdf', 'Naukri_LinkedIn.pdf']) assert.deepEqual(sourceFromResumeName(name), { kind: null, name: null });
});

describe('resume sourcing and assigned designations', () => {
    let db: PGlite;
    let client: SupabaseClient;
    before(async () => {
        db = await freshDb(); client = pgliteSupabase(db);
        await db.query('insert into public.organizations (id) values ($1), ($2)', [ORG, OTHER]);
        await db.query('insert into auth.users (id) values ($1)', [USER.id]);
    });
    after(async () => { await db.close(); });

    it('stores mixed sources and per-file role overrides; duplicates preserve the first labels', async () => {
        const input = { device: 'HR user', sourcedRole: 'Facility Manager', files: [
            file(0, 'Asha_Naukri.pdf'), file(1, 'Bilal_LinkedIn.pdf', { sourcedRole: 'Engineer' }),
            file(2, 'Chetan_LinkedIn.pdf', { source: { kind: null, name: null }, sourcedRole: null }),
            file(3, 'Deepa_Naukri.pdf', { source: { kind: 'vendor', name: 'Talent Hub' } }),
        ] };
        const prepared = await prepareResumeUploads(client, storage, ORG, USER, input);
        assert.ok(prepared.files.every(f => f.outcome === 'upload'));
        await db.query("update public.candidate_resume_files set status='ready' where organization_id=$1", [ORG]);
        const files = (await listResumeFiles(client, ORG, query())).files.sort((a, b) => a.fileName.localeCompare(b.fileName));
        assert.deepEqual(files.map(f => [f.sourceKind, f.sourceName, f.sourcedRole]), [
            ['naukri', null, 'Facility Manager'], ['portal', 'LinkedIn', 'Engineer'], [null, null, null], ['vendor', 'Talent Hub', 'Facility Manager'],
        ]);
        const duplicate = await prepareResumeUploads(client, storage, ORG, USER, { ...input, sourcedRole: 'Wrong role', source: { kind: 'own', name: null } });
        assert.ok(duplicate.files.every(f => f.outcome === 'duplicate'));
        assert.equal((await listResumeFiles(client, ORG, query({ source: 'naukri' }))).files[0].sourcedRole, 'Facility Manager');
        const batch = await prepareResumeUploads(client, storage, ORG, USER, { device: 'HR user', source: { kind: 'own', name: null }, files: [file(0, 'Batch_Naukri.pdf')] });
        const row = await db.query<{ source_kind: string }>('select source_kind from public.candidate_resume_files where id=$1', [batch.files[0].id]);
        assert.equal(row.rows[0].source_kind, 'own');
        await prepareResumeUploads(client, storage, ORG, USER, { device: 'HR user', files: [file(0, 'Batch_Naukri.pdf')] });
        const retried = await db.query<{ source_kind: string }>('select source_kind from public.candidate_resume_files where id=$1', [batch.files[0].id]);
        assert.equal(retried.rows[0].source_kind, 'own', 'an unfinished upload keeps its source when a legacy caller retries without labels');
    });

    it('uses the same source/designation filters for the list, ZIP and Excel', async () => {
        const q = query({ source: 'linkedin', sourcedRole: 'engineer' });
        const list = await listResumeFiles(client, ORG, q);
        assert.deepEqual(list.files.map(f => f.fileName), ['Bilal_LinkedIn.pdf']);
        const manifest = await resumeManifest(client, ORG, q);
        assert.deepEqual(manifest.files.map(f => f.id), list.files.map(f => f.id));
        const { workbook, count } = await resumeWorkbook(client, ORG, q, 'https://app.test/resumes');
        assert.equal(count, 1);
        const sheet = workbook.getWorksheet('Resume files')!;
        assert.equal(sheet.getRow(2).getCell('source').value, 'LinkedIn');
        assert.equal(sheet.getRow(2).getCell('role').value, 'Engineer');
        assert.equal((await listResumeFiles(client, ORG, query({ source: 'unknown' }))).total, 1);
        assert.equal((await listResumeFiles(client, ORG, query({ source: 'portal' }))).total, 0);
        assert.equal((await listResumeFiles(client, ORG, query({ sourcedRole: '%' }))).total, 0, 'wildcards are literal');
        assert.equal((await listResumeFiles(client, OTHER, q)).total, 0);
    });

    it('allows corrections only in the file’s organization, without changing the candidate', async () => {
        const f = (await listResumeFiles(client, ORG, query({ source: 'naukri' }))).files[0];
        const candidateId = '00000000-0000-0000-0000-000000000099';
        await db.query("insert into public.candidates (id, organization_id, full_name, current_designation) values ($1,$2,'Asha','Executive')", [candidateId, ORG]);
        await db.query('update public.candidate_resume_files set candidate_id=$1 where id=$2', [candidateId, f.id]);
        const metadata = { source: { kind: 'portal', name: 'LinkedIn' }, sourcedRole: 'Manager' };
        await assert.rejects(updateResumeMetadata(client, OTHER, f.id, metadata), /no longer here/);
        await updateResumeMetadata(client, ORG, f.id, metadata);
        assert.equal((await listResumeFiles(client, ORG, query({ sourcedRole: 'Manager', source: 'linkedin' }))).total, 1);
        const person = await db.query<{ current_designation: string }>('select current_designation from public.candidates where id=$1', [candidateId]);
        assert.equal(person.rows[0].current_designation, 'Executive');
        await assert.rejects(updateResumeMetadata(client, ORG, f.id, { ...metadata, sourcedRole: 'x'.repeat(201) }), /Check/);
        await assert.rejects(prepareResumeUploads(client, storage, ORG, USER, { device: 'HR user', files: [file(0, 'Bad.pdf', { source: { kind: 'invalid', name: null } })] }), /configured source category/);
    });

    it('attributes a referral to the selected directory employee across upload, linking and correction', async () => {
        await db.exec(`create role service_role;
            create view hr_directory_profiles as select *, organization_id as directory_org_id from employee_profiles;`);
        for (const migration of ['20261128000004_recruitment_followups', '20261128000005_recruitment_sourcing_reports', '20261129000002_recruitment_configurable_sources', '20261205000004_recruitment_resume_referrals'])
            await db.exec(readFileSync(`supabase/migrations/${migration}.sql`, 'utf8'));
        const employee = '10000000-0000-4000-8000-000000000001';
        const outsider = '10000000-0000-4000-8000-000000000002';
        const candidateId = '10000000-0000-4000-8000-000000000003';
        await db.query("insert into employee_profiles(id,organization_id,first_name,last_name,department,employee_code) values ($1,$2,'Dev','Shah','Engineering','E12'),($3,$4,'Dev','Shah','Sales','S01')", [employee, ORG, outsider, OTHER]);
        assert.deepEqual((await resumeReferrers(client, ORG)).map(p => p.id), [employee]);
        const source = { kind: 'employee_referral', referrerId: employee, name: 'Unverified name' };
        const input = { device: 'HR user', source, files: [file(0, 'Referred.pdf'), file(1, 'Other CV.pdf', { source: { kind: null, name: null } })] };
        await assert.rejects(prepareResumeUploads(client, storage, ORG, USER, { ...input, source: { ...source, referrerId: outsider } }), { status: 400 });
        await assert.rejects(prepareResumeUploads(client, storage, ORG, USER, { ...input, source: { ...source, referrerId: null } }), { status: 400 });
        const { files } = await prepareResumeUploads(client, storage, ORG, USER, input);
        const id = files[0].id!;
        await db.query("insert into candidates (id,organization_id,full_name) values ($1,$2,'Candidate')", [candidateId, ORG]);
        await db.query("update candidate_resume_files set status='ready',candidate_id=$1 where id=any($2::uuid[])", [candidateId, files.map(f => f.id)]);
        await db.query("update candidate_resume_files set created_at='2020-01-01' where id=$1", [id]);
        const profile = () => listResumeFiles(client, ORG, query({ candidateId, pageSize: '1' }));
        assert.equal((await profile()).referralName, 'Dev Shah', 'an older linked referral appears on the first profile page');
        const saved = (await listResumeFiles(client, ORG, query({ source: 'employee_referral' }))).files[0];
        assert.deepEqual([saved.referrerId, saved.sourceName], [employee, 'Dev Shah']);
        await assert.rejects(updateResumeMetadata(client, ORG, id, { source: { ...source, referrerId: outsider }, sourcedRole: null }), { status: 400 });
        await updateResumeMetadata(client, ORG, id, { source: { kind: 'own', name: null }, sourcedRole: null });
        assert.equal((await profile()).referralName, null);
        assert.equal((await db.query<{ referrer_id: string | null }>('select referrer_id from candidate_resume_files where id=$1', [id])).rows[0].referrer_id, null);
        await updateResumeMetadata(client, ORG, id, { source, sourcedRole: null });
        assert.equal((await profile()).referralName, 'Dev Shah');
    });
});

it('backfills only unlabelled legacy files once and reports missing migration without losing the role', async () => {
    const db = await freshDb({ resumeSourcing: false });
    try {
        await db.query('insert into public.organizations (id) values ($1)', [ORG]);
        await db.query('insert into auth.users (id) values ($1)', [USER.id]);
        const client = pgliteSupabase(db);
        const prepared = await prepareResumeUploads(client, storage, ORG, USER, { device: 'HR user', files: [file(0, 'Legacy_Naukri.pdf'), file(1, 'Legacy_LinkedIn.pdf'), file(2, 'Known_Naukri.pdf', { source: { kind: 'vendor', name: 'Original vendor' } }), file(3, 'Both_Naukri_LinkedIn.pdf')] });
        await db.query('update public.candidate_resume_files set source_kind=null, source_name=null where id=any($1::uuid[])', [prepared.files.slice(0, 2).map(f => f.id)]);
        await assert.rejects(prepareResumeUploads(client, storage, ORG, USER, { device: 'HR user', sourcedRole: 'Engineer', files: [file(0, 'NeedsMigration.pdf')] }), /20261122000001/);
        await db.exec(RESUME_SOURCING_MIGRATION);
        const labels = (await db.query<{ file_name: string; source_kind: string | null; source_name: string | null }>('select file_name, source_kind, source_name from public.candidate_resume_files order by file_name')).rows;
        assert.deepEqual(labels.map(r => [r.source_kind, r.source_name]), [[null, null], ['vendor', 'Original vendor'], ['portal', 'LinkedIn'], ['naukri', null]]);
        await db.query('update public.candidate_resume_files set source_kind=null, source_name=null where id=$1', [prepared.files[0].id]);
        await db.exec(RESUME_SOURCING_MIGRATION);
        const corrected = await db.query<{ source_kind: string | null }>('select source_kind from public.candidate_resume_files where id=$1', [prepared.files[0].id]);
        assert.equal(corrected.rows[0].source_kind, null, 'rerunning preserves HR’s explicit Unknown correction');
    } finally { await db.close(); }
});
