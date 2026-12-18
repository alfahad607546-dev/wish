import { checkRateLimit, getClientIp, isServerlessRuntime, readJsonBody, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";
import { buildAdminSessionCookies, extractAdminBearerOrCookieJwt, resolveProductionBaseUrl } from "../saasService.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIp(req);

  try {
    const service = getSaasService();
    const baseUrl = resolveProductionBaseUrl(req);
    const url = new URL(req.url || "/", "http://localhost");
    const action = (url.searchParams.get("action") || req.query?.action || "").toLowerCase();

    if (method === "GET") {
      if (action === "config") {
        return sendJson(res, 200, { ok: true, ...service.getPublicAuthConfig() });
      }
      const auth = await service.authenticateAdminRequest(req);
      if (!auth.authenticated) {
        return sendJson(
          res,
          200,
          { ok: true, authenticated: false, code: auth.code || null, error: auth.code === "ADMIN_ROLE_REQUIRED" ? auth.errors?.[0] : null },
          auth.clearCookies ? { "Set-Cookie": buildAdminSessionCookies({ req, clear: true }) } : {}
        );
      }
      let licenses = [];
      let dbWarning = null;
      try {
        licenses = await service.adminListLicenses({ baseUrl, adminJwt: auth.jwtToken || null });
      } catch (dbErr) {
        dbWarning = dbErr?.publicMessage || dbErr?.message || "Database error loading licenses.";
      }
      const resHeaders = auth.method === "supabase" && auth.jwtToken && auth.source === "header"
        ? { "Set-Cookie": buildAdminSessionCookies({ req, token: service.adminSecret ? service.signAdminSession() : null, jwtToken: auth.jwtToken }) }
        : {};
      return sendJson(res, 200, { ok: true, authenticated: true, user: auth.user || null, licenses, dbWarning }, resHeaders);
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

        const { token: headerJwt } = extractAdminBearerOrCookieJwt(req);
        const jwtToken = String(body.accessToken || headerJwt || "").trim();
        if (jwtToken) {
          const check = await service.verifyAdminAccessToken(jwtToken);
          if (!check.ok) {
            return sendJson(
              res,
              check.status || 403,
              { ok: false, code: check.code, errors: check.errors || ["Administrator authorization denied."] },
              { "Set-Cookie": buildAdminSessionCookies({ req, clear: true }) }
            );
          }
          const hmacToken = service.adminSecret ? service.signAdminSession() : null;
          const cookies = buildAdminSessionCookies({ req, token: hmacToken, jwtToken });
          let licenses = [];
          let dbWarning = null;
          try {
            licenses = await service.adminListLicenses({ baseUrl, adminJwt: jwtToken });
          } catch (dbErr) {
            dbWarning = dbErr?.publicMessage || dbErr?.message || "Database error loading licenses.";
          }
          return sendJson(
            res,
            200,
            { ok: true, authenticated: true, user: check.user, licenses, dbWarning },
            { "Set-Cookie": cookies }
          );
        }

        const check = service.verifyAdminPasscode(body.secret ?? body.passcode ?? "");
        if (!check.configured) {
          return sendJson(res, 503, {
            ok: false,
            errors: [
              isServerlessRuntime()
                ? "Sign in with your Supabase Administrator email and password."
                : "Admin authentication is not configured.",
            ],
          });
        }
        if (!check.ok) {
          return sendJson(res, 401, { ok: false, errors: ["Invalid administrator credentials."] });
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

      const auth = await service.authenticateAdminRequest(req);
      if (!auth.authenticated) {
        return sendJson(res, auth.status || 401, { ok: false, errors: auth.errors || ["Administrator authentication required."] });
      }

      if (action === "reissue") {
        const reissued = await service.adminReissueAccessCode({
          licenseId: body.licenseId,
          baseUrl,
          adminJwt: auth.jwtToken || null,
        });
        return sendJson(res, reissued.status || (reissued.ok ? 200 : 400), reissued);
      }
      if (action === "revoke-device" || action === "revoke_device") {
        const revoked = await service.adminRevokeDeviceSession({
          licenseId: body.licenseId,
          sessionId: body.sessionId,
          adminJwt: auth.jwtToken || null,
        });
        return sendJson(res, revoked.status || (revoked.ok ? 200 : 400), revoked);
      }

      const created = await service.adminCreateLicense({
        customerName: body.customerName ?? body.customerLabel ?? "",
        maxGenerations: body.maxGenerations,
        clientRequestId: body.clientRequestId || "",
        baseUrl,
        adminJwt: auth.jwtToken || null,
      });
      return sendJson(res, created.status || (created.ok ? 201 : 400), created);
    }

    if (method === "PATCH" || method === "PUT") {
      const auth = await service.authenticateAdminRequest(req);
      if (!auth.authenticated) {
        return sendJson(res, auth.status || 401, { ok: false, errors: auth.errors || ["Administrator authentication required."] });
      }
      const body = await readJsonBody(req);
      if (String(body.action || "").toLowerCase() === "reissue") {
        const reissued = await service.adminReissueAccessCode({
          licenseId: body.licenseId,
          baseUrl,
          adminJwt: auth.jwtToken || null,
        });
        return sendJson(res, reissued.status || (reissued.ok ? 200 : 400), reissued);
      }
      if (String(body.action || "").toLowerCase() === "revoke_device") {
        const revoked = await service.adminRevokeDeviceSession({
          licenseId: body.licenseId,
          sessionId: body.sessionId,
          adminJwt: auth.jwtToken || null,
        });
        return sendJson(res, revoked.status || (revoked.ok ? 200 : 400), revoked);
      }
      const updated = await service.adminSetLicenseStatus({
        licenseId: body.licenseId,
        activationStatus: body.activationStatus,
        adminJwt: auth.jwtToken || null,
      });
      return sendJson(res, updated.status || (updated.ok ? 200 : 400), updated);
    }

    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  } catch (err) {
    console.error("Admin license API failed:", err?.message || err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      code: err.code || "SERVER_ERROR",
      errors: [err.publicMessage || err?.message || "Administrator operation failed."],
    });
  }
}
