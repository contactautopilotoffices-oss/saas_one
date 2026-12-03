require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function evalPantry() {
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  const res = await evaluateCompletionItemCleanliness({
    propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
    completionId: '55272f04-e3df-47cd-a639-3c169fb95dae',
    completionItemId: '91e2a488-04d2-454c-96a9-3364b563b5dc',
    force: true,
  });

  const data = await res.json();
  console.log('Score:', data.score);
  console.log('Matches:', JSON.stringify(data.matches, null, 2));
}
evalPantry();
