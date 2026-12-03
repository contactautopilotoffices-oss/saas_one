require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });

async function testModels() {
  const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
  const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

  for (const m of ['kimi-k3.1-pro', 'glm-5.3-flash', 'qwen-vl-max', 'qwen2.5-vl-72b-instruct']) {
    console.log(`\nTesting ${m}...`);
    const t0 = Date.now();
    try {
      const res = await fetch(`${engyBaseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${engyKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: m,
          messages: [{ role: 'user', content: 'Output raw JSON: {"status": "ok", "message": "hello"}' }],
          max_tokens: 500,
          response_format: { type: 'json_object' }
        }),
        signal: AbortSignal.timeout(10000),
      });
      const data = await res.json();
      console.log(m, 'Status:', res.status, 'Time:', ((Date.now() - t0)/1000).toFixed(2), 's');
      console.log('content:', data.choices?.[0]?.message?.content);
      console.log('reasoning_content length:', data.choices?.[0]?.message?.reasoning_content?.length || 0);
    } catch (err) {
      console.error(m, 'Error:', err.message);
    }
  }
}
testModels();
