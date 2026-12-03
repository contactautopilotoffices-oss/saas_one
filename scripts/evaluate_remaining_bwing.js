require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');

async function evaluateAll() {
    const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
    const { evaluateCompletionItemCleanliness } = await import(fileUrl);

    const items = [
        { id: '5441a3eb-b879-4c4f-b93c-2bb50bcd1cbf', name: 'Passage Area' },
        { id: '59c0e9d8-542f-4bb9-bb0c-8875015e73ff', name: 'Open Workstations' },
        { id: 'e55dd9a8-f436-462a-984e-c8f963c008b1', name: 'Uniacco' }
    ];

    console.log('Evaluating 3 remaining items in parallel...');
    const startTime = Date.now();
    const results = await Promise.all(items.map(async (item) => {
        try {
            console.log('Starting:', item.name);
            const res = await evaluateCompletionItemCleanliness({
                propertyId: '4f0f44eb-5169-4c67-9d09-325016125a8d',
                completionId: 'ac6ca6de-9ab3-41c6-94fa-1302121bd034',
                completionItemId: item.id,
                force: true,
            });
            const data = await res.json();
            console.log('Finished:', item.name, 'Score:', data.score);
            return { name: item.name, status: 'ok', score: data.score, matches: data.matches };
        } catch (err) {
            console.error('Error on', item.name, err);
            return { name: item.name, status: 'error', error: err.message };
        }
    }));

    console.log('All completed in', ((Date.now() - startTime) / 1000).toFixed(2), 's');
    console.log(JSON.stringify(results, null, 2));
}

evaluateAll();
