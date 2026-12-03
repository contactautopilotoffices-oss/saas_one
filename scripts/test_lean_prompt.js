require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const { createClient } = require('@supabase/supabase-js');
const sharp = require('sharp');

async function testPromptSpeed() {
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

  // Lean, direct prompt:
  const leanPrompt = `Commercial facilities cleanliness audit for step: "Pantry". Pass threshold: 70/100.
Reference images: 1 to 3 (Angle #1 "angle 1", Angle #2 "angle 2", Angle #3 "angle 3").
Staff field photos: 4 to 6 (Field Photo #1 to #3).

Tasks:
1. Match each field photo to its reference angle by visual viewpoint.
2. Rate cleanliness (0-100) and state 1 concise observation (max 12 words) per angle.
3. Provide overall score (0-100), pass (boolean), and a 1-sentence staff summary (max 20 words).

Respond ONLY with raw JSON:
{
  "angle_map": [
    { "angle_id": "ref_1792584619105", "angle_label": "angle 1", "parameters": [] },
    { "angle_id": "ref_1792584647153", "angle_label": "angle 2", "parameters": [] },
    { "angle_id": "ref_1792584688559", "angle_label": "angle3", "parameters": [] }
  ],
  "matches": [
    { "benchmark_id": "ref_1792584619105", "benchmark_label": "angle 1", "matched_photo_index": 1, "status": "matched", "reason": "<max 12 words>", "cleanliness_score": 90 }
  ],
  "parameters": [],
  "overall_reason": "<max 20 words>",
  "overall_score": 85,
  "pass": true,
  "is_stale_image": false,
  "timestamp_detected": "none"
}`;

  console.log('Sending lean prompt to glm-5.3-flash...');
  const t0 = Date.now();
  const res = await fetch(`${engyBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${engyKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'glm-5.3-flash',
      messages: [
        { role: 'system', content: 'You are an expert facility auditor. Output raw JSON only.' },
        { role: 'user', content: [{ type: 'text', text: leanPrompt }, ...bmContents, ...fpContents] }
      ],
      max_tokens: 2500,
      temperature: 0.1,
      response_format: { type: 'json_object' }
    }),
    signal: AbortSignal.timeout(25000),
  });

  const duration = ((Date.now() - t0) / 1000).toFixed(2);
  const data = await res.json();
  console.log('Finished in:', duration, 's');
  console.log('Content:', data.choices?.[0]?.message?.content);
  console.log('Usage:', data.usage);
}
testPromptSpeed();
