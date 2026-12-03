require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function testPantry() {
  const propertyId = '4f0f44eb-5169-4c67-9d09-325016125a8d';
  const completionId = '20b3cff4-b7a7-4ba2-ad8c-d8b1d2d8a344';
  const itemId = '8229de53-787f-4062-9fa1-66655a3ac7cb'; // Pantry

  console.log('Testing Pantry...');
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

testPantry();
