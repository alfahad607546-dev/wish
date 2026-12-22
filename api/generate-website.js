import { checkRateLimit, getClientIp, readJsonBody, sendJson } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";
import { extractCustomerSessionToken } from "../saasService.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  if (method !== "POST" && method !== "PUT") {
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

    if (phase === "direct-upload") {
      if (method !== "PUT" && method !== "POST") {
        return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
      }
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
      const uploadToken = String(url.searchParams.get("uploadToken") || req.query?.uploadToken || "").trim();
      const expectedUrlToken = String(url.searchParams.get("token") || req.query?.token || "").trim() || null;
      const r = await service.acceptDirectLocalUpload({
        sessionToken,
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
        directUploads: body.directUploads || [],
        carryMedia: body.carryMedia || [],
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
