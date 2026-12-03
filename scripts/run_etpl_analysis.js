require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { pathToFileURL } = require('url');
const { createClient } = require('@supabase/supabase-js');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function runEtplAnalysis() {
    console.log('--- Starting AI Analysis on ETPL Digitide 2nd Floor Checklist (8fc06ba7-40ea-48b8-866f-4ae183f337e2) ---');
    console.time('total-analysis-time');

    const fileUrl = pathToFileURL('D:/Projects/saas_one/app/api/properties/[propertyId]/sop/completions/[completionId]/score-photo/route.ts').href;
    const { evaluateCompletionItemCleanliness } = await import(fileUrl);

    const items = [
        { id: '46dbb198-23cb-48d4-b621-75424a111ea9', name: 'Reception Area' },
        { id: '9023bb5d-5586-44c6-b14a-3508288d3367', name: 'A Wing - Ladies Washroom' },
        { id: 'df1ed291-11ad-474d-80a9-2bcb9656db90', name: 'B Wing - Dry Pantry' },
        { id: 'aa0fadd7-ebbf-4c45-a8a3-f2561d1e2ec6', name: 'A Wing - Gents Washroom' }
    ];

    const results = await Promise.all(
        items.map(async (it) => {
            console.log(`Analyzing: ${it.name}...`);
            const res = await evaluateCompletionItemCleanliness({
                propertyId: 'bf345711-06fc-405f-b3a6-0a4888fff8b2',
                completionId: '8fc06ba7-40ea-48b8-866f-4ae183f337e2',
                completionItemId: it.id,
                force: true,
            });
            const data = await res.json();
            return {
                name: it.name,
                id: it.id,
                score: data.score,
                pass: data.pass,
                reason: data.reason,
                parameters: data.parameters || data.parameterScores,
                modelUsed: data.modelUsed
            };
        })
    );

    console.timeEnd('total-analysis-time');
    console.log('\n=== ANALYSIS REPORT COMPLETED ===');
    console.log(JSON.stringify(results, null, 2));
}

runEtplAnalysis();
