require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function evaluateTodayBwing() {
    console.log('Evaluating today B wing completion ac6ca6de-9ab3-41c6-94fa-1302121bd034...');
    const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
    const { evaluateCompletionItemCleanliness } = await import(fileUrl);

    // Evaluate Pantry item: f2e21b19-6715-4d22-b93b-4bbd65d4ae1f
    const res = await evaluateCompletionItemCleanliness({
        propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
        completionId: 'ac6ca6de-9ab3-41c6-94fa-1302121bd034',
        completionItemId: 'f2e21b19-6715-4d22-b93b-4bbd65d4ae1f',
        force: true,
    });

    const data = await res.json();
    console.log('Result Score:', data.score);
    console.log('Result Matches:');
    console.log(JSON.stringify(data.matches, null, 2));
}
evaluateTodayBwing();
