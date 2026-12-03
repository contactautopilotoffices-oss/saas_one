const { createClient } = require('@supabase/supabase-js');
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const sharp = require('sharp');

const supabase = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

async function downloadAsBase64(url) {
  let fullUrl = url;
  if (url.startsWith('/api/storage/sop-photos/')) {
    const storagePath = url.replace('/api/storage/sop-photos/', '');
    const { data, error } = await supabase.storage.from('sop-photos').download(storagePath);
    if (error || !data) throw new Error('Download failed: ' + error?.message);
    const buf = Buffer.from(await data.arrayBuffer());
    const compressed = await sharp(buf).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return 'data:image/jpeg;base64,' + compressed.toString('base64');
  } else {
    const res = await fetch(url);
    const buf = Buffer.from(await res.arrayBuffer());
    const compressed = await sharp(buf).resize(1024, 1024, { fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
    return 'data:image/jpeg;base64,' + compressed.toString('base64');
  }
}

async function test() {
  const itemId = '5964bc87-273f-4c05-9580-ef4c1cfb1a5c';
  const { data: item } = await supabase.from('sop_completion_items').select('*').eq('id', itemId).single();
  const { data: step } = await supabase.from('sop_checklist_items').select('*').eq('id', item.checklist_item_id).single();

  console.log('Downloading 4 images...');
  const b1 = await downloadAsBase64(step.reference_photos[0].url);
  const b2 = await downloadAsBase64(step.reference_photos[1].url);
  const p1 = await downloadAsBase64(item.photos[0].url);
  const p2 = await downloadAsBase64(item.photos[1].url);
  console.log('Images downloaded & compressed.');

  const promptText = `You are a strict commercial facilities cleanliness, housekeeping, and compliance auditor. You give a hard, evidence-based analysis. You never assume something is clean because you cannot see it.
Checklist Step: "${step.title}"
Scheduled Inspection: 2026-11-18 10:00:00 (Morning Shift)
Pass threshold: 75/100

REFERENCE ANGLES (how each area must look when cleaned):
Angle #1 (id "${step.reference_photos[0].id}", "${step.reference_photos[0].label}") -> Image 1
Angle #2 (id "${step.reference_photos[1].id}", "${step.reference_photos[1].label}") -> Image 2

STAFF FIELD PHOTOS SUBMITTED:
Field Photo #1 -> Image 3
Field Photo #2 -> Image 4

PARAMETERS TO VERIFY: none configured. Judge overall cleanliness only and return "parameters": [].

AUDIT STEPS (do every step, in order, do not skip any):

1. ANGLE MAP (skip the parameter part, still list angles):
   - Look at each reference angle image and list angles.

2. MATCH FIELD PHOTOS TO ANGLES:
   - For each reference angle, identify which field photo shows that SAME area/viewpoint.
   - Note: Staff photos may be in ANY order (e.g. Field Photo #2 may match Reference Angle #1). Match by visual content, not by order!
   - Zoom and framing differences are fine (references are often 0.5x ultra-wide, staff photos 1x or closer). Never fail a photo only for zoom.
   - A photo of a DIFFERENT area, a different object, or a viewpoint that hides most of the reference area does NOT match.
   - "status": "matched" if a field photo clearly shows the area. "angle_mismatch" if the best photo only partly shows it (turned away, mostly cropped, blurry, too dark). "missing" if no field photo shows that area.
   - "matched_photo_index": the 1-based number of the Field Photo (e.g. 1, 2) that matches this angle, or null.

3. OVERALL RESULT:
   - "overall_score" (0-100) must agree with the parameter and angle results.
   - "pass": true ONLY if every angle is "matched", overall_score >= 75.
   - "timestamp_detected": watermark text or "none".

4. EXPLANATION FOR STAFF:
   - "overall_reason": strictly 1-2 concise sentences (under 30 words) summarizing key observation or action needed. Keep it crisp.

Respond ONLY with raw JSON in exactly this shape:
{
  "matches": [
    { "benchmark_id": "<id>", "benchmark_label": "<label>", "matched_photo_index": <number or null>, "status": "matched" | "angle_mismatch" | "missing", "reason": "<max 15 words observation>", "cleanliness_score": <number 0..100> }
  ],
  "parameters": [],
  "overall_reason": "<max 25 words summary>",
  "overall_score": <number 0..100>,
  "pass": <boolean>,
  "is_stale_image": <boolean>,
  "timestamp_detected": "<string>"
}`;

  const imageContents = [
    { type: 'text', text: promptText },
    { type: 'image_url', image_url: { url: b1 } },
    { type: 'image_url', image_url: { url: b2 } },
    { type: 'image_url', image_url: { url: p1 } },
    { type: 'image_url', image_url: { url: p2 } },
  ];

  const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
  const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

  console.log('Calling AI model...');
  const res = await fetch(`${engyBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${engyKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: 'glm-5.3-flash',
      messages: [
        {
          role: 'system',
          content: 'You are an expert commercial facilities cleanliness auditor API that outputs raw JSON. Do not write extensive thinking or reasoning. Start output immediately with the { JSON object.',
        },
        {
          role: 'user',
          content: imageContents,
        },
      ],
      max_tokens: 8192,
      temperature: 0.1,
      response_format: { type: 'json_object' },
    }),
  });

  const json = await res.json();
  console.log('AI Response:', JSON.stringify(json.choices[0].message, null, 2));
}

test().catch(console.error);

