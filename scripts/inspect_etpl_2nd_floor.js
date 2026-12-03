require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspectCompletion() {
    const { data: comp } = await supabase
        .from('sop_completions')
        .select(`
            *,
            template:sop_templates(*),
            items:sop_completion_items(
                *,
                checklist_item:sop_checklist_items(*)
            )
        `)
        .eq('id', '8fc06ba7-40ea-48b8-866f-4ae183f337e2')
        .single();

    console.log('Template Title:', comp.template?.title);
    console.log('Completion Date:', comp.completion_date);
    console.log('Items Count:', comp.items?.length);
    for (const it of comp.items) {
        console.log(`\nItem ID: ${it.id}`);
        console.log(`- Task/Area: ${it.checklist_item?.area || it.checklist_item?.title || it.checklist_item?.order_index}`);
        console.log(`- Checkpoints:`, it.checklist_item?.checkpoints);
        console.log(`- Clean Reference Photos:`, it.checklist_item?.reference_photos?.length || 0);
        console.log(`- Cad Area ID:`, it.checklist_item?.cad_area_id);
        console.log(`- Execution Photo URL:`, it.photo_url);
        console.log(`- Photos Array Count:`, it.photos?.length || 0);
    }
}
inspectCompletion();
