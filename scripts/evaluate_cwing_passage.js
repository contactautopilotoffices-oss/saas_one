require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function evaluateCwingPassage() {
    console.log('Evaluating C wing 2nd floor Passage Area...');
    const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
    const { evaluateCompletionItemCleanliness } = await import(fileUrl);

    const res = await evaluateCompletionItemCleanliness({
        propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
        completionId: '55272f04-e3df-47cd-a639-3c169fb95dae',
        completionItemId: '8f6859e3-bad4-4e23-863e-1eff502070fe',
        force: true,
    });

    const data = await res.json();
    console.log('Result Score:', data.score);
    console.log('Result Matches:');
    console.log(JSON.stringify(data.matches, null, 2));
}
evaluateCwingPassage();
