# Long Tail Radar

Risk screening for new and trending Solana pools. Built during the CoinGecko API x Superteam "Long Tail" hackathon (Analytics, Data & Media track).

**Live demo:** https://long-tail-radar-eight.vercel.app

New Solana pools appear every few seconds, and most of the long tail is thin, fresh and easy to get wrong. Long Tail Radar ranks them by how many warning signs they show, and states the reason for every point, so a reader can see what the number means instead of trusting a black box. It is a screening aid, not financial advice.

## How CoinGecko API is used
- `new_pools` and `trending_pools` for Solana (CoinGecko onchain / GeckoTerminal API) are the core data: liquidity, FDV, 24h volume, price change, buys and sells, pool age, DEX.
- With a key (`CG_KEY`), the app switches to `https://pro-api.coingecko.com/api/v3/onchain` and adds the `pools/megafilter` trending feed filtered by `no_honeypot`; honeypot flags feed into the score.
- Every score is derived from this data. "Data by CoinGecko API" is shown in the page footer.

## How Solana is used
For the top pools, the app reads the token mint straight from Solana JSON-RPC (`getAccountInfo` jsonParsed, `getTokenLargestAccounts`) and checks:
- whether the **mint authority** is still active (supply can be inflated),
- whether a **freeze authority** is set (holders can be frozen),
- how much of the supply the **top 10 holders** own.

These onchain facts add to the score and are shown as chips on each pool, with Solscan links.

## Scoring
Transparent rules, 0-100 (Lower, Medium, High). Examples: liquidity under $5k (+30), pool under 1 hour old (+10), volume over 50x liquidity (+10), sells at 2x buys (+10), price down 50%+ (+10), honeypot flag (+30), active mint authority (+25), freeze authority (+15), top-10 holders over 60% (+15). Each applied rule appears as a reason in the UI. Rules are in `score()` in `server.js`.

## Run locally
    node server.js                  # keyless public API
    CG_KEY=your_key node server.js  # with your CoinGecko key
    MOCK=1 node server.js           # offline demo data
Open http://localhost:3000. No dependencies, Node 18+.

Copy `.env.example` to `.env` and set `CG_KEY` (git-ignored). On Vercel, add `CG_KEY` as an environment variable. Never commit your API key.

## Screenshots
See `docs/` (add 2-4 screenshots here).

## Built during the hackathon
The whole project was built from 1 Dec 2026.
