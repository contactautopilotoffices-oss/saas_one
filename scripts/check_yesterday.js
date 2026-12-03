require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkYesterday() {
    const { data: items } = await supabase
        .from('sop_completion_items')
        .select('id, photo_url, photos, ai_cleanliness_score')
        .eq('completion_id', '8b49850c-19c7-4d58-8bd2-d40d88dd0eae');
    console.log('Yesterday items count:', items?.length);
    console.log(items);
}
checkYesterday();
