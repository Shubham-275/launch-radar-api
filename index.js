// index.js
// DealFlow - VC Intelligence API with Relationship Mapping

const express = require('express');
const cors = require('cors');

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json());

// Health check
app.get('/', (req, res) => {
  res.json({ 
    status: 'ok', 
    message: 'DealFlow API - VC Intelligence Dashboard',
    endpoints: ['/api/deals', '/api/vcs', '/api/startups', '/api/scrape']
  });
});

// Main scrape endpoint - fetches from all funding sources
app.post('/api/scrape', async (req, res) => {
  const MINO_API_KEY = process.env.MINO_API_KEY;

  if (!MINO_API_KEY) {
    return res.status(500).json({ error: 'MINO_API_KEY not configured' });
  }

  const sourceConfigs = {
    techcrunch: {
      baseUrl: 'https://techcrunch.com/category/startups/',
      strategies: [
        { 
          type: 'direct', 
          goal: 'Extract the first 7 funding/investment articles. For each return: company_name, funding_amount, round_type, investors (comma-separated list of VC/investor names), valuation (if mentioned), date, url, description (one line about what company does). JSON array with key "funding".' 
        },
        { 
          type: 'scroll', 
          goal: 'Scroll down once, then extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, valuation, date, url, description. JSON array with key "funding".' 
        },
        { 
          type: 'param', 
          urlSuffix: 'page/2/', 
          goal: 'Extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, valuation, date, url, description. JSON array with key "funding".' 
        }
      ]
    },
    venturebeat: {
      baseUrl: 'https://venturebeat.com/category/business/',
      strategies: [
        { 
          type: 'direct', 
          goal: 'Extract the first 7 funding/investment articles. For each return: company_name, funding_amount, round_type, investors (comma-separated list of VC/investor names), date, url, description. JSON array with key "funding".' 
        },
        { 
          type: 'scroll', 
          goal: 'Scroll down once, then extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' 
        }
      ]
    },
    eustartups: {
      baseUrl: 'https://www.eu-startups.com/category/funding/',
      strategies: [
        { 
          type: 'direct', 
          goal: 'Extract the first 7 funding articles. For each return: company_name, funding_amount, round_type, investors (comma-separated list of VC/investor names), date, url, description. JSON array with key "funding".' 
        },
        { 
          type: 'scroll', 
          goal: 'Scroll down once, then extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' 
        },
        { 
          type: 'param', 
          urlSuffix: 'page/2/', 
          goal: 'Extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' 
        }
      ]
    },
    sifted: {
      baseUrl: 'https://sifted.eu/sector/funding/',
      strategies: [
        { 
          type: 'direct', 
          goal: 'Extract the first 7 funding articles. For each return: company_name, funding_amount, round_type, investors (comma-separated list of VC/investor names), date, url, description. JSON array with key "funding".' 
        },
        { 
          type: 'scroll', 
          goal: 'Scroll down once, then extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' 
        }
      ]
    }
  };

  try {
    // Scrape all sources in parallel
    const results = await Promise.allSettled(
      Object.entries(sourceConfigs).map(async ([name, config]) => {
        const data = await adaptiveParallelScrape(config, MINO_API_KEY, name);
        return { source: name, ...data };
      })
    );

    // Collect all deals
    const allDeals = [];
    const sourceStats = [];

    results.forEach((result, index) => {
      const sourceName = Object.keys(sourceConfigs)[index];
      if (result.status === 'fulfilled' && result.value.data) {
        const deals = result.value.data.map(deal => ({
          ...deal,
          source: sourceName,
          investors_list: parseInvestors(deal.investors)
        }));
        allDeals.push(...deals);
        sourceStats.push({
          source: sourceName,
          deals: deals.length,
          success: true
        });
      } else {
        sourceStats.push({
          source: sourceName,
          deals: 0,
          success: false,
          error: result.reason?.message
        });
      }
    });

    // Deduplicate by company name
    const uniqueDeals = deduplicateDeals(allDeals);

    // Build relationship maps
    const { vcMap, startupMap, totalFunding } = buildRelationshipMaps(uniqueDeals);

    return res.status(200).json({
      deals: uniqueDeals,
      totalDeals: uniqueDeals.length,
      totalFunding: formatFunding(totalFunding),
      totalFundingRaw: totalFunding,
      vcs: vcMap,
      startups: startupMap,
      sourceStats,
      lastUpdated: new Date().toISOString()
    });

  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Get all VCs with their investments
app.get('/api/vcs', async (req, res) => {
  // This would typically come from a cache/database
  // For now, return instruction to call /api/scrape first
  res.json({ 
    message: 'Call POST /api/scrape first to populate data',
    endpoint: '/api/scrape'
  });
});

// Get all startups with their investors
app.get('/api/startups', async (req, res) => {
  res.json({ 
    message: 'Call POST /api/scrape first to populate data',
    endpoint: '/api/scrape'
  });
});

// Parse investors string into array
function parseInvestors(investorsStr) {
  if (!investorsStr) return [];
  
  // Split by common delimiters
  const investors = investorsStr
    .split(/[,;]/)
    .map(inv => inv.trim())
    .filter(inv => inv.length > 0 && inv.toLowerCase() !== 'not specified')
    .map(inv => {
      // Clean up common patterns
      return inv
        .replace(/\(lead\)/gi, '')
        .replace(/\(co-lead\)/gi, '')
        .replace(/\(existing investor\)/gi, '')
        .trim();
    })
    .filter(inv => inv.length > 2);
  
  return [...new Set(investors)]; // Remove duplicates
}

// Build VC and Startup relationship maps
function buildRelationshipMaps(deals) {
  const vcMap = {}; // VC -> [startups]
  const startupMap = {}; // Startup -> [VCs]
  let totalFunding = 0;

  deals.forEach(deal => {
    const startup = deal.company_name;
    const investors = deal.investors_list || [];
    const amount = parseFundingAmount(deal.funding_amount);
    
    totalFunding += amount;

    // Build startup map
    if (!startupMap[startup]) {
      startupMap[startup] = {
        name: startup,
        totalRaised: 0,
        rounds: [],
        investors: new Set(),
        description: deal.description
      };
    }
    startupMap[startup].totalRaised += amount;
    startupMap[startup].rounds.push({
      amount: deal.funding_amount,
      round: deal.round_type,
      date: deal.date,
      investors: investors,
      url: deal.url
    });
    investors.forEach(inv => startupMap[startup].investors.add(inv));

    // Build VC map
    investors.forEach(investor => {
      if (!vcMap[investor]) {
        vcMap[investor] = {
          name: investor,
          totalInvested: 0,
          dealCount: 0,
          portfolio: []
        };
      }
      vcMap[investor].totalInvested += amount / investors.length; // Split among co-investors
      vcMap[investor].dealCount += 1;
      vcMap[investor].portfolio.push({
        company: startup,
        amount: deal.funding_amount,
        round: deal.round_type,
        date: deal.date,
        url: deal.url
      });
    });
  });

  // Convert Sets to Arrays for JSON
  Object.keys(startupMap).forEach(key => {
    startupMap[key].investors = Array.from(startupMap[key].investors);
  });

  // Sort VCs by deal count
  const sortedVCs = Object.values(vcMap).sort((a, b) => b.dealCount - a.dealCount);
  const sortedStartups = Object.values(startupMap).sort((a, b) => b.totalRaised - a.totalRaised);

  return { 
    vcMap: sortedVCs, 
    startupMap: sortedStartups, 
    totalFunding 
  };
}

// Parse funding amount to number (in millions)
function parseFundingAmount(str) {
  if (!str) return 0;
  
  // Remove currency symbols and clean
  const cleaned = str.replace(/[€$£]/g, '').trim();
  const match = cleaned.match(/([\d.]+)\s*(B|M|K|billion|million|thousand)?/i);
  
  if (!match) return 0;
  
  const num = parseFloat(match[1]);
  const unit = (match[2] || 'M').toUpperCase();
  
  if (unit === 'B' || unit.startsWith('B')) return num * 1000; // Convert to millions
  if (unit === 'M' || unit.startsWith('M')) return num;
  if (unit === 'K' || unit.startsWith('T')) return num / 1000;
  
  return num;
}

// Format funding for display
function formatFunding(millions) {
  if (millions >= 1000) {
    return `$${(millions / 1000).toFixed(1)}B`;
  }
  return `$${millions.toFixed(0)}M`;
}

// Deduplicate deals by company name
function deduplicateDeals(deals) {
  const seen = new Map();
  
  deals.forEach(deal => {
    const key = deal.company_name?.toLowerCase().trim();
    if (!key) return;
    
    if (!seen.has(key)) {
      seen.set(key, deal);
    } else {
      // Keep the one with more info
      const existing = seen.get(key);
      if ((deal.investors_list?.length || 0) > (existing.investors_list?.length || 0)) {
        seen.set(key, deal);
      }
    }
  });
  
  return Array.from(seen.values());
}

// Adaptive parallel scrape
async function adaptiveParallelScrape(config, apiKey, sourceName) {
  const { baseUrl, strategies } = config;
  
  console.log(`[${sourceName}] Starting scrape with ${strategies.length} strategies`);

  const strategyPromises = strategies.map(async (strategy, index) => {
    const url = strategy.type === 'custom' 
      ? strategy.url 
      : strategy.urlSuffix 
        ? baseUrl + strategy.urlSuffix 
        : baseUrl;

    try {
      const result = await callMinoAPI({ url, goal: strategy.goal }, apiKey);
      return { success: true, strategy: strategy.type, data: result, index };
    } catch (error) {
      console.log(`[${sourceName}] Strategy ${index + 1} failed: ${error.message}`);
      return { success: false, strategy: strategy.type, error: error.message, index };
    }
  });

  const results = await Promise.all(strategyPromises);
  const successfulResults = results.filter(r => r.success && r.data);
  
  const allData = [];
  for (const result of successfulResults) {
    const extracted = extractDataFromResult(result.data);
    if (extracted.length > 0) {
      allData.push(...extracted);
    }
  }

  const deduped = deduplicateByField(allData, 'company_name');

  return {
    data: deduped,
    totalItems: deduped.length,
    strategiesSucceeded: successfulResults.length,
    strategiesTried: strategies.length
  };
}

// Extract data array from result
function extractDataFromResult(result) {
  if (!result) return [];
  if (Array.isArray(result)) return result;
  
  if (typeof result === 'object') {
    const dataKeys = ['funding', 'deals', 'data', 'results', 'articles'];
    for (const key of dataKeys) {
      if (result[key] && Array.isArray(result[key])) {
        return result[key];
      }
    }
    if (result.resultJson) {
      return extractDataFromResult(result.resultJson);
    }
  }
  
  return [];
}

// Deduplicate by field
function deduplicateByField(items, field) {
  const seen = new Set();
  return items.filter(item => {
    const key = (item[field] || '').toLowerCase().trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Call Mino API
async function callMinoAPI(config, apiKey) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180000);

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

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let finalData = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      const chunk = decoder.decode(value, { stream: true });
      const lines = chunk.split('\n');
      
      for (const line of lines) {
        if (line.startsWith('data: ')) {
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'COMPLETE' && event.resultJson) {
              finalData = event.resultJson;
            }
          } catch (e) {
            // Continue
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

app.listen(PORT, () => {
  console.log(`DealFlow API running on port ${PORT}`);
});
