import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PricemendClient, PricemendError } from "./pricemend.js";
import { CheckInput, LandedCostService } from "./landed.js";

export function createApp(service: LandedCostService, client: PricemendClient) {
  const app = express();
  app.use(express.json({ limit: "32kb" }));
  app.use(express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "public")));

  app.get("/api/health", (_req, res) => res.json({ ok: true, key_configured: Boolean(process.env.PRICEMEND_API_KEY) }));

  // HTS code lookup from a plain product description ("bluetooth headphones")
  app.get("/api/search", async (req, res) => {
    const q = String(req.query.q ?? "").trim();
    if (q.length < 2) return res.status(400).json({ error: "q is required" });
    try {
      const dest = String(req.query.destination ?? "US");
      // Tariff wording rarely matches shoppers' wording, so retry looser
      // queries (plural/singular, then the most specific single word) before giving up.
      const words = q.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
      const flip = (w: string) => (w.endsWith("s") ? w.slice(0, -1) : `${w}s`);
      const lastFlipped = [...words.slice(0, -1), flip(words[words.length - 1] ?? "")].join(" ");
      const attempts = [...new Set([q, lastFlipped, ...words.slice().reverse(), ...words.slice().reverse().map(flip)])].filter(Boolean).slice(0, 5);
      let results: Awaited<ReturnType<typeof client.search>>["results"] = [];
      let used = q;
      for (const a of attempts) {
        results = (await client.search(a, dest, 5)).results ?? [];
        used = a;
        if (results.length) break;
      }
      res.setHeader("X-Search-Query", used);
      res.json(results.map((r) => ({ hts_code: r.hts_code, description: r.full_description ?? r.description, general_rate: r.general_rate })));
    } catch (e) {
      const status = e instanceof PricemendError ? 502 : 500;
      res.status(status).json({ error: (e as Error).message });
    }
  });

  app.post("/api/check", async (req, res) => {
    const parsed = CheckInput.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: "invalid input", issues: parsed.error.issues });
    const t0 = Date.now();
    const result = await service.check(parsed.data);
    res.json({ ...result, ms: Date.now() - t0 });
  });

  return app;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1]);
if (isMain) {
  const key = process.env.PRICEMEND_API_KEY;
  if (!key) console.warn("PRICEMEND_API_KEY is not set: only Pricemend's open example data will work.");
  const client = new PricemendClient(key, process.env.PRICEMEND_BASE_URL ?? "https://pricemend.com");
  const app = createApp(new LandedCostService(client), client);
  const port = Number(process.env.PORT ?? 3000);
  app.listen(port, () => console.log(`Landed Cost Checker on http://localhost:${port}`));
}
