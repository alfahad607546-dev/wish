/**
 * SERVER-SIDE ONLY SUPABASE REPOSITORY (Postgres `birthday_sites` + Storage)
 * ---------------------------------------------------------------------------
 * Uses `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` exclusively in server-side
 * API handlers (`serve.mjs` / `api/*.js`). Never import in browser scripts.
 *
 * Table: `birthday_sites`
 * Columns: `id, slug, edit_token_hash, customer_config, created_at, updated_at`
 * Storage: Private bucket (`birthday-media` by default), paths isolated by `<slug>/<assetKey>`.
 */
import { isSafeIdentifier } from "./mediaValidation.js";
import { hashSecretToken, timingSafeHashMatch } from "./customerRepository.js";

export const DEFAULT_SUPABASE_BUCKET = "birthday-media";

export function isSupabaseConfigured(env = process.env) {
  return Boolean(
    env?.SUPABASE_URL &&
      String(env.SUPABASE_URL).startsWith("http") &&
      env?.SUPABASE_SERVICE_ROLE_KEY &&
      String(env.SUPABASE_SERVICE_ROLE_KEY).length > 20
  );
}

export class SupabaseCustomerRepository {
  constructor({
    supabaseUrl = process.env.SUPABASE_URL,
    serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY,
    bucketName = process.env.SUPABASE_STORAGE_BUCKET || DEFAULT_SUPABASE_BUCKET,
    tableName = "birthday_sites",
    fetchImpl = globalThis.fetch,
  } = {}) {
    if (!supabaseUrl || !serviceRoleKey) {
      throw new Error("SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY must be configured on the server.");
    }
    this.isDevMockStorage = false;
    this.baseUrl = String(supabaseUrl).trim().replace(/\/+$/, "");
    this.serviceRoleKey = String(serviceRoleKey).trim();
    this.bucketName = String(bucketName || DEFAULT_SUPABASE_BUCKET).trim();
    this.tableName = tableName;
    this.fetch = fetchImpl.bind(globalThis);
    this._bucketVerified = false;
  }

  _headers(extra = {}) {
    return {
      apikey: this.serviceRoleKey,
      Authorization: `Bearer ${this.serviceRoleKey}`,
      ...extra,
    };
  }

  _rowToRecord(row) {
    if (!row) return null;
    const cfg = row.customer_config || {};
    return {
      ...cfg,
      id: row.id,
      websiteId: cfg.websiteId || row.id,
      publicSlug: row.slug,
      editTokenHash: row.edit_token_hash,
      createdAt: row.created_at || cfg.createdAt,
      updatedAt: row.updated_at || cfg.updatedAt,
    };
  }

  _recordToConfig(record) {
    const { editTokenHash: _dropHash, id: _dropId, ...safeConfig } = record;
    return safeConfig;
  }

  async _ensureStorageBucket() {
    if (this._bucketVerified) return;
    const checkRes = await this.fetch(`${this.baseUrl}/storage/v1/bucket/${encodeURIComponent(this.bucketName)}`, {
      method: "GET",
      headers: this._headers(),
    });
    if (checkRes.ok) {
      this._bucketVerified = true;
      return;
    }
    const createRes = await this.fetch(`${this.baseUrl}/storage/v1/bucket`, {
      method: "POST",
      headers: this._headers({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        id: this.bucketName,
        name: this.bucketName,
        public: false,
      }),
    });
    if (!createRes.ok && createRes.status !== 409) {
      const msg = await createRes.text().catch(() => "");
      throw new Error(`Supabase Storage bucket initialization failed (${createRes.status}): ${msg}`);
    }
    this._bucketVerified = true;
  }

  async createCustomerRecord(record) {
    const payload = {
      slug: record.publicSlug,
      edit_token_hash: record.editTokenHash,
      customer_config: this._recordToConfig(record),
      created_at: record.createdAt || new Date().toISOString(),
      updated_at: record.updatedAt || new Date().toISOString(),
    };

    const res = await this.fetch(`${this.baseUrl}/rest/v1/${this.tableName}`, {
      method: "POST",
      headers: this._headers({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
      body: JSON.stringify(payload),
    });

    if (!res.ok) {
      const detail = await res.text().catch(() => "");
      throw new Error(`Supabase insert failed (${res.status}): ${detail}`);
    }
    const rows = await res.json();
    return this._rowToRecord(Array.isArray(rows) ? rows[0] : rows);
  }

  async findRecordByPublicSlugOrId(slugOrId) {
    const key = String(slugOrId || "").trim();
    if (!isSafeIdentifier(key)) return null;

    // Never request `edit_token_hash` on public lookups
    const queryUrl = `${this.baseUrl}/rest/v1/${this.tableName}?slug=eq.${encodeURIComponent(
      key
    )}&select=id,slug,customer_config,created_at,updated_at&limit=1`;
    const res = await this.fetch(queryUrl, {
      method: "GET",
      headers: this._headers(),
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (Array.isArray(rows) && rows.length > 0) {
      return this._rowToRecord(rows[0]);
    }
    return null;
  }

  async findRecordBySecretToken(rawToken, expectedSlug = null) {
    if (typeof rawToken !== "string" || rawToken.length < 16) return null;
    const candidateHash = hashSecretToken(rawToken);

    let url = `${this.baseUrl}/rest/v1/${this.tableName}?edit_token_hash=eq.${encodeURIComponent(
      candidateHash
    )}&select=id,slug,edit_token_hash,customer_config,created_at,updated_at&limit=1`;
    if (expectedSlug && isSafeIdentifier(expectedSlug)) {
      url += `&slug=eq.${encodeURIComponent(expectedSlug)}`;
    }

    const res = await this.fetch(url, {
      method: "GET",
      headers: this._headers(),
    });
    if (!res.ok) return null;
    const rows = await res.json();
    if (!Array.isArray(rows) || rows.length === 0) return null;
    const row = rows[0];

    // Defense in depth: constant-time verification of hash & optional slug match
    if (!timingSafeHashMatch(candidateHash, row.edit_token_hash)) {
      return null;
    }
    if (expectedSlug && row.slug !== expectedSlug) {
      return null;
    }
    return this._rowToRecord(row);
  }

  async updateCustomerRecord(websiteIdOrId, updaterFn) {
    // Look up current row by id (UUID or integer primary key) OR slug using service role
    const byId = /^(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\d+)$/i.test(String(websiteIdOrId));
    const filterCol = byId ? "id" : "slug";
    const getUrl = `${this.baseUrl}/rest/v1/${this.tableName}?${filterCol}=eq.${encodeURIComponent(
      websiteIdOrId
    )}&select=*&limit=1`;

    const existingRes = await this.fetch(getUrl, { method: "GET", headers: this._headers() });
    if (!existingRes.ok) return null;
    const existingRows = await existingRes.json();
    if (!Array.isArray(existingRows) || existingRows.length === 0) return null;

    const existingRec = this._rowToRecord(existingRows[0]);
    const nextRec = updaterFn(structuredClone(existingRec));
    const now = new Date().toISOString();
    nextRec.updatedAt = now;

    const patchUrl = `${this.baseUrl}/rest/v1/${this.tableName}?id=eq.${encodeURIComponent(
      existingRec.id
    )}&edit_token_hash=eq.${encodeURIComponent(existingRec.editTokenHash)}`;

    const patchRes = await this.fetch(patchUrl, {
      method: "PATCH",
      headers: this._headers({
        "Content-Type": "application/json",
        Prefer: "return=representation",
      }),
      body: JSON.stringify({
        slug: nextRec.publicSlug,
        customer_config: this._recordToConfig(nextRec),
        updated_at: now,
      }),
    });

    if (!patchRes.ok) {
      const msg = await patchRes.text().catch(() => "");
      throw new Error(`Supabase update failed (${patchRes.status}): ${msg}`);
    }
    const updatedRows = await patchRes.json();
    return this._rowToRecord(Array.isArray(updatedRows) ? updatedRows[0] : updatedRows);
  }

  async saveCustomerMedia({ slug, assetKey, bytes, mimeType, fileName }) {
    if (!isSafeIdentifier(slug) || !isSafeIdentifier(assetKey)) {
      throw new Error("Unsafe storage identifier rejected.");
    }
    await this._ensureStorageBucket();
    const buf = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : Buffer.from(bytes);
    const objectPath = `${slug}/${assetKey}`;

    const res = await this.fetch(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucketName)}/${objectPath}`,
      {
        method: "POST",
        headers: this._headers({
          "Content-Type": mimeType || "application/octet-stream",
          "x-upsert": "true",
        }),
        body: buf,
      }
    );
    if (!res.ok) {
      const msg = await res.text().catch(() => "");
      throw new Error(`Supabase Storage upload failed (${res.status}): ${msg}`);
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
    await this._ensureStorageBucket();
    const objectPath = `${slug}/${assetKey}`;

    const res = await this.fetch(
      `${this.baseUrl}/storage/v1/object/authenticated/${encodeURIComponent(this.bucketName)}/${objectPath}`,
      {
        method: "GET",
        headers: this._headers(),
      }
    );
    if (!res.ok) return null;
    const arrayBuf = await res.arrayBuffer();
    const contentType = res.headers.get("content-type") || "application/octet-stream";
    return {
      slug,
      assetKey,
      mimeType: contentType,
      bytes: Buffer.from(arrayBuf),
    };
  }

  async deleteCustomerMedia(slug, assetKey) {
    if (!isSafeIdentifier(slug) || !isSafeIdentifier(assetKey)) return false;
    await this._ensureStorageBucket();
    const objectPath = `${slug}/${assetKey}`;

    const res = await this.fetch(
      `${this.baseUrl}/storage/v1/object/${encodeURIComponent(this.bucketName)}`,
      {
        method: "DELETE",
        headers: this._headers({ "Content-Type": "application/json" }),
        body: JSON.stringify({ prefixes: [objectPath] }),
      }
    );
    return res.ok;
  }
}
