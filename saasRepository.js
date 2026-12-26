/**
 * Multi-Customer SaaS Repository Layer
 * Connects to Supabase PostgreSQL + private `customer-media` Storage whenever
 * SUPABASE_URL + (SUPABASE_SERVICE_ROLE_KEY or SUPABASE_ANON_KEY) are configured.
 * Uses MockSaasRepository in unit tests and offline dev when no Supabase config exists.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import https from "node:https";
import path from "node:path";
import { createClient } from "@supabase/supabase-js";
import { isSafeIdentifier } from "./mediaValidation.js";

export const SAAS_STORAGE_BUCKET = "customer-media";

function cleanEnvValue(raw) {
  const s = String(raw ?? "")
    .replace(/\r?\n/g, "")
    .trim();
  if ((s.startsWith('"') && s.endsWith('"')) || (s.startsWith("'") && s.endsWith("'"))) {
    return s.slice(1, -1).trim();
  }
  return s;
}

export function resolveSupabaseSaasEnv(env = process.env) {
  const supabaseUrl = cleanEnvValue(
    env?.SUPABASE_URL || env?.NEXT_PUBLIC_SUPABASE_URL || env?.PUBLIC_SUPABASE_URL || ""
  );
  const supabaseAnonKey = cleanEnvValue(
    env?.SUPABASE_ANON_KEY ||
      env?.NEXT_PUBLIC_SUPABASE_ANON_KEY ||
      env?.SUPABASE_PUBLISHABLE_KEY ||
      env?.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY ||
      ""
  );
  const serviceRoleKey = cleanEnvValue(env?.SUPABASE_SERVICE_ROLE_KEY || "");
  const hasUrl = /^https?:\/\//i.test(supabaseUrl);
  const hasService = serviceRoleKey.length >= 20;
  const hasAnon = supabaseAnonKey.length >= 20;
  return {
    configured: Boolean(hasUrl && (hasService || hasAnon)),
    supabaseUrl,
    supabaseAnonKey,
    serviceRoleKey,
  };
}

export function isSupabaseSaasConfigured(env = process.env) {
  return resolveSupabaseSaasEnv(env).configured;
}

export function buildSaasStoragePath(licenseId, websiteId, slotKey, ext = "") {
  const safeExt = /^[a-z0-9.]{0,10}$/i.test(ext) ? ext : "";
  return `${licenseId}/${websiteId}/${slotKey}${safeExt}`;
}

async function runWithKeyLock(lockMap, key, fn) {
  const lockKey = String(key || "default");
  const prev = lockMap.get(lockKey) || Promise.resolve();
  let release;
  const next = new Promise((resolve) => {
    release = resolve;
  });
  const queued = prev.then(() => next);
  lockMap.set(lockKey, queued);
  await prev.catch(() => {});
  try {
    return await fn();
  } finally {
    release();
    if (lockMap.get(lockKey) === queued) {
      lockMap.delete(lockKey);
    }
  }
}

export class MockSaasRepository {
  constructor({ persistenceDir = null, maxAttempts = 3, lockoutMs = 15 * 60 * 1000 } = {}) {
    this.persistenceDir = persistenceDir;
    this.maxAttempts = Math.max(1, Number(maxAttempts) || 3);
    this.lockoutMs = Math.max(100, Number(lockoutMs) || 15 * 60 * 1000);
    this.licensesById = new Map();
    this.licenseIdByUrlTokenHash = new Map();
    this.licenseIdByCodeHash = new Map();
    this.sessionsByTokenHash = new Map();
    this.websitesById = new Map();
    this.linkBySlug = new Map();
    this.linkByWebsiteId = new Map();
    this.reservations = new Map();
    this.mediaByKey = new Map();
    this.uploadGrants = new Map();
    this.attemptLimitsByScope = new Map();
    this._activationLocks = new Map();
    this._loaded = false;
  }

  async ensureLoaded() {
    if (this._loaded || !this.persistenceDir) {
      this._loaded = true;
      return;
    }
    this._loaded = true;
    try {
      const file = path.join(this.persistenceDir, "saas.json");
      const raw = await fs.readFile(file, "utf8");
      const parsed = JSON.parse(raw);
      for (const lic of parsed.licenses || []) {
        this.licensesById.set(lic.id, lic);
        if (lic.urlTokenHash) this.licenseIdByUrlTokenHash.set(lic.urlTokenHash, lic.id);
        this.licenseIdByCodeHash.set(lic.codeHash, lic.id);
      }
      for (const sess of parsed.sessions || []) {
        this.sessionsByTokenHash.set(sess.sessionTokenHash, sess);
      }
      for (const site of parsed.websites || []) {
        this.websitesById.set(site.id, site);
      }
      for (const link of parsed.links || []) {
        this.linkBySlug.set(link.publicSlug, link);
        this.linkByWebsiteId.set(link.websiteId, link);
      }
      for (const m of parsed.media || []) {
        this.mediaByKey.set(`${m.websiteId}/${m.slotKey}`, { meta: m, bytes: null });
      }
      for (const lim of parsed.attemptLimits || []) {
        if (lim?.scopeKey) {
          this.attemptLimitsByScope.set(lim.scopeKey, {
            failedAttempts: Number(lim.failedAttempts || 0),
            lastFailedAt: lim.lastFailedAt || null,
            lockedUntil: lim.lockedUntil || null,
          });
        }
      }
    } catch {
      // Fresh empty mock repository
    }
  }

  async _persist() {
    if (!this.persistenceDir) return;
    if (Boolean(process.env?.VERCEL || process.env?.VERCEL_ENV || process.env?.NOW_REGION || process.env?.AWS_LAMBDA_FUNCTION_NAME) && String(this.persistenceDir).startsWith("/var/task")) {
      throw new Error("MockSaasRepository disk persistence (.mock-db) is disabled in serverless production.");
    }
    await fs.mkdir(this.persistenceDir, { recursive: true });
    const file = path.join(this.persistenceDir, "saas.json");
    const mediaMeta = Array.from(this.mediaByKey.values()).map((v) => v.meta);
    await fs.writeFile(
      file,
      JSON.stringify(
        {
          devMock: true,
          licenses: Array.from(this.licensesById.values()),
          sessions: Array.from(this.sessionsByTokenHash.values()),
          websites: Array.from(this.websitesById.values()),
          links: Array.from(this.linkBySlug.values()),
          media: mediaMeta,
          attemptLimits: Array.from(this.attemptLimitsByScope.entries()).map(([scopeKey, val]) => ({
            scopeKey,
            ...val,
          })),
        },
        null,
        2
      ),
      "utf8"
    );
  }

  async createLicense(record) {
    await this.ensureLoaded();
    if (this.licenseIdByCodeHash.has(record.codeHash)) {
      throw new Error("Duplicate license code hash.");
    }
    if (record.urlTokenHash && this.licenseIdByUrlTokenHash.has(record.urlTokenHash)) {
      throw new Error("Duplicate customer token hash.");
    }
    const stored = structuredClone(record);
    delete stored.codeCiphertext;
    delete stored.rawUrlToken;
    this.licensesById.set(stored.id, stored);
    if (stored.urlTokenHash) this.licenseIdByUrlTokenHash.set(stored.urlTokenHash, stored.id);
    this.licenseIdByCodeHash.set(stored.codeHash, stored.id);
    await this._persist();
    return structuredClone(stored);
  }

  async listLicensesWithWebsites() {
    await this.ensureLoaded();
    const list = Array.from(this.licensesById.values()).map((lic) => {
      const websites = [];
      for (const w of this.websitesById.values()) {
        if (w.licenseId === lic.id) {
          const link = this.linkByWebsiteId.get(w.id);
          websites.push({
            websiteId: w.id,
            generationNumber: w.generationNumber,
            displayName: w.displayName,
            partnerName: w.partnerName,
            publicSlug: link?.publicSlug || null,
            publicUrl: link?.publicSlug ? `/website/${link.publicSlug}` : null,
            isActive: link?.isActive !== false,
            viewCount: link?.viewCount || 0,
            createdAt: w.createdAt,
          });
        }
      }
      websites.sort((a, b) => a.generationNumber - b.generationNumber);
      return { ...structuredClone(lic), websites };
    });
    list.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
    return list;
  }

  async findLicenseByCodeHash(codeHash, expectedLicenseId = null, expectedUrlTokenHash = null) {
    await this.ensureLoaded();
    const id = this.licenseIdByCodeHash.get(codeHash);
    if (!id) return null;
    if (expectedLicenseId && id !== expectedLicenseId) return null;
    const lic = this.licensesById.get(id);
    if (!lic) return null;
    if (expectedUrlTokenHash && lic.urlTokenHash !== expectedUrlTokenHash) return null;
    return structuredClone(lic);
  }

  async findLicenseByTokenHash(urlTokenHash) {
    await this.ensureLoaded();
    const id = this.licenseIdByUrlTokenHash.get(urlTokenHash);
    if (!id) return null;
    const lic = this.licensesById.get(id);
    return lic ? structuredClone(lic) : null;
  }

  async findLicenseById(licenseId) {
    await this.ensureLoaded();
    const lic = this.licensesById.get(licenseId);
    return lic ? structuredClone(lic) : null;
  }

  async updateLicenseStatus(licenseId, activationStatus) {
    await this.ensureLoaded();
    const lic = this.licensesById.get(licenseId);
    if (!lic) return null;
    lic.activationStatus = activationStatus;
    lic.revokedAt = activationStatus === "revoked" ? new Date().toISOString() : null;
    lic.updatedAt = new Date().toISOString();
    if (activationStatus === "disabled" || activationStatus === "revoked") {
      for (const sess of this.sessionsByTokenHash.values()) {
        if (sess.licenseId === licenseId && sess.isActive) {
          sess.isActive = false;
          sess.revokedAt = new Date().toISOString();
        }
      }
    }
    await this._persist();
    return structuredClone(lic);
  }

  async reissueLicenseCode(licenseId, newCodeHash, newCodePrefix) {
    await this.ensureLoaded();
    const lic = this.licensesById.get(licenseId);
    if (!lic) return null;
    this.licenseIdByCodeHash.delete(lic.codeHash);
    lic.codeHash = newCodeHash;
    lic.codePrefix = newCodePrefix;
    if (lic.activationStatus === "revoked") {
      lic.activationStatus = "issued";
      lic.revokedAt = null;
    }
    lic.updatedAt = new Date().toISOString();
    lic.failedAttempts = 0;
    lic.lastFailedAt = null;
    lic.lockedUntil = null;
    this.licenseIdByCodeHash.set(newCodeHash, lic.id);
    for (const sess of this.sessionsByTokenHash.values()) {
      if (sess.licenseId === licenseId && sess.isActive) {
        sess.isActive = false;
        sess.revokedAt = new Date().toISOString();
      }
    }
    await this._persist();
    return structuredClone(lic);
  }

  async activateLicenseWithSession({
    codeHash,
    expectedLicenseId = null,
    expectedUrlTokenHash = null,
    sessionRecord,
    clientIp = "",
  }) {
    const scopeKey = expectedUrlTokenHash
      ? `tok:${expectedUrlTokenHash}`
      : expectedLicenseId
        ? `id:${expectedLicenseId}`
        : `ip:${clientIp || "local"}`;

    return runWithKeyLock(this._activationLocks, scopeKey, async () => {
      await this.ensureLoaded();
      const now = Date.now();
      const maxAttempts = this.maxAttempts;
      const lockoutMs = this.lockoutMs;

      let storedLic = null;
      if (expectedLicenseId || expectedUrlTokenHash) {
        if (expectedLicenseId) {
          const byId = this.licensesById.get(expectedLicenseId) || null;
          if (byId && (!expectedUrlTokenHash || byId.urlTokenHash === expectedUrlTokenHash)) {
            storedLic = byId;
          }
        } else if (expectedUrlTokenHash) {
          const idByTok = this.licenseIdByUrlTokenHash.get(expectedUrlTokenHash);
          storedLic = idByTok ? this.licensesById.get(idByTok) || null : null;
        }
      }

      if (storedLic) {
        const lockedMs = storedLic.lockedUntil ? Date.parse(storedLic.lockedUntil) : 0;
        if (lockedMs > now) {
          return {
            ok: false,
            errorCode: "ACCESS_LOCKED",
            retryAfterSec: Math.max(1, Math.ceil((lockedMs - now) / 1000)),
            errorMessage: "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
          };
        }
        if (lockedMs && lockedMs <= now) {
          storedLic.failedAttempts = 0;
          storedLic.lastFailedAt = null;
          storedLic.lockedUntil = null;
        }

        if (!codeHash || codeHash !== storedLic.codeHash) {
          const nextAttempts = Number(storedLic.failedAttempts || 0) + 1;
          storedLic.failedAttempts = nextAttempts;
          storedLic.lastFailedAt = new Date(now).toISOString();
          if (nextAttempts >= maxAttempts) {
            storedLic.lockedUntil = new Date(now + lockoutMs).toISOString();
            await this._persist();
            return {
              ok: false,
              errorCode: "ACCESS_LOCKED",
              retryAfterSec: Math.max(1, Math.ceil(lockoutMs / 1000)),
              errorMessage: "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
            };
          }
          await this._persist();
          return {
            ok: false,
            errorCode: "INVALID_LICENSE",
            attemptsRemaining: Math.max(0, maxAttempts - nextAttempts),
            errorMessage: "Invalid customer access code or link.",
          };
        }
      } else {
        let scopeEntry = this.attemptLimitsByScope.get(scopeKey) || {
          failedAttempts: 0,
          lastFailedAt: null,
          lockedUntil: null,
        };
        const scopeLockedMs = scopeEntry.lockedUntil ? Date.parse(scopeEntry.lockedUntil) : 0;
        if (scopeLockedMs > now) {
          return {
            ok: false,
            errorCode: "ACCESS_LOCKED",
            retryAfterSec: Math.max(1, Math.ceil((scopeLockedMs - now) / 1000)),
            errorMessage: "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
          };
        }
        if (scopeLockedMs && scopeLockedMs <= now) {
          scopeEntry = { failedAttempts: 0, lastFailedAt: null, lockedUntil: null };
        }

        if (!expectedLicenseId && !expectedUrlTokenHash && codeHash) {
          const idByCode = this.licenseIdByCodeHash.get(codeHash);
          storedLic = idByCode ? this.licensesById.get(idByCode) || null : null;
        }

        if (!storedLic) {
          const nextAttempts = Number(scopeEntry.failedAttempts || 0) + 1;
          scopeEntry.failedAttempts = nextAttempts;
          scopeEntry.lastFailedAt = new Date(now).toISOString();
          if (nextAttempts >= maxAttempts) {
            scopeEntry.lockedUntil = new Date(now + lockoutMs).toISOString();
            this.attemptLimitsByScope.set(scopeKey, scopeEntry);
            await this._persist();
            return {
              ok: false,
              errorCode: "ACCESS_LOCKED",
              retryAfterSec: Math.max(1, Math.ceil(lockoutMs / 1000)),
              errorMessage: "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
            };
          }
          this.attemptLimitsByScope.set(scopeKey, scopeEntry);
          await this._persist();
          return {
            ok: false,
            errorCode: "INVALID_LICENSE",
            attemptsRemaining: Math.max(0, maxAttempts - nextAttempts),
            errorMessage: "Invalid customer access code or link.",
          };
        }

        const licLockedMs = storedLic.lockedUntil ? Date.parse(storedLic.lockedUntil) : 0;
        if (licLockedMs > now) {
          return {
            ok: false,
            errorCode: "ACCESS_LOCKED",
            retryAfterSec: Math.max(1, Math.ceil((licLockedMs - now) / 1000)),
            errorMessage: "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
          };
        }
      }

      this.attemptLimitsByScope.delete(scopeKey);
      if (storedLic.activationStatus === "disabled" || storedLic.activationStatus === "revoked") {
        await this._persist();
        return {
          ok: false,
          errorCode: `LICENSE_${storedLic.activationStatus.toUpperCase()}`,
          errorMessage: `This license has been ${storedLic.activationStatus}. Contact administrator.`,
        };
      }

      storedLic.failedAttempts = 0;
      storedLic.lastFailedAt = null;
      storedLic.lockedUntil = null;
      if (storedLic.activationStatus === "issued") {
        storedLic.activationStatus = "active";
        storedLic.activatedAt = storedLic.activatedAt || new Date(now).toISOString();
      }
      storedLic.updatedAt = new Date(now).toISOString();
      const storedSess = structuredClone(sessionRecord);
      storedSess.licenseId = storedLic.id;
      this.sessionsByTokenHash.set(storedSess.sessionTokenHash, storedSess);
      await this._persist();

      const websites = await this.listWebsitesForLicense(storedLic.id);
      return {
        ok: true,
        license: structuredClone(storedLic),
        session: storedSess,
        websites,
      };
    });
  }

  async findValidSessionByTokenHash(sessionTokenHash, { expectedUrlTokenHash = null, expectedLicenseId = null } = {}) {
    await this.ensureLoaded();
    const sess = this.sessionsByTokenHash.get(sessionTokenHash);
    if (!sess || !sess.isActive || sess.revokedAt) return null;
    if (new Date(sess.expiresAt).getTime() <= Date.now()) return null;
    const lic = this.licensesById.get(sess.licenseId);
    if (!lic || lic.activationStatus === "disabled" || lic.activationStatus === "revoked") return null;
    if (expectedUrlTokenHash && lic.urlTokenHash !== expectedUrlTokenHash) return null;
    if (expectedLicenseId && lic.id !== expectedLicenseId) return null;

    sess.lastSeenAt = new Date().toISOString();
    await this._persist();
    const websites = await this.listWebsitesForLicense(lic.id);
    return {
      session: structuredClone(sess),
      license: structuredClone(lic),
      websites,
    };
  }

  async recoverSessionWithCode({ licenseId = null, expectedUrlTokenHash = null, codeHash, recoveryCodeHash, newSession }) {
    await this.ensureLoaded();
    const lic = await this.findLicenseByCodeHash(codeHash, licenseId, expectedUrlTokenHash);
    if (!lic || lic.activationStatus === "disabled" || lic.activationStatus === "revoked") return null;

    let matched = false;
    for (const sess of this.sessionsByTokenHash.values()) {
      if (sess.licenseId === lic.id && sess.recoveryCodeHash === recoveryCodeHash) {
        matched = true;
        break;
      }
    }
    if (!matched) return null;

    for (const sess of this.sessionsByTokenHash.values()) {
      if (sess.licenseId === lic.id && sess.isActive) {
        sess.isActive = false;
        sess.revokedAt = new Date().toISOString();
      }
    }
    const stored = structuredClone({ ...newSession, licenseId: lic.id });
    this.sessionsByTokenHash.set(stored.sessionTokenHash, stored);
    await this._persist();
    const websites = await this.listWebsitesForLicense(lic.id);
    return { session: stored, license: lic, websites };
  }

  async revokeSessionByTokenHash(sessionTokenHash) {
    await this.ensureLoaded();
    const sess = this.sessionsByTokenHash.get(sessionTokenHash);
    if (!sess) return false;
    sess.isActive = false;
    sess.revokedAt = new Date().toISOString();
    await this._persist();
    return true;
  }

  async listWebsitesForLicense(licenseId) {
    await this.ensureLoaded();
    const results = [];
    for (const w of this.websitesById.values()) {
      if (w.licenseId === licenseId) {
        const link = this.linkByWebsiteId.get(w.id);
        results.push({
          websiteId: w.id,
          generationNumber: w.generationNumber,
          displayName: w.displayName,
          partnerName: w.partnerName,
          status: w.status || "published",
          isActive: link ? link.isActive !== false : true,
          publicSlug: link?.publicSlug || null,
          publicUrl: link?.publicSlug ? `/website/${link.publicSlug}` : null,
          worldUrl: link?.publicSlug ? `/website/${link.publicSlug}/world.html` : null,
          createdAt: w.createdAt,
        });
      }
    }
    results.sort((a, b) => (b.generationNumber - a.generationNumber) || (Date.parse(b.createdAt || "") - Date.parse(a.createdAt || "")));
    return results;
  }

  async reserveGenerationSlot({ licenseId, websiteId }) {
    await this.ensureLoaded();
    const lic = this.licensesById.get(licenseId);
    if (!lic) {
      return { ok: false, errorCode: "LICENSE_NOT_FOUND", errorMessage: "License record not found." };
    }
    if (lic.activationStatus === "disabled" || lic.activationStatus === "revoked") {
      return {
        ok: false,
        errorCode: `LICENSE_${lic.activationStatus.toUpperCase()}`,
        errorMessage: `License is ${lic.activationStatus}.`,
      };
    }
    if (lic.generationsUsed >= lic.maxGenerations) {
      return {
        ok: false,
        errorCode: "GENERATION_LIMIT_REACHED",
        errorMessage: `Maximum limit of ${lic.maxGenerations} public website generations reached.`,
        maxGenerations: lic.maxGenerations,
        generationsUsed: lic.generationsUsed,
        generationsRemaining: 0,
      };
    }

    const nextGen = lic.generationsUsed + 1;
    lic.generationsUsed = nextGen;
    if (lic.activationStatus === "issued") {
      lic.activationStatus = "active";
      lic.activatedAt = lic.activatedAt || new Date().toISOString();
    }
    lic.updatedAt = new Date().toISOString();
    this.reservations.set(websiteId, {
      websiteId,
      licenseId,
      generationNumber: nextGen,
      status: "reserved",
      createdAt: new Date().toISOString(),
    });
    await this._persist();

    return {
      ok: true,
      generationNumber: nextGen,
      maxGenerations: lic.maxGenerations,
      generationsUsed: nextGen,
      generationsRemaining: Math.max(0, lic.maxGenerations - nextGen),
    };
  }

  async uploadPermanentMedia({ licenseId, websiteId, slotKey, mediaKind, ext = "", mimeType, fileName, bytes }) {
    await this.ensureLoaded();
    const storagePath = buildSaasStoragePath(licenseId, websiteId, slotKey, ext);
    const buf = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : Buffer.from(bytes);
    const meta = {
      id: crypto.randomUUID(),
      websiteId,
      licenseId,
      slotKey,
      mediaKind,
      storageBucket: SAAS_STORAGE_BUCKET,
      storagePath,
      mimeType,
      fileName,
      byteSize: buf.length,
      createdAt: new Date().toISOString(),
    };
    if (this.persistenceDir) {
      const diskPath = path.join(this.persistenceDir, SAAS_STORAGE_BUCKET, storagePath);
      await fs.mkdir(path.dirname(diskPath), { recursive: true });
      await fs.writeFile(diskPath, buf);
    }
    this.mediaByKey.set(`${websiteId}/${slotKey}`, { meta, bytes: buf });
    return { ...meta };
  }

  async createDirectUploadAuthorization({ licenseId, websiteId, slotKey, mediaKind, ext = "", mimeType, fileName, byteSize }) {
    await this.ensureLoaded();
    const storagePath = buildSaasStoragePath(licenseId, websiteId, slotKey, ext);
    const token = `locup-${crypto.randomUUID()}`;
    this.uploadGrants.set(token, {
      licenseId,
      websiteId,
      slotKey,
      mediaKind,
      ext,
      storageBucket: SAAS_STORAGE_BUCKET,
      storagePath,
      mimeType: mimeType || "application/octet-stream",
      fileName: fileName || `${slotKey}${ext}`,
      byteSize: Number(byteSize || 0),
      expiresAt: Date.now() + 2 * 3600 * 1000,
    });
    return {
      uploadMode: "local-direct",
      slotKey,
      mediaKind,
      storageBucket: SAAS_STORAGE_BUCKET,
      storagePath,
      signedUrl: `/api/websites/generate?phase=direct-upload&uploadToken=${encodeURIComponent(token)}`,
      tusEndpoint: null,
      token,
      contentType: mimeType || "application/octet-stream",
      byteSize: Number(byteSize || 0),
    };
  }

  async acceptDirectLocalUpload({ uploadToken, licenseId, websiteId, bytes }) {
    await this.ensureLoaded();
    const grant = this.uploadGrants.get(String(uploadToken || ""));
    if (!grant || grant.expiresAt <= Date.now()) {
      const err = new Error("Upload authorization expired or invalid.");
      err.statusCode = 403;
      throw err;
    }
    if (grant.licenseId !== licenseId || (websiteId && grant.websiteId !== websiteId)) {
      const err = new Error("Cross-customer upload rejected.");
      err.statusCode = 403;
      throw err;
    }
    const saved = await this.uploadPermanentMedia({
      licenseId: grant.licenseId,
      websiteId: grant.websiteId,
      slotKey: grant.slotKey,
      mediaKind: grant.mediaKind,
      ext: grant.ext,
      mimeType: grant.mimeType,
      fileName: grant.fileName,
      bytes,
    });
    return saved;
  }

  async verifyUploadedMediaObject({ licenseId, websiteId, slotKey, storagePath }) {
    await this.ensureLoaded();
    const rec = this.mediaByKey.get(`${websiteId}/${slotKey}`);
    return Boolean(rec && rec.meta?.licenseId === licenseId && rec.meta?.storagePath === storagePath && rec.bytes?.length > 0);
  }

  async copyOwnedMediaObject({ sourcePublicSlug, sourceSlotKey, expectedLicenseId, targetWebsiteId, targetSlotKey, ext = "", fileName = "" }) {
    await this.ensureLoaded();
    const link = this.linkBySlug.get(String(sourcePublicSlug || "").trim());
    if (!link || link.licenseId !== expectedLicenseId) return null;
    const srcSite = this.websitesById.get(link.websiteId);
    if (!srcSite || srcSite.licenseId !== expectedLicenseId) return null;
    const srcRec = this.mediaByKey.get(`${srcSite.id}/${sourceSlotKey}`);
    if (!srcRec) return null;
    let bytes = srcRec.bytes;
    if (!bytes && this.persistenceDir && srcRec.meta?.storagePath) {
      bytes = await fs.readFile(path.join(this.persistenceDir, SAAS_STORAGE_BUCKET, srcRec.meta.storagePath)).catch(() => null);
    }
    if (!bytes) return null;
    const targetExt = ext || path.posix.extname(srcRec.meta.storagePath || "") || "";
    return this.uploadPermanentMedia({
      licenseId: expectedLicenseId,
      websiteId: targetWebsiteId,
      slotKey: targetSlotKey,
      mediaKind: srcRec.meta.mediaKind || "image",
      ext: targetExt,
      mimeType: srcRec.meta.mimeType || "application/octet-stream",
      fileName: fileName || srcRec.meta.fileName || `${targetSlotKey}${targetExt}`,
      bytes,
    });
  }

  async createPublishedMediaSignedUrl() {
    return null;
  }

  async deletePermanentMediaPrefix({ licenseId, websiteId }) {
    await this.ensureLoaded();
    for (const [k, v] of this.mediaByKey.entries()) {
      if (v.meta.websiteId === websiteId && v.meta.licenseId === licenseId) {
        this.mediaByKey.delete(k);
      }
    }
    if (this.persistenceDir) {
      const dirPath = path.join(this.persistenceDir, SAAS_STORAGE_BUCKET, licenseId, websiteId);
      await fs.rm(dirPath, { recursive: true, force: true }).catch(() => {});
    }
  }

  async commitGeneration({ websiteId, licenseId, displayName, partnerName, snapshotConfig, publicSlug, mediaItems = [] }) {
    await this.ensureLoaded();
    const res = this.reservations.get(websiteId);
    const lic = this.licensesById.get(licenseId);
    if (!res || res.licenseId !== licenseId || res.status !== "reserved" || !lic) {
      return { ok: false, errorCode: "RESERVATION_INVALID", errorMessage: "Generation reservation invalid." };
    }
    if (lic.activationStatus === "disabled" || lic.activationStatus === "revoked") {
      return { ok: false, errorCode: "LICENSE_INACTIVE", errorMessage: "License is no longer active." };
    }
    const website = {
      id: websiteId,
      licenseId,
      generationNumber: res.generationNumber,
      displayName,
      partnerName,
      snapshotConfig: structuredClone(snapshotConfig),
      status: "published",
      createdAt: new Date().toISOString(),
    };
    const link = {
      id: crypto.randomUUID(),
      websiteId,
      licenseId,
      publicSlug,
      isActive: true,
      viewCount: 0,
      lastViewedAt: null,
      createdAt: new Date().toISOString(),
    };
    this.websitesById.set(websiteId, website);
    this.linkBySlug.set(publicSlug, link);
    this.linkByWebsiteId.set(websiteId, link);
    for (const m of mediaItems) {
      const key = `${websiteId}/${m.slotKey}`;
      const existing = this.mediaByKey.get(key);
      if (existing) existing.meta = { ...existing.meta, ...m };
    }
    res.status = "committed";
    await this._persist();

    return {
      ok: true,
      websiteId,
      publicSlug,
      generationNumber: res.generationNumber,
      maxGenerations: lic.maxGenerations,
      generationsUsed: lic.generationsUsed,
      generationsRemaining: Math.max(0, lic.maxGenerations - lic.generationsUsed),
    };
  }

  async abortGeneration({ websiteId, licenseId }) {
    await this.ensureLoaded();
    const res = this.reservations.get(websiteId);
    const lic = this.licensesById.get(licenseId);
    if (!lic || !res || res.licenseId !== licenseId || res.status !== "reserved") {
      return {
        rolledBack: false,
        generationsUsed: lic?.generationsUsed || 0,
        generationsRemaining: lic ? Math.max(0, lic.maxGenerations - lic.generationsUsed) : 0,
      };
    }
    res.status = "rolled_back";
    lic.generationsUsed = Math.max(0, lic.generationsUsed - 1);
    lic.updatedAt = new Date().toISOString();
    await this._persist();
    return {
      rolledBack: true,
      generationsUsed: lic.generationsUsed,
      generationsRemaining: Math.max(0, lic.maxGenerations - lic.generationsUsed),
    };
  }

  async getPublishedWebsiteBySlug(publicSlug) {
    await this.ensureLoaded();
    const link = this.linkBySlug.get(String(publicSlug || "").trim());
    if (!link || !link.isActive) return null;
    const site = this.websitesById.get(link.websiteId);
    if (!site || site.status !== "published") return null;
    link.viewCount = Number(link.viewCount || 0) + 1;
    link.lastViewedAt = new Date().toISOString();
    return {
      websiteId: site.id,
      publicSlug: link.publicSlug,
      generationNumber: site.generationNumber,
      displayName: site.displayName,
      partnerName: site.partnerName,
      snapshot: structuredClone(site.snapshotConfig),
      createdAt: site.createdAt,
    };
  }

  async readPermanentMedia({ publicSlug, slotKey }) {
    await this.ensureLoaded();
    const link = this.linkBySlug.get(String(publicSlug || "").trim());
    if (!link || !link.isActive) return null;
    const site = this.websitesById.get(link.websiteId);
    if (!site || site.status !== "published") return null;
    const rec = this.mediaByKey.get(`${site.id}/${slotKey}`);
    if (!rec) return null;
    let bytes = rec.bytes;
    if (!bytes && this.persistenceDir && rec.meta?.storagePath) {
      try {
        bytes = await fs.readFile(path.join(this.persistenceDir, SAAS_STORAGE_BUCKET, rec.meta.storagePath));
      } catch {
        return null;
      }
    }
    if (!bytes) return null;
    return {
      slotKey,
      mimeType: rec.meta.mimeType || "application/octet-stream",
      bytes,
    };
  }
}

function sanitizeEndpointPathForLog(rawPath) {
  return String(rawPath || "")
    .replace(
      /(\/storage\/v1\/object\/(?:upload\/sign|sign|list|info|copy|move)?\/?[^/]+\/)(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/){1,2}([^\s?#]+)/gi,
      "$1[REDACTED]/$2"
    )
    .replace(/(customer-media\/)[^\s?#]+/gi, "$1[REDACTED]")
    .replace(/([?&](?:token|uploadToken|signature)=)[^&\s"']+/gi, "$1[REDACTED]");
}

function redactDiagnosticText(raw) {
  return String(raw || "")
    .replace(/([?&](?:token|uploadToken|signature)=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+/g, "[REDACTED_JWT]")
    .replace(/sb_(?:publishable|secret)_[A-Za-z0-9_-]+/g, "[REDACTED_KEY]")
    .replace(/BDAY-[A-Z0-9]{4}-[A-Z0-9]{4}/gi, "BDAY-[REDACTED]")
    .replace(/customer-media\/[^\s"')]+/gi, "customer-media/[REDACTED]")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^\s"')]+/gi, "[REDACTED_PATH]")
    .slice(0, 220);
}

function extractFetchCause(error) {
  // Unwrap @supabase/storage-js StorageUnknownError.originalError -> TypeError.cause
  const wrappedOrig =
    error?.originalError && typeof error.originalError === "object" ? error.originalError : null;
  const rootErr = wrappedOrig || error;
  const cause =
    rootErr?.cause && typeof rootErr.cause === "object"
      ? rootErr.cause
      : error?.cause && typeof error.cause === "object"
        ? error.cause
        : null;

  let causeCode = cause?.code
    ? String(cause.code)
    : rootErr?.code
      ? String(rootErr.code)
      : rootErr?.name === "TimeoutError" || error?.name === "TimeoutError"
        ? "ETIMEDOUT"
        : null;
  const parts = [];
  if (cause) {
    if (causeCode && !parts.includes(causeCode)) parts.push(causeCode);
    if (cause.syscall) parts.push(String(cause.syscall));
    if (cause.message && String(cause.message) !== String(rootErr?.message || "")) {
      parts.push(String(cause.message));
    }
  } else if (wrappedOrig) {
    if (causeCode) parts.push(causeCode);
    if (wrappedOrig.message && String(wrappedOrig.message) !== String(error?.message || "")) {
      parts.push(String(wrappedOrig.message));
    }
  } else if (rootErr?.name === "TimeoutError") {
    parts.push("ETIMEDOUT Request timed out");
  }
  const details = String(rootErr?.details || error?.details || "");
  if (parts.length === 0 && details) {
    const causedByLine = details
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /^Caused by:/i.test(l));
    if (causedByLine) {
      const codeMatch = /\(([A-Z0-9_]+)\)\s*$/.exec(causedByLine);
      if (codeMatch && !causeCode) causeCode = codeMatch[1];
      parts.push(causedByLine.replace(/^Caused by:\s*/i, ""));
    }
  }
  return {
    causeCode,
    causeSummary: parts.length ? redactDiagnosticText(parts.join(" ")) : "",
  };
}

function isTransientTransportError(error) {
  if (!error) return false;
  const wrappedOrig =
    error?.originalError && typeof error.originalError === "object" ? error.originalError : null;
  const target = wrappedOrig || error;
  const code = target?.code ? String(target.code).toUpperCase() : "";
  if (code && !code.startsWith("PGRST") && !/^\d{5}$/.test(code)) {
    if (
      [
        "ECONNRESET",
        "ETIMEDOUT",
        "UND_ERR_SOCKET",
        "UND_ERR_CONNECT_TIMEOUT",
        "UND_ERR_HEADERS_TIMEOUT",
        "UND_ERR_BODY_TIMEOUT",
        "EPIPE",
        "ECONNABORTED",
        "EAI_AGAIN",
        "ENOTFOUND",
        "ECONNREFUSED",
      ].includes(code)
    ) {
      return true;
    }
  }
  const causeCode = target?.cause?.code ? String(target.cause.code).toUpperCase() : "";
  if (
    [
      "ECONNRESET",
      "ETIMEDOUT",
      "UND_ERR_SOCKET",
      "UND_ERR_CONNECT_TIMEOUT",
      "UND_ERR_HEADERS_TIMEOUT",
      "UND_ERR_BODY_TIMEOUT",
      "EPIPE",
      "ECONNABORTED",
      "EAI_AGAIN",
      "ENOTFOUND",
      "ECONNREFUSED",
    ].includes(causeCode)
  ) {
    return true;
  }
  const msg = String(target?.message || error?.message || "");
  const details = String(target?.details || error?.details || "");
  if (target?.name === "AbortError" || target?.name === "TimeoutError" || error?.name === "TimeoutError") return true;
  if (/TypeError:\s*fetch failed/i.test(msg) || /fetch failed/i.test(msg) || /timed out/i.test(msg)) return true;
  if (/ECONNRESET|ETIMEDOUT|UND_ERR_|socket hang up|TLS|certificate|TimeoutError/i.test(details)) return true;
  return false;
}

async function nodeHttpsFetch(input, init = {}, { timeoutMs = 15_000 } = {}) {
  const urlObj = input instanceof URL ? input : new URL(typeof input === "string" ? input : input.url);
  if (urlObj.protocol !== "https:") {
    throw new TypeError("Unsupported protocol for Supabase HTTPS fallback transport.");
  }

  const headersObj = {};
  if (init?.headers instanceof Headers) {
    init.headers.forEach((v, k) => {
      headersObj[k] = v;
    });
  } else if (Array.isArray(init?.headers)) {
    for (const [k, v] of init.headers) headersObj[k] = v;
  } else if (init?.headers && typeof init.headers === "object") {
    Object.assign(headersObj, init.headers);
  }

  let bodyBuf = null;
  if (init?.body !== undefined && init?.body !== null) {
    if (Buffer.isBuffer(init.body)) bodyBuf = init.body;
    else if (init.body instanceof Uint8Array || init.body instanceof ArrayBuffer) {
      bodyBuf = Buffer.from(init.body);
    } else if (typeof init.body === "string") {
      bodyBuf = Buffer.from(init.body, "utf8");
    } else if (typeof Blob !== "undefined" && init.body instanceof Blob) {
      bodyBuf = Buffer.from(await init.body.arrayBuffer());
    }
    if (bodyBuf && !Object.keys(headersObj).some((k) => k.toLowerCase() === "content-length")) {
      headersObj["content-length"] = String(bodyBuf.length);
    }
  }

  return await new Promise((resolve, reject) => {
    let settled = false;
    const req = https.request(
      urlObj,
      {
        method: (init?.method || "GET").toUpperCase(),
        headers: headersObj,
        agent: false,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on("data", (chunk) => chunks.push(chunk));
        res.on("end", () => {
          if (settled) return;
          settled = true;
          const status = Number(res.statusCode || 500);
          const buf = Buffer.concat(chunks);
          const resHeaders = new Headers();
          for (const [k, v] of Object.entries(res.headers || {})) {
            if (Array.isArray(v)) v.forEach((item) => resHeaders.append(k, item));
            else if (v !== undefined) resHeaders.set(k, String(v));
          }
          const emptyBody = [204, 205, 304].includes(status);
          resolve(
            new Response(emptyBody ? null : buf, {
              status,
              statusText: res.statusMessage || "",
              headers: resHeaders,
            })
          );
        });
        res.on("error", (err) => {
          if (settled) return;
          settled = true;
          reject(new TypeError("fetch failed", { cause: err }));
        });
      }
    );

    const onAbort = () => {
      if (settled) return;
      settled = true;
      const abortErr = new Error("The operation was aborted");
      abortErr.name = "AbortError";
      abortErr.code = "ABORT_ERR";
      req.destroy(abortErr);
      reject(abortErr);
    };

    if (init?.signal) {
      if (init.signal.aborted) {
        onAbort();
        return;
      }
      init.signal.addEventListener("abort", onAbort, { once: true });
    }

    req.on("timeout", () => {
      const toErr = new Error(`HTTPS request timed out after ${timeoutMs}ms`);
      toErr.code = "ETIMEDOUT";
      req.destroy(toErr);
    });

    req.on("error", (err) => {
      if (settled) return;
      settled = true;
      reject(new TypeError("fetch failed", { cause: err }));
    });

    if (bodyBuf) req.write(bodyBuf);
    req.end();
  });
}

export class SupabaseSaasRepository {
  constructor({
    supabaseUrl,
    apiKey,
    serviceRoleKey = "",
    bucketName = SAAS_STORAGE_BUCKET,
    fetchImpl = null,
    maxAttempts = 3,
    lockoutMs = 15 * 60 * 1000,
  } = {}) {
    this.baseUrl = String(supabaseUrl || "").replace(/\/$/, "");
    // Never fall back anonKey to serviceRoleKey so public config responses cannot leak privileged credentials
    this.anonKey = String(apiKey || "").trim();
    this.serviceRoleKey = String(serviceRoleKey || "").trim();
    this.apiKey = String(this.serviceRoleKey || this.anonKey || "");
    this.bucketName = bucketName;
    this.fetch = fetchImpl || null;
    this.maxAttempts = Math.max(1, Number(maxAttempts) || 3);
    this.lockoutMs = Math.max(100, Number(lockoutMs) || 15 * 60 * 1000);
    this._pendingCreates = new Map();
    this._completedCreates = new Map();
    this._activationLocks = new Map();
    this._fallbackAttemptLimits = new Map();
    this.client = this._makeClient();
    this.readClient = this._makeClient({}, { idempotent: true });
  }

  async _executeFetch(input, init = {}, { idempotent = false, forceFreshHttps = false } = {}) {
    const rawUrl = typeof input === "string" ? input : input instanceof URL ? input.href : input?.url || "";
    const endpointPath = (() => {
      try {
        return new URL(rawUrl).pathname;
      } catch {
        return "supabase-rpc";
      }
    })();

    const safeEndpointPath = sanitizeEndpointPathForLog(endpointPath);
    const perAttemptTimeoutMs = process.env?.VERCEL ? 8_000 : 12_000;
    const doSingleAttempt = async (useHttpsFallback) => {
      if (this.fetch) {
        return await this.fetch(input, init);
      }
      if (useHttpsFallback) {
        return await nodeHttpsFetch(input, init, { timeoutMs: perAttemptTimeoutMs });
      }
      const timeoutSignal =
        typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
          ? AbortSignal.timeout(perAttemptTimeoutMs)
          : null;
      const mergedInit =
        init?.signal || !timeoutSignal
          ? init
          : { ...init, signal: timeoutSignal };
      try {
        return await fetch(input, mergedInit);
      } catch (fetchErr) {
        if (fetchErr?.name === "TimeoutError" || fetchErr?.code === 23) {
          const toErr = new Error(`HTTPS request timed out after ${perAttemptTimeoutMs}ms`);
          toErr.code = "ETIMEDOUT";
          throw new TypeError("fetch failed", { cause: toErr });
        }
        throw fetchErr;
      }
    };

    const maxAttempts = idempotent ? (this.fetch ? 2 : 3) : 1;
    let lastErr = null;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      // Attempt 0 always uses pooled native fetch() unless forceFreshHttps is requested;
      // node:https fallback is used only on the final retry attempt when native fetch fails.
      const useFallback = !this.fetch && (forceFreshHttps || (attempt > 0 && attempt === maxAttempts - 1));
      try {
        const res = await doSingleAttempt(useFallback);
        if (idempotent && attempt < maxAttempts - 1 && [502, 503, 504].includes(res.status)) {
          await res.text().catch(() => {});
          await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
          continue;
        }
        return res;
      } catch (err) {
        lastErr = err;
        const { causeCode, causeSummary } = extractFetchCause(err);
        console.error("[supabase:transport]", {
          endpoint: safeEndpointPath,
          attempt: attempt + 1,
          idempotent,
          transport: this.fetch ? "injected" : useFallback ? "node:https" : "fetch",
          error: redactDiagnosticText(err?.message || "fetch failed"),
          causeCode: causeCode || err?.code || null,
          cause: causeSummary || null,
        });
        if (!idempotent || !isTransientTransportError(err) || attempt >= maxAttempts - 1) {
          throw err;
        }
        await new Promise((r) => setTimeout(r, 120 * (attempt + 1)));
      }
    }
    throw lastErr;
  }

  getPublicAuthConfig() {
    if (!this.baseUrl || !this.anonKey) return null;
    return {
      supabaseUrl: this.baseUrl,
      supabaseAnonKey: this.anonKey,
    };
  }

  async verifySupabaseAdminJwt(accessToken) {
    const token = String(accessToken || "").trim();
    if (!token || !this.baseUrl || !this.anonKey) {
      return { ok: false, status: 401, code: "INVALID_TOKEN", errors: ["Missing authentication token."] };
    }

    let user = null;
    try {
      const userRes = await this._executeFetch(
        `${this.baseUrl}/auth/v1/user`,
        {
          method: "GET",
          headers: {
            apikey: this.anonKey,
            Authorization: `Bearer ${token}`,
          },
        },
        { idempotent: true }
      );
      if (!userRes.ok) {
        return {
          ok: false,
          status: 401,
          code: "INVALID_SESSION",
          errors: ["Supabase session is invalid or expired. Please sign in again."],
        };
      }
      user = await userRes.json();
    } catch (err) {
      const { causeSummary } = extractFetchCause(err);
      const suffix = causeSummary ? ` (${causeSummary})` : "";
      const safeMsg = redactDiagnosticText(err?.message || "network error");
      return {
        ok: false,
        status: 503,
        code: "AUTH_UNREACHABLE",
        errors: [`Unable to verify session with Supabase Auth: ${safeMsg}${suffix}`],
      };
    }

    if (!user?.id || !user?.email) {
      return { ok: false, status: 401, code: "INVALID_USER", errors: ["Authenticated user details missing."] };
    }

    // Verify admin privileges strictly against public.admin_users by authenticated user ID (via SECURITY DEFINER RPC)
    let rpcDiag = "";
    let shouldTryTableQuery = false;
    try {
      const rpcRes = await this._executeFetch(
        `${this.baseUrl}/rest/v1/rpc/saas_verify_admin_user`,
        {
          method: "POST",
          headers: {
            apikey: this.anonKey,
            Authorization: `Bearer ${token}`,
            "Content-Type": "application/json",
          },
          body: "{}",
        },
        { idempotent: true }
      );
      if (rpcRes.ok) {
        const rows = await rpcRes.json();
        const row = Array.isArray(rows) ? rows[0] : rows;
        const verifiedUidMatch = !row?.user_id || String(row.user_id) === String(user.id);
        if (row?.is_admin === true && verifiedUidMatch) {
          return {
            ok: true,
            user: {
              id: user.id,
              email: user.email,
              role: row.role || "admin",
            },
          };
        }
      } else {
        const errBody = await rpcRes.json().catch(() => null);
        if (errBody?.code === "PGRST202") {
          shouldTryTableQuery = true;
          rpcDiag = " Execute supabase-saas-migration.sql in Supabase SQL Editor to install saas_verify_admin_user().";
        }
      }
    } catch {
      // Fall through to strict rejection / fallback check
    }

    // Non-bypassing RLS table fallback ONLY when saas_verify_admin_user() RPC isn't installed yet
    if (shouldTryTableQuery) {
      try {
        const tblRes = await this._executeFetch(
          `${this.baseUrl}/rest/v1/admin_users?user_id=eq.${encodeURIComponent(user.id)}&select=user_id,email,role&limit=1`,
          {
            method: "GET",
            headers: {
              apikey: this.anonKey,
              Authorization: `Bearer ${token}`,
            },
          },
          { idempotent: true }
        );
        if (tblRes.ok) {
          const rows = await tblRes.json();
          const row = Array.isArray(rows) ? rows[0] : null;
          const validRole = ["admin", "superadmin"].includes(String(row?.role || "").toLowerCase());
          if (row && String(row.user_id) === String(user.id) && validRole) {
            return {
              ok: true,
              user: {
                id: user.id,
                email: user.email,
                role: row.role,
              },
            };
          }
        }
      } catch {
        // Reject cleanly below
      }
    }

    return {
      ok: false,
      status: 403,
      code: "ADMIN_ROLE_REQUIRED",
      errors: [`Access denied: ${user.email} is not registered in public.admin_users.${rpcDiag}`],
    };
  }

  _makeClient(extraHeaders = {}, { idempotent = false, forceFreshHttps = false, keyOverride = null } = {}) {
    const authKey = String(keyOverride || this.apiKey || "").trim();
    return createClient(this.baseUrl, authKey, {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: {
        fetch: (input, init) => this._executeFetch(input, init, { idempotent, forceFreshHttps }),
        headers: extraHeaders,
      },
    });
  }

  _makeStorageClient(sessionTokenHash = "", { idempotent = false } = {}) {
    // Prefer server-side service_role for private bucket Storage operations after session validation;
    // otherwise pass customer session hash header for session-scoped Storage RLS policies.
    if (this.serviceRoleKey) {
      return this._makeClient({}, { idempotent, keyOverride: this.serviceRoleKey });
    }
    const headers = sessionTokenHash ? { "x-saas-session-hash": sessionTokenHash } : {};
    return this._makeClient(headers, { idempotent, keyOverride: this.anonKey });
  }

  _adminRpcClient(adminJwt = null, { idempotent = false, forceFreshHttps = false } = {}) {
    if (adminJwt) {
      return this._makeClient({ Authorization: `Bearer ${adminJwt}` }, { idempotent, forceFreshHttps });
    }
    if (forceFreshHttps) {
      return this._makeClient({}, { idempotent, forceFreshHttps: true });
    }
    return idempotent ? this.readClient : this.client;
  }

  _diag(stage, error) {
    const msg = redactDiagnosticText(String(error?.message || "Supabase error"));
    const code = error?.code || null;
    const { causeCode, causeSummary } = extractFetchCause(error);
    let publicMessage = `${stage}: ${msg}`;
    if (code === "PGRST202" || code === "PGRST205" || code === "42P01") {
      publicMessage = `${stage}: Database SQL migration required — execute supabase-saas-migration.sql in Supabase SQL Editor (${msg}).`;
    } else if (causeSummary) {
      publicMessage = `${stage}: ${msg} [${causeSummary}]`;
    }
    console.error("[supabase:rpc]", {
      stage,
      code: code || causeCode || null,
      message: msg,
      cause: causeSummary || null,
    });
    const err = new Error(publicMessage);
    err.code = code || causeCode || null;
    err.causeCode = causeCode || null;
    err.publicMessage = publicMessage;
    err.statusCode = 500;
    return err;
  }

  _rowToLicense(row) {
    if (!row) return null;
    return {
      id: row.id,
      urlTokenPrefix: row.url_token_prefix || "",
      codePrefix: row.code_prefix,
      customerLabel: row.customer_label || "",
      activationStatus: row.activation_status,
      maxGenerations: Number(row.max_generations || 3),
      generationsUsed: Number(row.generations_used || 0),
      activatedAt: row.activated_at || null,
      revokedAt: row.revoked_at || null,
      createdAt: row.created_at,
      updatedAt: row.updated_at || row.created_at,
      websites: Array.isArray(row.websites) ? row.websites : [],
    };
  }

  _cacheCreatedLicense(recId, created) {
    if (!recId || !created) return;
    if (this._completedCreates.size >= 200) {
      const oldestKey = this._completedCreates.keys().next().value;
      if (oldestKey) this._completedCreates.delete(oldestKey);
    }
    this._completedCreates.set(recId, structuredClone(created));
  }

  async _findExistingLicenseByIdAdmin(licenseId, adminJwt = null) {
    try {
      const rows = await this.listLicensesWithWebsites({ adminJwt });
      return rows.find((item) => item.id === licenseId) || null;
    } catch {
      return null;
    }
  }

  /**
   * Idempotency guarantee boundary:
   * - Within the same `rec.id` (including retry/race recovery inside `createLicense`), read-before-retry
   *   via `_findExistingLicenseByIdAdmin(rec.id)` plus PostgreSQL's `UNIQUE(id)` / `23505` recovery
   *   prevents duplicate license rows cleanly.
   * - Across DIFFERENT Vercel serverless instances, separate HTTP retries from the client generate a
   *   new `rec.id` in `saasService.adminCreateLicense()` (its `recentCreateIdempotency` map is
   *   per-instance and `public.licenses` has no `client_request_id` column), so cross-instance
   *   duplicate prevention for retried HTTP requests is NOT guaranteed.
   */
  async createLicense(rec, { adminJwt = null } = {}) {
    if (rec?.id && this._completedCreates.has(rec.id)) {
      return structuredClone(this._completedCreates.get(rec.id));
    }
    if (rec?.id && this._pendingCreates.has(rec.id)) {
      return await this._pendingCreates.get(rec.id);
    }

    const rpcPayload = {
      p_id: rec.id,
      p_url_token_hash: rec.urlTokenHash,
      p_url_token_prefix: rec.urlTokenPrefix || "",
      p_code_hash: rec.codeHash,
      p_code_prefix: rec.codePrefix,
      p_customer_label: rec.customerLabel || "Customer",
      p_max_generations: rec.maxGenerations || 3,
    };

    const runCreate = async () => {
      const client1 = this._adminRpcClient(adminJwt, { idempotent: false });
      const { data, error } = await client1.rpc("saas_admin_create_license", rpcPayload);

      if (!error) {
        const row = Array.isArray(data) ? data[0] : data;
        if (!row) throw this._diag("Supabase license creation failed", { message: "Empty response from saas_admin_create_license" });
        const created = this._rowToLicense(row);
        this._cacheCreatedLicense(rec.id, created);
        return created;
      }

      if (!isTransientTransportError(error)) {
        throw this._diag("Supabase license creation failed", error);
      }

      // Transport failure occurred: verify via read-only lookup BEFORE retrying so an already-committed insert is never duplicated
      const alreadyCommitted = await this._findExistingLicenseByIdAdmin(rec.id, adminJwt);
      if (alreadyCommitted) {
        this._cacheCreatedLicense(rec.id, alreadyCommitted);
        return alreadyCommitted;
      }

      // Safe single idempotent retry with identical (p_id, p_url_token_hash, p_code_hash) over fresh HTTPS transport
      const retryClient = this._adminRpcClient(adminJwt, { idempotent: false, forceFreshHttps: !this.fetch });
      const retryRes = await retryClient.rpc("saas_admin_create_license", rpcPayload);

      if (retryRes.error) {
        const isDuplicateRace =
          retryRes.error.code === "23505" || /duplicate/i.test(String(retryRes.error.message || ""));
        if (isDuplicateRace) {
          const raceCommitted = await this._findExistingLicenseByIdAdmin(rec.id, adminJwt);
          if (raceCommitted) {
            this._cacheCreatedLicense(rec.id, raceCommitted);
            return raceCommitted;
          }
        }
        throw this._diag("Supabase license creation failed", retryRes.error);
      }

      const retryRow = Array.isArray(retryRes.data) ? retryRes.data[0] : retryRes.data;
      if (!retryRow) {
        throw this._diag("Supabase license creation failed", { message: "Empty response from saas_admin_create_license" });
      }
      const created = this._rowToLicense(retryRow);
      this._cacheCreatedLicense(rec.id, created);
      return created;
    };

    const promise = runCreate().finally(() => {
      if (rec?.id) this._pendingCreates.delete(rec.id);
    });
    if (rec?.id) this._pendingCreates.set(rec.id, promise);
    return await promise;
  }

  async listLicensesWithWebsites({ adminJwt = null } = {}) {
    const client = this._adminRpcClient(adminJwt, { idempotent: true });
    const { data, error } = await client.rpc("saas_admin_list_licenses");
    if (error) throw this._diag("Supabase license list failed", error);
    return (Array.isArray(data) ? data : []).map((row) => this._rowToLicense(row));
  }

  async findLicenseById(licenseId) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(licenseId || "").trim())) {
      return null;
    }
    const { data, error } = await this.readClient.rpc("saas_lookup_license_public", {
      p_token_hash: null,
      p_license_id: String(licenseId).trim(),
    });
    if (error) throw this._diag("Supabase license lookup failed", error);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? this._rowToLicense(row) : null;
  }

  async findLicenseByTokenHash(urlTokenHash) {
    if (!/^[0-9a-f]{64}$/i.test(String(urlTokenHash || "").trim())) return null;
    const { data, error } = await this.readClient.rpc("saas_lookup_license_public", {
      p_token_hash: String(urlTokenHash).trim(),
      p_license_id: null,
    });
    if (error) throw this._diag("Supabase license token lookup failed", error);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? this._rowToLicense(row) : null;
  }

  async updateLicenseStatus(licenseId, activationStatus, { adminJwt = null } = {}) {
    const client = this._adminRpcClient(adminJwt);
    const { data, error } = await client.rpc("saas_admin_set_status", {
      p_license_id: licenseId,
      p_activation_status: activationStatus,
    });
    if (error) throw this._diag("Supabase license status update failed", error);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? this._rowToLicense(row) : null;
  }

  async reissueLicenseCode(licenseId, newCodeHash, newCodePrefix, { adminJwt = null } = {}) {
    const client = this._adminRpcClient(adminJwt);
    const { data, error } = await client.rpc("saas_admin_reissue_code", {
      p_license_id: licenseId,
      p_new_code_hash: newCodeHash,
      p_new_code_prefix: newCodePrefix,
    });
    if (error) throw this._diag("Supabase replacement code update failed", error);
    const row = Array.isArray(data) ? data[0] : data;
    return row ? this._rowToLicense(row) : null;
  }

  async activateLicenseWithSession({
    codeHash,
    expectedLicenseId = null,
    expectedUrlTokenHash = null,
    sessionRecord,
    clientIp = "",
  }) {
    const scopeKey = expectedUrlTokenHash
      ? `tok:${expectedUrlTokenHash}`
      : expectedLicenseId
        ? `id:${expectedLicenseId}`
        : `ip:${clientIp || sessionRecord?.userAgentHash || "global"}`;

    return runWithKeyLock(this._activationLocks, scopeKey, async () => {
      const now = Date.now();
      let entry = this._fallbackAttemptLimits.get(scopeKey) || { failedAttempts: 0, lockedUntilMs: 0 };
      if (entry.lockedUntilMs > now) {
        return {
          ok: false,
          errorCode: "ACCESS_LOCKED",
          retryAfterSec: Math.max(1, Math.ceil((entry.lockedUntilMs - now) / 1000)),
          errorMessage: "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
        };
      }
      if (entry.lockedUntilMs && entry.lockedUntilMs <= now) {
        entry = { failedAttempts: 0, lockedUntilMs: 0 };
        this._fallbackAttemptLimits.delete(scopeKey);
      }

      const { data, error } = await this.client.rpc("saas_activate_license", {
        p_code_hash: codeHash,
        p_session_token_hash: sessionRecord.sessionTokenHash,
        p_recovery_code_hash: sessionRecord.recoveryCodeHash,
        p_url_token_hash: expectedUrlTokenHash || null,
        p_license_id: expectedLicenseId || null,
        p_device_label: sessionRecord.deviceLabel || "Authorized Browser",
        p_user_agent_hash: sessionRecord.userAgentHash || "",
      });
      if (error) throw this._diag("Supabase license activation failed", error);
      const row = Array.isArray(data) ? data[0] : data;
      if (!row || !row.ok) {
        const code = row?.error_code || "INVALID_LICENSE";
        if (code === "ACCESS_LOCKED") {
          const lockUntil = now + this.lockoutMs;
          this._fallbackAttemptLimits.set(scopeKey, { failedAttempts: this.maxAttempts, lockedUntilMs: lockUntil });
          return {
            ok: false,
            errorCode: "ACCESS_LOCKED",
            retryAfterSec: Math.max(1, Math.ceil(this.lockoutMs / 1000)),
            errorMessage:
              row?.error_message ||
              "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
          };
        }
        if (code === "LICENSE_DISABLED" || code === "LICENSE_REVOKED") {
          return {
            ok: false,
            errorCode: code,
            errorMessage: row?.error_message || "This license cannot be activated.",
          };
        }

        const nextAttempts = Number(entry.failedAttempts || 0) + 1;
        if (nextAttempts >= this.maxAttempts) {
          this._fallbackAttemptLimits.set(scopeKey, {
            failedAttempts: nextAttempts,
            lockedUntilMs: now + this.lockoutMs,
          });
          return {
            ok: false,
            errorCode: "ACCESS_LOCKED",
            retryAfterSec: Math.max(1, Math.ceil(this.lockoutMs / 1000)),
            errorMessage:
              "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
          };
        }
        this._fallbackAttemptLimits.set(scopeKey, { failedAttempts: nextAttempts, lockedUntilMs: 0 });
        return {
          ok: false,
          errorCode: "INVALID_LICENSE",
          attemptsRemaining: Math.max(0, this.maxAttempts - nextAttempts),
          errorMessage: "Invalid customer access code or link.",
        };
      }

      this._fallbackAttemptLimits.delete(scopeKey);
      return {
        ok: true,
        license: {
          id: row.license_id,
          urlTokenPrefix: row.url_token_prefix || "",
          codePrefix: row.code_prefix,
          customerLabel: row.customer_label || "",
          activationStatus: row.activation_status,
          maxGenerations: Number(row.max_generations || 3),
          generationsUsed: Number(row.generations_used || 0),
        },
        session: sessionRecord,
        websites: Array.isArray(row.websites) ? row.websites : [],
      };
    });
  }

  async findValidSessionByTokenHash(sessionTokenHash, { expectedUrlTokenHash = null, expectedLicenseId = null } = {}) {
    const { data, error } = await this.readClient.rpc("saas_validate_session", {
      p_session_token_hash: sessionTokenHash,
      p_expected_url_token_hash: expectedUrlTokenHash || null,
      p_expected_license_id: expectedLicenseId || null,
    });
    if (error) {
      console.error("[supabase:session]", redactDiagnosticText(error.message || "saas_validate_session failed"));
      return null;
    }
    if (!data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.valid) return null;
    return {
      session: {
        licenseId: row.license_id,
        deviceLabel: row.device_label || "Authorized Browser",
      },
      license: {
        id: row.license_id,
        urlTokenPrefix: row.url_token_prefix || "",
        codePrefix: row.code_prefix,
        customerLabel: row.customer_label || "",
        activationStatus: row.activation_status,
        maxGenerations: Number(row.max_generations || 3),
        generationsUsed: Number(row.generations_used || 0),
      },
      websites: Array.isArray(row.websites) ? row.websites : [],
    };
  }

  async recoverSessionWithCode({ licenseId = null, expectedUrlTokenHash = null, codeHash, recoveryCodeHash, newSession }) {
    const { data, error } = await this.client.rpc("saas_recover_session", {
      p_code_hash: codeHash,
      p_recovery_code_hash: recoveryCodeHash,
      p_new_session_token_hash: newSession.sessionTokenHash,
      p_new_recovery_code_hash: newSession.recoveryCodeHash,
      p_url_token_hash: expectedUrlTokenHash || null,
      p_license_id: licenseId || null,
      p_device_label: newSession.deviceLabel || "Recovered Browser",
      p_user_agent_hash: newSession.userAgentHash || "",
    });
    if (error || !data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || !row.ok) return null;
    return {
      session: newSession,
      license: {
        id: row.license_id,
        urlTokenPrefix: row.url_token_prefix || "",
        codePrefix: row.code_prefix,
        customerLabel: row.customer_label || "",
        activationStatus: row.activation_status,
        maxGenerations: Number(row.max_generations || 3),
        generationsUsed: Number(row.generations_used || 0),
      },
      websites: Array.isArray(row.websites) ? row.websites : [],
    };
  }

  async revokeSessionByTokenHash(sessionTokenHash) {
    const { error } = await this.client.rpc("saas_revoke_session", {
      p_session_token_hash: sessionTokenHash,
    });
    return !error;
  }

  async listWebsitesForLicense(licenseId, { sessionTokenHash = null, adminJwt = null } = {}) {
    if (sessionTokenHash) {
      const sess = await this.findValidSessionByTokenHash(sessionTokenHash, {
        expectedLicenseId: licenseId || null,
      });
      return sess?.websites || [];
    }
    const list = await this.listLicensesWithWebsites({ adminJwt });
    const found = list.find((l) => l.id === licenseId);
    return found?.websites || [];
  }

  async reserveGenerationSlot({ licenseId, websiteId }) {
    const { data, error } = await this.client.rpc("saas_reserve_generation_slot", {
      p_license_id: licenseId,
      p_website_id: websiteId,
    });
    if (error) throw this._diag("Reserve generation slot failed", error);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      ok: Boolean(row?.ok),
      errorCode: row?.error_code || "RESERVE_FAILED",
      errorMessage: row?.error_message || "Could not reserve generation credit.",
      generationNumber: row?.generation_number || null,
      maxGenerations: Number(row?.max_generations || 3),
      generationsUsed: Number(row?.generations_used || 0),
      generationsRemaining: Number(row?.generations_remaining || 0),
    };
  }

  async uploadPermanentMedia({ licenseId, websiteId, slotKey, mediaKind, ext = "", mimeType, fileName, bytes, sessionTokenHash = "" }) {
    const storagePath = buildSaasStoragePath(licenseId, websiteId, slotKey, ext);
    const buf = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : Buffer.from(bytes);
    const scopedClient = this._makeStorageClient(sessionTokenHash);
    const authMode = this.serviceRoleKey ? "service_role" : sessionTokenHash ? "anon_session_header" : "anon";
    const { error } = await scopedClient.storage.from(this.bucketName).upload(storagePath, buf, {
      contentType: mimeType || "application/octet-stream",
      upsert: true,
    });
    if (error) {
      const status = Number(error?.statusCode || error?.status) || 500;
      const rawMessage = redactDiagnosticText(String(error?.message || "Unknown Storage error"));
      console.error("[supabase:storage]", {
        op: "upload",
        bucket: this.bucketName,
        slotKey,
        mediaKind,
        mimeType: mimeType || "application/octet-stream",
        byteSize: buf.length,
        authMode,
        status,
        code: error?.code || null,
        message: rawMessage,
      });
      const isRlsDenied =
        /row-level security policy/i.test(rawMessage) || status === 403 || String(error?.code || "") === "42501";
      if (isRlsDenied && !this.serviceRoleKey) {
        const diagErr = this._diag("Supabase Storage upload failed", {
          ...error,
          message:
            `${rawMessage}. Configure server-side SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables ` +
            `or install the customer-media Storage INSERT policy cleanly.`,
        });
        diagErr.statusCode = 403;
        throw diagErr;
      }
      const diagErr = this._diag("Supabase Storage upload failed", error);
      if (status >= 400 && status < 600) {
        diagErr.statusCode = status;
      }
      throw diagErr;
    }
    return {
      websiteId,
      licenseId,
      slotKey,
      mediaKind,
      storageBucket: this.bucketName,
      storagePath,
      mimeType,
      fileName,
      byteSize: buf.length,
    };
  }

  async deletePermanentMediaPrefix({ licenseId, websiteId, sessionTokenHash = "" }) {
    const scopedClient = this._makeStorageClient(sessionTokenHash);
    const folder = `${licenseId}/${websiteId}`;
    const { data: listed, error: listErr } = await scopedClient.storage.from(this.bucketName).list(folder);
    if (listErr) {
      console.error("[supabase:storage]", {
        op: "list_for_cleanup",
        bucket: this.bucketName,
        authMode: this.serviceRoleKey ? "service_role" : "anon_session_header",
        message: redactDiagnosticText(listErr?.message || "Failed to list prefix"),
      });
    }
    if (Array.isArray(listed) && listed.length > 0) {
      const paths = listed.map((item) => `${folder}/${item.name}`);
      const { error: rmErr } = await scopedClient.storage.from(this.bucketName).remove(paths);
      if (rmErr) {
        console.error("[supabase:storage]", {
          op: "remove_cleanup",
          bucket: this.bucketName,
          count: paths.length,
          message: redactDiagnosticText(rmErr?.message || "Failed to remove prefix objects"),
        });
      }
    }
  }

  async createDirectUploadAuthorization({
    licenseId,
    websiteId,
    slotKey,
    mediaKind,
    ext = "",
    mimeType,
    fileName,
    byteSize = 0,
    sessionTokenHash = "",
  }) {
    const storagePath = buildSaasStoragePath(licenseId, websiteId, slotKey, ext);
    // Retrying createSignedUploadUrl(..., { upsert: true }) is safe & idempotent:
    // it deterministically mints a signed upload token for the newly-reserved websiteId slot without duplicating records or credits.
    const scopedClient = this._makeStorageClient(sessionTokenHash, { idempotent: true });
    const authMode = this.serviceRoleKey ? "service_role" : sessionTokenHash ? "anon_session_header" : "anon";
    const { data, error } = await scopedClient.storage.from(this.bucketName).createSignedUploadUrl(storagePath, {
      upsert: true,
    });
    if (error || !data?.signedUrl || !data?.token) {
      const status = Number(error?.statusCode || error?.status) || 500;
      const { causeCode, causeSummary } = extractFetchCause(error);
      const rawMessage = redactDiagnosticText(String(error?.message || "Could not create signed upload URL"));
      console.error("[supabase:storage]", {
        op: "create_signed_upload_url",
        bucket: this.bucketName,
        slotKey,
        mediaKind,
        mimeType: mimeType || "application/octet-stream",
        byteSize: Number(byteSize || 0),
        authMode,
        status,
        code: error?.code || causeCode || null,
        message: rawMessage,
        cause: causeSummary || null,
      });
      const isRlsDenied =
        /row-level security policy/i.test(rawMessage) || status === 403 || String(error?.code || "") === "42501";
      if (isRlsDenied && !this.serviceRoleKey) {
        const diagErr = this._diag("Supabase Storage upload authorization failed", {
          ...error,
          message:
            `${rawMessage}. Configure server-side SUPABASE_SERVICE_ROLE_KEY in Vercel Environment Variables ` +
            `or install the customer-media Storage INSERT policy cleanly.`,
        });
        diagErr.statusCode = 403;
        throw diagErr;
      }
      const diagErr = this._diag("Supabase Storage upload authorization failed", error || { message: rawMessage });
      if (causeCode === "ETIMEDOUT") diagErr.statusCode = 504;
      else if (isTransientTransportError(error)) diagErr.statusCode = 503;
      else if (status >= 400 && status < 600) diagErr.statusCode = status;
      throw diagErr;
    }

    return {
      uploadMode: "supabase-signed",
      slotKey,
      mediaKind,
      storageBucket: this.bucketName,
      storagePath,
      signedUrl: data.signedUrl,
      tusEndpoint: `${this.baseUrl}/storage/v1/upload/resumable/sign`,
      token: data.token,
      contentType: mimeType || "application/octet-stream",
      byteSize: Number(byteSize || 0),
      fileName: fileName || `${slotKey}${ext}`,
    };
  }

  async verifyUploadedMediaObject({ licenseId, websiteId, storagePath, sessionTokenHash = "" }) {
    const folder = `${licenseId}/${websiteId}`;
    if (!String(storagePath || "").startsWith(`${folder}/`)) return false;
    const expectedName = path.posix.basename(storagePath);
    const scopedClient = this._makeStorageClient(sessionTokenHash, { idempotent: true });
    const { data: listed, error } = await scopedClient.storage.from(this.bucketName).list(folder, {
      limit: 50,
      search: expectedName,
    });
    if (error || !Array.isArray(listed)) return false;
    return listed.some((entry) => entry?.name === expectedName);
  }

  async copyOwnedMediaObject({
    sourcePublicSlug,
    sourceSlotKey,
    expectedLicenseId,
    targetWebsiteId,
    targetSlotKey,
    ext = "",
    fileName = "",
    sessionTokenHash = "",
  }) {
    if (!isSafeIdentifier(sourcePublicSlug) || !isSafeIdentifier(sourceSlotKey)) return null;
    const { data: metaRows, error: metaErr } = await this.readClient.rpc("saas_read_media_meta", {
      p_slug: sourcePublicSlug,
      p_slot_key: sourceSlotKey,
    });
    if (metaErr || !metaRows) return null;
    const mediaRow = Array.isArray(metaRows) ? metaRows[0] : metaRows;
    if (!mediaRow?.storage_path) return null;
    if (!String(mediaRow.storage_path).startsWith(`${expectedLicenseId}/`)) {
      return null;
    }

    const bucket = mediaRow.storage_bucket || this.bucketName;
    const srcExt = ext || path.posix.extname(mediaRow.storage_path) || "";
    const targetPath = buildSaasStoragePath(expectedLicenseId, targetWebsiteId, targetSlotKey, srcExt);
    const storageClient = this._makeStorageClient(sessionTokenHash);

    const { error: copyErr } = await storageClient.storage.from(bucket).copy(mediaRow.storage_path, targetPath);
    if (copyErr) {
      const { data: dlData, error: dlErr } = await storageClient.storage.from(bucket).download(mediaRow.storage_path);
      if (dlErr || !dlData) return null;
      const buf = Buffer.from(await dlData.arrayBuffer());
      return this.uploadPermanentMedia({
        licenseId: expectedLicenseId,
        websiteId: targetWebsiteId,
        slotKey: targetSlotKey,
        mediaKind: mediaRow.mime_type?.startsWith("audio/") ? "audio" : mediaRow.mime_type?.startsWith("video/") ? "video" : "image",
        ext: srcExt,
        mimeType: mediaRow.mime_type || dlData.type || "application/octet-stream",
        fileName: fileName || `${targetSlotKey}${srcExt}`,
        bytes: buf,
        sessionTokenHash,
      });
    }

    // Download size metadata via list() cleanly without buffering full object in Vercel memory
    let byteSize = 1;
    const folder = `${expectedLicenseId}/${targetWebsiteId}`;
    const targetName = path.posix.basename(targetPath);
    const { data: listed } = await storageClient.storage.from(bucket).list(folder, { limit: 20, search: targetName });
    const found = Array.isArray(listed) ? listed.find((i) => i?.name === targetName) : null;
    if (found?.metadata?.size) byteSize = Math.max(1, Number(found.metadata.size));

    return {
      websiteId: targetWebsiteId,
      licenseId: expectedLicenseId,
      slotKey: targetSlotKey,
      mediaKind: mediaRow.mime_type?.startsWith("audio/") ? "audio" : mediaRow.mime_type?.startsWith("video/") ? "video" : "image",
      storageBucket: bucket,
      storagePath: targetPath,
      mimeType: mediaRow.mime_type || "application/octet-stream",
      fileName: fileName || targetName,
      byteSize,
    };
  }

  async createPublishedMediaSignedUrl({ publicSlug, slotKey, expiresInSec = 3600, redirectAllTypes = false }) {
    if (!isSafeIdentifier(publicSlug) || !isSafeIdentifier(slotKey)) return null;
    const { data: metaRows, error: metaErr } = await this.readClient.rpc("saas_read_media_meta", {
      p_slug: publicSlug,
      p_slot_key: slotKey,
    });
    if (metaErr || !metaRows) return null;
    const mediaRow = Array.isArray(metaRows) ? metaRows[0] : metaRows;
    if (!mediaRow?.storage_path) return null;
    const mime = String(mediaRow.mime_type || "application/octet-stream").toLowerCase();
    const isStreamingOrLarge = redirectAllTypes || mime.startsWith("audio/") || mime.startsWith("video/");
    if (!isStreamingOrLarge) return null;

    const storageClient = this._makeStorageClient("", { idempotent: true });
    const { data, error } = await storageClient.storage
      .from(mediaRow.storage_bucket || this.bucketName)
      .createSignedUrl(mediaRow.storage_path, expiresInSec);
    if (error || !data?.signedUrl) return null;
    return {
      signedUrl: data.signedUrl,
      mimeType: mediaRow.mime_type || "application/octet-stream",
    };
  }

  async commitGeneration({ websiteId, licenseId, displayName, partnerName, snapshotConfig, publicSlug, mediaItems = [] }) {
    const sqlMedia = mediaItems.map((m) => ({
      slot_key: m.slotKey,
      media_kind: m.mediaKind,
      storage_bucket: m.storageBucket || this.bucketName,
      storage_path: m.storagePath,
      mime_type: m.mimeType,
      file_name: m.fileName,
      byte_size: m.byteSize,
    }));
    const { data, error } = await this.client.rpc("saas_commit_generation", {
      p_website_id: websiteId,
      p_license_id: licenseId,
      p_display_name: displayName,
      p_partner_name: partnerName,
      p_snapshot_config: snapshotConfig,
      p_public_slug: publicSlug,
      p_media_items: sqlMedia,
    });
    if (error) throw this._diag("Commit website generation failed", error);
    const row = Array.isArray(data) ? data[0] : data;
    return {
      ok: Boolean(row?.ok),
      errorCode: row?.error_code || "COMMIT_FAILED",
      errorMessage: row?.error_message || "Failed to save website snapshot.",
      websiteId: row?.website_id || websiteId,
      publicSlug: row?.public_slug || publicSlug,
      generationNumber: Number(row?.generation_number || 1),
      maxGenerations: Number(row?.max_generations || 3),
      generationsUsed: Number(row?.generations_used || 0),
      generationsRemaining: Number(row?.generations_remaining || 0),
    };
  }

  async abortGeneration({ websiteId, licenseId }) {
    // saas_abort_generation is idempotent via status='reserved' row guard; allow bounded transient retries.
    const { data, error } = await this.readClient.rpc("saas_abort_generation", {
      p_website_id: websiteId,
      p_license_id: licenseId,
    });
    if (error) {
      const { causeCode, causeSummary } = extractFetchCause(error);
      console.error("[supabase:rollback]", {
        op: "saas_abort_generation",
        code: error?.code || causeCode || null,
        message: redactDiagnosticText(error?.message || "abort_generation RPC failed"),
        cause: causeSummary || null,
      });
      throw this._diag("Generation rollback failed", error);
    }
    const row = Array.isArray(data) ? data[0] : data;
    return {
      rolledBack: Boolean(row?.rolled_back),
      generationsUsed: Number(row?.generations_used || 0),
      generationsRemaining: Number(row?.generations_remaining || 0),
    };
  }

  async getPublishedWebsiteBySlug(publicSlug) {
    if (!isSafeIdentifier(publicSlug)) return null;
    const { data, error } = await this.readClient.rpc("saas_get_published_site", { p_slug: publicSlug });
    if (error) {
      console.error("[supabase:public]", redactDiagnosticText(error.message || "saas_get_published_site failed"));
      return null;
    }
    if (!data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return null;
    let parsedSnapshot = row.snapshot_config;
    if (typeof parsedSnapshot === "string") {
      try {
        parsedSnapshot = JSON.parse(parsedSnapshot);
      } catch {
        parsedSnapshot = {};
      }
    }
    return {
      websiteId: row.website_id,
      publicSlug: row.public_slug,
      generationNumber: row.generation_number,
      displayName: row.display_name,
      partnerName: row.partner_name,
      snapshot: parsedSnapshot && typeof parsedSnapshot === "object" ? parsedSnapshot : {},
      createdAt: row.created_at,
    };
  }

  async readPermanentMedia({ publicSlug, slotKey }) {
    if (!isSafeIdentifier(publicSlug) || !isSafeIdentifier(slotKey)) return null;
    const { data: metaRows, error: metaErr } = await this.readClient.rpc("saas_read_media_meta", {
      p_slug: publicSlug,
      p_slot_key: slotKey,
    });
    if (metaErr || !metaRows) return null;
    const mediaRow = Array.isArray(metaRows) ? metaRows[0] : metaRows;
    if (!mediaRow) return null;

    const storageClient = this._makeStorageClient("", { idempotent: true });
    const { data, error } = await storageClient.storage
      .from(mediaRow.storage_bucket || this.bucketName)
      .download(mediaRow.storage_path);
    if (error || !data) {
      if (error) {
        console.error("[supabase:storage]", {
          op: "download",
          bucket: mediaRow.storage_bucket || this.bucketName,
          slotKey,
          authMode: this.serviceRoleKey ? "service_role" : "anon",
          message: redactDiagnosticText(error?.message || "Storage download failed"),
        });
      }
      return null;
    }
    const arr = await data.arrayBuffer();
    return {
      slotKey,
      mimeType: mediaRow.mime_type || data.type || "application/octet-stream",
      bytes: Buffer.from(arr),
    };
  }
}
