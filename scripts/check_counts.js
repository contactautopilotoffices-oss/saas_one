require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function checkCounts() {
  const aiPropIds = [
    '4f0f44eb-5169-4c67-9d09-325016125a8d', // D Mafatlal Chambers
    'bf345711-06fc-405f-b3a6-0a4888fff8b2', // ETPL Digitide
    '339659b8-aa34-4b45-816d-317ec6e3e5c9', // Rabale
    '1ad0e227-2dc0-449b-adfc-8419611db9df', // 3i Cresent
    '45143a41-fa60-4c40-be4f-d007a974b94f'  // MyGate
  ];

  for (const days of [7, 14]) {
    const cutoff = new Date(Date.now() - days * 86400000).toISOString().split('T')[0];
    const { data: comps } = await supabase
      .from('sop_completions')
      .select('id, completion_date, property_id')
      .in('property_id', aiPropIds)
      .eq('status', 'completed')
      .gte('completion_date', cutoff);

    let unscored = 0;
    for (const c of comps || []) {
      const { data: items } = await supabase
        .from('sop_completion_items')
        .select('id, photo_url, photos, ai_cleanliness_score')
        .eq('completion_id', c.id);
      const u = (items || []).filter(it => (it.photo_url || (Array.isArray(it.photos) && it.photos.length > 0)) && (it.ai_cleanliness_score === null));
      unscored += u.length;
    }
    console.log(`Last ${days} days: ${comps.length} completions, ${unscored} unscored items.`);
  }
}
checkCounts();
