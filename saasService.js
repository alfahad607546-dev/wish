/**
 * Multi-Customer Birthday Website SaaS Service
 * - Generates cryptographically unique customer IDs, customization URLs (`/customer?license=...`),
 *   and SHA-256-hashed access codes (plaintext never stored in database).
 * - Resolves clean production domain URLs automatically (no localhost URLs).
 * - Enforces strict per-license isolation, atomic generation credits, idempotent clicks, and rollback on upload error.
 */
import crypto from "node:crypto";
import { generateSecureSecretToken, hashSecretToken, timingSafeHashMatch } from "./customerRepository.js";
import { decodeBase64Payload } from "./customizationService.js";
import {
  PHOTO_SLOT_COUNT,
  validateAudioInput,
  validateCustomizationFields,
  validateHallMediaInput,
  validatePhotoInput,
} from "./mediaValidation.js";

const LICENSE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const SAAS_CUSTOMER_COOKIE = "olw_saas_session";
export const SAAS_ADMIN_COOKIE = "olw_admin_session";
export const SAAS_ADMIN_JWT_COOKIE = "olw_admin_jwt";
export const DEFAULT_PRODUCTION_BASE_URL = "https://wish-rouge-tau.vercel.app";

export function generateLicenseAccessCode() {
  const pickBlock = (len) => {
    const buf = crypto.randomBytes(len);
    let out = "";
    for (let i = 0; i < len; i += 1) {
      out += LICENSE_ALPHABET[buf[i] % LICENSE_ALPHABET.length];
    }
    return out;
  };
  return `BDAY-${pickBlock(4)}-${pickBlock(4)}`;
}

export function normalizeLicenseCode(raw) {
  return String(raw || "")
    .trim()
    .toUpperCase()
    .replace(/\s+/g, "");
}

export function generateRecoveryCode() {
  return `SRK-${crypto.randomBytes(6).toString("hex").toUpperCase()}`;
}

export function generatePublicWebsiteSlug() {
  return `w-${crypto.randomBytes(9).toString("hex")}`;
}

export function generateCustomerUrlToken() {
  return crypto.randomBytes(24).toString("base64url");
}

export function resolveProductionBaseUrl(req = null, env = process.env) {
  // Single canonical production base URL for all multi-customer links (never localhost, preview URLs, or stale deployments).
  const envUrl = String(env?.PUBLIC_APP_URL || env?.PRODUCTION_URL || "").trim();
  if (
    envUrl &&
    /^https:\/\//i.test(envUrl) &&
    !/localhost|127\.0\.0\.1|0\.0\.0\.0|birthday4-nine\.vercel\.app/i.test(envUrl)
  ) {
    return envUrl.replace(/\/$/, "");
  }

  return DEFAULT_PRODUCTION_BASE_URL;
}

function buildCookieHeader(name, value, { req = null, maxAge = 90 * 86400 } = {}) {
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  const isSecure = proto === "https" || Boolean(req?.socket?.encrypted);
  const parts = [`${name}=${encodeURIComponent(value)}`, "Path=/", "HttpOnly", "SameSite=Lax", `Max-Age=${maxAge}`];
  if (isSecure) parts.push("Secure");
  return parts.join("; ");
}

export function parseCookieHeader(header = "") {
  const out = {};
  for (const seg of String(header || "").split(";")) {
    const eq = seg.indexOf("=");
    if (eq <= 0) continue;
    const k = seg.slice(0, eq).trim();
    const v = seg.slice(eq + 1).trim();
    try {
      out[k] = decodeURIComponent(v);
    } catch {
      out[k] = v;
    }
  }
  return out;
}

export function buildCustomerSessionCookies({ req = null, sessionToken = null, clear = false } = {}) {
  if (clear || !sessionToken) {
    return [buildCookieHeader(SAAS_CUSTOMER_COOKIE, "", { req, maxAge: 0 })];
  }
  return [buildCookieHeader(SAAS_CUSTOMER_COOKIE, sessionToken, { req, maxAge: 90 * 86400 })];
}

export function buildAdminSessionCookies({ req = null, token = null, jwtToken = null, clear = false } = {}) {
  const out = [];
  if (clear) {
    out.push(buildCookieHeader(SAAS_ADMIN_COOKIE, "", { req, maxAge: 0 }));
    out.push(buildCookieHeader(SAAS_ADMIN_JWT_COOKIE, "", { req, maxAge: 0 }));
    return out;
  }
  if (token) {
    out.push(buildCookieHeader(SAAS_ADMIN_COOKIE, token, { req, maxAge: 12 * 3600 }));
  }
  if (jwtToken) {
    out.push(buildCookieHeader(SAAS_ADMIN_JWT_COOKIE, jwtToken, { req, maxAge: 3600 }));
  }
  return out;
}

export function extractAdminBearerOrCookieJwt(req) {
  const authHeader = String(req?.headers?.authorization || "").trim();
  if (/^Bearer\s+/i.test(authHeader)) {
    const token = authHeader.replace(/^Bearer\s+/i, "").trim();
    if (token) return { token, source: "header" };
  }
  const cookies = parseCookieHeader(req?.headers?.cookie || "");
  if (cookies[SAAS_ADMIN_JWT_COOKIE]) {
    return { token: cookies[SAAS_ADMIN_JWT_COOKIE], source: "cookie" };
  }
  return { token: "", source: null };
}

export function extractCustomerSessionToken(req) {
  const cookies = parseCookieHeader(req?.headers?.cookie || "");
  return cookies[SAAS_CUSTOMER_COOKIE] || String(req?.headers?.["x-session-token"] || "").trim() || "";
}

export class SaasService {
  constructor(repo, { adminSecret = null } = {}) {
    this.repo = repo;
    this._adminSecretOrFn = adminSecret;
    this.recentCreateIdempotency = new Map();
  }

  getPublicAuthConfig() {
    const pub = typeof this.repo?.getPublicAuthConfig === "function" ? this.repo.getPublicAuthConfig() : null;
    if (pub?.supabaseUrl && pub?.supabaseAnonKey) {
      return {
        authMode: "supabase",
        supabaseUrl: pub.supabaseUrl,
        supabaseAnonKey: pub.supabaseAnonKey,
      };
    }
    return {
      authMode: "passcode",
      supabaseUrl: null,
      supabaseAnonKey: null,
    };
  }

  async verifyAdminAccessToken(accessToken) {
    if (typeof this.repo?.verifySupabaseAdminJwt !== "function") {
      return {
        ok: false,
        status: 503,
        code: "SUPABASE_AUTH_UNAVAILABLE",
        errors: ["Supabase Auth verification is not configured on this server."],
      };
    }
    return this.repo.verifySupabaseAdminJwt(accessToken);
  }

  async authenticateAdminRequest(req) {
    const { token: jwtToken, source } = extractAdminBearerOrCookieJwt(req);
    if (jwtToken) {
      const check = await this.verifyAdminAccessToken(jwtToken);
      if (check.ok) {
        return { authenticated: true, method: "supabase", user: check.user, jwtToken, source };
      }
      return {
        authenticated: false,
        status: check.status || 401,
        code: check.code || "UNAUTHORIZED",
        errors: check.errors || ["Administrator authentication required."],
        clearCookies: source === "cookie",
      };
    }
    if (this.verifyAdminRequest(req)) {
      return { authenticated: true, method: "passcode", user: null };
    }
    return { authenticated: false, status: 401, code: "UNAUTHORIZED", errors: ["Administrator authentication required."] };
  }

  get adminSecret() {
    const raw =
      typeof this._adminSecretOrFn === "function"
        ? this._adminSecretOrFn()
        : this._adminSecretOrFn !== null && this._adminSecretOrFn !== undefined
          ? this._adminSecretOrFn
          : process.env.ADMIN_ACCESS_SECRET || "";
    return String(raw || "")
      .replace(/\r?\n/g, "")
      .trim();
  }

  verifyAdminPasscode(suppliedPasscode) {
    const expected = this.adminSecret;
    if (!expected) {
      return { ok: false, configured: false };
    }
    const supplied = String(suppliedPasscode ?? "")
      .replace(/\r?\n/g, "")
      .trim();
    if (!supplied) {
      return { ok: false, configured: true };
    }
    return {
      ok: timingSafeHashMatch(hashSecretToken(supplied), hashSecretToken(expected)),
      configured: true,
    };
  }

  signAdminSession(ttlMs = 12 * 3600_000) {
    const secret = this.adminSecret;
    if (!secret) throw new Error("ADMIN_ACCESS_SECRET is not configured.");
    const exp = Date.now() + ttlMs;
    const nonce = crypto.randomBytes(12).toString("hex");
    const payload = `${exp}.${nonce}`;
    const sig = crypto.createHmac("sha256", secret).update(payload).digest("hex");
    return `${payload}.${sig}`;
  }

  verifyAdminRequest(req) {
    const secret = this.adminSecret;
    if (!secret) return false;
    const headerSecret = String(req?.headers?.["x-admin-secret"] || "")
      .replace(/\r?\n/g, "")
      .trim();
    if (headerSecret && timingSafeHashMatch(hashSecretToken(headerSecret), hashSecretToken(secret))) {
      return true;
    }
    const cookies = parseCookieHeader(req?.headers?.cookie || "");
    const rawCookie = cookies[SAAS_ADMIN_COOKIE] || "";
    const parts = rawCookie.split(".");
    if (parts.length !== 3) return false;
    const [expStr, nonce, sig] = parts;
    const exp = Number(expStr);
    if (!Number.isFinite(exp) || exp <= Date.now()) return false;
    const expectedSig = crypto.createHmac("sha256", secret).update(`${expStr}.${nonce}`).digest("hex");
    return timingSafeHashMatch(sig, expectedSig);
  }

  _buildCustomerLinks({ uniqueToken = null, urlTokenPrefix = "", baseUrl = DEFAULT_PRODUCTION_BASE_URL } = {}) {
    const cleanBase = String(baseUrl || DEFAULT_PRODUCTION_BASE_URL).replace(/\/$/, "");
    if (uniqueToken) {
      const customerPath = `/customer/${encodeURIComponent(uniqueToken)}`;
      return {
        customerPath,
        customerUrl: `${cleanBase}${customerPath}`,
      };
    }
    const hintPrefix = urlTokenPrefix ? `${urlTokenPrefix}…` : "issued";
    return {
      customerPath: null,
      customerUrl: null,
      customerUrlHint: `${cleanBase}/customer/${hintPrefix}`,
    };
  }

  async adminCreateLicense({
    customerName = "",
    customerLabel = "",
    maxGenerations = 3,
    clientRequestId = "",
    baseUrl = DEFAULT_PRODUCTION_BASE_URL,
    adminJwt = null,
  } = {}) {
    const name = String(customerName || customerLabel || "").trim().slice(0, 80);
    if (!name) {
      return { ok: false, status: 400, errors: ["Customer Name is required."] };
    }
    const maxGen = Number(maxGenerations);
    if (!Number.isInteger(maxGen) || maxGen < 1 || maxGen > 100) {
      return { ok: false, status: 400, errors: ["Maximum Website Generations must be between 1 and 100."] };
    }

    // Prevent accidental double-click duplicates cleanly
    const dedupKey = String(clientRequestId || "").trim();
    if (dedupKey) {
      const cached = this.recentCreateIdempotency.get(dedupKey);
      if (cached && Date.now() - cached.ts < 30_000) {
        return cached.result;
      }
    }

    let uniqueToken = "";
    let accessCode = "";
    let record = null;
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      uniqueToken = generateCustomerUrlToken();
      accessCode = generateLicenseAccessCode();
      const urlTokenHash = hashSecretToken(uniqueToken);
      const urlTokenPrefix = uniqueToken.slice(0, 8);
      const codeHash = hashSecretToken(accessCode);
      const codePrefix = `BDAY-****-${accessCode.slice(-4)}`;
      const now = new Date().toISOString();

      try {
        record = await this.repo.createLicense({
          id: crypto.randomUUID(),
          urlTokenHash,
          urlTokenPrefix,
          codeHash,
          codePrefix,
          customerLabel: name,
          activationStatus: "issued",
          maxGenerations: maxGen,
          generationsUsed: 0,
          activatedAt: null,
          revokedAt: null,
          createdAt: now,
          updatedAt: now,
        }, { adminJwt });
        break;
      } catch (err) {
        lastError = err;
        const msg = String(err?.message || "").toLowerCase();
        if (!msg.includes("duplicate") && err?.code !== "23505") {
          throw err;
        }
      }
    }
    if (!record) {
      throw lastError || new Error("Could not create unique customer license.");
    }

    const links = this._buildCustomerLinks({ uniqueToken, baseUrl });
    const result = {
      ok: true,
      status: 201,
      license: {
        id: record.id,
        customerName: record.customerLabel,
        customerLabel: record.customerLabel,
        customerUrl: links.customerUrl,
        customerPath: links.customerPath,
        urlTokenPrefix: record.urlTokenPrefix || uniqueToken.slice(0, 8),
        accessCode,
        codePrefix: record.codePrefix,
        activationStatus: record.activationStatus,
        maxGenerations: record.maxGenerations,
        generationsUsed: record.generationsUsed,
        generationsRemaining: Math.max(0, record.maxGenerations - record.generationsUsed),
        activeDevicesCount: 0,
        maxDevices: 2,
        deviceSessions: [],
        createdAt: record.createdAt,
        websites: [],
      },
    };

    if (dedupKey) {
      this.recentCreateIdempotency.set(dedupKey, { ts: Date.now(), result });
    }
    return result;
  }

  async adminListLicenses({ baseUrl = DEFAULT_PRODUCTION_BASE_URL, adminJwt = null } = {}) {
    const rows = await this.repo.listLicensesWithWebsites({ adminJwt });
    return rows.map((row) => {
      const links = this._buildCustomerLinks({
        urlTokenPrefix: row.urlTokenPrefix || "",
        baseUrl,
      });
      return {
        id: row.id,
        customerName: row.customerLabel || "Customer",
        customerLabel: row.customerLabel || "Customer",
        customerUrl: links.customerUrl,
        customerUrlHint: links.customerUrlHint,
        urlTokenPrefix: row.urlTokenPrefix || "",
        codePrefix: row.codePrefix,
        activationStatus: row.activationStatus,
        maxGenerations: row.maxGenerations,
        generationsUsed: row.generationsUsed,
        generationsRemaining: Math.max(0, row.maxGenerations - row.generationsUsed),
        activeDevicesCount: Number(row.activeDevicesCount || 0),
        maxDevices: Number(row.maxDevices || 2),
        deviceSessions: Array.isArray(row.deviceSessions) ? row.deviceSessions : [],
        activatedAt: row.activatedAt,
        revokedAt: row.revokedAt,
        createdAt: row.createdAt,
        websites: row.websites || [],
      };
    });
  }

  async adminSetLicenseStatus({ licenseId, activationStatus, adminJwt = null }) {
    if (!licenseId || !["issued", "active", "disabled", "revoked", "suspended", "expired"].includes(activationStatus)) {
      return { ok: false, status: 400, errors: ["Invalid license ID or status."] };
    }
    const updated = await this.repo.updateLicenseStatus(licenseId, activationStatus, { adminJwt });
    if (!updated) return { ok: false, status: 404, errors: ["License not found."] };
    return {
      ok: true,
      license: this._publicLicenseSummary(updated),
    };
  }

  async adminRevokeDeviceSession({ licenseId, sessionId, adminJwt = null }) {
    if (!licenseId || !sessionId) {
      return { ok: false, status: 400, errors: ["License ID and device session ID are required."] };
    }
    if (typeof this.repo?.revokeDeviceSession !== "function") {
      return { ok: false, status: 501, errors: ["Device revocation is unsupported on current repository."] };
    }
    const result = await this.repo.revokeDeviceSession(licenseId, sessionId, { adminJwt });
    return {
      ok: true,
      status: 200,
      revoked: Boolean(result?.revoked),
      licenseId: result?.licenseId || licenseId,
      sessionId: result?.sessionId || sessionId,
      activeDevicesCount: Number(result?.activeDevicesCount || 0),
      maxDevices: 2,
    };
  }

  async adminReissueAccessCode({ licenseId, baseUrl = DEFAULT_PRODUCTION_BASE_URL, adminJwt = null }) {
    if (!licenseId) return { ok: false, status: 400, errors: ["License ID is required."] };
    const newCode = generateLicenseAccessCode();
    const newHash = hashSecretToken(newCode);
    const newPrefix = `BDAY-****-${newCode.slice(-4)}`;
    const updated = await this.repo.reissueLicenseCode(licenseId, newHash, newPrefix, { adminJwt });
    if (!updated) return { ok: false, status: 404, errors: ["License not found."] };
    const links = this._buildCustomerLinks({
      urlTokenPrefix: updated.urlTokenPrefix || "",
      baseUrl,
    });
    return {
      ok: true,
      status: 200,
      license: {
        ...this._publicLicenseSummary(updated),
        customerUrlHint: links.customerUrlHint,
        accessCode: newCode,
      },
    };
  }

  async lookupLicensePromptInfo(target = null) {
    if (!target) return null;
    const isObj = typeof target === "object";
    const urlToken = isObj ? String(target.urlToken || "").trim() : "";
    const licenseId = isObj ? String(target.licenseId || "").trim() : String(target).trim();
    let lic = null;
    if (urlToken) {
      lic = await this.repo.findLicenseByTokenHash(hashSecretToken(urlToken));
    } else if (licenseId) {
      lic = await this.repo.findLicenseById(licenseId);
    }
    if (!lic) return null;
    return {
      id: lic.id,
      customerName: lic.customerLabel || "Customer",
      urlTokenPrefix: lic.urlTokenPrefix || "",
      codePrefix: lic.codePrefix,
      activationStatus: lic.activationStatus,
    };
  }

  async activateLicense({
    licenseCode,
    urlToken = null,
    licenseId = null,
    existingSessionToken = null,
    deviceLabel = "Authorized Browser",
    userAgent = "",
  } = {}) {
    const clean = normalizeLicenseCode(licenseCode);
    if (!clean || clean.length < 8) {
      return { ok: false, status: 400, errors: ["Enter a valid customer access code (for example, BDAY-X82K-P91Q)."] };
    }

    const cleanUrlToken = urlToken ? String(urlToken).trim() : "";
    const expectedUrlTokenHash = cleanUrlToken ? hashSecretToken(cleanUrlToken) : null;
    const existingSessionTokenHash =
      existingSessionToken && typeof existingSessionToken === "string"
        ? hashSecretToken(existingSessionToken)
        : null;
    const codeHash = hashSecretToken(clean);
    const sessionToken = generateSecureSecretToken();
    const recoveryCode = generateRecoveryCode();
    const sessionTokenHash = hashSecretToken(sessionToken);
    const recoveryCodeHash = hashSecretToken(recoveryCode);
    const deviceIdentifierHash = hashSecretToken(
      `${String(userAgent || "browser")}:${crypto.randomBytes(16).toString("hex")}`
    );
    const nowIso = new Date().toISOString();
    const expiresAt = new Date(Date.now() + 90 * 86400_000).toISOString();

    const actRes = await this.repo.activateLicenseWithSession({
      codeHash,
      expectedUrlTokenHash,
      expectedLicenseId: licenseId ? String(licenseId).trim() : null,
      existingSessionTokenHash,
      sessionRecord: {
        id: crypto.randomUUID(),
        sessionTokenHash,
        recoveryCodeHash,
        deviceIdentifierHash,
        deviceLabel: String(deviceLabel || "Authorized Browser").slice(0, 80),
        userAgentHash: userAgent ? hashSecretToken(userAgent) : "",
        isActive: true,
        revokedAt: null,
        lastActiveAt: nowIso,
        lastSeenAt: nowIso,
        expiresAt,
        createdAt: nowIso,
      },
    });

    if (!actRes.ok) {
      const status = actRes.errorCode === "INVALID_LICENSE" ? 401 : 403;
      return {
        ok: false,
        status,
        code: actRes.errorCode,
        activeDeviceCount: actRes.activeDeviceCount,
        maxDevices: actRes.maxDevices || 2,
        errors: [actRes.errorMessage || "Invalid customer access code."],
      };
    }

    return {
      ok: true,
      status: 200,
      sessionToken,
      recoveryCode,
      activeDeviceCount: actRes.activeDeviceCount ?? actRes.license?.activeDevicesCount ?? 1,
      maxDevices: actRes.maxDevices || 2,
      license: this._publicLicenseSummary(actRes.license),
      websites: actRes.websites || [],
    };
  }

  async recoverSession({
    licenseCode,
    recoveryCode,
    urlToken = null,
    licenseId = null,
    existingSessionToken = null,
    deviceLabel = "Recovered Browser",
    userAgent = "",
  } = {}) {
    const cleanCode = normalizeLicenseCode(licenseCode);
    const cleanRecovery = normalizeLicenseCode(recoveryCode);
    if (!cleanCode || !cleanRecovery) {
      return { ok: false, status: 400, errors: ["Both access code and recovery key are required."] };
    }

    const cleanUrlToken = urlToken ? String(urlToken).trim() : "";
    const expectedUrlTokenHash = cleanUrlToken ? hashSecretToken(cleanUrlToken) : null;
    const existingSessionTokenHash =
      existingSessionToken && typeof existingSessionToken === "string"
        ? hashSecretToken(existingSessionToken)
        : null;
    const newSessionToken = generateSecureSecretToken();
    const newRecoveryCode = generateRecoveryCode();
    const nowIso = new Date().toISOString();
    const recovered = await this.repo.recoverSessionWithCode({
      licenseId: licenseId ? String(licenseId).trim() : null,
      expectedUrlTokenHash,
      existingSessionTokenHash,
      codeHash: hashSecretToken(cleanCode),
      recoveryCodeHash: hashSecretToken(cleanRecovery),
      newSession: {
        id: crypto.randomUUID(),
        sessionTokenHash: hashSecretToken(newSessionToken),
        recoveryCodeHash: hashSecretToken(newRecoveryCode),
        deviceIdentifierHash: hashSecretToken(
          `${String(userAgent || "recovered")}:${crypto.randomBytes(16).toString("hex")}`
        ),
        deviceLabel: String(deviceLabel || "Recovered Browser").slice(0, 80),
        userAgentHash: userAgent ? hashSecretToken(userAgent) : "",
        isActive: true,
        revokedAt: null,
        lastActiveAt: nowIso,
        lastSeenAt: nowIso,
        expiresAt: new Date(Date.now() + 90 * 86400_000).toISOString(),
        createdAt: nowIso,
      },
    });
    if (!recovered || !recovered.ok) {
      const code = recovered?.errorCode || "INVALID_RECOVERY";
      const status = code === "DEVICE_LIMIT_REACHED" ? 403 : 401;
      return {
        ok: false,
        status,
        code,
        errors: [recovered?.errorMessage || "Invalid license recovery credentials."],
      };
    }
    return {
      ok: true,
      status: 200,
      sessionToken: newSessionToken,
      recoveryCode: newRecoveryCode,
      activeDeviceCount: recovered.activeDeviceCount ?? recovered.license?.activeDevicesCount ?? 1,
      maxDevices: recovered.maxDevices || 2,
      license: this._publicLicenseSummary(recovered.license),
      websites: recovered.websites || [],
    };
  }

  async validateCustomerSession(sessionToken, { expectedUrlToken = null, expectedLicenseId = null } = {}) {
    if (!sessionToken || typeof sessionToken !== "string") return null;
    const cleanExpectedToken = expectedUrlToken ? String(expectedUrlToken).trim() : "";
    const expectedUrlTokenHash = cleanExpectedToken ? hashSecretToken(cleanExpectedToken) : null;
    const result = await this.repo.findValidSessionByTokenHash(hashSecretToken(sessionToken), {
      expectedUrlTokenHash,
      expectedLicenseId: expectedLicenseId ? String(expectedLicenseId).trim() : null,
    });
    if (!result) return null;
    return {
      ok: true,
      session: result.session,
      sessionTokenHash: hashSecretToken(sessionToken),
      license: this._publicLicenseSummary(result.license),
      websites: result.websites || [],
    };
  }

  async logoutCustomerSession(sessionToken) {
    if (!sessionToken) return false;
    return this.repo.revokeSessionByTokenHash(hashSecretToken(sessionToken));
  }

  _publicLicenseSummary(lic) {
    const max = Number(lic.maxGenerations || 3);
    const used = Number(lic.generationsUsed || 0);
    return {
      id: lic.id,
      customerName: lic.customerLabel || "Customer",
      customerLabel: lic.customerLabel || "Customer",
      urlTokenPrefix: lic.urlTokenPrefix || "",
      codePrefix: lic.codePrefix,
      activationStatus: lic.activationStatus,
      maxGenerations: max,
      generationsUsed: used,
      generationsRemaining: Math.max(0, max - used),
      activeDevicesCount: Number(lic.activeDevicesCount || 0),
      maxDevices: Number(lic.maxDevices || 2),
    };
  }

  _prepareAndValidateMedia(payload = {}) {
    const errors = [];
    const stagedMedia = [];
    const incomingPhotos = Array.isArray(payload.photos) ? payload.photos : [];
    for (const item of incomingPhotos) {
      if (!item || typeof item !== "object") continue;
      const slotIndex = Number(item.slotIndex);
      if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= PHOTO_SLOT_COUNT) {
        errors.push(`Invalid photo/video slot index: ${item.slotIndex}`);
        continue;
      }
      const rawBytes = item.bytes ?? item.data;
      if (!rawBytes) continue;
      const decoded = decodeBase64Payload(rawBytes, item.mimeType);
      const check = validateHallMediaInput({
        fileName: item.fileName || `slot-${slotIndex + 1}`,
        mimeType: decoded.mimeType,
        bytes: decoded.bytes,
      });
      if (!check.valid) {
        errors.push(`Gallery Slot ${slotIndex + 1}: ${check.error}`);
        continue;
      }
      stagedMedia.push({
        kind: "slot",
        slotIndex,
        slotKey: `photo-${String(slotIndex + 1).padStart(2, "0")}`,
        mediaKind: check.mediaKind || "image",
        ext: check.ext || "",
        mimeType: check.mimeType,
        fileName: check.safeName,
        bytes: decoded.bytes,
        title: String(item.title || `Memory ${String(slotIndex + 1).padStart(2, "0")}`).slice(0, 48),
      });
    }

    if (payload.portrait?.bytes ?? payload.portrait?.data) {
      const decoded = decodeBase64Payload(payload.portrait.bytes ?? payload.portrait.data, payload.portrait.mimeType);
      const check = validatePhotoInput({
        fileName: payload.portrait.fileName || "portrait.jpg",
        mimeType: decoded.mimeType,
        bytes: decoded.bytes,
      });
      if (!check.valid) {
        errors.push(`Personal Portrait: ${check.error}`);
      } else {
        stagedMedia.push({
          kind: "portrait",
          slotKey: "portrait-artwork",
          mediaKind: "image",
          ext: check.ext || ".jpg",
          mimeType: check.mimeType,
          fileName: check.safeName,
          bytes: decoded.bytes,
        });
      }
    }

    if (payload.music?.bytes ?? payload.music?.data) {
      const decoded = decodeBase64Payload(payload.music.bytes ?? payload.music.data, payload.music.mimeType);
      const check = validateAudioInput({
        fileName: payload.music.fileName || "bgm.mp3",
        mimeType: decoded.mimeType,
        bytes: decoded.bytes,
      });
      if (!check.valid) {
        errors.push(`Background Music: ${check.error}`);
      } else {
        stagedMedia.push({
          kind: "music",
          slotKey: "background-music",
          mediaKind: "audio",
          ext: check.ext || ".mp3",
          mimeType: check.mimeType,
          fileName: check.safeName,
          bytes: decoded.bytes,
        });
      }
    }
    return { errors, stagedMedia };
  }

  _buildSnapshotConfig(cleanedText, publicSlug, mediaItems) {
    const version = Date.now().toString(36);
    const photos = Array.from({ length: PHOTO_SLOT_COUNT }, (_, idx) => ({
      slotIndex: idx,
      slotNumber: idx + 1,
      assetKey: `photo-${String(idx + 1).padStart(2, "0")}`,
      title: `Memory ${String(idx + 1).padStart(2, "0")}`,
      mediaType: "image",
      url: null,
      fileName: null,
      mimeType: null,
      size: 0,
    }));
    let portrait = null;
    let music = null;

    for (const m of mediaItems) {
      const url = `/api/media/${encodeURIComponent(publicSlug)}/${encodeURIComponent(m.slotKey)}?v=${version}`;
      if (m.kind === "slot" || m.slotKey.startsWith("photo-")) {
        const idx = m.slotIndex != null ? m.slotIndex : Number(m.slotKey.replace("photo-", "")) - 1;
        if (idx >= 0 && idx < PHOTO_SLOT_COUNT) {
          photos[idx] = {
            slotIndex: idx,
            slotNumber: idx + 1,
            assetKey: m.slotKey,
            title: m.title || photos[idx].title,
            mediaType: m.mediaKind === "video" ? "video" : "image",
            url,
            fileName: m.fileName,
            mimeType: m.mimeType,
            size: m.byteSize,
          };
        }
      } else if (m.slotKey === "portrait-artwork") {
        portrait = { assetKey: m.slotKey, url, fileName: m.fileName, mimeType: m.mimeType, size: m.byteSize };
      } else if (m.slotKey === "background-music") {
        music = { assetKey: m.slotKey, url, fileName: m.fileName, mimeType: m.mimeType, size: m.byteSize };
      }
    }

    return {
      schemaVersion: 5,
      personName: cleanedText.personName,
      partnerName: cleanedText.partnerName,
      personalDetails: cleanedText.personalDetails,
      cards: cleanedText.cards,
      letters: { card01: { ...cleanedText.cards[0] }, card02: { ...cleanedText.cards[1] } },
      cardTheme: cleanedText.cardTheme,
      proposal: cleanedText.proposal,
      photos,
      portrait,
      music,
    };
  }

  async generateWebsite({ sessionToken, expectedUrlToken = null, payload = {}, simulateUploadFailureForTest = null } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken: expectedUrlToken || payload?.expectedUrlToken || null,
    });
    if (!auth) {
      return { ok: false, status: 401, code: "SESSION_INVALID", errors: ["Valid active license session required."] };
    }

    const textCheck = validateCustomizationFields(payload);
    if (!textCheck.valid) {
      return { ok: false, status: 400, errors: textCheck.errors };
    }

    const mediaCheck = this._prepareAndValidateMedia(payload);
    if (mediaCheck.errors.length > 0) {
      return { ok: false, status: 400, errors: mediaCheck.errors };
    }

    const licenseId = auth.license.id;
    const websiteId = crypto.randomUUID();
    const reserve = await this.repo.reserveGenerationSlot({ licenseId, websiteId });
    if (!reserve.ok) {
      return {
        ok: false,
        status: 403,
        code: reserve.errorCode,
        generationsUsed: reserve.generationsUsed,
        generationsRemaining: reserve.generationsRemaining,
        errors: [reserve.errorMessage],
      };
    }

    try {
      const uploadedItems = [];
      for (let i = 0; i < mediaCheck.stagedMedia.length; i += 1) {
        const item = mediaCheck.stagedMedia[i];
        if (typeof simulateUploadFailureForTest === "function") {
          await simulateUploadFailureForTest(item, i);
        }
        const saved = await this.repo.uploadPermanentMedia({
          licenseId,
          websiteId,
          slotKey: item.slotKey,
          mediaKind: item.mediaKind,
          ext: item.ext,
          mimeType: item.mimeType,
          fileName: item.fileName,
          bytes: item.bytes,
          sessionTokenHash: auth.sessionTokenHash,
        });
        uploadedItems.push({ ...saved, kind: item.kind, slotIndex: item.slotIndex, title: item.title });
      }

      const publicSlug = generatePublicWebsiteSlug();
      const snapshotConfig = this._buildSnapshotConfig(textCheck.cleaned, publicSlug, uploadedItems);

      const committed = await this.repo.commitGeneration({
        websiteId,
        licenseId,
        displayName: textCheck.cleaned.personName,
        partnerName: textCheck.cleaned.partnerName,
        snapshotConfig,
        publicSlug,
        mediaItems: uploadedItems,
      });

      if (!committed.ok) {
        await this.repo.deletePermanentMediaPrefix({ licenseId, websiteId, sessionTokenHash: auth.sessionTokenHash });
        await this.repo.abortGeneration({ websiteId, licenseId });
        return { ok: false, status: 500, errors: [committed.errorMessage || "Failed to save website snapshot."] };
      }

      const websites = await this.repo.listWebsitesForLicense(licenseId, { sessionTokenHash: auth.sessionTokenHash });
      return {
        ok: true,
        status: 201,
        websiteId: committed.websiteId,
        publicSlug: committed.publicSlug,
        publicUrl: `/website/${committed.publicSlug}`,
        worldUrl: `/website/${committed.publicSlug}/world.html`,
        generationNumber: committed.generationNumber,
        maxGenerations: committed.maxGenerations,
        generationsUsed: committed.generationsUsed,
        generationsRemaining: committed.generationsRemaining,
        snapshot: snapshotConfig,
        websites,
      };
    } catch (err) {
      await this.repo.deletePermanentMediaPrefix({ licenseId, websiteId, sessionTokenHash: auth.sessionTokenHash }).catch(() => {});
      const rb = await this.repo.abortGeneration({ websiteId, licenseId }).catch(() => ({}));
      return {
        ok: false,
        status: err?.statusCode || 500,
        code: "GENERATION_ROLLED_BACK",
        rolledBack: true,
        generationsUsed: rb.generationsUsed,
        generationsRemaining: rb.generationsRemaining,
        errors: [err?.publicMessage || err?.message || "Upload failed. Generation credit was restored safely."],
      };
    }
  }

  async beginChunkedGeneration({ sessionToken, expectedUrlToken = null, payload = {} } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken: expectedUrlToken || payload?.expectedUrlToken || null,
    });
    if (!auth) {
      return { ok: false, status: 401, code: "SESSION_INVALID", errors: ["Valid active license session required."] };
    }
    const textCheck = validateCustomizationFields(payload);
    if (!textCheck.valid) {
      return { ok: false, status: 400, errors: textCheck.errors };
    }
    const websiteId = crypto.randomUUID();
    const reserve = await this.repo.reserveGenerationSlot({ licenseId: auth.license.id, websiteId });
    if (!reserve.ok) {
      return {
        ok: false,
        status: 403,
        code: reserve.errorCode,
        generationsUsed: reserve.generationsUsed,
        generationsRemaining: reserve.generationsRemaining,
        errors: [reserve.errorMessage],
      };
    }
    return {
      ok: true,
      status: 200,
      websiteId,
      generationNumber: reserve.generationNumber,
      generationsUsed: reserve.generationsUsed,
      generationsRemaining: reserve.generationsRemaining,
    };
  }

  async uploadChunkedMedia({ sessionToken, expectedUrlToken = null, websiteId, item = {} } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken: expectedUrlToken || null,
    });
    if (!auth || !websiteId) {
      return { ok: false, status: 401, errors: ["Invalid session or websiteId."] };
    }
    const checkList = this._prepareAndValidateMedia(item);
    if (checkList.errors.length > 0) {
      return { ok: false, status: 400, errors: checkList.errors };
    }
    const target = checkList.stagedMedia[0];
    if (!target) {
      return { ok: false, status: 400, errors: ["No valid media file supplied."] };
    }
    const saved = await this.repo.uploadPermanentMedia({
      licenseId: auth.license.id,
      websiteId,
      slotKey: target.slotKey,
      mediaKind: target.mediaKind,
      ext: target.ext,
      mimeType: target.mimeType,
      fileName: target.fileName,
      bytes: target.bytes,
      sessionTokenHash: auth.sessionTokenHash,
    });
    return {
      ok: true,
      status: 200,
      uploaded: { ...saved, kind: target.kind, slotIndex: target.slotIndex, title: target.title },
    };
  }

  async commitChunkedGeneration({ sessionToken, expectedUrlToken = null, websiteId, payload = {}, uploadedMedia = [] } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken: expectedUrlToken || payload?.expectedUrlToken || null,
    });
    if (!auth || !websiteId) {
      return { ok: false, status: 401, errors: ["Valid session and websiteId required."] };
    }
    const textCheck = validateCustomizationFields(payload);
    if (!textCheck.valid) {
      await this.abortChunkedGeneration({ sessionToken, websiteId });
      return { ok: false, status: 400, errors: textCheck.errors };
    }
    const publicSlug = generatePublicWebsiteSlug();
    const snapshotConfig = this._buildSnapshotConfig(textCheck.cleaned, publicSlug, uploadedMedia);
    const committed = await this.repo.commitGeneration({
      websiteId,
      licenseId: auth.license.id,
      displayName: textCheck.cleaned.personName,
      partnerName: textCheck.cleaned.partnerName,
      snapshotConfig,
      publicSlug,
      mediaItems: uploadedMedia,
    });
    if (!committed.ok) {
      await this.repo.deletePermanentMediaPrefix({ licenseId: auth.license.id, websiteId, sessionTokenHash: auth.sessionTokenHash }).catch(() => {});
      await this.repo.abortGeneration({ websiteId, licenseId: auth.license.id }).catch(() => {});
      return { ok: false, status: 500, errors: [committed.errorMessage] };
    }
    const websites = await this.repo.listWebsitesForLicense(auth.license.id, { sessionTokenHash: auth.sessionTokenHash });
    return {
      ok: true,
      status: 201,
      websiteId: committed.websiteId,
      publicSlug: committed.publicSlug,
      publicUrl: `/website/${committed.publicSlug}`,
      worldUrl: `/website/${committed.publicSlug}/world.html`,
      generationNumber: committed.generationNumber,
      maxGenerations: committed.maxGenerations,
      generationsUsed: committed.generationsUsed,
      generationsRemaining: committed.generationsRemaining,
      snapshot: snapshotConfig,
      websites,
    };
  }

  async abortChunkedGeneration({ sessionToken, expectedUrlToken = null, websiteId } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, { expectedUrlToken: expectedUrlToken || null });
    if (!auth || !websiteId) return { ok: false, rolledBack: false };
    await this.repo.deletePermanentMediaPrefix({ licenseId: auth.license.id, websiteId, sessionTokenHash: auth.sessionTokenHash }).catch(() => {});
    const rb = await this.repo.abortGeneration({ websiteId, licenseId: auth.license.id });
    return { ok: true, ...rb };
  }

  async getPublishedSite(publicSlug) {
    const rec = await this.repo.getPublishedWebsiteBySlug(publicSlug);
    if (!rec) return null;
    const snap = rec.snapshot || {};
    return {
      websiteId: rec.websiteId,
      publicSlug: rec.publicSlug,
      generationNumber: rec.generationNumber,
      publicUrl: `/website/${rec.publicSlug}`,
      worldUrl: `/website/${rec.publicSlug}/world.html`,
      personName: snap.personName || rec.displayName || "",
      partnerName: snap.partnerName || rec.partnerName || "",
      personalDetails: snap.personalDetails || { personName: rec.displayName, partnerName: rec.partnerName },
      cards: Array.isArray(snap.cards) ? snap.cards : [],
      letters: snap.letters || {},
      cardTheme: snap.cardTheme || null,
      proposal: snap.proposal || null,
      photos: Array.isArray(snap.photos) ? snap.photos : [],
      portrait: snap.portrait || null,
      music: snap.music || null,
      createdAt: rec.createdAt,
    };
  }

  async getPublishedMediaAsset(publicSlug, slotKey) {
    return this.repo.readPermanentMedia({ publicSlug, slotKey });
  }
}
