import {
  checkRateLimit,
  getClientIp,
  getCustomizationService,
  readJsonBody,
  sendJson,
} from "../repositoryFactory.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  if (method !== "POST") {
    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  }
  const rl = checkRateLimit(`create:${getClientIp(req)}`, { maxRequests: 30, windowMs: 300_000 });
  if (!rl.allowed) {
    return sendJson(res, 429, {
      ok: false,
      errors: [`Too many website creation requests. Please wait ${rl.retryAfterSec}s and try again.`],
    });
  }

  try {
    const service = getCustomizationService();

    let body;
    try {
      body = await readJsonBody(req);
    } catch (err) {
      return sendJson(res, err.statusCode || 400, {
        ok: false,
        errors: [err.statusCode === 413 ? "Uploaded files exceed request size limit." : "Invalid JSON payload."],
      });
    }

    const result = await service.createCustomerWebsite(body, {
      baseUrl: "",
    });
    return sendJson(res, result.status || (result.ok ? 201 : 400), result);
  } catch (err) {
    console.error("Create customer website failed:", err?.message || err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || "Could not save website configuration cleanly."],
    });
  }
}
