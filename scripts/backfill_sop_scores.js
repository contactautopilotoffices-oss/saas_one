require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function backfill(targetPropId, limit = 5) {
    const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
    const { evaluateCompletionItemCleanliness } = await import(fileUrl);

    let query = supabase
        .from('sop_completions')
        .select(`
            id,
            property_id,
            template_id,
            completion_date,
            items:sop_completion_items(id, photo_url, photos, ai_cleanliness_score)
        `)
        .eq('status', 'completed')
        .order('completion_date', { ascending: false })
        .limit(limit);

    if (targetPropId) {
        query = query.eq('property_id', targetPropId);
    }

    const { data: completions, error } = await query;
    if (error) {
        console.error('Error fetching completions:', error);
        return;
    }

    console.log(`Checking ${completions.length} completions for unscored photos...`);

    for (const comp of completions) {
        const unscored = (comp.items || []).filter(
            it => (it.photo_url || (Array.isArray(it.photos) && it.photos.length > 0)) &&
                  (it.ai_cleanliness_score === null || it.ai_cleanliness_score === undefined)
        );

        if (unscored.length === 0) {
            console.log(`Completion ${comp.id} (${comp.completion_date}) already fully scored.`);
            continue;
        }

        console.log(`Scoring ${unscored.length} items in parallel for completion ${comp.id} (${comp.completion_date})...`);
        const results = await Promise.all(
            unscored.map(async (it) => {
                const res = await evaluateCompletionItemCleanliness({
                    propertyId: comp.property_id,
                    completionId: comp.id,
                    completionItemId: it.id,
                    force: true,
                }).catch(err => ({ error: err.message }));
                if (res && typeof res.json === 'function') {
                    const data = await res.json().catch(() => ({}));
                    return { id: it.id, score: data.score, pass: data.pass };
                }
                return { id: it.id, error: 'failed' };
            })
        );
        console.log(`Finished ${comp.id}:`, results);
    }
    console.log('Backfill process complete.');
}

const propId = process.argv[2] || '4f0f44eb-5169-4c67-9d09-325016125a8d';
const count = parseInt(process.argv[3] || '2', 10);
backfill(propId, count);
