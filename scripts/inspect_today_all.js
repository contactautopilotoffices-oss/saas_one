require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function inspect() {
  const { data: completions, error } = await supabase
    .from('sop_completions')
    .select('id, property_id, template_id, completion_date, slot_time, status, properties(name), sop_templates(title)')
    .eq('completion_date', '2026-11-17')
    .order('created_at', { ascending: false });

  if (error) {
    console.error(error);
    return;
  }
  console.log(`Today completions count: ${completions.length}`);
  for (const c of completions) {
    const { count } = await supabase
      .from('sop_completion_items')
      .select('id', { count: 'exact', head: true })
      .eq('completion_id', c.id)
      .or('photo_url.not.is.null,photos.neq.[]');

    console.log(`- [${c.status}] ${c.sop_templates?.title || 'Unknown'} (${c.properties?.name || c.property_id}) | CompID: ${c.id} | Photo items: ${count}`);
  }
}
inspect();

