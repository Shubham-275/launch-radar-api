// index.js - DealFlow API with Supabase caching
const express = require('express');
const cors = require('cors');
const { createClient } = require('@supabase/supabase-js');

const app = express();
const PORT = process.env.PORT || 3000;

// Supabase client
const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_KEY
);

app.use(cors());
app.use(express.json());

app.get('/', (req, res) => {
  res.json({ 
    status: 'ok', 
    message: 'DealFlow API - VC Intelligence Dashboard',
    endpoints: ['/api/scrape', '/api/deals']
  });
});

// Main scrape endpoint - fetches and caches to Supabase
app.post('/api/scrape', async (req, res) => {
  const MINO_API_KEY = process.env.MINO_API_KEY;

  if (!MINO_API_KEY) {
    return res.status(500).json({ error: 'MINO_API_KEY not configured' });
  }

  const sourceConfigs = {
    techcrunch: {
      baseUrl: 'https://techcrunch.com/category/startups/',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 funding/investment articles. For each return: company_name, funding_amount, round_type, investors (comma-separated list of VC/investor names), date, url, description. JSON array with key "funding".' },
        { type: 'scroll', goal: 'Scroll down once, then extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' }
      ]
    },
    venturebeat: {
      baseUrl: 'https://venturebeat.com/category/business/',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 funding/investment articles. For each return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' }
      ]
    },
    eustartups: {
      baseUrl: 'https://www.eu-startups.com/category/funding/',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 funding articles. For each return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' },
        { type: 'scroll', goal: 'Scroll down once, then extract 7 funding articles. Return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' }
      ]
    },
    sifted: {
      baseUrl: 'https://sifted.eu/sector/funding/',
      strategies: [
        { type: 'direct', goal: 'Extract the first 7 funding articles. For each return: company_name, funding_amount, round_type, investors, date, url, description. JSON array with key "funding".' }
      ]
    }
  };

  try {
    const results = await Promise.allSettled(
      Object.entries(sourceConfigs).map(async ([name, config]) => {
        const data = await adaptiveParallelScrape(config, MINO_API_KEY, name);
        return { source: name, ...data };
      })
    );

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
        sourceStats.push({ source: sourceName, deals: deals.length, success: true });
      } else {
        sourceStats.push({ source: sourceName, deals: 0, success: false });
      }
    });

    const uniqueDeals = deduplicateDeals(allDeals);
    const { vcMap, startupMap, totalFunding } = buildRelationshipMaps(uniqueDeals);

    // Save to Supabase cached_deals table
    if (supabase && process.env.SUPABASE_URL) {
      await saveToCachedDeals(uniqueDeals);
    }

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

// Get cached deals (fast endpoint for email function)
app.get('/api/deals', async (req, res) => {
  try {
    const { data, error } = await supabase
      .from('cached_deals')
      .select('*')
      .order('scraped_at', { ascending: false });

    if (error) throw error;

    return res.status(200).json({
      deals: data || [],
      count: data?.length || 0
    });
  } catch (error) {
    return res.status(500).json({ error: error.message });
  }
});

// Save deals to Supabase with upsert (no duplicates)
async function saveToCachedDeals(deals) {
  for (const deal of deals) {
    try {
      await supabase.from('cached_deals').upsert({
        company_name: deal.company_name,
        funding_amount: deal.funding_amount,
        funding_amount_raw: parseFundingAmount(deal.funding_amount),
        round_type: deal.round_type,
        investors: deal.investors_list || [],
        date: deal.date,
        url: deal.url,
        description: deal.description,
        source: deal.source,
        scraped_at: new Date().toISOString()
      }, {
        onConflict: 'company_name,source'
      });
    } catch (e) {
      console.log(`Failed to cache deal ${deal.company_name}:`, e.message);
    }
  }
  console.log(`Cached ${deals.length} deals to Supabase`);
}

function parseInvestors(investorsStr) {
  if (!investorsStr) return [];
  return investorsStr
    .split(/[,;]/)
    .map(inv => inv.trim())
    .filter(inv => inv.length > 2)
    .map(inv => inv.replace(/\(lead\)/gi, '').replace(/\(co-lead\)/gi, '').trim())
    .filter(inv => inv.toLowerCase() !== 'not specified');
}

function buildRelationshipMaps(deals) {
  const vcMap = {};
  const startupMap = {};
  let totalFunding = 0;

  deals.forEach(deal => {
    const startup = deal.company_name;
    const investors = deal.investors_list || [];
    const amount = parseFundingAmount(deal.funding_amount);
    
    totalFunding += amount;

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

    investors.forEach(investor => {
      if (!vcMap[investor]) {
        vcMap[investor] = {
          name: investor,
          totalInvested: 0,
          dealCount: 0,
          portfolio: []
        };
      }
      vcMap[investor].totalInvested += amount / investors.length;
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

  Object.keys(startupMap).forEach(key => {
    startupMap[key].investors = Array.from(startupMap[key].investors);
  });

  const sortedVCs = Object.values(vcMap).sort((a, b) => b.dealCount - a.dealCount);
  const sortedStartups = Object.values(startupMap).sort((a, b) => b.totalRaised - a.totalRaised);

  return { vcMap: sortedVCs, startupMap: sortedStartups, totalFunding };
}

function parseFundingAmount(str) {
  if (!str) return 0;
  const cleaned = str.replace(/[€$£]/g, '').trim();
  const match = cleaned.match(/([\d.]+)\s*(B|M|K|billion|million)?/i);
  if (!match) return 0;
  const num = parseFloat(match[1]);
  const unit = (match[2] || 'M').toUpperCase();
  if (unit === 'B' || unit.startsWith('B')) return num * 1000;
  if (unit === 'M' || unit.startsWith('M')) return num;
  if (unit === 'K') return num / 1000;
  return num;
}

function formatFunding(millions) {
  if (millions >= 1000) return `$${(millions / 1000).toFixed(1)}B`;
  return `$${millions.toFixed(0)}M`;
}

function deduplicateDeals(deals) {
  const seen = new Map();
  deals.forEach(deal => {
    const key = deal.company_name?.toLowerCase().trim();
    if (!key) return;
    if (!seen.has(key)) {
      seen.set(key, deal);
    } else {
      const existing = seen.get(key);
      if ((deal.investors_list?.length || 0) > (existing.investors_list?.length || 0)) {
        seen.set(key, deal);
      }
    }
  });
  return Array.from(seen.values());
}

async function adaptiveParallelScrape(config, apiKey, sourceName) {
  const { baseUrl, strategies } = config;

  const strategyPromises = strategies.map(async (strategy, index) => {
    const url = strategy.urlSuffix ? baseUrl + strategy.urlSuffix : baseUrl;
    try {
      const result = await callMinoAPI({ url, goal: strategy.goal }, apiKey);
      return { success: true, strategy: strategy.type, data: result, index };
    } catch (error) {
      return { success: false, strategy: strategy.type, error: error.message, index };
    }
  });

  const results = await Promise.all(strategyPromises);
  const successfulResults = results.filter(r => r.success && r.data);
  
  const allData = [];
  for (const result of successfulResults) {
    const extracted = extractDataFromResult(result.data);
    if (extracted.length > 0) allData.push(...extracted);
  }

  return {
    data: deduplicateByField(allData, 'company_name'),
    totalItems: allData.length,
    strategiesSucceeded: successfulResults.length
  };
}

function extractDataFromResult(result) {
  if (!result) return [];
  if (Array.isArray(result)) return result;
  if (typeof result === 'object') {
    const dataKeys = ['funding', 'deals', 'data', 'results', 'articles'];
    for (const key of dataKeys) {
      if (result[key] && Array.isArray(result[key])) return result[key];
    }
    if (result.resultJson) return extractDataFromResult(result.resultJson);
  }
  return [];
}

function deduplicateByField(items, field) {
  const seen = new Set();
  return items.filter(item => {
    const key = (item[field] || '').toLowerCase().trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

async function callMinoAPI(config, apiKey) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 180000);

  try {
    const response = await fetch('https://mino.ai/v1/automation/run-sse', {
      method: 'POST',
      headers: { 'X-API-Key': apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({ url: config.url, goal: config.goal }),
      signal: controller.signal
    });

    clearTimeout(timeout);
    if (!response.ok) throw new Error(`Mino API error: ${response.status}`);

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let finalData = null;

    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = decoder.decode(value, { stream: true });
      for (const line of chunk.split('\n')) {
        if (line.startsWith('data: ')) {
          try {
            const event = JSON.parse(line.slice(6));
            if (event.type === 'COMPLETE' && event.resultJson) {
              finalData = event.resultJson;
            }
          } catch (e) {}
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
