require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkTargetProp() {
    const { data: completions } = await supabase
        .from('sop_completions')
        .select('id, template_id, completion_date, status, ai_avg_score')
        .eq('property_id', '4f0f44eb-5169-4c67-9d09-325016125a8d')
        .eq('status', 'completed')
        .order('completion_date', { ascending: false })
        .limit(10);
    console.log('Completions for 4f0f44eb...:', completions);
}
checkTargetProp();
