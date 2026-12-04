// Long Tail Radar - zero-dependency Node server.
// Scores new and trending Solana DEX pools for risk, using CoinGecko / GeckoTerminal onchain data
// plus direct Solana RPC checks (mint authority, freeze authority, holder concentration).
// Run: node server.js   (optional: CG_KEY=your_coingecko_key  MOCK=1 for offline fixture data)
const http = require('http');
const fs = require('fs');
const path = require('path');

// Optional local .env file (KEY=value per line). Never committed: it is listed in .gitignore.
try {
  for (const line of fs.readFileSync(path.join(__dirname, '.env'), 'utf8').split(/\r?\n/)) {
    const m = line.match(/^\s*([A-Z_][A-Z0-9_]*)\s*=\s*(.*?)\s*$/i);
    if (m && !(m[1] in process.env)) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
} catch (e) { /* no .env file: use real environment variables */ }

const PORT = process.env.PORT || 3000;
const CG_KEY = process.env.CG_KEY || '';
const MOCK = process.env.MOCK === '1';
const RPC = process.env.SOLANA_RPC || 'https://api.mainnet-beta.solana.com';
const BASE = CG_KEY ? 'https://pro-api.coingecko.com/api/v3/onchain' : 'https://api.geckoterminal.com/api/v2';
const HEADERS = CG_KEY ? { accept: 'application/json', 'x-cg-pro-api-key': CG_KEY } : { accept: 'application/json' };

const cache = new Map();
async function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.t < ttlMs) return hit.v;
  const v = await fn();
  cache.set(key, { t: Date.now(), v });
  return v;
}

async function getJson(url, opts) {
  const r = await fetch(url, opts);
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${new URL(url).host}`);
  return r.json();
}

const num = (x) => (x === null || x === undefined || x === '' ? null : Number(x));

// Turn one API pool object into a flat row.
function normalisePool(p, included, source) {
  const a = p.attributes || {};
  const baseRel = p.relationships && p.relationships.base_token && p.relationships.base_token.data;
  const dexRel = p.relationships && p.relationships.dex && p.relationships.dex.data;
  const baseId = baseRel ? baseRel.id : '';
  const mint = baseId.startsWith('solana_') ? baseId.slice(7) : baseId;
  const inc = (id) => (included || []).find((i) => i.id === id);
  const tok = inc(baseId);
  const dex = dexRel ? inc(dexRel.id) : null;
  const tx1 = (a.transactions && a.transactions.h1) || {};
  const tx24 = (a.transactions && a.transactions.h24) || {};
  return {
    pool: a.address,
    name: a.name,
    symbol: tok && tok.attributes ? tok.attributes.symbol : (a.name || '').split(' / ')[0],
    mint,
    dex: dex && dex.attributes ? dex.attributes.name : (dexRel ? dexRel.id : ''),
    created: a.pool_created_at,
    liquidity: num(a.reserve_in_usd),
    fdv: num(a.fdv_usd),
    price: num(a.base_token_price_usd),
    vol24: num(a.volume_usd && a.volume_usd.h24),
    vol1: num(a.volume_usd && a.volume_usd.h1),
    chg1: num(a.price_change_percentage && a.price_change_percentage.h1),
    chg24: num(a.price_change_percentage && a.price_change_percentage.h24),
    buys1: num(tx1.buys), sells1: num(tx1.sells),
    buys24: num(tx24.buys), sells24: num(tx24.sells),
    sources: [source],
  };
}

// Transparent rule-based score, 0 (calmer) to 100 (riskier). Every point has a stated reason.
function score(row, mintInfo) {
  const reasons = [];
  let s = 0;
  const add = (pts, why) => { s += pts; reasons.push(`+${pts} ${why}`); };
  const liq = row.liquidity;
  if (liq !== null) {
    if (liq < 5000) add(30, 'liquidity under $5k');
    else if (liq < 20000) add(15, 'liquidity under $20k');
  } else add(10, 'liquidity unknown');
  if (liq !== null && liq < 1000) add(10, 'liquidity under $1k (one small sell can empty it)');
  if (row.chg24 !== null && row.chg24 <= -50) add(10, `price down ${Math.abs(row.chg24).toFixed(0)}% in 24h`);
  if (row.vol24 !== null && row.vol24 < 100) add(5, 'almost no trading volume');
  if (row.buys1 !== null && row.sells1 !== null && row.buys1 + row.sells1 < 3) add(5, 'fewer than 3 trades in the last hour');
  if (row.honeypot === 'yes') add(30, 'flagged as a honeypot by CoinGecko (cannot sell)');
  if (row.sources.includes('trending')) reasons.push('info: currently trending');
  if (row.created) {
    const ageH = (Date.now() - new Date(row.created).getTime()) / 36e5;
    if (ageH < 1) add(10, 'pool younger than 1 hour');
    else if (ageH < 24) add(5, 'pool younger than 24 hours');
  }
  if (liq && row.vol24 && row.vol24 / liq > 50) add(10, 'volume is over 50x liquidity (hype or wash trading)');
  if (row.sells1 !== null && row.buys1 !== null && row.sells1 > 2 * Math.max(row.buys1, 1) && row.sells1 >= 10) add(10, 'sells outnumber buys 2 to 1 in the last hour');
  if (liq && row.fdv && row.fdv / liq > 500) add(15, 'valuation is over 500x liquidity');
  if (mintInfo && !mintInfo.error) {
    if (mintInfo.mintAuthority) add(25, 'mint authority still active (supply can be increased)');
    if (mintInfo.freezeAuthority) add(15, 'freeze authority set (accounts can be frozen)');
    if (mintInfo.top10Pct !== null && mintInfo.top10Pct > 60) add(15, `top 10 holders own ${mintInfo.top10Pct.toFixed(0)}%`);
  }
  s = Math.min(100, s);
  return { score: s, level: s >= 55 ? 'High' : s >= 30 ? 'Medium' : 'Lower', reasons };
}

async function rpc(method, params) {
  const r = await getJson(RPC, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
  if (r.error) throw new Error(r.error.message || 'RPC error');
  return r.result;
}

// Real on-chain checks straight from Solana.
async function mintInfo(mint) {
  return cached('mint:' + mint, 10 * 60 * 1000, async () => {
    if (MOCK) return fixtureMint(mint);
    try {
      const acc = await rpc('getAccountInfo', [mint, { encoding: 'jsonParsed' }]);
      const info = acc && acc.value && acc.value.data && acc.value.data.parsed && acc.value.data.parsed.info;
      if (!info) return { error: 'not a token mint' };
      const supply = Number(info.supply);
      let top10Pct = null, top1Pct = null;
      try {
        const big = await rpc('getTokenLargestAccounts', [mint]);
        const amts = (big.value || []).map((x) => Number(x.amount));
        if (supply > 0 && amts.length) {
          top1Pct = (amts[0] / supply) * 100;
          top10Pct = (amts.slice(0, 10).reduce((a, b) => a + b, 0) / supply) * 100;
        }
      } catch (e) { /* holder data is optional */ }
      return {
        mint, decimals: info.decimals, supply: info.supply,
        mintAuthority: info.mintAuthority || null,
        freezeAuthority: info.freezeAuthority || null,
        top1Pct, top10Pct,
      };
    } catch (e) { return { error: e.message }; }
  });
}

async function fetchPools() {
  return cached('pools', 60 * 1000, async () => {
    if (MOCK) return fixturePools();
    const q = 'include=base_token,dex&page=1';
    const [nw, tr] = await Promise.all([
      getJson(`${BASE}/networks/solana/new_pools?${q}`, { headers: HEADERS }),
      getJson(`${BASE}/networks/solana/trending_pools?${q}&duration=24h`, { headers: HEADERS }),
    ]);
    const rows = new Map();
    const feeds = [[nw, 'new'], [tr, 'trending']];
    if (CG_KEY) {
      try {
        const mf = await getJson(`${BASE}/pools/megafilter?page=1&networks=solana&sort=h6_trending&checks=no_honeypot&include=base_token,dex`, { headers: HEADERS });
        feeds.push([mf, 'trending']);
      } catch (e) { console.log('megafilter skipped:', e.message); }
    }
    for (const [res, src] of feeds) {
      for (const p of res.data || []) {
        const row = normalisePool(p, res.included, src);
        if (!row.pool) continue;
        if (rows.has(row.pool)) rows.get(row.pool).sources.push(src); else rows.set(row.pool, row);
      }
    }
    return [...rows.values()];
  });
}

// ---------- offline fixtures (MOCK=1), shaped like the real API ----------
function fixturePools() {
  const now = Date.now();
  const mk = (n, o) => Object.assign({ pool: 'P' + n, name: 'TOK' + n + ' / SOL', symbol: 'TOK' + n, mint: 'M' + n, dex: 'Raydium',
    created: new Date(now - o.ageH * 36e5).toISOString(), liquidity: o.liq, fdv: o.fdv, price: 0.001, vol24: o.vol, vol1: o.vol / 20,
    chg1: o.c1 || 0, chg24: o.c24 || 0, buys1: o.b, sells1: o.s, buys24: o.b * 10, sells24: o.s * 10, sources: [o.src || 'new'] }, {});
  return [
    mk(1, { ageH: 0.4, liq: 3200, fdv: 2400000, vol: 410000, b: 12, s: 40 }),
    mk(2, { ageH: 30, liq: 85000, fdv: 900000, vol: 140000, b: 90, s: 70, src: 'trending' }),
    mk(3, { ageH: 6, liq: 14000, fdv: 120000, vol: 52000, b: 40, s: 35 }),
    mk(4, { ageH: 300, liq: 640000, fdv: 4100000, vol: 880000, b: 210, s: 190, src: 'trending' }),
  ];
}
function fixtureMint(mint) {
  const m = { M1: { mintAuthority: 'Aa', freezeAuthority: 'Bb', top10Pct: 88, top1Pct: 41 },
    M2: { mintAuthority: null, freezeAuthority: null, top10Pct: 38, top1Pct: 9 },
    M3: { mintAuthority: null, freezeAuthority: 'Cc', top10Pct: 66, top1Pct: 22 },
    M4: { mintAuthority: null, freezeAuthority: null, top10Pct: 21, top1Pct: 5 } };
  return Object.assign({ mint, decimals: 6, supply: '1000000000' }, m[mint] || { mintAuthority: null, freezeAuthority: null, top10Pct: null, top1Pct: null });
}

// ---------- HTTP ----------
function send(res, code, body, type) {
  res.writeHead(code, { 'content-type': type || 'application/json', 'cache-control': 'no-store' });
  res.end(typeof body === 'string' ? body : JSON.stringify(body));
}

async function handler(req, res) {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/api/pools') {
      const rows = await fetchPools();
      // On-chain checks for the 12 most liquid-suspect pools keep RPC usage small.
      const withMint = await Promise.all(rows.map(async (r, i) => {
        const info = i < 12 ? await mintInfo(r.mint) : null;
        return Object.assign({}, r, { onchain: info }, score(r, info));
      }));
      withMint.sort((a, b) => b.score - a.score);
      return send(res, 200, { updated: new Date().toISOString(), mode: MOCK ? 'mock' : (CG_KEY ? 'coingecko-pro' : 'keyless'), pools: withMint });
    }
    if (url.pathname.startsWith('/api/mint/')) {
      const mint = decodeURIComponent(url.pathname.slice('/api/mint/'.length));
      if (!/^[A-Za-z0-9]{2,60}$/.test(mint)) return send(res, 400, { error: 'bad mint' });
      return send(res, 200, await mintInfo(mint));
    }
    if (url.pathname === '/' || url.pathname === '/index.html') {
      return send(res, 200, fs.readFileSync(path.join(__dirname, 'index.html'), 'utf8'), 'text/html; charset=utf-8');
    }
    send(res, 404, { error: 'not found' });
  } catch (e) {
    send(res, 502, { error: e.message });
  }
}
const server = http.createServer(handler);

if (require.main === module) server.listen(PORT, () => console.log(`Long Tail Radar on http://localhost:${PORT}  (${MOCK ? 'MOCK' : CG_KEY ? 'CoinGecko Pro key' : 'keyless public API'})`));
module.exports = { score, normalisePool, handler };
