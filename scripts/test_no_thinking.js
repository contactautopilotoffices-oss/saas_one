require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

async function testNoThinking() {
  const res = await fetch(`${engyBaseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${engyKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'glm-5.3-flash',
      messages: [
        { role: 'system', content: 'You are an API that outputs JSON. Never write thinking or reasoning. Start output immediately with {' },
        { role: 'user', content: 'Output JSON: {"status": "ok"}' }
      ],
      max_tokens: 100,
    }),
  });
  const data = await res.json();
  const choice = data.choices?.[0]?.message;
  console.log('content:', choice?.content);
  console.log('reasoning length:', choice?.reasoning_content?.length);
}

testNoThinking();
