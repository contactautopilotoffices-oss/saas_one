require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function listAllBwingCompletions() {
    const { data: completions } = await supabase
        .from('sop_completions')
        .select(`
            id,
            property_id,
            template_id,
            completion_date,
            status,
            created_at,
            items:sop_completion_items(id, checklist_item_id, photo_url, photos, ai_photo_matches, ai_cleanliness_score)
        `)
        .eq('template_id', '83b16e03-29a1-4e81-9919-628c7fa3372d')
        .order('created_at', { ascending: false });

    console.log(`Found ${completions?.length} completions for B wing 1st floor:`);
    for (const c of completions || []) {
        const pantryItem = (c.items || []).find(i => i.checklist_item_id === '1d52899a-34e5-4c4c-836f-074f0fa28875');
        console.log(`\nCompletion ID: ${c.id} | Date: ${c.completion_date} | Created: ${c.created_at} | Status: ${c.status}`);
        console.log(`- Pantry item ID: ${pantryItem?.id}`);
        console.log(`- Pantry photos count:`, pantryItem?.photos?.length || (pantryItem?.photo_url ? 1 : 0));
        console.log(`- Pantry ai_photo_matches count:`, pantryItem?.ai_photo_matches?.length || 0);
        console.log(`- Pantry score:`, pantryItem?.ai_cleanliness_score);
        if (pantryItem?.ai_photo_matches && pantryItem.ai_photo_matches.length > 0) {
            console.log(`- Matches:`, JSON.stringify(pantryItem.ai_photo_matches.map(m => ({ label: m.benchmark_label, url: m.matched_photo_url, status: m.status })), null, 2));
        }
    }
}
listAllBwingCompletions();
