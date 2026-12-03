require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function findMafatlalPantry() {
    // 1. Find Mafatlal properties
    const { data: props } = await supabase
        .from('properties')
        .select('id, name')
        .ilike('name', '%mafatlal%');
    console.log('Mafatlal properties:', props);

    const propIds = (props || []).map(p => p.id);

    // 2. Find templates with "Pantry" or "B wing"
    const { data: templates } = await supabase
        .from('sop_templates')
        .select('id, title, property_id')
        .in('property_id', propIds);
    console.log('Templates:', templates);

    // 3. Find checklist items with "Pantry"
    const templateIds = (templates || []).map(t => t.id);
    const { data: items } = await supabase
        .from('sop_checklist_items')
        .select('id, title, area, template_id, reference_photos')
        .in('template_id', templateIds);
    
    for (const it of items || []) {
        if ((it.title || it.area || '').toLowerCase().includes('pantry')) {
            console.log(`\nFound Pantry Item: ${it.id} (Template: ${it.template_id})`);
            console.log('Title/Area:', it.title, it.area);
            console.log('Reference Photos:', JSON.stringify(it.reference_photos, null, 2));
        }
    }
}
findMafatlalPantry();
