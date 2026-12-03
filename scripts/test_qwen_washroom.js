require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function testQwen() {
  process.env.ENGY_VISION_MODEL = 'qwen3.8-27b';
  const propertyId = '4f0f44eb-5169-4c67-9d09-325016125a8d';
  const completionId = '20b3cff4-b7a7-4ba2-ad8c-d8b1d2d8a344';
  const itemId = 'bc7f93bf-9e2b-4163-a63e-e45730494b0b'; // Ladies Washroom

  console.log('Testing Ladies Washroom with qwen3.8-27b...');
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const res = await evaluateCompletionItemCleanliness({
    propertyId,
    completionId,
    completionItemId: itemId,
    force: true,
  });

  const d = await res.json();
  console.log('Result Status:', res.status, 'Score:', d.score, 'Reason:', d.reason);
  console.log('Params:', d.parameters?.length);
}

testQwen();
