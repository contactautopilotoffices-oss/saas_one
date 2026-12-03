require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkPropertiesModes() {
    const { data: props, error } = await supabase
        .from('properties')
        .select('id, name, checklist_mode')
        .order('name');
    console.log('Properties:', props?.length);
    for (const p of props || []) {
        console.log(`- ${p.name} (${p.id}): checklist_mode = ${p.checklist_mode}`);
    }

    const { data: settings } = await supabase
        .from('checklist_property_settings')
        .select('property_id, checklist_mode, ai_scoring_enabled');
    console.log('\nProperty Settings count:', settings?.length);
    for (const s of settings || []) {
        console.log(`- Property ${s.property_id}: mode=${s.checklist_mode}, ai_scoring_enabled=${s.ai_scoring_enabled}`);
    }
}
checkPropertiesModes();
