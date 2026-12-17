/**
 * Server-side factory for the Multi-Customer Birthday Website SaaS Service.
 * Connects to Supabase PostgreSQL + Storage using SUPABASE_SERVICE_ROLE_KEY
 * when available or SUPABASE_ANON_KEY + SECURITY DEFINER RPCs cleanly.
 */
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isServerlessRuntime, loadLocalEnvOnce } from "./repositoryFactory.js";
import {
  MockSaasRepository,
  SAAS_STORAGE_BUCKET,
  SupabaseSaasRepository,
  resolveSupabaseSaasEnv,
} from "./saasRepository.js";
import { SaasService } from "./saasService.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let cachedSaasService = null;
let ephemeralDevAdminSecret = null;

export function resetCachedSaasServiceForTest() {
  cachedSaasService = null;
}

export function normalizeAdminSecretValue(raw) {
  return String(raw ?? "")
    .replace(/\r?\n/g, "")
    .trim();
}

export function getResolvedAdminSecret(env = process.env) {
  const configured = normalizeAdminSecretValue(env?.ADMIN_ACCESS_SECRET);
  if (configured.length > 0) {
    return configured;
  }
  if (isServerlessRuntime(env)) {
    return "";
  }
  if (!ephemeralDevAdminSecret) {
    ephemeralDevAdminSecret = `DEV-ADMIN-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
  }
  return ephemeralDevAdminSecret;
}

export function getSaasService({ rootDir = __dirname, persistenceDir = null, env = process.env, adminSecret = null } = {}) {
  if (env === process.env) {
    loadLocalEnvOnce(rootDir);
  }

  const serverless = isServerlessRuntime(env);
  const supaEnv = resolveSupabaseSaasEnv(env);

  if (serverless && !persistenceDir && !supaEnv.configured) {
    const err = new Error(
      "Supabase database configuration missing on server. Configure SUPABASE_URL and SUPABASE_ANON_KEY in Vercel Environment Variables."
    );
    err.statusCode = 503;
    err.code = "SUPABASE_CONFIG_MISSING";
    err.publicMessage = err.message;
    throw err;
  }

  if (cachedSaasService && env === process.env && adminSecret === null) {
    return cachedSaasService;
  }

  const repository =
    !persistenceDir && supaEnv.configured
      ? new SupabaseSaasRepository({
          supabaseUrl: supaEnv.supabaseUrl,
          apiKey: supaEnv.supabaseAnonKey,
          serviceRoleKey: supaEnv.serviceRoleKey,
          bucketName: SAAS_STORAGE_BUCKET,
        })
      : new MockSaasRepository({
          persistenceDir: persistenceDir || path.join(rootDir, ".mock-db"),
        });

  const secretResolver =
    adminSecret !== null
      ? () => normalizeAdminSecretValue(adminSecret)
      : env === process.env
        ? () => {
            loadLocalEnvOnce(rootDir);
            return getResolvedAdminSecret(process.env);
          }
        : () => getResolvedAdminSecret(env);

  const service = new SaasService(repository, {
    adminSecret: secretResolver,
  });

  if (env === process.env && adminSecret === null) {
    cachedSaasService = service;
  }
  return service;
}
