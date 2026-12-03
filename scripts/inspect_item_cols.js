require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspectItem() {
    const { data: compItem } = await supabase
        .from('sop_completion_items')
        .select('*, checklist_item:sop_checklist_items(*)')
        .eq('id', '46dbb198-23cb-48d4-b621-75424a111ea9')
        .single();
    console.log(JSON.stringify(compItem, null, 2));
}
inspectItem();
