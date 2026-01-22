// index.js
// Express server for Railway deployment

const express = require('express');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Health check
app.get('/', (req, res) => {
  res.json({ status: 'ok', message: 'Launch Radar API is running' });
});

// Main scrape endpoint
app.post('/api/scrape', async (req, res) => {
  const { source } = req.body;

  const MINO_API_KEY = process.env.MINO_API_KEY;

  if (!MINO_API_KEY) {
    return res.status(500).json({ error: 'MINO_API_KEY not configured' });
  }

  // Define scraping configs for each source
  const sourceConfigs = {
    producthunt: {
      url: 'https://producthunt.com/topics/artificial-intelligence',
      goal: `Extract the 20 most recent product launches. For each product return: name, description, upvotes, url. Return as JSON array with key "launches".`
    },
    techcrunch: {
      url: 'https://techcrunch.com/category/startups/',
      goal: `Extract the 15 most recent articles about startup funding rounds. For each article return: headline, funding_amount, company_name, round_type, url, date. Only include articles mentioning specific funding amounts. Return as JSON array with key "funding".`
    },
    hackernews: {
      url: 'https://hn.algolia.com/',
      goal: `Search for "Show HN" posts from the past 7 days. Extract top 30 results with: title (remove "Show HN:" prefix), points, url, comments count. Return as JSON array with key "launches".`
    },
    betalist: {
      url: 'https://betalist.com/markets/artificial-intelligence',
      goal: `Extract the 15 most recent startups listed. For each startup return: name, description, rank, url, tags. Return as JSON array with key "launches".`
    },
    indiehackers: {
      url: 'https://www.indiehackers.com/products',
      goal: `Extract the 20 most recently launched products. For each product return: name, description, monthly_revenue (or "not disclosed"), url, founder. Return as JSON array with key "launches".`
    }
  };

  // If specific source requested
  if (source && sourceConfigs[source]) {
    try {
      const result = await callMinoAPI(sourceConfigs[source], MINO_API_KEY);
      return res.status(200).json({ source, data: result });
    } catch (error) {
      return res.status(500).json({ error: error.message, source });
    }
  }

  // If no source specified, scrape all in parallel
  try {
    const results = await Promise.allSettled(
      Object.entries(sourceConfigs).map(async ([name, config]) => {
        const data = await callMinoAPI(config, MINO_API_KEY);
        return { source: name, data };
      })
    );

    const aggregated = results.map((result, index) => {
      const sourceName = Object.keys(sourceConfigs)[index];
      if (result.status === 'fulfilled') {
        return result.value;
      } else {
        return { source: sourceName, error: result.reason.message, data: null };
      }
    });

    return res.status(200).json({ results: aggregated });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

async function callMinoAPI(config, apiKey) {
  const response = await fetch('https://mino.ai/v1/automation/run-sse', {
    method: 'POST',
    headers: {
      'X-API-Key': apiKey,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      url: config.url,
      goal: config.goal,
    }),
  });

  if (!response.ok) {
    throw new Error(`Mino API error: ${response.status}`);
  }

  // Handle SSE streaming response
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let fullResponse = '';
  let finalData = null;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    const chunk = decoder.decode(value, { stream: true });
    fullResponse += chunk;

    // Parse SSE events
    const lines = chunk.split('\n');
    for (const line of lines) {
      if (line.startsWith('data: ')) {
        try {
          const event = JSON.parse(line.slice(6));
          // Look for the final result event
          if (event.type === 'result' || event.data || event.result) {
            finalData = event.data || event.result || event;
          }
        } catch (e) {
          // Continue parsing
        }
      }
    }
  }

  return finalData || fullResponse;
}

app.listen(PORT, () => {
  console.log(`Server running on port ${PORT}`);
});
