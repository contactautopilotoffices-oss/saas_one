require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function testFastScore() {
    console.time('total-eval-time');
    const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
    const mod = await import(fileUrl);
    
    // Evaluate Item 1
    const res = await mod.evaluateCompletionItemCleanliness({
        propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
        completionId: 'c0a2990f-c900-4e2e-b587-95d2ec14877d',
        completionItemId: '667de723-dbc5-4df5-a838-fb12e3b920e8',
        force: true,
    });
    const data = await res.json();
    console.timeEnd('total-eval-time');
    console.log('Result score:', data.score, 'model:', data.modelUsed);
}
testFastScore();
