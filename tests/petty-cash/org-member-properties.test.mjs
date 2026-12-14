import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { id, setup, call } from './database.mjs';

// Owner 2026-12-11: org-level internal members (Tech, IT, Design, HR, BD, Accounts…) may raise petty cash for any
// property of their organization; property-only members keep their own properties; external roles get none.
const migrate = async db => db.exec(await readFile(new URL('../../supabase/migrations/20261211000001_petty_cash_org_member_properties.sql', import.meta.url), 'utf8'));
const sorted = list => [...list].sort();

test('org-level internal members are eligible for every active property of their organization', async () => {
    const db = await setup({ enumRoles: false });
    try {
        // Before: an org-only accounts member (fixture 14) had no property to raise a request against.
        assert.deepEqual(await call(db, 'pc_eligible_properties', [id(14), id(1)]), []);
        await migrate(db);
        await db.query(`insert into organization_memberships(user_id,organization_id,role) values
            ($1,$4,'tech'),($2,$4,'hr_head'),($3,$4,'client'),($5,$4,'tenant'),($6,$4,'food_vendor'),($7,$4,'tech')`,
            [id(17), id(18), id(19), id(1), id(20), id(21), id(22)]);
        await db.query('update organization_memberships set is_active=false where user_id=$1', [id(22)]);
        await db.query(`insert into properties(id,organization_id,name,code,is_active) values ($1,$2,'Closed','C',false)`, [id(5), id(1)]);

        for (const user of [14, 17, 18]) assert.deepEqual(sorted(await call(db, 'pc_eligible_properties', [id(user), id(1)])), [id(3), id(4)], `fixture ${user}`);
        for (const user of [19, 20, 21, 22]) assert.deepEqual(await call(db, 'pc_eligible_properties', [id(user), id(1)]), [], `fixture ${user}`);
        // Membership in one organization grants nothing in another.
        assert.deepEqual(await call(db, 'pc_eligible_properties', [id(17), id(2)]), []);
        // Property-only members are unchanged: only their own property.
        assert.deepEqual(await call(db, 'pc_eligible_properties', [id(12), id(1)]), [id(3)]);

        // An org-only member can now save a request on a property they are not assigned to; a property member cannot.
        const draft = await call(db, 'pc_create_request', [id(17), id(1), { property_id: id(4), amount_requested: 50, purpose: 'Tech supplies', save_draft: true }]);
        assert.equal(draft.property_id, id(4));
        assert.equal(draft.status, 'draft');
        await assert.rejects(call(db, 'pc_create_request', [id(12), id(1), { property_id: id(4), amount_requested: 50, purpose: 'Other property', save_draft: true }]), /Forbidden property/);
        await assert.rejects(call(db, 'pc_create_request', [id(19), id(1), { property_id: id(3), amount_requested: 50, purpose: 'Client', save_draft: true }]), /Forbidden/);
    } finally {
        await db.close();
    }
});
