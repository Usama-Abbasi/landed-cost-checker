# Landed Cost & Recall Checker

A small tool for cross-border sellers, built on the [Pricemend API](https://pricemend.com/docs).

Before you list or ship a product abroad, it answers two questions in one screen:

1. **What does it really cost to land this product in each market?** You give it an HTS code, the country of origin and a customs value per market (US, UK, EU countries). It shows the base duty, extra duties such as Section 301, US entry fees (MPF/HMF), UK/EU import VAT, and the total landed cost, side by side. The cheapest market is highlighted.
2. **Is the product under an open recall?** It checks the product name or UPC against CPSC, FDA and NHTSA recalls, and gives a resale verdict with a link to the official notice.

## How it works

- **Express + TypeScript backend** (`src/server.ts`). The browser talks only to this server. The Pricemend key lives in an environment variable on the server and is never sent to the browser.
- **Typed API client** (`src/pricemend.ts`) for `POST /v1/tariff/duty`, `POST /v1/recalls/check` and `GET /v1/tariff/search`, with request timeouts and typed errors.
- **Normalisation** (`src/landed.ts`). The US, UK and EU answers have different shapes (`regular_duty` + `fees` for the US, `duty` + `import_tax` for the UK/EU), so they're mapped into one comparable `MarketResult`. When the EU or UK needs a more specific code than the US HTS code, Pricemend returns `choices`. The UI shows those as a picker and re-runs only that market.
- **Parallel lookups.** The duty calls for every market and the recall call run at the same time with `Promise.all`. A failure in one market (a 429, say) is reported and doesn't block the others.
- **TTL cache** (`src/cache.ts`). Identical lookups are served from memory (12 h for duty, 6 h for recalls), which saves calls on the free 200-call key. The UI shows how many real API calls each check made.
- **Input validation** with zod, so bad codes or values never reach the API.
- **Tests** (`test/landed.test.ts`, Node's built-in test runner) use response shapes captured from the live API: the US Section 301 + fees math, UK VAT, EU `choices` handling, caching, and partial-failure behaviour.

## Run it

Requires Node 20+.

```bash
npm install
export PRICEMEND_API_KEY=pm_live_...   # your own key from pricemend.com
npm start                              # http://localhost:3000
npm test
```

On Windows PowerShell: `$env:PRICEMEND_API_KEY="pm_live_..."; npm start`

## Try it

1. Type "bluetooth headphones" and click **Find code** to get the HTS code from Pricemend's search.
2. Keep China as origin, tick US, UK and Germany, and run the check.
3. The US line shows the 12.5% Section 301 duty plus entry fees. The UK and Germany add import VAT, and the cheapest market is highlighted.
4. The recall card flags similar recalled products, with a link to the official notice.

Estimates only: customs decides classification and duty at entry.
