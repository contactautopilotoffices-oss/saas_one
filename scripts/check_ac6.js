require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkAc6() {
    const { data: comp } = await supabase
        .from('sop_completions')
        .select('id, property_id, template_id, status, completion_date')
        .eq('id', 'ac6ca6de-9ab3-41c6-94fa-1302121bd034')
        .single();
    console.log(comp);
}
checkAc6();
