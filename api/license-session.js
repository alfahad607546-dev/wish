import { checkRateLimit, getClientIp, readJsonBody, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";
import { buildCustomerSessionCookies, extractCustomerSessionToken } from "../saasService.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const ip = getClientIp(req);
  const url = new URL(req.url || "/", "http://localhost");
  const action = (url.searchParams.get("action") || req.query?.action || "session").toLowerCase();

  try {
    const service = getSaasService();

    if (method === "GET") {
      const requestedToken = (url.searchParams.get("token") || req.query?.token || "").trim() || null;
      const requestedLicenseId = (url.searchParams.get("license") || req.query?.license || "").trim() || null;
      const token = extractCustomerSessionToken(req);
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
          token ? { "Set-Cookie": buildCustomerSessionCookies({ req, clear: true }) } : {}
        );
      }
      return sendJson(res, 200, {
        ok: true,
        authenticated: true,
        activeDeviceCount: valid.license?.activeDevicesCount ?? 1,
        maxDevices: valid.license?.maxDevices ?? 2,
        license: valid.license,
        websites: valid.websites,
        deviceLabel: valid.session?.deviceLabel || "Authorized Browser",
      });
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
          { "Set-Cookie": buildCustomerSessionCookies({ req, clear: true }) }
        );
      }

      const failRl = checkRateLimit(`license-act:${ip}`, { maxRequests: 15, windowMs: 300_000 });
      if (!failRl.allowed) {
        return sendJson(res, 429, {
          ok: false,
          errors: [`Too many access code attempts. Please wait ${failRl.retryAfterSec}s before retrying.`],
        });
      }

      const existingSessionToken = extractCustomerSessionToken(req);

      if (action === "recover") {
        const rec = await service.recoverSession({
          urlToken: body.urlToken || body.token || null,
          licenseId: body.licenseId || null,
          existingSessionToken,
          licenseCode: body.licenseCode,
          recoveryCode: body.recoveryCode,
          deviceLabel: body.deviceLabel || "Recovered Browser",
          userAgent: req.headers?.["user-agent"] || "",
        });
        if (!rec.ok) return sendJson(res, rec.status || 401, rec);
        const cookies = buildCustomerSessionCookies({ req, sessionToken: rec.sessionToken });
        return sendJson(
          res,
          200,
          {
            ok: true,
            authenticated: true,
            recoveryCode: rec.recoveryCode,
            activeDeviceCount: rec.activeDeviceCount,
            maxDevices: rec.maxDevices,
            license: rec.license,
            websites: rec.websites,
          },
          { "Set-Cookie": cookies }
        );
      }

      const activated = await service.activateLicense({
        urlToken: body.urlToken || body.token || null,
        licenseId: body.licenseId || null,
        existingSessionToken,
        licenseCode: body.licenseCode,
        deviceLabel: body.deviceLabel || "Authorized Browser",
        userAgent: req.headers?.["user-agent"] || "",
      });
      if (!activated.ok) return sendJson(res, activated.status || 401, activated);
      const cookies = buildCustomerSessionCookies({ req, sessionToken: activated.sessionToken });
      return sendJson(
        res,
        200,
        {
          ok: true,
          authenticated: true,
          recoveryCode: activated.recoveryCode,
          activeDeviceCount: activated.activeDeviceCount,
          maxDevices: activated.maxDevices,
          license: activated.license,
          websites: activated.websites,
        },
        { "Set-Cookie": cookies }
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
