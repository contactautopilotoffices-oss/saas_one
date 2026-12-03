require('dotenv').config({ path: 'D:/Projects/saas_one/.env.local' });
require('dotenv').config({ path: 'D:/Projects/saas_one/.env' });

async function directTest() {
  const engyKey = process.env.engy || process.env.COUNCIL_API_KEY;
  const engyBaseUrl = process.env.COUNCIL_BASE_URL || 'https://api.engy.ai/v1';

  console.log('Sending simple prompt to glm-5.3-flash...');
  const t0 = Date.now();
  try {
    const res = await fetch(`${engyBaseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${engyKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model: 'glm-5.3-flash',
        messages: [{ role: 'user', content: 'Say hello in 3 words' }],
        max_tokens: 50,
      }),
      signal: AbortSignal.timeout(10000),
    });
    console.log('Status:', res.status, 'Time:', ((Date.now() - t0)/1000).toFixed(2), 's');
    const data = await res.json();
    console.log('Response:', data.choices?.[0]?.message);
  } catch (err) {
    console.error('Error:', err.message);
  }
}
directTest();
