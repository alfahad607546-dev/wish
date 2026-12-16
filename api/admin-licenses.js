import { checkRateLimit, getClientIp, isServerlessRuntime, readJsonBody, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";
import { buildAdminSessionCookies, resolveProductionBaseUrl } from "../saasService.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIp(req);

  try {
    const service = getSaasService();
    const baseUrl = resolveProductionBaseUrl(req);
    const url = new URL(req.url || "/", "http://localhost");
    const action = (url.searchParams.get("action") || req.query?.action || "").toLowerCase();

    if (method === "GET") {
      if (!service.verifyAdminRequest(req)) {
        return sendJson(res, 200, { ok: true, authenticated: false });
      }
      const licenses = await service.adminListLicenses({ baseUrl });
      return sendJson(res, 200, { ok: true, authenticated: true, licenses });
    }

    if (method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, { ok: false, errors: ["Invalid JSON payload."] });
      }

      if (action === "login") {
        const rl = checkRateLimit(`admin-login:${ip}`, { maxRequests: 12, windowMs: 300_000 });
        if (!rl.allowed) {
          return sendJson(res, 429, {
            ok: false,
            errors: [`Too many admin login attempts. Wait ${rl.retryAfterSec}s before retrying.`],
          });
        }
        const check = service.verifyAdminPasscode(body.secret ?? body.passcode ?? "");
        if (!check.configured) {
          return sendJson(res, 503, {
            ok: false,
            errors: [
              isServerlessRuntime()
                ? "ADMIN_ACCESS_SECRET is not configured in Vercel Environment Variables."
                : "Admin secret is not configured.",
            ],
          });
        }
        if (!check.ok) {
          return sendJson(res, 401, { ok: false, errors: ["Invalid administrator passcode."] });
        }
        const token = service.signAdminSession();
        const cookies = buildAdminSessionCookies({ req, token });
        let licenses = [];
        let dbWarning = null;
        try {
          licenses = await service.adminListLicenses({ baseUrl });
        } catch (dbErr) {
          dbWarning = dbErr?.publicMessage || dbErr?.message || "Database error loading licenses.";
        }
        return sendJson(res, 200, { ok: true, authenticated: true, licenses, dbWarning }, { "Set-Cookie": cookies });
      }

      if (action === "logout") {
        const clear = buildAdminSessionCookies({ req, clear: true });
        return sendJson(res, 200, { ok: true, authenticated: false }, { "Set-Cookie": clear });
      }

      if (!service.verifyAdminRequest(req)) {
        return sendJson(res, 401, { ok: false, errors: ["Administrator authentication required."] });
      }

      if (action === "reissue") {
        const reissued = await service.adminReissueAccessCode({
          licenseId: body.licenseId,
          baseUrl,
        });
        return sendJson(res, reissued.status || (reissued.ok ? 200 : 400), reissued);
      }

      const created = await service.adminCreateLicense({
        customerName: body.customerName ?? body.customerLabel ?? "",
        maxGenerations: body.maxGenerations,
        clientRequestId: body.clientRequestId || "",
        baseUrl,
      });
      return sendJson(res, created.status || (created.ok ? 201 : 400), created);
    }

    if (method === "PATCH" || method === "PUT") {
      if (!service.verifyAdminRequest(req)) {
        return sendJson(res, 401, { ok: false, errors: ["Administrator authentication required."] });
      }
      const body = await readJsonBody(req);
      if (String(body.action || "").toLowerCase() === "reissue") {
        const reissued = await service.adminReissueAccessCode({
          licenseId: body.licenseId,
          baseUrl,
        });
        return sendJson(res, reissued.status || (reissued.ok ? 200 : 400), reissued);
      }
      const updated = await service.adminSetLicenseStatus({
        licenseId: body.licenseId,
        activationStatus: body.activationStatus,
      });
      return sendJson(res, updated.status || (updated.ok ? 200 : 400), updated);
    }

    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  } catch (err) {
    console.error("Admin license API failed:", err?.message || err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || err?.message || "Administrator operation failed."],
    });
  }
}
