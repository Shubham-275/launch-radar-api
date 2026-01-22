// index.js
// Adaptive Parallel Scraping API for Launch Radar

const express = require('express');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// In-memory site strategy cache
const siteMemory = {};

// Health check
app.get('/', (req, res) => {
  res.json({ 
    status: 'ok', 
    message: 'Launch Radar API v2 - Adaptive Parallel Scraping',
    cachedSites: Object.keys(siteMemory).length
  });
});

// Main scrape endpoint with adaptive parallel strategy
app.post('/api/scrape', async (req, res) => {
  const { source, url, goal, chunks = 3 } = req.body;

  const MINO_API_KEY = process.env.MINO_API_KEY;

  if (!MINO_API_KEY) {
    return res.status(500).json({ error: 'MINO_API_KEY not configured' });
  }

  // Predefined sources with optimized parallel strategies
  const sourceConfigs = {
    producthunt: {
      baseUrl: 'https://producthunt.com/topics/artificial-intelligence',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 product launches visible. Return: name, description, upvotes, url. JSON array with key "launches".' },
        { type: 'scroll', goal: 'Scroll down once, then extract 7 product launches. Return: name, description, upvotes, url. JSON array with key "launches".' },
        { type: 'param', urlSuffix: '?page=2', goal: 'Extract 7 product launches. Return: name, description, upvotes, url. JSON array with key "launches".' }
      ]
    },
    techcrunch: {
      baseUrl: 'https://techcrunch.com/category/startups/',
      strategies: [
        { type: 'direct', goal: 'Extract the first 5 funding articles visible. Return: headline, funding_amount, company_name, round_type, url, date. JSON array with key "funding".' },
        { type: 'scroll', goal: 'Scroll down once, then extract 5 funding articles. Return: headline, funding_amount, company_name, round_type, url, date. JSON array with key "funding".' },
        { type: 'param', urlSuffix: 'page/2/', goal: 'Extract 5 funding articles. Return: headline, funding_amount, company_name, round_type, url, date. JSON array with key "funding".' }
      ]
    },
    hackernews: {
      baseUrl: 'https://hn.algolia.com/',
      strategies: [
        { type: 'direct', goal: 'Search for "Show HN" and extract 10 posts. Return: title, points, url, comments_count. JSON array with key "launches".' },
        { type: 'custom', url: 'https://hn.algolia.com/?query=show%20hn&sort=byPopularity&page=1', goal: 'Extract 10 posts. Return: title, points, url, comments_count. JSON array with key "launches".' },
        { type: 'custom', url: 'https://hn.algolia.com/?query=show%20hn&sort=byPopularity&page=2', goal: 'Extract 10 posts. Return: title, points, url, comments_count. JSON array with key "launches".' }
      ]
    },
    betalist: {
      baseUrl: 'https://betalist.com/markets/artificial-intelligence',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 startups visible. Return: name, description, rank, url. JSON array with key "launches".' },
        { type: 'scroll', goal: 'Scroll down once, then extract 7 startups. Return: name, description, rank, url. JSON array with key "launches".' },
        { type: 'param', urlSuffix: '?page=2', goal: 'Extract 7 startups. Return: name, description, rank, url. JSON array with key "launches".' }
      ]
    },
    indiehackers: {
      baseUrl: 'https://www.indiehackers.com/products',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 products. Return: name, description, monthly_revenue, url. JSON array with key "launches".' },
        { type: 'scroll', goal: 'Scroll down once, then extract 7 products. Return: name, description, monthly_revenue, url. JSON array with key "launches".' },
        { type: 'sort', urlSuffix: '?sorting=newest', goal: 'Extract 7 products. Return: name, description, monthly_revenue, url. JSON array with key "launches".' }
      ]
    }
  };

  // If specific predefined source requested
  if (source && sourceConfigs[source]) {
    try {
      const result = await adaptiveParallelScrape(sourceConfigs[source], MINO_API_KEY, source);
      return res.status(200).json({ source, ...result });
    } catch (error) {
      return res.status(500).json({ error: error.message, source });
    }
  }

  // If custom URL provided
  if (url && goal) {
    try {
      const result = await adaptiveParallelScrapeCustom(url, goal, chunks, MINO_API_KEY);
      return res.status(200).json({ url, ...result });
    } catch (error) {
      return res.status(500).json({ error: error.message, url });
    }
  }

  // If no source specified, scrape all predefined sources in parallel
  try {
    const results = await Promise.allSettled(
      Object.entries(sourceConfigs).map(async ([name, config]) => {
        const data = await adaptiveParallelScrape(config, MINO_API_KEY, name);
        return { source: name, ...data };
      })
    );

    const aggregated = results.map((result, index) => {
      const sourceName = Object.keys(sourceConfigs)[index];
      if (result.status === 'fulfilled') {
        return result.value;
      } else {
        return { source: sourceName, error: result.reason.message, data: [], strategies_tried: 0 };
      }
    });

    return res.status(200).json({ results: aggregated });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Adaptive parallel scrape for predefined sources
async function adaptiveParallelScrape(config, apiKey, sourceName) {
  const { baseUrl, strategies } = config;
  
  console.log(`[${sourceName}] Starting adaptive parallel scrape with ${strategies.length} strategies`);

  // Fire all strategies in parallel
  const strategyPromises = strategies.map(async (strategy, index) => {
    const url = strategy.type === 'custom' 
      ? strategy.url 
      : strategy.urlSuffix 
        ? baseUrl + strategy.urlSuffix 
        : baseUrl;
    
    const goalWithStrategy = strategy.type === 'scroll'
      ? strategy.goal
      : strategy.goal;

    console.log(`[${sourceName}] Strategy ${index + 1} (${strategy.type}): ${url}`);

    try {
      const result = await callMinoAPI({ url, goal: goalWithStrategy }, apiKey);
      return { 
        success: true, 
        strategy: strategy.type, 
        data: result,
        index 
      };
    } catch (error) {
      console.log(`[${sourceName}] Strategy ${index + 1} failed: ${error.message}`);
      return { 
        success: false, 
        strategy: strategy.type, 
        error: error.message,
        index 
      };
    }
  });

  // Wait for all to complete
  const results = await Promise.all(strategyPromises);

  // Filter successful results
  const successfulResults = results.filter(r => r.success && r.data);
  
  console.log(`[${sourceName}] ${successfulResults.length}/${strategies.length} strategies succeeded`);

  // Extract and merge data
  const allData = [];
  const successfulStrategies = [];

  for (const result of successfulResults) {
    const extracted = extractDataFromResult(result.data);
    if (extracted.length > 0) {
      allData.push(...extracted);
      successfulStrategies.push(result.strategy);
    }
  }

  // Deduplicate by name or title or url
  const deduped = deduplicateResults(allData);

  // Update site memory with best strategy
  if (successfulStrategies.length > 0) {
    siteMemory[sourceName] = {
      bestStrategy: successfulStrategies[0],
      lastSuccess: new Date().toISOString()
    };
  }

  return {
    data: deduped,
    totalItems: deduped.length,
    strategiesSucceeded: successfulStrategies.length,
    strategiesTried: strategies.length,
    bestStrategy: successfulStrategies[0] || 'none'
  };
}

// Adaptive parallel scrape for custom/unknown URLs
async function adaptiveParallelScrapeCustom(url, goal, chunks, apiKey) {
  console.log(`[custom] Starting adaptive scrape for: ${url}`);

  // Generate multiple strategies for unknown site
  const strategies = [
    // Strategy 1: Direct scrape
    { 
      url: url, 
      goal: `${goal} Only get the first visible items without scrolling.` 
    },
    // Strategy 2: With scroll
    { 
      url: url, 
      goal: `${goal} Scroll down once to load more content first.` 
    },
    // Strategy 3: Try common pagination patterns
    { 
      url: appendPagination(url, 2), 
      goal: goal 
    },
    // Strategy 4: Try offset pattern
    { 
      url: appendOffset(url, 10), 
      goal: goal 
    },
    // Strategy 5: Try clicking load more
    { 
      url: url, 
      goal: `${goal} If there's a "Load More" or "Show More" button, click it first.` 
    }
  ];

  // Fire all in parallel
  const results = await Promise.allSettled(
    strategies.map(async (strategy, index) => {
      try {
        const result = await callMinoAPI(strategy, apiKey);
        return { success: true, data: result, index };
      } catch (error) {
        return { success: false, error: error.message, index };
      }
    })
  );

  // Process results
  const allData = [];
  let successCount = 0;

  for (const result of results) {
    if (result.status === 'fulfilled' && result.value.success) {
      const extracted = extractDataFromResult(result.value.data);
      if (extracted.length > 0) {
        allData.push(...extracted);
        successCount++;
      }
    }
  }

  const deduped = deduplicateResults(allData);

  return {
    data: deduped,
    totalItems: deduped.length,
    strategiesSucceeded: successCount,
    strategiesTried: strategies.length
  };
}

// Helper: Append pagination to URL
function appendPagination(url, page) {
  const urlObj = new URL(url);
  urlObj.searchParams.set('page', page);
  return urlObj.toString();
}

// Helper: Append offset to URL
function appendOffset(url, offset) {
  const urlObj = new URL(url);
  urlObj.searchParams.set('offset', offset);
  return urlObj.toString();
}

// Helper: Extract data array from Mino result
function extractDataFromResult(result) {
  if (!result) return [];

  // If result is already an array
  if (Array.isArray(result)) return result;

  // If result is an object with known keys
  if (typeof result === 'object') {
    // Check for common data keys
    const dataKeys = ['launches', 'funding', 'products', 'articles', 'items', 'results', 'data'];
    for (const key of dataKeys) {
      if (result[key] && Array.isArray(result[key])) {
        return result[key];
      }
    }

    // Check for resultJson (from SSE parsing)
    if (result.resultJson) {
      return extractDataFromResult(result.resultJson);
    }
  }

  // If it's a string, try parsing
  if (typeof result === 'string') {
    try {
      const parsed = JSON.parse(result);
      return extractDataFromResult(parsed);
    } catch {
      return [];
    }
  }

  return [];
}

// Helper: Deduplicate results by name, title, or URL
function deduplicateResults(items) {
  const seen = new Set();
  const deduped = [];

  for (const item of items) {
    // Create unique key from available fields
    const key = item.name || item.title || item.headline || item.url || JSON.stringify(item);
    const normalizedKey = key.toLowerCase().trim();

    if (!seen.has(normalizedKey)) {
      seen.add(normalizedKey);
      deduped.push(item);
    }
  }

  return deduped;
}

// Call Mino API with SSE handling
async function callMinoAPI(config, apiKey) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180000); // 3 min timeout per strategy

  try {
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
      signal: controller.signal
    });

    clearTimeout(timeout);

    if (!response.ok) {
      throw new Error(`Mino API error: ${response.status}`);
    }

    // Handle SSE streaming response
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let finalData = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });

      // Parse SSE events
      const lines = chunk.split('\n');
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          try {
            const event = JSON.parse(line.slice(6));
            
            // Look for completion event with result
            if (event.type === 'COMPLETE' && event.resultJson) {
              finalData = event.resultJson;
            }
          } catch (e) {
            // Continue parsing
          }
        }
      }
    }

    return finalData;
  } catch (error) {
    clearTimeout(timeout);
    throw error;
  }
}

// Get cached site strategies
app.get('/api/cache', (req, res) => {
  res.json({ siteMemory });
});

// Clear cache
app.post('/api/cache/clear', (req, res) => {
  Object.keys(siteMemory).forEach(key => delete siteMemory[key]);
  res.json({ message: 'Cache cleared' });
});

app.listen(PORT, () => {
  console.log(`Launch Radar API v2 running on port ${PORT}`);
  console.log('Adaptive Parallel Scraping enabled');
});
