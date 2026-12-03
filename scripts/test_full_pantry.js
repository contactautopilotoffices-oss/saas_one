require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const sharp = require('sharp');

async function testFullPantry() {
  const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
  const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

  const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);
  const { data: item } = await supabase.from('sop_completion_items').select('*').eq('id', 'f2e21b19-6715-4d22-b93b-4bbd65d4ae1f').single();
  const { data: checkItem } = await supabase.from('sop_checklist_items').select('*').eq('id', item.checklist_item_id).single();

  const bmContents = await Promise.all(checkItem.reference_photos.map(async (r) => {
    const res = await fetch(r.url);
    const buf = Buffer.from(await res.arrayBuffer());
    const jpg = await sharp(buf).resize({ width: 448, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpg.toString('base64')}` } };
  }));

  const fpContents = await Promise.all(item.photos.map(async (p) => {
    const url = 'https://xvucakstcmtfoanmgcql.supabase.co/storage/v1/object/public/' + p.url.replace('/api/storage/', '');
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    const jpg = await sharp(buf).resize({ width: 448, withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${jpg.toString('base64')}` } };
  }));

  const promptText = `Checklist Step: Pantry
Pass threshold: 70/100
REFERENCE ANGLES:
Angle #1 (id "ref_1", "angle 1") -> Image 1
Angle #2 (id "ref_2", "angle 2") -> Image 2
Angle #3 (id "ref_3", "angle 3") -> Image 3
STAFF FIELD PHOTOS SUBMITTED:
Field Photo #1 -> Image 4
Field Photo #2 -> Image 5
Field Photo #3 -> Image 6
PARAMETERS: none configured.

Respond ONLY with raw JSON in exactly this shape:
{
  "angle_map": [
    { "angle_id": "<id>", "angle_label": "<label>", "parameters": [] }
  ],
  "matches": [
    { "benchmark_id": "<id>", "benchmark_label": "<label>", "matched_photo_index": 1, "status": "matched", "reason": "<max 15 words>", "cleanliness_score": 90 }
  ],
  "parameters": [],
  "overall_reason": "<max 25 words>",
  "overall_score": 85,
  "pass": true,
  "is_stale_image": false,
  "timestamp_detected": "none"
}`;

  console.log('Calling glm-5.3-flash with 6 images and real schema...');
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
            content: [{ type: 'text', text: promptText }, ...bmContents, ...fpContents]
          }
        ],
        max_tokens: 1500,
        temperature: 0.1,
        response_format: { type: 'json_object' },
      }),
      signal: AbortSignal.timeout(25000),
    });
    console.log('Status:', engyRes.status, 'Time:', ((Date.now() - t0)/1000).toFixed(2), 's');
    const data = await engyRes.json();
    console.log('Choice message:', data.choices?.[0]?.message);
    console.log('Usage:', data.usage);
  } catch (err) {
    console.error('Error:', err);
  }
}
testFullPantry();
