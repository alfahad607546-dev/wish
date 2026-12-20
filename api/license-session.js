import { checkRateLimit, getClientIp, readJsonBody, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";
import { buildCustomerSessionCookies, extractCustomerSessionToken } from "../saasService.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIp(req);
  const url = new URL(req.url || "/", "http://localhost");
  const pathAction = url.pathname.startsWith("/api/license/")
    ? url.pathname.slice("/api/license/".length).split("/")[0]
    : "";
  const action = (url.searchParams.get("action") || req.query?.action || pathAction || "session").toLowerCase();

  try {
    const service = getSaasService();

    if (method === "GET") {
      const requestedToken = (url.searchParams.get("token") || req.query?.token || "").trim() || null;
      const requestedLicenseId = (url.searchParams.get("license") || req.query?.license || "").trim() || null;
      const token = extractCustomerSessionToken(req);

      if (action === "websites") {
        const listRes = await service.listCustomerWebsites(token, {
          expectedUrlToken: requestedToken,
          expectedLicenseId: requestedLicenseId,
        });
        return sendJson(res, listRes.status || (listRes.ok ? 200 : 401), listRes);
      }

      const valid = await service.validateCustomerSession(token, {
        expectedUrlToken: requestedToken,
        expectedLicenseId: requestedLicenseId,
      });
      if (!valid) {
        let targetLicense = null;
        let lookupError = null;
        if (requestedToken || requestedLicenseId) {
          try {
            targetLicense = await service.lookupLicensePromptInfo({
              urlToken: requestedToken,
              licenseId: requestedLicenseId,
            });
          } catch (err) {
            lookupError = err?.publicMessage || err?.message || "License verification error.";
          }
        }
        return sendJson(
          res,
          200,
          { ok: true, authenticated: false, targetLicense, ...(lookupError ? { lookupError } : {}) },
          {
            "Cache-Control": "no-store, private",
            ...(token && !requestedToken && !requestedLicenseId
              ? { "Set-Cookie": buildCustomerSessionCookies({ req, clear: true }) }
              : {}),
          }
        );
      }
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          license: valid.license,
          websites: valid.websites,
          deviceLabel: valid.session?.deviceLabel || "Authorized Browser",
        },
        { "Cache-Control": "no-store, private" }
      );
    }

    if (method === "POST") {
      const body = await readJsonBody(req).catch(() => ({}));

      if (action === "logout") {
        const token = extractCustomerSessionToken(req);
        await service.logoutCustomerSession(token);
        return sendJson(
          res,
          200,
          { ok: true, authenticated: false },
          {
            "Cache-Control": "no-store, private",
            "Set-Cookie": buildCustomerSessionCookies({ req, clear: true }),
          }
        );
      }

      const failRl = checkRateLimit(`license-act:${ip}`, { maxRequests: 30, windowMs: 300_000 });
      if (!failRl.allowed) {
        return sendJson(
          res,
          429,
          {
            ok: false,
            code: "ACCESS_LOCKED",
            retryAfterSec: failRl.retryAfterSec,
            errors: [`Too many access code attempts. Please wait ${failRl.retryAfterSec}s before retrying.`],
          },
          {
            "Cache-Control": "no-store, private",
            "Retry-After": String(failRl.retryAfterSec || 60),
          }
        );
      }

      if (action === "recover") {
        const rec = await service.recoverSession({
          urlToken: body.urlToken || body.token || null,
          licenseId: body.licenseId || null,
          licenseCode: body.licenseCode,
          recoveryCode: body.recoveryCode,
          deviceLabel: body.deviceLabel || "Recovered Browser",
          userAgent: req.headers?.["user-agent"] || "",
        });
        if (!rec.ok) {
          return sendJson(res, rec.status || 401, rec, { "Cache-Control": "no-store, private" });
        }
        const cookies = buildCustomerSessionCookies({ req, sessionToken: rec.sessionToken });
        return sendJson(
          res,
          200,
          {
            ok: true,
            authenticated: true,
            recoveryCode: rec.recoveryCode,
            license: rec.license,
            websites: rec.websites,
          },
          {
            "Cache-Control": "no-store, private",
            "Set-Cookie": cookies,
          }
        );
      }

      const activated = await service.activateLicense({
        urlToken: body.urlToken || body.token || null,
        licenseId: body.licenseId || null,
        licenseCode: body.licenseCode,
        deviceLabel: body.deviceLabel || "Authorized Browser",
        userAgent: req.headers?.["user-agent"] || "",
        clientIp: ip,
      });
      if (!activated.ok) {
        const errHeaders = {
          "Cache-Control": "no-store, private",
          ...(activated.status === 429 && activated.retryAfterSec
            ? { "Retry-After": String(activated.retryAfterSec) }
            : {}),
        };
        return sendJson(res, activated.status || 401, activated, errHeaders);
      }
      const cookies = buildCustomerSessionCookies({ req, sessionToken: activated.sessionToken });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          recoveryCode: activated.recoveryCode,
          license: activated.license,
          websites: activated.websites,
        },
        {
          "Cache-Control": "no-store, private",
          "Set-Cookie": cookies,
        }
      );
    }

    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  } catch (err) {
    console.error("License session API failed:", err?.message || err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || err?.message || "License verification error."],
    });
  }
}
