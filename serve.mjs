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

export function createRequestHandler(service = defaultCustomizationService) {
  return async function handleApiOrStaticRequest(req, res) {
    try {
      const method = (req.method || "GET").toUpperCase();
      const hostHeader = req.headers?.host || `127.0.0.1:${PORT}`;
      const baseUrl = `http://${hostHeader}`;
      const reqUrl = new URL(req.url || "/", baseUrl);
      let relPath = decodeURIComponent(reqUrl.pathname);

      // ── Multi-Customer API Routes ─────────────────────────────────────────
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
          const editable = await service.getEditableWebsite(rawToken, { expectedSlug, baseUrl: "" });
          if (!editable) {
            return sendJson(res, 401, { ok: false, errors: ["Invalid or missing secret edit token."] });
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
        const media = await service.getCustomerMediaAsset(slugOrId, assetKey);
        if (!media) {
          res.writeHead(404);
          res.end("Not Found");
          return;
        }
        const isAudio = String(media.mimeType || "").startsWith("audio/");
        return sendBinaryWithRange(req, res, media.bytes, media.mimeType || "application/octet-stream", isAudio);
      }

      // ── Friendly Clean Page & Asset Rewrites (Matching vercel.json) ────────
      let m;
      if (relPath === "/") {
        relPath = "/index.html";
      } else if ((m = /^\/site\/[^/]+\/world\.html$/.exec(relPath))) {
        relPath = "/world.html";
      } else if ((m = /^\/site\/[^/]+\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if ((m = /^\/site\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if (/^\/site\/[a-zA-Z0-9_-]{3,80}\/?$/.test(relPath) || relPath === "/demo" || relPath === "/entry") {
        relPath = "/entry.html";
      } else if ((m = /^\/edit\/[^/]+\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if ((m = /^\/edit\/([^/]+\.[^/]+)$/.exec(relPath))) {
        relPath = `/${m[1]}`;
      } else if (/^\/edit\/[a-zA-Z0-9_-]{3,80}\/?$/.test(relPath)) {
        relPath = "/index.html";
      } else if (relPath === "/edit" || relPath === "/studio" || relPath === "/studio.html") {
        relPath = "/index.html";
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
    } catch {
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
  });
}
