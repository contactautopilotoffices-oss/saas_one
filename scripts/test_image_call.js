require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const sharp = require('sharp');

async function testFetch() {
  const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
  const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data: item } = await supabase.from('sop_completion_items').select('*').eq('id', 'f2e21b19-6715-4d22-b93b-4bbd65d4ae1f').single();
  const { data: checkItem } = await supabase.from('sop_checklist_items').select('*').eq('id', item.checklist_item_id).single();

  const bmUrl = checkItem.reference_photos[0].url;
  const fpUrl = 'https://xvucakstcmtfoanmgcql.supabase.co/storage/v1/object/public/' + item.photos[0].url.replace('/api/storage/', '');

  console.log('Downloading test images...');
  const res1 = await fetch(bmUrl);
  const buf1 = Buffer.from(await res1.arrayBuffer());
  const jpg1 = await sharp(buf1).resize({ width: 448, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  const b64_1 = `data:image/jpeg;base64,${jpg1.toString('base64')}`;

  const res2 = await fetch(fpUrl);
  const buf2 = Buffer.from(await res2.arrayBuffer());
  const jpg2 = await sharp(buf2).resize({ width: 448, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
  const b64_2 = `data:image/jpeg;base64,${jpg2.toString('base64')}`;

  console.log('Images ready. Calling glm-5.3-flash with 1500 max_tokens...');
  const t0 = Date.now();
  try {
    const engyRes = await fetch(`${engyBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${engyKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'glm-5.3-flash',
        messages: [
          { role: 'system', content: 'You are an expert cleanliness auditor. Output raw JSON only with strictly concise descriptions.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Compare these two images and return JSON: {"score": 85, "reason": "clean"}' },
              { type: 'image_url', image_url: { url: b64_1 } },
              { type: 'image_url', image_url: { url: b64_2 } },
            ]
          }
        ],
        max_tokens: 1500,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(25000),
    });
    console.log('engyRes status:', engyRes.status, 'Time:', ((Date.now() - t0)/1000).toFixed(2), 's');
    const data = await engyRes.json();
    console.log('engyRes data:', JSON.stringify(data, null, 2));
  } catch (err) {
    console.error('Fetch threw error:', err);
  }
}
testFetch();
