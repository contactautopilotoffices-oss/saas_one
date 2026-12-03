require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function run() {
  console.log('=== STARTING RE-ANALYSIS OF ALL TODAY (2026-11-17) CHECKLISTS ===');
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const { data: completions, error: compErr } = await supabase
    .from('sop_completions')
    .select('id, property_id, template_id, completion_date, slot_time, status, properties(name), sop_templates(title)')
    .eq('completion_date', '2026-11-17')
    .eq('status', 'completed')
    .order('created_at', { ascending: false });

  if (compErr) {
    console.error('Error fetching completions:', compErr);
    return;
  }

  console.log(`Found ${completions.length} completed checklists for 2026-11-17.`);
  const report = [];

  for (const c of completions) {
    const propName = c.properties?.name || c.property_id;
    const templateTitle = c.sop_templates?.title || 'Checklist';
    console.log(`\n--- Checklist: "${templateTitle}" (${propName}) [${c.id}] ---`);

    const { data: items, error: itemsErr } = await supabase
      .from('sop_completion_items')
      .select('id, checklist_item_id, photo_url, photos, ai_cleanliness_score, ai_cleanliness_reason, ai_parameter_scores, ai_photo_matches, sop_checklist_items(title, parameters, reference_photos, reference_photo_url)')
      .eq('completion_id', c.id);

    if (itemsErr || !items) {
      console.error('Error fetching items for completion:', itemsErr);
      continue;
    }

    const photoItems = items.filter(it => it.photo_url || (Array.isArray(it.photos) && it.photos.length > 0));
    console.log(`Photo items to re-analyze: ${photoItems.length} (total items: ${items.length})`);

    const compSummary = {
      completion_id: c.id,
      property_name: propName,
      property_id: c.property_id,
      template_title: templateTitle,
      total_items: items.length,
      photo_items_count: photoItems.length,
      items_evaluated: [],
    };

    for (const it of photoItems) {
      const stepTitle = it.sop_checklist_items?.title || it.checklist_item_id;
      const prevScore = it.ai_cleanliness_score;
      console.log(`Evaluating step: "${stepTitle}" (previous score: ${prevScore})`);

      try {
        const res = await evaluateCompletionItemCleanliness({
          propertyId: c.property_id,
          completionId: c.id,
          completionItemId: it.id,
          force: true,
        });

        const resJson = await res.json();
        console.log(` -> Res: ${res.status} | Score: ${resJson.score} | Reason: ${resJson.reason?.slice(0, 80)}...`);

        compSummary.items_evaluated.push({
          item_id: it.id,
          step_title: stepTitle,
          previous_score: prevScore,
          new_score: resJson.score,
          reason: resJson.reason,
          needs_review: resJson.needs_review,
          parameters_count: Array.isArray(resJson.parameters) ? resJson.parameters.length : 0,
          matches_count: Array.isArray(resJson.matches) ? resJson.matches.length : 0,
          matches: resJson.matches || [],
          parameters: resJson.parameters || [],
        });
      } catch (err) {
        console.error(` -> Failed for item ${it.id}:`, err.message || err);
        compSummary.items_evaluated.push({
          item_id: it.id,
          step_title: stepTitle,
          error: err.message || String(err),
        });
      }
    }

    report.push(compSummary);
  }

  fs.writeFileSync('D:/Projects/saas_one/scripts/today_reanalysis_report.json', JSON.stringify(report, null, 2));
  console.log('\n=== RE-ANALYSIS COMPLETE. Report written to D:/Projects/saas_one/scripts/today_reanalysis_report.json ===');
}

run();

