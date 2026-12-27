// Thin, typed client for the parts of the Pricemend API this app uses.
// The API key stays on the server; the browser never sees it.

export interface DutyRequest {
  hts_code: string;
  origin: string;
  destination: string;
  value: number;
  parcel?: boolean;
}

export interface TariffChoice {
  code: string;
  description?: string;
  path?: string;
  third_country_duty?: string;
}

// Only the fields we read. Pricemend returns more.
export interface DutyResponse {
  destination?: string;
  market_name?: string;
  hts_code?: string;
  commodity_code?: string | null;
  description?: string | null;
  currency?: string;
  customs_value?: number;
  customs_value_usd?: number;
  regular_duty?: { rate_text: string | null; amount: number };
  duty?: { rate_text: string | null; kind?: string; amount: number };
  additional?: Array<{ program?: string; heading?: string; rate_pct?: number; amount?: number }>;
  total_duty?: number;
  effective_rate_pct?: number;
  fees?: { merchandise_processing_fee?: number; harbor_maintenance_fee?: number };
  total_with_fees?: number;
  import_tax?: { name: string; rate_pct: number; amount: number };
  total_with_tax?: number;
  choices?: TariffChoice[];
  needs?: string[];
  complete?: boolean;
  disclaimer?: string;
}

export interface RecallRequest {
  title?: string;
  upc?: string;
  brand?: string;
  model?: string;
}

export interface RecallResponse {
  recalled: boolean;
  best_match?: string;
  resale?: { verdict: string; why: string };
  recalls: Array<{
    id: string;
    source: string;
    recall_date?: string;
    title: string;
    hazards?: string[];
    remedies?: string[];
    url?: string;
    confidence?: string;
  }>;
}

export interface SearchResponse {
  results: Array<{ hts_code: string; description: string; full_description?: string; general_rate?: string }>;
}

export class PricemendError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

type FetchLike = typeof fetch;

export class PricemendClient {
  constructor(
    private apiKey: string | undefined,
    private baseUrl = "https://pricemend.com",
    private fetchImpl: FetchLike = fetch,
    private timeoutMs = 10_000,
  ) {}

  private async request<T>(path: string, init: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (this.apiKey) headers.Authorization = `Bearer ${this.apiKey}`;

    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      ...init,
      headers: { ...headers, ...(init.headers as Record<string, string> | undefined) },
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new PricemendError(`Pricemend ${path} returned ${res.status}: ${body.slice(0, 200)}`, res.status);
    }
    return (await res.json()) as T;
  }

  duty(req: DutyRequest) {
    return this.request<DutyResponse>("/v1/tariff/duty", { method: "POST", body: JSON.stringify(req) });
  }

  recalls(req: RecallRequest) {
    return this.request<RecallResponse>("/v1/recalls/check", { method: "POST", body: JSON.stringify(req) });
  }

  search(q: string, destination = "US", limit = 5) {
    const qs = new URLSearchParams({ q, destination, limit: String(limit) });
    return this.request<SearchResponse>(`/v1/tariff/search?${qs}`);
  }
}
