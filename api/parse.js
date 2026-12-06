// Auto-selects the newest Sonnet model from Anthropic's /v1/models endpoint.
// Cached in memory for 6 hours. If a call fails with "model not found",
// the cache is cleared and the lookup is retried once.

const FALLBACK_MODEL = 'claude-sonnet-5-5';
const CACHE_MS = 6 * 60 * 60 * 1000;

let cachedModel = null;
let cachedAt = 0;

async function getLatestSonnet(apiKey, forceRefresh) {
  if (process.env.ANTHROPIC_MODEL) return process.env.ANTHROPIC_MODEL; // optional manual override

  if (!forceRefresh && cachedModel && Date.now() - cachedAt < CACHE_MS) {
    return cachedModel;
  }

  try {
    const r = await fetch('https://api.anthropic.com/v1/models?limit=100', {
      headers: {
        'x-api-key': apiKey,
        'anthropic-version': '2023-06-01'
      }
    });
    if (!r.ok) throw new Error('models list failed: ' + r.status);

    const body = await r.json();
    const sonnets = (body.data || [])
      .filter(m => /sonnet/i.test(m.id))
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at));

    if (!sonnets.length) throw new Error('no sonnet models found');

    cachedModel = sonnets[0].id;
    cachedAt = Date.now();
    return cachedModel;
  } catch (e) {
    return cachedModel || FALLBACK_MODEL;
  }
}

async function callAnthropic(apiKey, model, prompt) {
  return fetch('https://api.anthropic.com/v1/messages', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-api-key': apiKey,
      'anthropic-version': '2023-06-01'
    },
    body: JSON.stringify({
      model,
      max_tokens: 1500,
      messages: [{ role: 'user', content: prompt }]
    })
  });
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { prompt } = req.body || {};
  if (!prompt) {
    return res.status(400).json({ error: 'Missing prompt' });
  }

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: 'API key not configured' });
  }

  try {
    let model = await getLatestSonnet(apiKey, false);
    let response = await callAnthropic(apiKey, model, prompt);

    // Model retired or renamed: refresh the list and retry once
    if (response.status === 404) {
      model = await getLatestSonnet(apiKey, true);
      response = await callAnthropic(apiKey, model, prompt);
    }

    const data = await response.json();

    if (!response.ok) {
      return res.status(response.status).json({
        error: (data.error && data.error.message) || 'Anthropic API error'
      });
    }

    return res.status(200).json(data);
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
