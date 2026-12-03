require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspectBwing() {
    const { data: items } = await supabase
        .from('sop_checklist_items')
        .select('*')
        .eq('template_id', '83b16e03-29a1-4e81-9919-628c7fa3372d');
    
    console.log('Items in B wing 1st floor:');
    for (const it of items || []) {
        console.log(`\nID: ${it.id} | Title: ${it.title} | Area: ${it.area}`);
        console.log('Reference Photos count:', it.reference_photos?.length || 0);
        console.log('Reference Photos:', JSON.stringify(it.reference_photos, null, 2));
    }
}
inspectBwing();
