require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkRecentUnscored() {
    // Find completed completions
    const { data: completions, error } = await supabase
        .from('sop_completions')
        .select(`
            id,
            property_id,
            template_id,
            completion_date,
            status,
            template:sop_templates(title),
            items:sop_completion_items(id, photo_url, photos, ai_cleanliness_score)
        `)
        .eq('status', 'completed')
        .order('completion_date', { ascending: false })
        .limit(20);

    if (error) {
        console.error('Query error:', error);
        return;
    }

    console.log(`Found ${completions.length} recent completed checklists:`);
    for (const c of completions) {
        const photoItems = (c.items || []).filter(i => i.photo_url || (Array.isArray(i.photos) && i.photos.length > 0));
        const scoredItems = photoItems.filter(i => i.ai_cleanliness_score !== null && i.ai_cleanliness_score !== undefined);
        console.log(`- [${c.completion_date}] ${c.template?.title || c.template_id} (${c.id}): ${scoredItems.length}/${photoItems.length} photos scored`);
    }
}
checkRecentUnscored();
