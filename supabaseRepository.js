/**
 * SUPABASE REPOSITORY (Postgres `birthday_sites` + Storage `birthday-media`)
 * ---------------------------------------------------------------------------
 * Uses ONLY `SUPABASE_URL` and `SUPABASE_ANON_KEY` via `@supabase/supabase-js`.
 * Zero elevated server keys are required or stored.
 * All mutations and private Storage writes are protected by Postgres RLS,
 * SECURITY DEFINER RPC functions, and per-customer `x-edit-token-hash` verification.
 *
 * Table: `birthday_sites` (`id, slug, edit_token_hash, customer_config, created_at, updated_at`)
 * Storage paths: `{slug}/photos/...`, `{slug}/portrait/...`, `{slug}/audio/...`
 */
import { createClient } from "@supabase/supabase-js";
import { isSafeIdentifier } from "./mediaValidation.js";
import { hashSecretToken } from "./customerRepository.js";

export const DEFAULT_SUPABASE_BUCKET = "birthday-media";

export function isSupabaseConfigured(env = process.env) {
  return Boolean(
    env?.SUPABASE_URL &&
      String(env.SUPABASE_URL).trim().startsWith("http") &&
      env?.SUPABASE_ANON_KEY &&
      String(env.SUPABASE_ANON_KEY).trim().length > 20
  );
}

export function buildStorageObjectPath(slug, assetKey) {
  if (!isSafeIdentifier(slug) || !isSafeIdentifier(assetKey)) {
    throw new Error("Unsafe storage identifier rejected.");
  }
  if (/^photo-\d{2}$/.test(assetKey)) {
    return `${slug}/photos/${assetKey}`;
  }
  if (assetKey === "portrait-artwork") {
    return `${slug}/portrait/${assetKey}`;
  }
  if (assetKey === "background-music") {
    return `${slug}/audio/${assetKey}`;
  }
  return `${slug}/media/${assetKey}`;
}

export class SupabaseCustomerRepository {
  constructor({
    supabaseUrl = process.env.SUPABASE_URL,
    anonKey = process.env.SUPABASE_ANON_KEY,
    bucketName = DEFAULT_SUPABASE_BUCKET,
    tableName = "birthday_sites",
    fetchImpl = globalThis.fetch,
  } = {}) {
    if (!supabaseUrl || !anonKey) {
      throw new Error("SUPABASE_URL and SUPABASE_ANON_KEY must be configured.");
    }
    this.isDevMockStorage = false;
    this.baseUrl = String(supabaseUrl).trim().replace(/\/+$/, "");
    this.anonKey = String(anonKey).trim();
    this.bucketName = String(bucketName || DEFAULT_SUPABASE_BUCKET).trim();
    this.tableName = tableName;
    this.fetch = typeof fetchImpl === "function" ? fetchImpl.bind(globalThis) : undefined;
    this.client = this._makeClient();
  }

  _makeClient(extraHeaders = {}) {
    return createClient(this.baseUrl, this.anonKey, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
        detectSessionInUrl: false,
      },
      global: {
        ...(this.fetch ? { fetch: this.fetch } : {}),
        headers: extraHeaders,
      },
    });
  }

  _rowToRecord(row, knownTokenHash = null) {
    if (!row) return null;
    const cfg = row.customer_config || {};
    return {
      ...cfg,
      id: row.id,
      websiteId: cfg.websiteId || row.id,
      publicSlug: row.slug,
      editTokenHash: knownTokenHash || null,
      createdAt: row.created_at || cfg.createdAt,
      updatedAt: row.updated_at || cfg.updatedAt,
    };
  }

  _recordToConfig(record) {
    const { editTokenHash: _dropHash, id: _dropId, ...safeConfig } = record;
    return safeConfig;
  }

  _createDiagnosticError(stage, error, context = {}) {
    const code = error?.code || null;
    const status = Number(error?.statusCode || error?.status) || 500;
    const rawMsg = String(error?.message || "Unknown Supabase error");
    console.error(`[supabase:${stage}]`, {
      code,
      status,
      slug: context.slug || null,
      assetKey: context.assetKey || null,
      message: rawMsg,
    });
    let publicMessage = `${stage}: ${rawMsg}`;
    if (code === "PGRST202") {
      publicMessage = `${stage}: Supabase SQL functions are not installed yet (${rawMsg}). Run supabase-setup.sql in Supabase SQL Editor.`;
    }
    const err = new Error(publicMessage);
    err.code = code;
    err.statusCode = status >= 400 && status < 600 ? status : 500;
    err.publicMessage = publicMessage;
    return err;
  }

  async createCustomerRecord(record) {
    const { data, error } = await this.client.rpc("create_birthday_site", {
      p_slug: record.publicSlug,
      p_edit_token_hash: record.editTokenHash,
      p_customer_config: this._recordToConfig(record),
    });

    if (error) {
      throw this._createDiagnosticError("Supabase insert failed", error, { slug: record.publicSlug });
    }
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) {
      throw this._createDiagnosticError("Supabase insert returned no record", { message: "Empty RPC response" }, { slug: record.publicSlug });
    }
    return this._rowToRecord(row, record.editTokenHash);
  }

  async findRecordByPublicSlugOrId(slugOrId) {
    const key = String(slugOrId || "").trim();
    if (!isSafeIdentifier(key)) return null;

    const { data, error } = await this.client.rpc("get_public_birthday_site", {
      p_slug: key,
    });
    if (error) {
      throw this._createDiagnosticError("Supabase public lookup failed", error, { slug: key });
    }
    if (!data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    return this._rowToRecord(row, null);
  }

  async findRecordBySecretToken(rawToken, expectedSlug = null) {
    const cleanToken = typeof rawToken === "string" ? rawToken.trim() : "";
    if (!cleanToken || cleanToken.length < 16) return null;
    if (expectedSlug && cleanToken === String(expectedSlug).trim()) return null;

    const candidateHash = hashSecretToken(cleanToken);
    const slugFilter = expectedSlug && isSafeIdentifier(expectedSlug) ? expectedSlug : null;

    const { data, error } = await this.client.rpc("verify_birthday_site_edit", {
      p_token_hash: candidateHash,
      p_slug: slugFilter,
    });
    if (error) {
      throw this._createDiagnosticError("Supabase edit verification failed", error, { slug: slugFilter });
    }
    if (typeof data === "boolean") {
      throw this._createDiagnosticError(
        "Supabase edit verification schema mismatch",
        {
          code: "SCHEMA_MISMATCH",
          statusCode: 500,
          message:
            "verify_birthday_site_edit returned a boolean instead of the customer row. Re-run supabase-setup.sql in Supabase SQL Editor.",
        },
        { slug: slugFilter }
      );
    }
    if (!data) return null;
    const row = Array.isArray(data) ? data[0] : data;
    if (!row || typeof row !== "object") return null;
    if (expectedSlug && row.slug !== expectedSlug) return null;
    return this._rowToRecord(row, candidateHash);
  }

  async updateCustomerRecord(websiteIdOrId, updaterFn, { currentRecord = null, editTokenHash = null } = {}) {
    const tokenHash = editTokenHash || currentRecord?.editTokenHash || null;
    if (!tokenHash) {
      throw new Error("Unauthorized update: missing secret edit token hash.");
    }

    let existingRec = currentRecord;
    if (!existingRec) {
      const { data: verified, error: verifyErr } = await this.client.rpc("verify_birthday_site_edit", {
        p_token_hash: tokenHash,
        p_slug: null,
      });
      if (verifyErr) return null;
      const row = Array.isArray(verified) ? verified[0] : verified;
      if (!row || (String(row.id) !== String(websiteIdOrId) && String(row.slug) !== String(websiteIdOrId))) {
        return null;
      }
      existingRec = this._rowToRecord(row, tokenHash);
    }

    const nextRec = updaterFn(structuredClone(existingRec));
    const { data, error } = await this.client.rpc("update_birthday_site", {
      p_id: existingRec.id,
      p_token_hash: tokenHash,
      p_new_slug: nextRec.publicSlug,
      p_customer_config: this._recordToConfig(nextRec),
    });

    if (error) {
      throw this._createDiagnosticError("Supabase update failed", error, { slug: nextRec.publicSlug });
    }
    const updatedRow = Array.isArray(data) ? data[0] : data;
    if (!updatedRow) {
      throw this._createDiagnosticError(
        "Supabase update rejected",
        { message: "Row update denied or secret token mismatch", statusCode: 401 },
        { slug: nextRec.publicSlug }
      );
    }
    return this._rowToRecord(updatedRow, tokenHash);
  }

  async saveCustomerMedia({ slug, assetKey, bytes, mimeType, fileName, editTokenHash = null }) {
    if (!isSafeIdentifier(slug) || !isSafeIdentifier(assetKey)) {
      throw new Error("Unsafe storage identifier rejected.");
    }
    if (!editTokenHash) {
      throw new Error("Unauthorized media upload: editTokenHash required.");
    }
    const buf = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : Buffer.from(bytes);
    const objectPath = buildStorageObjectPath(slug, assetKey);
    const scopedClient = this._makeClient({ "x-edit-token-hash": editTokenHash });

    const { error } = await scopedClient.storage.from(this.bucketName).upload(objectPath, buf, {
      contentType: mimeType || "application/octet-stream",
      upsert: true,
    });
    if (error) {
      throw this._createDiagnosticError("Supabase Storage upload failed", error, { slug, assetKey });
    }

    return {
      slug,
      assetKey,
      storagePath: objectPath,
      mimeType,
      fileName,
      size: buf.length,
      updatedAt: new Date().toISOString(),
    };
  }

  async readCustomerMedia(slug, assetKey) {
    if (!isSafeIdentifier(slug) || !isSafeIdentifier(assetKey)) return null;
    const primaryPath = buildStorageObjectPath(slug, assetKey);
    const pathsToTry = [primaryPath, `${slug}/${assetKey}`];

    for (const objectPath of pathsToTry) {
      const { data, error } = await this.client.storage.from(this.bucketName).download(objectPath);
      if (!error && data) {
        const arrayBuf = await data.arrayBuffer();
        return {
          slug,
          assetKey,
          mimeType: data.type || "application/octet-stream",
          bytes: Buffer.from(arrayBuf),
        };
      }
    }
    return null;
  }

  async deleteCustomerMedia(slug, assetKey, { editTokenHash = null } = {}) {
    if (!isSafeIdentifier(slug) || !isSafeIdentifier(assetKey)) return false;
    const primaryPath = buildStorageObjectPath(slug, assetKey);
    const scopedClient = editTokenHash ? this._makeClient({ "x-edit-token-hash": editTokenHash }) : this.client;

    const { error } = await scopedClient.storage
      .from(this.bucketName)
      .remove([primaryPath, `${slug}/${assetKey}`]);
    return !error;
  }
}
