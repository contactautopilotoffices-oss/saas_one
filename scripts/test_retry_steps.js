require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');

async function testUnscored() {
  const propertyId = '4f0f44eb-5169-4c67-9d09-325016125a8d';
  const completionId = '20b3cff4-b7a7-4ba2-ad8c-d8b1d2d8a344';
  const items = [
    { title: 'Ladies Washroom', id: 'bc7f93bf-9e2b-4163-a63e-e45730494b0b' },
    { title: 'Royal Sundaram', id: '7c101268-d1ec-45c2-83c1-e3cb6fefe792' },
    { title: 'Pantry', id: '8229de53-787f-4062-9fa1-66655a3ac7cb' },
    { title: 'Board Room', id: '7f491dc6-45d9-44dc-a9ba-5d082671c3dd' },
  ];

  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  for (const it of items) {
    console.log(`\nEvaluating: "${it.title}" (${it.id})`);
    try {
      const res = await evaluateCompletionItemCleanliness({
        propertyId,
        completionId,
        completionItemId: it.id,
        force: true,
      });
      const data = await res.json();
      console.log(` -> Status: ${res.status} | Score: ${data.score} | Reason: ${data.reason}`);
    } catch (e) {
      console.error('Failed:', e);
    }
  }
}

testUnscored();
