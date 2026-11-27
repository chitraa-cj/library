/**
 * GET /i18n/:locale.json — machine translations of the site's own content (grantha
 * names, hierarchy titles, introductions, acharya bios, mutts, page text, UI labels).
 *
 * Written by the CMS (`npm run hermex:site-content`, or the portal's "Translate
 * everything missing" queue) into the `site_translations` table of the CMS database
 * (ekatmadham), so a new translation is live without a Varidhi deploy. The client
 * (client/src/lib/site-translations.ts) fetches one locale only when a reader picks it.
 */
import type { Express } from "express";
import { getPool } from "./acharyas";

const SQL = "select kind, source, translation from site_translations where locale = $1";

export function registerSiteTranslationRoutes(app: Express): void {
  app.get("/i18n/:file", async (req, res) => {
    const m = /^([a-z]{2,3})\.json$/.exec(req.params.file);
    if (!m) return res.status(404).json({ message: "Not found." });
    const out: { ui: Record<string, string>; text: Record<string, string> } = { ui: {}, text: {} };
    try {
      const { rows } = await getPool().query(SQL, [m[1]]);
      for (const r of rows) {
        if (r.kind === "ui" || r.kind === "text") out[r.kind as "ui" | "text"][r.source] = r.translation;
      }
    } catch (err) {
      // No table yet (nothing translated) or the CMS DB is unreachable: the site stays English.
      const message = err instanceof Error ? err.message : String(err);
      if (!/does not exist/.test(message)) console.error("[site-translations] read failed:", message);
    }
    res.setHeader("Cache-Control", "public, max-age=300");
    res.json(out);
  });
}
