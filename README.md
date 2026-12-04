# Long Tail Radar

Risk screening for new and trending Solana pools. Built for the CoinGecko API x Superteam "Long Tail" hackathon (analytics track).

- **Data:** CoinGecko / GeckoTerminal onchain API (new pools, trending pools, optional keyed megafilter with honeypot checks).
- **On-chain checks, straight from Solana RPC:** mint authority, freeze authority, top-10 holder concentration.
- **Score:** transparent rules, every point has a visible reason in the UI. Not a black box, not advice.
- **Data by CoinGecko API** is shown on the page.

## Run locally
    node server.js            # keyless public API
    CG_KEY=your_key node server.js   # use your CoinGecko key (adds honeypot-filtered trending feed)
    MOCK=1 node server.js     # offline demo data
Open http://localhost:3000. No dependencies, Node 18+.

Never commit your API key. It is read from the CG_KEY environment variable only.

## API key
Create a file named `.env` next to `server.js` containing one line: `CG_KEY=your_key_here`. It is git-ignored. On Vercel, add `CG_KEY` as an environment variable instead.
