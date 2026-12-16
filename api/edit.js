import {
  checkRateLimit,
  getClientIp,
  getCustomizationService,
  readJsonBody,
  sendJson,
} from "../repositoryFactory.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIp(req);
  const rl = checkRateLimit(`edit:${ip}`, { maxRequests: 45, windowMs: 60_000 });
  if (!rl.allowed) {
    return sendJson(res, 429, {
      ok: false,
      errors: [`Too many edit attempts. Please wait ${rl.retryAfterSec}s before trying again.`],
    });
  }

  const url = new URL(req.url || "/", "http://localhost");
  const rawToken = url.searchParams.get("token") || req.query?.token || req.headers?.["x-edit-token"] || "";
  const expectedSlug = url.searchParams.get("slug") || req.query?.slug || null;

  try {
    const service = getCustomizationService();

    if (method === "GET") {
      const editable = await service.getEditableWebsite(rawToken, {
        expectedSlug,
        baseUrl: "",
      });
      if (!editable) {
        const failRl = checkRateLimit(`edit-fail:${ip}`, { maxRequests: 15, windowMs: 300_000 });
        if (!failRl.allowed) {
          return sendJson(res, 429, {
            ok: false,
            errors: [`Too many invalid edit token attempts. Please wait ${failRl.retryAfterSec}s.`],
          });
        }
        return sendJson(res, 401, {
          ok: false,
          errors: ["Invalid or unauthorized secret edit token."],
        });
      }
      return sendJson(res, 200, { ok: true, editableData: editable });
    }

    if (method === "PUT" || method === "PATCH" || method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, {
          ok: false,
          errors: [err.statusCode === 413 ? "Uploaded files exceed request size limit." : "Invalid JSON payload."],
        });
      }
      const tokenToUse = rawToken || body.token || "";
      const slugToUse = expectedSlug || body.expectedSlug || null;
      const result = await service.updateCustomerWebsite(tokenToUse, body, {
        expectedSlug: slugToUse,
        baseUrl: "",
      });
      if (result.status === 401) {
        const failRl = checkRateLimit(`edit-fail:${ip}`, { maxRequests: 15, windowMs: 300_000 });
        if (!failRl.allowed) {
          return sendJson(res, 429, {
            ok: false,
            errors: [`Too many invalid edit token attempts. Please wait ${failRl.retryAfterSec}s.`],
          });
        }
      }
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    }

    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  } catch (err) {
    console.error("Secret edit request failed:", err?.message || err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || "Failed to process edit request."],
    });
  }
}
