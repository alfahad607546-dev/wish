import { checkRateLimit, getClientIp, readJsonBody, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";
import { extractCustomerSessionToken } from "../saasService.js";

export default async function handler(req, res) {
  if ((req.method || "GET").toUpperCase() !== "POST") {
    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  }
  const ip = getClientIp(req);
  const rl = checkRateLimit(`generate:${ip}`, { maxRequests: 60, windowMs: 300_000 });
  if (!rl.allowed) {
    return sendJson(res, 429, {
      ok: false,
      errors: [`Too many generation requests. Wait ${rl.retryAfterSec}s before trying again.`],
    });
  }

  try {
    const service = getSaasService();
    const sessionToken = extractCustomerSessionToken(req);
    const url = new URL(req.url || "/", "http://localhost");
    const phase = (url.searchParams.get("phase") || req.query?.phase || "single").toLowerCase();

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, {
        ok: false,
        errors: [err.statusCode === 413 ? "Uploaded file exceeds server request limit." : "Invalid JSON payload."],
      });
    }

    const expectedUrlToken =
      String(body.expectedUrlToken || url.searchParams.get("token") || req.query?.token || "").trim() || null;

    if (phase === "begin") {
      const r = await service.beginChunkedGeneration({ sessionToken, expectedUrlToken, payload: body });
      return sendJson(res, r.status || (r.ok ? 200 : 400), r);
    }
    if (phase === "upload") {
      const r = await service.uploadChunkedMedia({
        sessionToken,
        expectedUrlToken,
        websiteId: body.websiteId,
        item: body.item,
      });
      return sendJson(res, r.status || (r.ok ? 200 : 400), r);
    }
    if (phase === "commit") {
      const r = await service.commitChunkedGeneration({
        sessionToken,
        expectedUrlToken,
        websiteId: body.websiteId,
        payload: body.payload,
        uploadedMedia: body.uploadedMedia || [],
      });
      return sendJson(res, r.status || (r.ok ? 201 : 400), r);
    }
    if (phase === "abort") {
      const r = await service.abortChunkedGeneration({
        sessionToken,
        expectedUrlToken,
        websiteId: body.websiteId,
      });
      return sendJson(res, 200, r);
    }

    const generated = await service.generateWebsite({ sessionToken, expectedUrlToken, payload: body });
    return sendJson(res, generated.status || (generated.ok ? 201 : 400), generated);
  } catch (err) {
    console.error("Website generation API failed:", err?.message || err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || "Could not generate birthday website."],
    });
  }
}
