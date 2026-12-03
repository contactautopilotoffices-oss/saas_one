require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkTemplate() {
    const res = await supabase
        .from('sop_checklist_items')
        .select('id, task_description, reference_photos, cad_area_id')
        .eq('template_id', '40d1147b-6b4b-412c-8313-58d26b13384c');
    console.log(res);
}
checkTemplate();
