require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function run() {
  const propertyId = '4f0f44eb-5169-4c67-9d09-325016125a8d'; // D Mafatlal Chambers
  const completionId = '20b3cff4-b7a7-4ba2-ad8c-d8b1d2d8a344'; // C wing 2nd Floor (17-11-2026)

  console.log(`=== RE-ANALYZING C WING 2ND FLOOR (ID: ${completionId}) ===`);
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const { data: items, error: itemsErr } = await supabase
    .from('sop_completion_items')
    .select('id, checklist_item_id, photo_url, photos, ai_cleanliness_score, ai_cleanliness_reason, ai_parameter_scores, ai_photo_matches, sop_checklist_items(title, parameters, reference_photos, reference_photo_url)')
    .eq('completion_id', completionId);

  if (itemsErr || !items) {
    console.error('Error fetching items:', itemsErr);
    return;
  }

  const photoItems = items.filter(it => it.photo_url || (Array.isArray(it.photos) && it.photos.length > 0));
  console.log(`Found ${photoItems.length} items with photos to evaluate.`);

  const results = [];

  for (let i = 0; i < photoItems.length; i++) {
    const it = photoItems[i];
    const title = it.sop_checklist_items?.title || it.checklist_item_id;
    console.log(`\n[${i + 1}/${photoItems.length}] Scoring step: "${title}" (ID: ${it.id})`);
    const prevScore = it.ai_cleanliness_score;

    try {
      const res = await evaluateCompletionItemCleanliness({
        propertyId,
        completionId,
        completionItemId: it.id,
        force: true,
      });

      const resJson = await res.json();
      console.log(` -> Res: ${res.status} | Score: ${resJson.score} | Reason: ${resJson.reason}`);
      console.log(` -> Matches: ${JSON.stringify(resJson.matches?.map(m => ({ label: m.benchmark_label, status: m.status, score: m.cleanliness_score })))}`);
      console.log(` -> Params: ${JSON.stringify(resJson.parameters?.map(p => ({ name: p.name, status: p.status, score: p.score })))}`);

      results.push({
        step_title: title,
        item_id: it.id,
        previous_score: prevScore,
        new_score: resJson.score,
        reason: resJson.reason,
        needs_review: resJson.needs_review,
        matches: resJson.matches || [],
        parameters: resJson.parameters || [],
      });
    } catch (err) {
      console.error(` -> Failed for step "${title}":`, err.message || err);
    }
  }

  fs.writeFileSync('D:/Projects/saas_one/scripts/cwing_reanalysis_report.json', JSON.stringify(results, null, 2));
  console.log('\n=== RE-ANALYSIS COMPLETE. Saved to D:/Projects/saas_one/scripts/cwing_reanalysis_report.json ===');
}

run();

