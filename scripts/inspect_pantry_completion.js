require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspectPantryCompletion() {
    const { data: items } = await supabase
        .from('sop_completion_items')
        .select(`
            id,
            completion_id,
            checklist_item_id,
            photo_url,
            photos,
            ai_photo_matches
        `)
        .eq('completion_id', 'c0a2990f-c900-4e2e-b587-95d2ec14877d');
    
    console.log(items);
}
inspectPantryCompletion();
