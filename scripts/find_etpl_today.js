require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function findETPL() {
    // 1. Find ETPL property
    const { data: props } = await supabase
        .from('properties')
        .select('id, name')
        .ilike('name', '%etpl%');
    console.log('ETPL Properties:', props);

    const propIds = (props || []).map(p => p.id);

    // 2. Find today's completions (or latest completions)
    const { data: completions, error } = await supabase
        .from('sop_completions')
        .select(`
            id,
            property_id,
            template_id,
            completion_date,
            status,
            created_at,
            template:sop_templates(title),
            items:sop_completion_items(id, photo_url, photos, ai_cleanliness_score)
        `)
        .in('property_id', propIds)
        .order('created_at', { ascending: false })
        .limit(10);

    if (error) {
        console.error('Error fetching completions:', error);
        return;
    }

    console.log(`Found ${completions?.length} ETPL completions:`);
    for (const c of completions || []) {
        const photoItems = (c.items || []).filter(i => i.photo_url || (Array.isArray(i.photos) && i.photos.length > 0));
        console.log(`- ID: ${c.id} | Date: ${c.completion_date} | Template: ${c.template?.title} | Status: ${c.status} | Photos: ${photoItems.length}`);
    }
}
findETPL();
