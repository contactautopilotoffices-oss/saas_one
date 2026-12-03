require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspect() {
    const { data: comp, error } = await supabase
        .from('sop_completions')
        .select('*')
        .eq('id', 'f8a2d956-aae6-48fa-8923-6196fe3c38ec');
    console.log('Error:', error);
    console.log('Comp:', comp);
}
inspect();
