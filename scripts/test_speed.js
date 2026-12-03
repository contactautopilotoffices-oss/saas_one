require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function benchmark() {
  const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
  const { evaluateCompletionItemCleanliness } = await import(fileUrl);

  console.log('Testing speed with new lean prompt, 448px, parallel pre-queries, and 1500 token cap...');
  const t0 = Date.now();
  const res = await evaluateCompletionItemCleanliness({
    propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
    completionId: 'ac6ca6de-9ab3-41c6-94fa-1302121bd034',
    completionItemId: 'f2e21b19-6715-4d22-b93b-4bbd65d4ae1f', // Pantry with 3 benchmark angles and 3 uploaded photos
    force: true,
  });

  const duration = ((Date.now() - t0) / 1000).toFixed(2);
  const data = await res.json();
  console.log('Finished in:', duration, 'seconds');
  console.log('Score:', data.score);
  console.log('Matches count:', (data.matches || []).length);
  console.log('Reason:', data.reason);
  console.log('Sample match reason:', data.matches?.[0]?.reason);
}

benchmark();
