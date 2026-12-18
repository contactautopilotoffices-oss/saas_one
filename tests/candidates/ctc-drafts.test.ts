import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { freshDb } from './db-stub';

test('candidate estimates isolate people and organizations, reject stale edits and follow erasure', async () => {
    const db = await freshDb();
    try {
        await db.exec('create role service_role');
        await db.exec(readFileSync('supabase/migrations/20261214000001_candidate_ctc_drafts.sql', 'utf8'));
        const [org, otherOrg, a, b] = Array.from({length: 4}, () => randomUUID());
        await db.query('insert into organizations values ($1), ($2)', [org, otherOrg]);
        await db.query("insert into candidates (organization_id,id,full_name) values ($1,$2,'A'),($1,$3,'B')", [org,a,b]);
        const save = (tenant: string, person: string, version: number, target: number) =>
            db.query('select save_candidate_ctc_draft($1,$2,$3,$4)', [tenant,person,version,JSON.stringify({target})]);
        await save(org,a,0,500);
        await save(org,b,0,800);
        await assert.rejects(save(org,a,0,100), {code:'P4090'});
        await save(org,a,1,600);
        await assert.rejects(save(org,a,1,700), {code:'P4090'});
        await assert.rejects(save(otherOrg,a,2,200), {code:'P4040'});
        assert.deepEqual((await db.query('select draft from candidate_ctc_drafts where candidate_id=$1',[a])).rows,[{draft:{target:600}}]);
        await db.query('update candidates set removed_at=now() where id=$1',[a]);
        await assert.rejects(save(org,a,0,100), {code:'P4040'});
        assert.deepEqual((await db.query('select draft from candidate_ctc_drafts')).rows,[{draft:{target:800}}]);
        await db.exec('set role authenticated');
        await assert.rejects(db.query('select * from candidate_ctc_drafts'), {code:'42501'});
        await assert.rejects(save(org,b,1,300), {code:'42501'});
    } finally { await db.close(); }
});
