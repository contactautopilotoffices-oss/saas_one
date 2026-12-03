require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');
const fs = require('fs');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

const AI_PROP_IDS = [
  '4f0f44eb-5169-4c67-9d09-325016125a8d', // D Mafatlal Chambers
  'bf345711-06fc-405f-b3a6-0a4888fff8b2', // ETPL Digitide
  '339659b8-aa34-4b45-816d-317ec6e3e5c9', // Rabale
  '1ad0e227-2dc0-449b-adfc-8419611db9df', // 3i Cresent
  '45143a41-fa60-4c40-be4f-d007a974b94f'  // MyGate
];

const PROMPT_PRICE_PER_TOKEN = 0.000000135; // $0.135 / MTok
const COMPLETION_PRICE_PER_TOKEN = 0.00000045; // $0.45 / MTok
const USD_TO_INR = 85.0;

async function runBackfill() {
  const days = parseInt(process.env.BACKFILL_DAYS || process.argv[2] || '14', 10);
  const cutoff = new Date(Date.now() - days * 86400000).toISOString().split('T')[0];

  console.log(`=== STARTING PRODUCTION AI BACKFILL (Last ${days} days, Cutoff: ${cutoff}) ===`);
  const startTime = Date.now();

  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const { data: completions, error: compErr } = await supabase
    .from('sop_completions')
    .select('id, completion_date, property_id, status, properties(name), sop_templates(title)')
    .in('property_id', AI_PROP_IDS)
    .eq('status', 'completed')
    .gte('completion_date', cutoff)
    .order('completion_date', { ascending: false });

  if (compErr || !completions) {
    console.error('Failed to query completions:', compErr);
    return;
  }

  console.log(`Found ${completions.length} completed checklists in AI properties.`);

  const stats = {
    totalCompletions: completions.length,
    processedCompletions: 0,
    totalItemsScored: 0,
    totalItemsFailed: 0,
    totalItemsSkipped: 0,
    estimatedInputTokens: 0,
    estimatedOutputTokens: 0,
    totalCostUSD: 0,
    totalCostINR: 0,
    itemsByProperty: {},
    startedAt: new Date().toISOString(),
    completedAt: null
  };

  for (let cIdx = 0; cIdx < completions.length; cIdx++) {
    const comp = completions[cIdx];
    const propName = comp.properties?.name || comp.property_id;
    const templateName = comp.sop_templates?.title || 'Checklist';

    // Fetch unscored items
    const { data: items } = await supabase
      .from('sop_completion_items')
      .select('id, photo_url, photos, ai_cleanliness_score, checklist_item:sop_checklist_items(title)')
      .eq('completion_id', comp.id);

    const unscored = (items || []).filter(
      it => (it.photo_url || (Array.isArray(it.photos) && it.photos.length > 0)) &&
            (it.ai_cleanliness_score === null || it.ai_cleanliness_score === undefined)
    );

    if (unscored.length === 0) {
      console.log(`[${cIdx + 1}/${completions.length}] ${propName} | ${templateName} (${comp.completion_date}) - Already scored.`);
      stats.processedCompletions++;
      continue;
    }

    console.log(`\n[${cIdx + 1}/${completions.length}] ${propName} | ${templateName} (${comp.completion_date}) - Scoring ${unscored.length} items...`);

    // Process items in batches of 3
    for (let bIdx = 0; bIdx < unscored.length; bIdx += 3) {
      const batch = unscored.slice(bIdx, bIdx + 3);
      await Promise.all(batch.map(async (item) => {
        const itemTitle = item.checklist_item?.title || item.id;
        try {
          const res = await evaluateCompletionItemCleanliness({
            propertyId: comp.property_id,
            completionId: comp.id,
            completionItemId: item.id,
            force: true,
          });
          const data = await res.json();
          if (data.success && typeof data.score === 'number') {
            stats.totalItemsScored++;
            // Approximate token calculation based on live profile: ~2500 input, ~600 output
            const inTok = 2600;
            const outTok = 650;
            stats.estimatedInputTokens += inTok;
            stats.estimatedOutputTokens += outTok;
            const itemCostUSD = (inTok * PROMPT_PRICE_PER_TOKEN) + (outTok * COMPLETION_PRICE_PER_TOKEN);
            stats.totalCostUSD += itemCostUSD;
            stats.totalCostINR += (itemCostUSD * USD_TO_INR);

            stats.itemsByProperty[propName] = (stats.itemsByProperty[propName] || 0) + 1;
            console.log(`   [OK] ${itemTitle}: Score ${data.score} (Matches: ${data.matches?.length || 0})`);
          } else if (data.skipped) {
            stats.totalItemsSkipped++;
            console.log(`   [SKIP] ${itemTitle}: ${data.reason}`);
          } else {
            stats.totalItemsFailed++;
            console.log(`   [FAIL] ${itemTitle}: ${data.error || 'Evaluation failed'}`);
          }
        } catch (err) {
          stats.totalItemsFailed++;
          console.error(`   [ERR] ${itemTitle}: ${err.message}`);
        }
      }));

      // Small 300ms pause between batches
      await new Promise(r => setTimeout(r, 300));
    }

    stats.processedCompletions++;
    // Persist progress report to disk after each completion
    fs.writeFileSync('D:/Projects/saas_one/scripts/backfill_report.json', JSON.stringify(stats, null, 2));
  }

  stats.completedAt = new Date().toISOString();
  stats.durationSeconds = ((Date.now() - startTime) / 1000).toFixed(1);
  fs.writeFileSync('D:/Projects/saas_one/scripts/backfill_report.json', JSON.stringify(stats, null, 2));

  console.log('\n======================================================');
  console.log(`=== BACKFILL COMPLETE in ${stats.durationSeconds}s ===`);
  console.log(`Items Scored: ${stats.totalItemsScored}`);
  console.log(`Items Skipped: ${stats.totalItemsSkipped}`);
  console.log(`Items Failed: ${stats.totalItemsFailed}`);
  console.log(`Total Est. Input Tokens: ${stats.estimatedInputTokens.toLocaleString()}`);
  console.log(`Total Est. Output Tokens: ${stats.estimatedOutputTokens.toLocaleString()}`);
  console.log(`TOTAL COST USD: $${stats.totalCostUSD.toFixed(4)} USD`);
  console.log(`TOTAL COST INR: ₹${stats.totalCostINR.toFixed(2)} INR`);
  console.log('Breakdown by Property:', JSON.stringify(stats.itemsByProperty, null, 2));
  console.log('======================================================');
}

runBackfill();
