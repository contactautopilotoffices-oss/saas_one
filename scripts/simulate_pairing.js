require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function simulatePairing() {
    const { data: item } = await supabase
        .from('sop_completion_items')
        .select('*, checklist_item:sop_checklist_items(*)')
        .eq('id', '4599cf95-ac76-46be-87c7-ba27b4a6ca43')
        .single();
    
    const templateItem = item.checklist_item;
    const benchmarkList = templateItem.reference_photos || [];
    const uploadedPhotos = item.photos || [];
    const aiMatches = item.ai_photo_matches || [];

    console.log('--- Simulation of SOPCompletionDetail.tsx pairing ---');
    const pairedBenchmarks = benchmarkList.map((bm, bIdx) => {
        const match = aiMatches.find(
            (m) => m.benchmark_id === bm.id || 
                   (m.benchmark_label && bm.label && m.benchmark_label.toLowerCase() === bm.label.toLowerCase())
        );

        let execPhotoUrl = match?.matched_photo_url || null;
        let status = match?.status || (uploadedPhotos[bIdx]?.url ? 'matched' : 'missing');
        let cleanlinessScore = typeof match?.cleanliness_score === 'number'
            ? match.cleanliness_score
            : (status === 'matched' ? (item.ai_cleanliness_score ?? null) : 0);
        let reason = match?.reason || (status === 'missing' ? `No photo captured for ${bm.label || 'standard'}` : 'Cleanliness verified');

        if (!execPhotoUrl) {
            if (benchmarkList.length === 1 && uploadedPhotos[0]?.url) {
                execPhotoUrl = uploadedPhotos[0].url;
                status = 'matched';
            } else if (uploadedPhotos[bIdx]?.url) {
                execPhotoUrl = uploadedPhotos[bIdx].url;
            }
        }

        return {
            id: bm.id,
            label: bm.label,
            cleanUrl: bm.url,
            execUrl: execPhotoUrl,
            status,
            score: cleanlinessScore,
            reason,
        };
    });

    console.log(JSON.stringify(pairedBenchmarks, null, 2));

    const matchedUrls = new Set(pairedBenchmarks.map(p => p.execUrl).filter(Boolean));
    const unmatchedPhotos = uploadedPhotos.filter(p => !matchedUrls.has(p.url));
    console.log('\nUnmatched uploaded photos count:', unmatchedPhotos.length);
}
simulatePairing();
