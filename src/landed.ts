// Turns Pricemend's per-market duty answers into one comparable shape,
// and runs the duty and recall lookups for a product in parallel.

import { z } from "zod";
import { PricemendError } from "./pricemend.js";
import type { DutyResponse, PricemendClient, RecallResponse, TariffChoice } from "./pricemend.js";
import { TtlCache } from "./cache.js";

export const CURRENCY: Record<string, string> = { US: "USD", GB: "GBP" };
export const MARKET_NAMES: Record<string, string> = { US: "United States", GB: "United Kingdom", DE: "European Union", FR: "European Union", NL: "European Union" };
export const currencyFor = (dest: string) => CURRENCY[dest] ?? "EUR";

export const CheckInput = z.object({
  hts_code: z.string().trim().regex(/^[0-9.]{4,14}$/, "HTS code: 4 to 10 digits, dots allowed"),
  origin: z.string().trim().min(2).max(56),
  // value per destination, in that destination's currency
  destinations: z
    .array(z.object({ code: z.string().trim().toUpperCase().regex(/^[A-Z]{2}$/), value: z.number().positive().max(10_000_000), hts_code: z.string().optional() }))
    .min(1)
    .max(6),
  parcel: z.boolean().default(false),
  product: z
    .object({ title: z.string().trim().max(200).optional(), upc: z.string().trim().max(20).optional(), brand: z.string().trim().max(80).optional() })
    .optional(),
});
export type CheckInput = z.infer<typeof CheckInput>;

export interface MarketResult {
  destination: string;
  market: string;
  currency: string;
  code_used: string;
  description: string | null;
  customs_value: number;
  base_duty: { rate: string | null; amount: number };
  extra_duties: Array<{ program: string; heading?: string; rate_pct?: number; amount: number }>;
  total_duty: number;
  fees: number;
  import_tax: { name: string; rate_pct: number; amount: number } | null;
  landed_cost: number; // customs value + duty + fees + import tax
  effective_rate_pct: number | null;
  needs_choice: TariffChoice[] | null; // EU/UK want a more specific line
  notes: string[];
  cached: boolean;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

export function normalizeDuty(dest: string, value: number, r: DutyResponse, cached = false, requestedCode = ""): MarketResult {
  const currency = r.currency ?? currencyFor(dest);
  const base = r.regular_duty ?? r.duty ?? { rate_text: null, amount: 0 };
  const extras = (r.additional ?? []).map((a) => ({
    program: a.program ?? a.heading ?? "Additional duty",
    heading: a.heading,
    rate_pct: a.rate_pct,
    amount: a.amount ?? 0,
  }));
  const fees = round2((r.fees?.merchandise_processing_fee ?? 0) + (r.fees?.harbor_maintenance_fee ?? 0));
  const tax = r.import_tax ? { name: r.import_tax.name, rate_pct: r.import_tax.rate_pct, amount: r.import_tax.amount } : null;
  const totalDuty = r.total_duty ?? round2(base.amount + extras.reduce((s, e) => s + e.amount, 0));
  const choices = r.choices && r.choices.length && r.total_duty === undefined ? r.choices : null;

  return {
    destination: dest,
    market: r.market_name ?? MARKET_NAMES[dest] ?? dest,
    currency,
    code_used: r.commodity_code ?? r.hts_code ?? requestedCode,
    description: r.description ?? null,
    customs_value: r.customs_value ?? r.customs_value_usd ?? value,
    base_duty: { rate: base.rate_text, amount: base.amount },
    extra_duties: extras,
    total_duty: totalDuty,
    fees,
    import_tax: tax,
    landed_cost: choices ? 0 : round2(value + totalDuty + fees + (tax?.amount ?? 0)),
    effective_rate_pct: r.effective_rate_pct ?? null,
    needs_choice: choices,
    notes: r.needs ?? [],
    cached,
  };
}

export interface CheckResult {
  markets: MarketResult[];
  recall: (RecallResponse & { cached: boolean }) | null;
  errors: Array<{ where: string; message: string }>;
  api_calls: number;
}

export class LandedCostService {
  private dutyCache = new TtlCache<DutyResponse>(12 * 60 * 60 * 1000);
  private recallCache = new TtlCache<RecallResponse>(6 * 60 * 60 * 1000);

  constructor(private client: PricemendClient) {}

  async check(input: CheckInput): Promise<CheckResult> {
    const errors: CheckResult["errors"] = [];
    let calls = 0;

    const dutyJobs = input.destinations.map(async (d) => {
      const code = (d.hts_code ?? input.hts_code).replace(/\./g, "");
      const req = { hts_code: code, origin: input.origin, destination: d.code, value: d.value, parcel: d.code === "US" ? undefined : input.parcel };
      const key = JSON.stringify(req);
      try {
        const { value, cached } = await this.dutyCache.getOrLoad(key, () => {
          calls++;
          return this.client.duty(req);
        });
        return normalizeDuty(d.code, d.value, value, cached, code);
      } catch (e) {
        const msg = e instanceof PricemendError && e.status === 404
          ? `No ${d.code === "US" ? "US HTS" : d.code} tariff line for ${code}. Use "Find code" to pick a valid one.`
          : (e as Error).message;
        errors.push({ where: `duty ${d.code}`, message: msg });
        return null;
      }
    });

    const p = input.product;
    const recallJob = (async () => {
      if (!p || (!p.title && !p.upc)) return null;
      const req = { title: p.title || undefined, upc: p.upc || undefined, brand: p.brand || undefined };
      try {
        const { value, cached } = await this.recallCache.getOrLoad(JSON.stringify(req), () => {
          calls++;
          return this.client.recalls(req);
        });
        return { ...value, cached };
      } catch (e) {
        errors.push({ where: "recalls", message: (e as Error).message });
        return null;
      }
    })();

    const [markets, recall] = await Promise.all([Promise.all(dutyJobs), recallJob]);
    return { markets: markets.filter((m): m is MarketResult => m !== null), recall, errors, api_calls: calls };
  }
}
