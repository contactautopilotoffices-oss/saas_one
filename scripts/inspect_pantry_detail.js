require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspect() {
    const { data: item } = await supabase
        .from('sop_completion_items')
        .select('*')
        .eq('id', '4599cf95-ac76-46be-87c7-ba27b4a6ca43')
        .single();
    
    const { data: templateItem } = await supabase
        .from('sop_checklist_items')
        .select('*')
        .eq('id', item.checklist_item_id)
        .single();

    console.log('Template Item Reference Photos:');
    console.log(JSON.stringify(templateItem.reference_photos, null, 2));

    console.log('\nCompletion Item Uploaded Photos:');
    console.log(JSON.stringify(item.photos, null, 2));

    console.log('\nCompletion Item AI Photo Matches:');
    console.log(JSON.stringify(item.ai_photo_matches, null, 2));
}
inspect();
