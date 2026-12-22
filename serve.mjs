import http from "node:http";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  getCustomizationService,
  readJsonBody,
  sendBinaryWithRange,
  sendJson,
} from "./repositoryFactory.js";
import { getSaasService } from "./saasFactory.js";
import {
  buildAdminSessionCookies,
  buildCustomerSessionCookies,
  extractAdminBearerOrCookieJwt,
  extractCustomerSessionToken,
  resolveProductionBaseUrl,
} from "./saasService.js";
import { checkRateLimit, getClientIp } from "./repositoryFactory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, process.env.SERVE_DIR || ".");
const PORT = Number(process.env.PORT || 4173);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".glb": "model/gltf-binary",
  ".gltf": "model/gltf+json",
  ".mp3": "audio/mpeg",
  ".mpeg": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".woff2": "font/woff2",
  ".json": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
};

export const defaultCustomizationService = getCustomizationService({ rootDir: ROOT_DIR });
export const defaultSaasService = getSaasService({ rootDir: ROOT_DIR });

export function createRequestHandler(
  service = defaultCustomizationService,
  { saasService = null } = {}
) {
  const activeSaas =
    saasService || (service === defaultCustomizationService ? defaultSaasService : null);
  return async function handleApiOrStaticRequest(req, res) {
    try {
      const method = (req.method || "GET").toUpperCase();
      const hostHeader = req.headers?.host || `127.0.0.1:${PORT}`;
      const baseUrl = `http://${hostHeader}`;
      const reqUrl = new URL(req.url || "/", baseUrl);
      let relPath = decodeURIComponent(reqUrl.pathname);

      // ── SaaS Admin License Console API ─────────────────────────────────────
      if (relPath === "/api/admin/licenses" || relPath === "/api/admin-licenses") {
        if (!activeSaas) return sendJson(res, 503, { ok: false, errors: ["SaaS service unavailable."] });
        const saasBaseUrl = resolveProductionBaseUrl(req);
        const action = (reqUrl.searchParams.get("action") || "").toLowerCase();
        if (method === "GET") {
          if (action === "config") {
            return sendJson(res, 200, { ok: true, ...activeSaas.getPublicAuthConfig() });
          }
          const auth = await activeSaas.authenticateAdminRequest(req);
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
            licenses = await activeSaas.adminListLicenses({ baseUrl: saasBaseUrl, adminJwt: auth.jwtToken || null });
          } catch (dbErr) {
            dbWarning = dbErr?.publicMessage || dbErr?.message || "Database error loading licenses.";
          }
          const resHeaders = auth.method === "supabase" && auth.jwtToken && auth.source === "header"
            ? { "Set-Cookie": buildAdminSessionCookies({ req, token: activeSaas.adminSecret ? activeSaas.signAdminSession() : null, jwtToken: auth.jwtToken }) }
            : {};
          return sendJson(res, 200, { ok: true, authenticated: true, user: auth.user || null, licenses, dbWarning }, resHeaders);
        }
        if (method === "POST") {
          const body = await readJsonBody(req).catch(() => ({}));
          if (action === "login") {
            const rl = checkRateLimit(`admin-login:${getClientIp(req)}`, { maxRequests: 12, windowMs: 300_000 });
            if (!rl.allowed) {
              return sendJson(res, 429, {
                ok: false,
                errors: [`Too many admin login attempts. Wait ${rl.retryAfterSec}s before retrying.`],
              });
            }

            const { token: headerJwt } = extractAdminBearerOrCookieJwt(req);
            const jwtToken = String(body.accessToken || headerJwt || "").trim();
            if (jwtToken) {
              const check = await activeSaas.verifyAdminAccessToken(jwtToken);
              if (!check.ok) {
                return sendJson(
                  res,
                  check.status || 403,
                  { ok: false, code: check.code, errors: check.errors || ["Administrator authorization denied."] },
                  { "Set-Cookie": buildAdminSessionCookies({ req, clear: true }) }
                );
              }
              const hmacToken = activeSaas.adminSecret ? activeSaas.signAdminSession() : null;
              let licenses = [];
              let dbWarning = null;
              try {
                licenses = await activeSaas.adminListLicenses({ baseUrl: saasBaseUrl, adminJwt: jwtToken });
              } catch (dbErr) {
                dbWarning = dbErr?.publicMessage || dbErr?.message || "Database error loading licenses.";
              }
              return sendJson(
                res,
                200,
                { ok: true, authenticated: true, user: check.user, licenses, dbWarning },
                { "Set-Cookie": buildAdminSessionCookies({ req, token: hmacToken, jwtToken }) }
              );
            }

            const check = activeSaas.verifyAdminPasscode(body.secret ?? body.passcode ?? "");
            if (!check.configured) {
              return sendJson(res, 503, {
                ok: false,
                errors: ["Sign in with your Supabase Administrator email and password."],
              });
            }
            if (!check.ok) {
              return sendJson(res, 401, { ok: false, errors: ["Invalid administrator credentials."] });
            }
            const token = activeSaas.signAdminSession();
            let licenses = [];
            let dbWarning = null;
            try {
              licenses = await activeSaas.adminListLicenses({ baseUrl: saasBaseUrl });
            } catch (dbErr) {
              dbWarning = dbErr?.publicMessage || dbErr?.message || "Database error loading licenses.";
            }
            return sendJson(
              res,
              200,
              { ok: true, authenticated: true, licenses, dbWarning },
              { "Set-Cookie": buildAdminSessionCookies({ req, token }) }
            );
          }
          if (action === "logout") {
            return sendJson(
              res,
              200,
              { ok: true, authenticated: false },
              { "Set-Cookie": buildAdminSessionCookies({ req, clear: true }) }
            );
          }
          const auth = await activeSaas.authenticateAdminRequest(req);
          if (!auth.authenticated) {
            return sendJson(res, auth.status || 401, { ok: false, errors: auth.errors || ["Administrator authentication required."] });
          }
          if (action === "reissue") {
            const reissued = await activeSaas.adminReissueAccessCode({
              licenseId: body.licenseId,
              baseUrl: saasBaseUrl,
              adminJwt: auth.jwtToken || null,
            });
            return sendJson(res, reissued.status || (reissued.ok ? 200 : 400), reissued);
          }
          const created = await activeSaas.adminCreateLicense({
            customerName: body.customerName ?? body.customerLabel ?? "",
            maxGenerations: body.maxGenerations,
            clientRequestId: body.clientRequestId || "",
            baseUrl: saasBaseUrl,
            adminJwt: auth.jwtToken || null,
          });
          return sendJson(res, created.status || (created.ok ? 201 : 400), created);
        }
        if (method === "PATCH" || method === "PUT") {
          const auth = await activeSaas.authenticateAdminRequest(req);
          if (!auth.authenticated) {
            return sendJson(res, auth.status || 401, { ok: false, errors: auth.errors || ["Administrator authentication required."] });
          }
          const body = await readJsonBody(req).catch(() => ({}));
          if (String(body.action || "").toLowerCase() === "reissue") {
            const reissued = await activeSaas.adminReissueAccessCode({
              licenseId: body.licenseId,
              baseUrl: saasBaseUrl,
              adminJwt: auth.jwtToken || null,
            });
            return sendJson(res, reissued.status || (reissued.ok ? 200 : 400), reissued);
          }
          const updated = await activeSaas.adminSetLicenseStatus({
            licenseId: body.licenseId,
            activationStatus: body.activationStatus,
            adminJwt: auth.jwtToken || null,
          });
          return sendJson(res, updated.status || (updated.ok ? 200 : 400), updated);
        }
        return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
      }

      // ── SaaS Customer License Activation & Session Validation API ──────────
      if (relPath.startsWith("/api/license/") || relPath === "/api/license-session") {
        if (!activeSaas) return sendJson(res, 503, { ok: false, errors: ["SaaS service unavailable."] });
        const action =
          relPath === "/api/license-session"
            ? (reqUrl.searchParams.get("action") || "session").toLowerCase()
            : relPath.slice("/api/license/".length).split("/")[0].toLowerCase();

        if (method === "GET") {
          const requestedToken = reqUrl.searchParams.get("token") || null;
          const requestedLicenseId = reqUrl.searchParams.get("license") || null;
          const token = extractCustomerSessionToken(req);

          if (action === "websites") {
            const listRes = await activeSaas.listCustomerWebsites(token, {
              expectedUrlToken: requestedToken,
              expectedLicenseId: requestedLicenseId,
            });
            return sendJson(res, listRes.status || (listRes.ok ? 200 : 401), listRes);
          }

          const valid = await activeSaas.validateCustomerSession(token, {
            expectedUrlToken: requestedToken,
            expectedLicenseId: requestedLicenseId,
          });
          if (!valid) {
            let targetLicense = null;
            let lookupError = null;
            if (requestedToken || requestedLicenseId) {
              try {
                targetLicense = await activeSaas.lookupLicensePromptInfo({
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
            await activeSaas.logoutCustomerSession(extractCustomerSessionToken(req));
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
          const ip = getClientIp(req);
          const rl = checkRateLimit(`license-act:${ip}`, { maxRequests: 30, windowMs: 300_000 });
          if (!rl.allowed) {
            return sendJson(
              res,
              429,
              {
                ok: false,
                code: "ACCESS_LOCKED",
                retryAfterSec: rl.retryAfterSec,
                errors: [`Too many access code attempts. Please wait ${rl.retryAfterSec}s before retrying.`],
              },
              {
                "Cache-Control": "no-store, private",
                "Retry-After": String(rl.retryAfterSec || 60),
              }
            );
          }
          if (action === "recover") {
            const rec = await activeSaas.recoverSession({
              urlToken: body.urlToken || body.token || null,
              licenseId: body.licenseId || null,
              licenseCode: body.licenseCode,
              recoveryCode: body.recoveryCode,
              deviceLabel: body.deviceLabel || "Recovered Browser",
              userAgent: req.headers?.["user-agent"] || "",
            });
            if (!rec.ok) return sendJson(res, rec.status || 401, rec, { "Cache-Control": "no-store, private" });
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
                "Set-Cookie": buildCustomerSessionCookies({ req, sessionToken: rec.sessionToken }),
              }
            );
          }
          const act = await activeSaas.activateLicense({
            urlToken: body.urlToken || body.token || null,
            licenseId: body.licenseId || null,
            licenseCode: body.licenseCode,
            deviceLabel: body.deviceLabel || "Authorized Browser",
            userAgent: req.headers?.["user-agent"] || "",
            clientIp: ip,
          });
          if (!act.ok) {
            const errHeaders = {
              "Cache-Control": "no-store, private",
              ...(act.status === 429 && act.retryAfterSec ? { "Retry-After": String(act.retryAfterSec) } : {}),
            };
            return sendJson(res, act.status || 401, act, errHeaders);
          }
          return sendJson(
            res,
            200,
            {
              ok: true,
              authenticated: true,
              recoveryCode: act.recoveryCode,
              license: act.license,
              websites: act.websites,
            },
            {
              "Cache-Control": "no-store, private",
              "Set-Cookie": buildCustomerSessionCookies({ req, sessionToken: act.sessionToken }),
            }
          );
        }
        return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
      }

      // ── SaaS Atomic Website Generation API ─────────────────────────────────
      if ((relPath === "/api/websites/generate" || relPath === "/api/generate-website") && (method === "POST" || method === "PUT")) {
        if (!activeSaas) return sendJson(res, 503, { ok: false, errors: ["SaaS service unavailable."] });
        const token = extractCustomerSessionToken(req);
        const phase = (reqUrl.searchParams.get("phase") || "single").toLowerCase();
        if (phase === "direct-upload") {
          let rawBytes = null;
          if (Buffer.isBuffer(req.body)) {
            rawBytes = req.body;
          } else if (req.body instanceof Uint8Array) {
            rawBytes = Buffer.from(req.body);
          } else {
            const chunks = [];
            let total = 0;
            for await (const ch of req) {
              const b = Buffer.isBuffer(ch) ? ch : Buffer.from(ch);
              total += b.length;
              if (total > 26 * 1024 * 1024) {
                return sendJson(res, 413, { ok: false, errors: ["Uploaded media exceeds maximum 25 MB limit."] });
              }
              chunks.push(b);
            }
            rawBytes = Buffer.concat(chunks);
          }
          const uploadToken = String(reqUrl.searchParams.get("uploadToken") || "").trim();
          const expectedUrlToken = String(reqUrl.searchParams.get("token") || "").trim() || null;
          const r = await activeSaas.acceptDirectLocalUpload({
            sessionToken: token,
            expectedUrlToken,
            uploadToken,
            bytes: rawBytes,
            mimeType: req.headers?.["content-type"] || "application/octet-stream",
          });
          return sendJson(res, r.status || (r.ok ? 200 : 400), r);
        }
        if (method !== "POST") {
          return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
        }
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, err.statusCode || 400, {
            ok: false,
            errors: [err.statusCode === 413 ? "Uploaded file exceeds server request limit." : "Invalid JSON payload."],
          });
        }
        const expectedUrlToken = String(body.expectedUrlToken || reqUrl.searchParams.get("token") || "").trim() || null;
        if (phase === "begin") {
          const r = await activeSaas.beginChunkedGeneration({ sessionToken: token, expectedUrlToken, payload: body });
          return sendJson(res, r.status || (r.ok ? 200 : 400), r);
        }
        if (phase === "upload") {
          const r = await activeSaas.uploadChunkedMedia({ sessionToken: token, expectedUrlToken, websiteId: body.websiteId, item: body.item });
          return sendJson(res, r.status || (r.ok ? 200 : 400), r);
        }
        if (phase === "commit") {
          const r = await activeSaas.commitChunkedGeneration({
            sessionToken: token,
            expectedUrlToken,
            websiteId: body.websiteId,
            payload: body.payload,
            uploadedMedia: body.uploadedMedia || [],
            directUploads: body.directUploads || [],
            carryMedia: body.carryMedia || [],
          });
          return sendJson(res, r.status || (r.ok ? 201 : 400), r);
        }
        if (phase === "abort") {
          const r = await activeSaas.abortChunkedGeneration({ sessionToken: token, expectedUrlToken, websiteId: body.websiteId });
          return sendJson(res, 200, r);
        }
        const gen = await activeSaas.generateWebsite({ sessionToken: token, expectedUrlToken, payload: body });
        return sendJson(res, gen.status || (gen.ok ? 201 : 400), gen);
      }

      // ── Multi-Customer Creation API ───────────────────────────────────────
      if (relPath === "/api/customers" && method === "POST") {
        let body;
        try {
          body = await readJsonBody(req);
        } catch (err) {
          return sendJson(res, err.statusCode || 400, {
            ok: false,
            errors: [err.statusCode === 413 ? "Uploaded files exceed request size limit." : "Invalid JSON payload."],
          });
        }
        const result = await service.createCustomerWebsite(body, { baseUrl: "" });
        return sendJson(res, result.status || (result.ok ? 201 : 400), result);
      }

      if ((relPath.startsWith("/api/public/sites/") || relPath === "/api/public-site") && method === "GET") {
        const slug =
          relPath === "/api/public-site"
            ? reqUrl.searchParams.get("slug") || ""
            : relPath.slice("/api/public/sites/".length).split("/")[0];
        const saasPub = activeSaas ? await activeSaas.getPublishedSite(slug) : null;
        if (saasPub) return sendJson(res, 200, saasPub);
        const publicData = await service.getPublicWebsite(slug, { baseUrl: "" });
        if (!publicData) {
          return sendJson(res, 404, { ok: false, errors: ["Customer birthday site not found."] });
        }
        return sendJson(res, 200, publicData);
      }

      if (relPath === "/api/edit") {
        const rawToken = reqUrl.searchParams.get("token") || req.headers?.["x-edit-token"] || "";
        const expectedSlug = reqUrl.searchParams.get("slug") || null;

        if (method === "GET") {
          const editable = await service.getEditableWebsite(rawToken, {
            expectedSlug,
            baseUrl: "",
          });
          if (!editable) {
            return sendJson(res, 401, { ok: false, errors: ["Invalid or unauthorized secret edit token."] });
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
          const result = await service.updateCustomerWebsite(rawToken || body.token || "", body, {
            expectedSlug: expectedSlug || body.expectedSlug || null,
            baseUrl: "",
          });
          return sendJson(res, result.status || (result.ok ? 200 : 400), result);
        }
      }

      if ((relPath.startsWith("/api/media/") || relPath === "/api/media-asset") && method === "GET") {
        let slugOrId = "";
        let assetKey = "";
        if (relPath === "/api/media-asset") {
          slugOrId = reqUrl.searchParams.get("slug") || "";
          assetKey = reqUrl.searchParams.get("assetKey") || "";
        } else {
          const parts = relPath.slice("/api/media/".length).split("/");
          if (parts.length !== 2) {
            res.writeHead(404);
            res.end("Not Found");
            return;
          }
          [slugOrId, assetKey] = parts;
        }
        const saasMedia = activeSaas ? await activeSaas.getPublishedMediaAsset(slugOrId, assetKey) : null;
        if (saasMedia) {
          const mime = String(saasMedia.mimeType || "application/octet-stream");
          return sendBinaryWithRange(req, res, saasMedia.bytes, mime, mime.startsWith("audio/") || mime.startsWith("video/"));
        }
        const media = await service.getCustomerMediaAsset(slugOrId, assetKey);
        if (!media) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const mime = String(media.mimeType || "application/octet-stream");
        return sendBinaryWithRange(req, res, media.bytes, mime, mime.startsWith("audio/") || mime.startsWith("video/"));
      }

      // ── Friendly Clean Page & Asset Rewrites (Matching vercel.json) ────────
      let m;
      if (relPath === "/") {
        relPath = "/index.html";
      } else if ((m = /^\/website\/[^/]+\/world\.html\/?$/.exec(relPath)) || (m = /^\/site\/[^/]+\/world\.html\/?$/.exec(relPath))) {
        relPath = "/world.html";
      } else if ((m = /^\/(?:website|site)\/[^/]+\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if ((m = /^\/(?:website|site)\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if (/^\/(?:website|site)\/[a-zA-Z0-9_-]{3,80}\/?$/.test(relPath) || relPath === "/demo" || relPath === "/entry") {
        relPath = "/entry.html";
      } else if (/^\/customer\/[^/]+\/studio\/?$/.test(relPath)) {
        relPath = "/studio.html";
      } else if ((m = /^\/customer\/[^/]+\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if ((m = /^\/customer\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if (/^\/customer\/[^/]+\/?$/.test(relPath) || relPath === "/customer" || relPath === "/customer/") {
        relPath = "/customer.html";
      } else if ((m = /^\/edit\/[^/]+\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if ((m = /^\/edit\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if (/^\/edit\/[a-zA-Z0-9_-]{3,80}\/?$/.test(relPath)) {
        relPath = "/studio.html";
      } else if (relPath === "/review" || relPath === "/review/") {
        relPath = "/entry.html";
      } else if (relPath === "/review/world.html" || relPath === "/review/world.html/") {
        relPath = "/world.html";
      } else if ((m = /^\/review\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if (relPath === "/admin" || relPath === "/admin/") {
        relPath = "/admin.html";
      } else if (relPath === "/edit" || relPath === "/studio" || relPath === "/studio.html") {
        relPath = "/studio.html";
      }

      // ── Static File Resolution ────────────────────────────────────────────
      const safePath = path.normalize(path.join(ROOT_DIR, relPath));
      if (!safePath.startsWith(ROOT_DIR)) {
        res.writeHead(403);
        res.end("Forbidden");
        return;
      }

      const data = await fs.readFile(safePath);
      const ext = path.extname(safePath).toLowerCase();
      const contentType = MIME_TYPES[ext] || "application/octet-stream";
      const supportsRange = ext === ".mp4" || ext === ".mp3" || ext === ".mpeg" || ext === ".wav" || ext === ".ogg";
      sendBinaryWithRange(req, res, data, contentType, supportsRange);
    } catch (err) {
      if ((req.url || "").startsWith("/api/")) {
        const status = err?.code === "ENOENT" ? 404 : err?.statusCode || 500;
        if (status >= 500) {
          console.error("[serve:api]", req.url, err?.message || err);
        }
        return sendJson(res, status, {
          ok: false,
          code: err?.code === "ENOENT" ? "NOT_FOUND" : err?.code || "API_ERROR",
          errors: [err?.code === "ENOENT" ? "Not found." : err?.publicMessage || err?.message || "Internal API error."],
        });
      }
      res.writeHead(404);
      res.end("Not Found");
    }
  };
}

export const handleRequest = createRequestHandler(defaultCustomizationService);

export function createStaticServer(service = defaultCustomizationService) {
  return http.createServer(createRequestHandler(service));
}

const isEntryPoint = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isEntryPoint) {
  const server = createStaticServer();
  server.listen(PORT, "127.0.0.1", () => {
    console.log(`Serving Stage 01 & 02 at http://127.0.0.1:${PORT}`);
    if (!process.env.ADMIN_ACCESS_SECRET && defaultSaasService?.adminSecret) {
      console.log(`Local Dev Admin Console (/admin) Passcode: ${defaultSaasService.adminSecret}`);
    }
  });
}
