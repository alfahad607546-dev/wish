import { getCustomizationService, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";

export default async function handler(req, res) {
  if ((req.method || "GET").toUpperCase() !== "GET") {
    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  }
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const pathParts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    const rawSlug =
      url.searchParams.get("slug") ||
      req.query?.slug ||
      (pathParts[pathParts.length - 1] !== "public-site" ? pathParts[pathParts.length - 1] : "") ||
      "";
    const slug = decodeURIComponent(String(rawSlug || "").trim()).replace(/\/+$/, "");

    const saasService = getSaasService();
    const saasData = await saasService.getPublishedSite(slug);
    if (saasData) {
      return sendJson(res, 200, saasData);
    }

    const service = getCustomizationService();
    const publicData = await service.getPublicWebsite(slug, { baseUrl: "" });
    if (!publicData) {
      return sendJson(res, 404, { ok: false, errors: ["Customer birthday site not found."] });
    }
    return sendJson(res, 200, publicData);
  } catch (err) {
    console.error("Public site lookup failed:", err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || "Unable to load birthday site."],
    });
  }
}
