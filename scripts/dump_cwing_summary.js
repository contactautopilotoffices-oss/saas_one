require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function dumpCwingSummary() {
  const completionId = '20b3cff4-b7a7-4ba2-ad8c-d8b1d2d8a344';
  const { data: items } = await supabase
    .from('sop_completion_items')
    .select('id, checklist_item_id, photo_url, photos, ai_cleanliness_score, ai_cleanliness_reason, ai_parameter_scores, ai_photo_matches, checked_at, sop_checklist_items(title, parameters, reference_photos)')
    .eq('completion_id', completionId);

  const summary = (items || []).map(it => {
    const title = it.sop_checklist_items?.title || it.checklist_item_id;
    const photoCount = Array.isArray(it.photos) ? it.photos.length : (it.photo_url ? 1 : 0);
    const benchmarkCount = Array.isArray(it.sop_checklist_items?.reference_photos) ? it.sop_checklist_items.reference_photos.length : 1;
    const matches = Array.isArray(it.ai_photo_matches) ? it.ai_photo_matches : [];
    const params = Array.isArray(it.ai_parameter_scores) ? it.ai_parameter_scores : [];
    return {
      title,
      id: it.id,
      score: it.ai_cleanliness_score,
      reason: it.ai_cleanliness_reason,
      photoCount,
      benchmarkCount,
      matches: matches.map(m => ({ label: m.benchmark_label, status: m.status, score: m.cleanliness_score })),
      params: params.map(p => ({ name: p.name, status: p.status, score: p.score })),
    };
  });

  fs.writeFileSync('D:/Projects/saas_one/scripts/cwing_final_summary.json', JSON.stringify(summary, null, 2));
  console.log('Saved summary of', summary.length, 'items');
}

dumpCwingSummary();
