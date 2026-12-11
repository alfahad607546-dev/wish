/**
 * DEV-ONLY MOCK DATA REPOSITORY & DATABASE-READY INTERFACES
 * ---------------------------------------------------------------------------
 * IMPORTANT:
 * This module implements a development-only mock storage repository backed by
 * either in-memory Maps or local JSON/binary files under `.mock-db/`.
 *
 * It separates:
 *  - Customer records & private secret editing credential hashes
 *  - Public website customization projections
 *  - Isolated per-customer photo & audio media objects
 *
 * Replace `MockCustomerRepository` with a PostgreSQL/Supabase/Prisma repository
 * and S3/R2/Vercel Blob storage adapter in the next phase without changing callers.
 */
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { isSafeIdentifier } from "./mediaValidation.js";

export function hashSecretToken(rawToken) {
  return crypto.createHash("sha256").update(String(rawToken || ""), "utf8").digest("hex");
}

export function generateSecureSecretToken() {
  // 24 random bytes (192 bits) -> URL-safe unpredictable credential
  return crypto.randomBytes(24).toString("base64url");
}

export function generateWebsiteId() {
  return `site_${crypto.randomBytes(8).toString("hex")}`;
}

export function generateUniqueSlugSuffix() {
  return crypto.randomBytes(4).toString("hex");
}

export function timingSafeHashMatch(hashA, hashB) {
  if (typeof hashA !== "string" || typeof hashB !== "string") return false;
  const bufA = Buffer.from(hashA, "utf8");
  const bufB = Buffer.from(hashB, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export class MockCustomerRepository {
  /**
   * @param {{ persistenceDir?: string | null }} options
   * Pass `persistenceDir: null` for isolated ephemeral unit tests, or a directory
   * path (e.g. `.mock-db`) for local dev persistence across server restarts.
   */
  constructor({ persistenceDir = null } = {}) {
    this.isDevMockStorage = true;
    this.persistenceDir = persistenceDir ? path.resolve(persistenceDir) : null;
    this.recordsById = new Map(); // websiteId -> record
    this.idBySlug = new Map(); // publicSlug -> websiteId
    this.idByTokenHash = new Map(); // sha256(token) -> websiteId
    this.mediaStore = new Map(); // `${websiteId}/${assetKey}` -> { bytes, mimeType, fileName, size, updatedAt }
    this._loaded = false;
  }

  async ensureLoaded() {
    if (this._loaded) return;
    this._loaded = true;
    if (!this.persistenceDir) return;

    try {
      const dbFile = path.join(this.persistenceDir, "customers.json");
      const raw = await fs.readFile(dbFile, "utf8");
      const parsed = JSON.parse(raw);
      for (const rec of parsed.records || []) {
        this.recordsById.set(rec.websiteId, rec);
        this.idBySlug.set(rec.publicSlug, rec.websiteId);
        this.idByTokenHash.set(rec.editTokenHash, rec.websiteId);
      }
    } catch {
      // Fresh dev mock store when customers.json does not exist yet
    }
  }

  async _persistIndex() {
    if (!this.persistenceDir) return;
    await fs.mkdir(this.persistenceDir, { recursive: true });
    const dbFile = path.join(this.persistenceDir, "customers.json");
    const records = Array.from(this.recordsById.values());
    await fs.writeFile(dbFile, JSON.stringify({ devMock: true, records }, null, 2), "utf8");
  }

  async createCustomerRecord(record) {
    await this.ensureLoaded();
    if (this.recordsById.has(record.websiteId)) {
      throw new Error(`Duplicate websiteId: ${record.websiteId}`);
    }
    if (this.idBySlug.has(record.publicSlug)) {
      throw new Error(`Duplicate publicSlug: ${record.publicSlug}`);
    }
    const stored = structuredClone(record);
    this.recordsById.set(stored.websiteId, stored);
    this.idBySlug.set(stored.publicSlug, stored.websiteId);
    this.idByTokenHash.set(stored.editTokenHash, stored.websiteId);
    await this._persistIndex();
    return structuredClone(stored);
  }

  async findRecordByPublicSlugOrId(slugOrId) {
    await this.ensureLoaded();
    const key = String(slugOrId || "").trim();
    if (!key) return null;
    const bySlugId = this.idBySlug.get(key);
    const rec = bySlugId ? this.recordsById.get(bySlugId) : this.recordsById.get(key);
    return rec ? structuredClone(rec) : null;
  }

  async findRecordBySecretToken(rawToken, expectedSlug = null) {
    await this.ensureLoaded();
    if (typeof rawToken !== "string" || rawToken.length < 16) return null;
    const candidateHash = hashSecretToken(rawToken);
    for (const [storedHash, websiteId] of this.idByTokenHash.entries()) {
      if (timingSafeHashMatch(candidateHash, storedHash)) {
        const rec = this.recordsById.get(websiteId);
        if (!rec) return null;
        if (expectedSlug && rec.publicSlug !== expectedSlug) return null;
        return structuredClone(rec);
      }
    }
    return null;
  }

  async updateCustomerRecord(websiteId, updaterFn) {
    await this.ensureLoaded();
    const existing = this.recordsById.get(websiteId);
    if (!existing) return null;

    const prevSlug = existing.publicSlug;
    const updated = updaterFn(structuredClone(existing));
    if (updated.publicSlug !== prevSlug) {
      if (this.idBySlug.has(updated.publicSlug) && this.idBySlug.get(updated.publicSlug) !== websiteId) {
        throw new Error("Target public slug is already taken.");
      }
      this.idBySlug.delete(prevSlug);
      this.idBySlug.set(updated.publicSlug, websiteId);
    }

    updated.updatedAt = new Date().toISOString();
    this.recordsById.set(websiteId, updated);
    await this._persistIndex();
    return structuredClone(updated);
  }

  async saveCustomerMedia({ slug, websiteId, assetKey, bytes, mimeType, fileName }) {
    await this.ensureLoaded();
    const ownerKey = slug || websiteId;
    if (!isSafeIdentifier(ownerKey) || !isSafeIdentifier(assetKey)) {
      throw new Error("Unsafe storage identifier rejected.");
    }
    const buf = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : Buffer.from(bytes);
    const meta = {
      slug: ownerKey,
      websiteId: websiteId || ownerKey,
      assetKey,
      mimeType,
      fileName,
      size: buf.length,
      updatedAt: new Date().toISOString(),
    };
    const compositeKey = `${ownerKey}/${assetKey}`;
    this.mediaStore.set(compositeKey, { ...meta, bytes: buf });

    if (this.persistenceDir) {
      const customerDir = path.join(this.persistenceDir, "customers", ownerKey);
      const safeTarget = path.normalize(path.join(customerDir, assetKey));
      if (!safeTarget.startsWith(customerDir)) {
        throw new Error("Path traversal blocked.");
      }
      await fs.mkdir(customerDir, { recursive: true });
      await fs.writeFile(safeTarget, buf);
      await fs.writeFile(`${safeTarget}.meta.json`, JSON.stringify(meta, null, 2), "utf8");
    }

    return meta;
  }

  async readCustomerMedia(websiteId, assetKey) {
    await this.ensureLoaded();
    if (!isSafeIdentifier(websiteId) || !isSafeIdentifier(assetKey)) {
      return null;
    }
    const compositeKey = `${websiteId}/${assetKey}`;
    if (this.mediaStore.has(compositeKey)) {
      const entry = this.mediaStore.get(compositeKey);
      return { ...entry, bytes: Buffer.from(entry.bytes) };
    }
    if (this.persistenceDir) {
      try {
        const customerDir = path.join(this.persistenceDir, "customers", websiteId);
        const safeTarget = path.normalize(path.join(customerDir, assetKey));
        if (!safeTarget.startsWith(customerDir)) return null;
        const [bytes, metaRaw] = await Promise.all([
          fs.readFile(safeTarget),
          fs.readFile(`${safeTarget}.meta.json`, "utf8"),
        ]);
        const meta = JSON.parse(metaRaw);
        this.mediaStore.set(compositeKey, { ...meta, bytes });
        return { ...meta, bytes: Buffer.from(bytes) };
      } catch {
        return null;
      }
    }
    return null;
  }

  async deleteCustomerMedia(websiteId, assetKey) {
    await this.ensureLoaded();
    if (!isSafeIdentifier(websiteId) || !isSafeIdentifier(assetKey)) return false;
    this.mediaStore.delete(`${websiteId}/${assetKey}`);
    if (this.persistenceDir) {
      const customerDir = path.join(this.persistenceDir, "customers", websiteId);
      const safeTarget = path.normalize(path.join(customerDir, assetKey));
      if (safeTarget.startsWith(customerDir)) {
        await fs.rm(safeTarget, { force: true }).catch(() => {});
        await fs.rm(`${safeTarget}.meta.json`, { force: true }).catch(() => {});
      }
    }
    return true;
  }
}
