require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspectTodayBwing() {
    const { data: item } = await supabase
        .from('sop_completion_items')
        .select('*')
        .eq('id', 'f2e21b19-6715-4d22-b93b-4bbd65d4ae1f')
        .single();
    
    console.log('Today B wing Pantry item:');
    console.log('photo_url:', item.photo_url);
    console.log('photos:', JSON.stringify(item.photos, null, 2));
    console.log('ai_photo_matches:', item.ai_photo_matches);
    console.log('ai_cleanliness_score:', item.ai_cleanliness_score);
}
inspectTodayBwing();
