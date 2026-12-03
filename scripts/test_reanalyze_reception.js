require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function testReception() {
  const propertyId = '4f0f44eb-5169-4c67-9d09-325016125a8d'; // D Mafatlal Chambers
  const completionId = '20b3cff4-b7a7-4ba2-ad8c-d8b1d2d8a344';
  const itemId = 'ba51fc95-d53b-4a84-a53c-a1d8ec212c2c';

  console.log(`=== RE-ANALYZING RECEPTION STEP ===`);
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const res = await evaluateCompletionItemCleanliness({
    propertyId,
    completionId,
    completionItemId: itemId,
    force: true,
  });

  const json = await res.json();
  console.log('Result Status:', res.status);
  console.log('Success:', json.success);
  console.log('Score:', json.score);
  console.log('Reason:', json.reason);
  console.log('Needs Review:', json.needs_review);
  console.log('Photo Matches:', JSON.stringify(json.matches, null, 2));
  console.log('Parameters:', JSON.stringify(json.parameters, null, 2));
}

testReception();

