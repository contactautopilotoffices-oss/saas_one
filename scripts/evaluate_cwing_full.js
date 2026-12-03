require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const { pathToFileURL } = require('url');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function evaluateAll() {
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const { data: items } = await supabase
    .from('sop_completion_items')
    .select('id, photos, ai_cleanliness_score, checklist_item:sop_checklist_items(title)')
    .eq('completion_id', '55272f04-e3df-47cd-a639-3c169fb95dae');

  const unscored = (items || []).filter(it => (it.photos || []).length > 0 && it.ai_cleanliness_score === null);
  console.log('Evaluating', unscored.length, 'unscored items for C wing 2nd floor in batches of 3...');

  const startTime = Date.now();
  for (let i = 0; i < unscored.length; i += 3) {
    const batch = unscored.slice(i, i + 3);
    console.log('Starting batch', Math.floor(i / 3) + 1, ':', batch.map(b => b.checklist_item.title).join(', '));
    await Promise.all(batch.map(async (item) => {
      try {
        const res = await evaluateCompletionItemCleanliness({
          propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
          completionId: '55272f04-e3df-47cd-a639-3c169fb95dae',
          completionItemId: item.id,
          force: true,
        });
        const data = await res.json();
        console.log('  [OK]', item.checklist_item.title, 'Score:', data.score, 'Matches:', (data.matches || []).length);
      } catch (err) {
        console.error('  [FAIL]', item.checklist_item.title, err.message);
      }
    }));
  }

  console.log('All completed in', ((Date.now() - startTime) / 1000).toFixed(1), 's');
}

evaluateAll();
