require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });
const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

async function testModel(m) {
  try {
    const res = await fetch(`${engyBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${engyKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: m,
        messages: [{ role: 'user', content: 'Say hello in 3 words' }],
        max_tokens: 50,
      }),
    });
    const d = await res.json();
    console.log(m, 'status:', res.status, 'resp:', d.choices?.[0]?.message?.content);
  } catch(e) {
    console.log(m, 'error:', e.message);
  }
}

async function run() {
  await testModel('glm-5.3-flash');
  await testModel('kimi-k3.1-pro');
  await testModel('qwen3.8-27b');
}
run();
