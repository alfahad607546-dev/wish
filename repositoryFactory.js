/**
 * Server-side repository factory, shared API HTTP helpers, and .env loader.
 * Chooses Supabase Postgres + Storage when SUPABASE_URL & SUPABASE_SERVICE_ROLE_KEY
 * are present, and falls back to dev-only MockCustomerRepository otherwise.
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockCustomerRepository } from "./customerRepository.js";
import { CustomizationService } from "./customizationService.js";
import { SupabaseCustomerRepository, isSupabaseConfigured } from "./supabaseRepository.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MAX_JSON_BODY_BYTES = 65 * 1024 * 1024;
let envLoaded = false;

export function loadLocalEnvOnce(rootDir = __dirname) {
  if (envLoaded) return;
  envLoaded = true;
  try {
    const envPath = path.join(rootDir, ".env");
    if (!fs.existsSync(envPath)) return;
    const raw = fs.readFileSync(envPath, "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq <= 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) {
        process.env[key] = val;
      }
    }
  } catch {
    // Ignore optional local .env read errors in serverless environments
  }
}

let cachedService = null;

export function isServerlessRuntime(env = process.env) {
  return Boolean(env?.VERCEL || env?.NOW_REGION || env?.AWS_LAMBDA_FUNCTION_NAME);
}

export function getCustomizationService({ rootDir = __dirname, persistenceDir = null, env = process.env } = {}) {
  loadLocalEnvOnce(rootDir);

  if (!isSupabaseConfigured(env) && isServerlessRuntime(env) && !persistenceDir) {
    const err = new Error(
      "Database configuration missing on server. Configure SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables."
    );
    err.statusCode = 503;
    err.publicMessage = err.message;
    throw err;
  }

  if (cachedService && env === process.env) return cachedService;

  const repository = isSupabaseConfigured(env)
    ? new SupabaseCustomerRepository({
        supabaseUrl: env.SUPABASE_URL,
        serviceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY,
        bucketName: env.SUPABASE_STORAGE_BUCKET || "birthday-media",
      })
    : new MockCustomerRepository({
        persistenceDir: persistenceDir || path.join(rootDir, ".mock-db"),
      });

  const service = new CustomizationService(repository);
  if (env === process.env) cachedService = service;
  return service;
}

export function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": String(Buffer.byteLength(body)),
  });
  res.end(body);
}

export async function readJsonBody(req) {
  if (req && req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") {
      return req.body.trim() ? JSON.parse(req.body) : {};
    }
    if (Buffer.isBuffer(req.body)) {
      const txt = req.body.toString("utf8").trim();
      return txt ? JSON.parse(txt) : {};
    }
    return req.body;
  }
  const chunks = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buf.length;
    if (total > MAX_JSON_BODY_BYTES) {
      const err = new Error("Payload too large");
      err.statusCode = 413;
      throw err;
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  return raw ? JSON.parse(raw) : {};
}

export function sendBinaryWithRange(req, res, data, contentType, supportsRange = false) {
  const rangeHeader = req.headers?.range;
  if (rangeHeader && supportsRange) {
    const match = /^bytes=(\d*)-(\d*)$/.exec(rangeHeader);
    if (match) {
      const start = match[1] ? Number(match[1]) : 0;
      const end = match[2] ? Math.min(Number(match[2]), data.length - 1) : data.length - 1;
      if (start >= 0 && start <= end && end < data.length) {
        res.writeHead(206, {
          "Content-Range": `bytes ${start}-${end}/${data.length}`,
          "Accept-Ranges": "bytes",
          "Content-Length": String(end - start + 1),
          "Content-Type": contentType,
          "Cache-Control": "public, max-age=31536000, immutable",
        });
        res.end(data.subarray(start, end + 1));
        return;
      }
    }
  }

  res.writeHead(200, {
    "Content-Type": contentType,
    "Content-Length": String(data.length),
    "Cache-Control": "public, max-age=31536000, immutable",
    ...(supportsRange ? { "Accept-Ranges": "bytes" } : {}),
  });
  res.end(data);
}
