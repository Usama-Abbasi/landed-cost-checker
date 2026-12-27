import { test } from "node:test";
import assert from "node:assert/strict";
import { PricemendClient } from "../src/pricemend.js";
import { LandedCostService, normalizeDuty } from "../src/landed.js";
import { TtlCache } from "../src/cache.js";

// Response shapes captured from the live Pricemend API (trimmed).
const US = {
  hts_code: "8518.30.20.00",
  description: "Headphones",
  customs_value_usd: 100,
  regular_duty: { column: "general", rate_text: "Free", amount: 0 },
  additional: [{ heading: "9903.05.31", program: "Section 301 country duty", rate_pct: 12.5, amount: 12.5 }],
  total_duty: 12.5,
  effective_rate_pct: 12.5,
  fees: { merchandise_processing_fee: 2.77, harbor_maintenance_fee: 0.13 },
  total_with_fees: 15.4,
};
const GB = {
  destination: "GB", market_name: "United Kingdom", commodity_code: null, currency: "GBP", customs_value: 80,
  duty: { rate_text: "0%", kind: "third-country (MFN) duty", amount: 0 }, additional: [],
  total_duty: 0, effective_rate_pct: 0, import_tax: { name: "import VAT", rate_pct: 20, amount: 16 }, total_with_tax: 16,
};
const EU_CHOICES = {
  destination: "DE", market: "EU", origin: "VN", complete: false, currency: "EUR",
  needs: ["16 European Union lines sit under 640399 with different duties. Send one of the codes in choices."],
  choices: [{ code: "6403990510", description: "Hand-made", third_country_duty: "8.00 %" }],
};
const RECALL = {
  recalled: false, best_match: "possible",
  resale: { verdict: "verify", why: "Only the product words match." },
  recalls: [{ id: "cpsc:26052", source: "cpsc", title: "Modera Recalls Pack N Play Mattresses", url: "https://www.cpsc.gov/x" }],
};

test("US duty: Section 301 and fees are added to the landed cost", () => {
  const m = normalizeDuty("US", 100, US);
  assert.equal(m.currency, "USD");
  assert.equal(m.total_duty, 12.5);
  assert.equal(m.fees, 2.9);
  assert.equal(m.landed_cost, 115.4);
  assert.equal(m.extra_duties[0].program, "Section 301 country duty");
});

test("UK duty: import VAT counts toward landed cost", () => {
  const m = normalizeDuty("GB", 80, GB);
  assert.equal(m.landed_cost, 96);
  assert.equal(m.import_tax?.rate_pct, 20);
});

test("EU answer that needs a more specific line is surfaced as a choice, not a cost", () => {
  const m = normalizeDuty("DE", 60, EU_CHOICES);
  assert.ok(m.needs_choice);
  assert.equal(m.needs_choice![0].code, "6403990510");
  assert.equal(m.landed_cost, 0);
});

function fakeFetch(log: string[]) {
  return (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    log.push(`${new URL(url).pathname} ${body.destination ?? ""}`.trim());
    const auth = (init?.headers as Record<string, string>)?.Authorization;
    assert.equal(auth, "Bearer test-key");
    const payload = url.includes("/recalls/") ? RECALL : body.destination === "GB" ? GB : US;
    return new Response(JSON.stringify(payload), { status: 200, headers: { "Content-Type": "application/json" } });
  }) as typeof fetch;
}

test("service runs duty and recall lookups in parallel and caches repeats", async () => {
  const log: string[] = [];
  const svc = new LandedCostService(new PricemendClient("test-key", "https://pricemend.test", fakeFetch(log)));
  const input = {
    hts_code: "8518.30.20.00", origin: "CN", parcel: false,
    destinations: [{ code: "US", value: 100 }, { code: "GB", value: 80 }],
    product: { title: "baby crib" },
  };
  const first = await svc.check(input);
  assert.equal(first.api_calls, 3);
  assert.equal(first.markets.length, 2);
  assert.equal(first.recall?.resale?.verdict, "verify");
  assert.ok(log.includes("/v1/tariff/duty US"));

  const second = await svc.check(input);
  assert.equal(second.api_calls, 0, "second identical check should be served from cache");
  assert.ok(second.markets.every((m) => m.cached));
});

test("an API error in one market does not sink the others", async () => {
  const f = (async (url: string, init?: RequestInit) => {
    const body = init?.body ? JSON.parse(String(init.body)) : {};
    if (body.destination === "GB") return new Response("rate limited", { status: 429 });
    return new Response(JSON.stringify(US), { status: 200 });
  }) as typeof fetch;
  const svc = new LandedCostService(new PricemendClient("k", "https://pricemend.test", f));
  const out = await svc.check({ hts_code: "8518302000", origin: "CN", parcel: false, destinations: [{ code: "US", value: 100 }, { code: "GB", value: 80 }] });
  assert.equal(out.markets.length, 1);
  assert.match(out.errors[0].message, /429/);
});

test("cache expires entries after the TTL", () => {
  let now = 0;
  const c = new TtlCache<number>(1000, 10, () => now);
  c.set("a", 1);
  assert.equal(c.get("a"), 1);
  now = 1001;
  assert.equal(c.get("a"), undefined);
});

test("a 404 from Pricemend becomes a clear message telling the user what to do", async () => {
  const f = (async () => new Response('{"detail":"No HTS line"}', { status: 404 })) as typeof fetch;
  const svc = new LandedCostService(new PricemendClient("k", "https://pricemend.test", f));
  const out = await svc.check({ hts_code: "6403990000", origin: "VN", parcel: false, destinations: [{ code: "US", value: 60 }] });
  assert.match(out.errors[0].message, /No US HTS tariff line for 6403990000/);
});

test("markets that need a line choice still get a readable name", () => {
  assert.equal(normalizeDuty("GB", 50, { choices: [{ code: "6403990590" }], needs: ["pick one"] }).market, "United Kingdom");
});
