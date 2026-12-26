/**
 * Multi-Customer Birthday Website SaaS Service
 * - Generates cryptographically unique customer IDs, customization URLs (`/customer?license=...`),
 *   and SHA-256-hashed access codes (plaintext never stored in database).
 * - Resolves clean production domain URLs automatically (no localhost URLs).
 * - Enforces strict per-license isolation, atomic generation credits, idempotent clicks, and rollback on upload error.
 */
import crypto from "node:crypto";
import path from "node:path";
import { generateSecureSecretToken, hashSecretToken, timingSafeHashMatch } from "./customerRepository.js";
import { decodeBase64Payload } from "./customizationService.js";
import {
  PHOTO_SLOT_COUNT,
  validateAudioInput,
  validateCustomizationFields,
  validateHallMediaInput,
  validatePhotoInput,
} from "./mediaValidation.js";
import { buildSaasStoragePath, SAAS_STORAGE_BUCKET } from "./saasRepository.js";

const LICENSE_ALPHABET = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
export const SAAS_CUSTOMER_COOKIE = "olw_saas_session";
export const SAAS_ADMIN_COOKIE = "olw_admin_session";
export const SAAS_ADMIN_JWT_COOKIE = "olw_admin_jwt";
export const DEFAULT_PRODUCTION_BASE_URL = "https://wish-rouge-tau.vercel.app";
export const MAX_ACCESS_CODE_ATTEMPTS = 3;
export const ACCESS_LOCKOUT_MS = 15 * 60 * 1000;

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
  const isSecure =
    proto === "https" ||
    String(req?.headers?.["x-forwarded-ssl"] || "").toLowerCase() === "on" ||
    Boolean(req?.socket?.encrypted);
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
        activatedAt: row.activatedAt,
        revokedAt: row.revokedAt,
        createdAt: row.createdAt,
        websites: row.websites || [],
      };
    });
  }

  async adminSetLicenseStatus({ licenseId, activationStatus, adminJwt = null }) {
    if (!licenseId || !["issued", "active", "disabled", "revoked"].includes(activationStatus)) {
      return { ok: false, status: 400, errors: ["Invalid license ID or status."] };
    }
    const updated = await this.repo.updateLicenseStatus(licenseId, activationStatus, { adminJwt });
    if (!updated) return { ok: false, status: 404, errors: ["License not found."] };
    return {
      ok: true,
      license: this._publicLicenseSummary(updated),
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
    deviceLabel = "Authorized Browser",
    userAgent = "",
    clientIp = "",
  } = {}) {
    const clean = normalizeLicenseCode(licenseCode);
    if (!clean) {
      return { ok: false, status: 400, code: "CODE_REQUIRED", errors: ["Enter your customer access code."] };
    }

    const cleanUrlToken = urlToken ? String(urlToken).trim() : "";
    const expectedUrlTokenHash = cleanUrlToken ? hashSecretToken(cleanUrlToken) : null;
    const codeHash = clean.length >= 8 ? hashSecretToken(clean) : "0".repeat(64);
    const sessionToken = generateSecureSecretToken();
    const recoveryCode = generateRecoveryCode();
    const sessionTokenHash = hashSecretToken(sessionToken);
    const recoveryCodeHash = hashSecretToken(recoveryCode);
    const expiresAt = new Date(Date.now() + 90 * 86400_000).toISOString();

    const actRes = await this.repo.activateLicenseWithSession({
      codeHash,
      expectedUrlTokenHash,
      expectedLicenseId: licenseId ? String(licenseId).trim() : null,
      clientIp: clientIp ? String(clientIp).trim() : "",
      sessionRecord: {
        id: crypto.randomUUID(),
        sessionTokenHash,
        recoveryCodeHash,
        deviceLabel: String(deviceLabel || "Authorized Browser").slice(0, 80),
        userAgentHash: userAgent ? hashSecretToken(userAgent) : "",
        isActive: true,
        revokedAt: null,
        lastSeenAt: new Date().toISOString(),
        expiresAt,
        createdAt: new Date().toISOString(),
      },
    });

    if (!actRes.ok) {
      const targetTag = expectedUrlTokenHash
        ? `tok:${expectedUrlTokenHash.slice(0, 8)}`
        : licenseId
          ? `id:${String(licenseId).slice(0, 8)}`
          : "direct";
      if (actRes.errorCode === "ACCESS_LOCKED") {
        console.warn("[auth:lockout]", {
          target: targetTag,
          code: "ACCESS_LOCKED",
          retryAfterSec: actRes.retryAfterSec || Math.ceil(ACCESS_LOCKOUT_MS / 1000),
        });
        return {
          ok: false,
          status: 429,
          code: "ACCESS_LOCKED",
          locked: true,
          retryAfterSec: actRes.retryAfterSec || Math.ceil(ACCESS_LOCKOUT_MS / 1000),
          errors: [
            actRes.errorMessage ||
              "Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.",
          ],
        };
      }
      if (actRes.errorCode === "INVALID_LICENSE") {
        console.info("[auth:failed_attempt]", {
          target: targetTag,
          attemptsRemaining: typeof actRes.attemptsRemaining === "number" ? actRes.attemptsRemaining : null,
        });
        return {
          ok: false,
          status: 401,
          code: "INVALID_LICENSE",
          ...(typeof actRes.attemptsRemaining === "number"
            ? { attemptsRemaining: actRes.attemptsRemaining }
            : {}),
          errors: [actRes.errorMessage || "Invalid customer access code or link."],
        };
      }
      return {
        ok: false,
        status: 403,
        code: actRes.errorCode,
        errors: [actRes.errorMessage || "Invalid customer access code or link."],
      };
    }

    return {
      ok: true,
      status: 200,
      sessionToken,
      recoveryCode,
      license: this._publicLicenseSummary(actRes.license),
      websites: this._normalizeWebsiteHistoryList(actRes.websites || []),
    };
  }

  async recoverSession({
    licenseCode,
    recoveryCode,
    urlToken = null,
    licenseId = null,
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
    const newSessionToken = generateSecureSecretToken();
    const newRecoveryCode = generateRecoveryCode();
    const recovered = await this.repo.recoverSessionWithCode({
      licenseId: licenseId ? String(licenseId).trim() : null,
      expectedUrlTokenHash,
      codeHash: hashSecretToken(cleanCode),
      recoveryCodeHash: hashSecretToken(cleanRecovery),
      newSession: {
        id: crypto.randomUUID(),
        sessionTokenHash: hashSecretToken(newSessionToken),
        recoveryCodeHash: hashSecretToken(newRecoveryCode),
        deviceLabel: String(deviceLabel || "Recovered Browser").slice(0, 80),
        userAgentHash: userAgent ? hashSecretToken(userAgent) : "",
        isActive: true,
        revokedAt: null,
        lastSeenAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 90 * 86400_000).toISOString(),
        createdAt: new Date().toISOString(),
      },
    });
    if (!recovered) {
      return { ok: false, status: 401, errors: ["Invalid license recovery credentials."] };
    }
    return {
      ok: true,
      status: 200,
      sessionToken: newSessionToken,
      recoveryCode: newRecoveryCode,
      license: this._publicLicenseSummary(recovered.license),
      websites: this._normalizeWebsiteHistoryList(recovered.websites || []),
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
      websites: this._normalizeWebsiteHistoryList(result.websites || []),
    };
  }

  async listCustomerWebsites(sessionToken, { expectedUrlToken = null, expectedLicenseId = null } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken,
      expectedLicenseId,
    });
    if (!auth) {
      return { ok: false, status: 401, code: "SESSION_INVALID", errors: ["Valid active license session required."] };
    }
    let rawList = Array.isArray(auth.websites) ? auth.websites : [];
    if (rawList.length === 0 && typeof this.repo?.listWebsitesForLicense === "function") {
      rawList = await this.repo.listWebsitesForLicense(auth.license.id, {
        sessionTokenHash: auth.sessionTokenHash,
      });
    }
    return {
      ok: true,
      status: 200,
      license: auth.license,
      websites: this._normalizeWebsiteHistoryList(rawList || []),
    };
  }

  async logoutCustomerSession(sessionToken) {
    if (!sessionToken) return false;
    return this.repo.revokeSessionByTokenHash(hashSecretToken(sessionToken));
  }

  _normalizeWebsiteHistoryList(websites = []) {
    if (!Array.isArray(websites)) return [];
    const seen = new Set();
    const normalized = [];
    for (const raw of websites) {
      if (!raw || typeof raw !== "object") continue;
      const slug = raw.publicSlug ? String(raw.publicSlug).trim() : null;
      const websiteId = raw.websiteId ? String(raw.websiteId) : slug || null;
      if (websiteId && seen.has(websiteId)) continue;
      if (websiteId) seen.add(websiteId);

      const genNum = Number(raw.generationNumber || raw.versionNumber || 1);
      const displayName = String(raw.displayName || "").trim();
      const partnerName = String(raw.partnerName || "").trim();
      const websiteName =
        String(raw.websiteName || "").trim() ||
        (displayName && partnerName ? `${displayName} & ${partnerName}` : displayName || "Birthday Website");
      const isActive = raw.isActive !== false;
      const status = String(raw.status || (isActive ? "published" : "inactive")).toLowerCase();

      normalized.push({
        websiteId: raw.websiteId || null,
        generationNumber: genNum,
        versionNumber: genNum,
        websiteName,
        displayName,
        partnerName,
        status,
        isActive,
        publicSlug: slug,
        publicUrl: raw.publicUrl || (slug ? `/website/${slug}` : null),
        worldUrl: raw.worldUrl || (slug ? `/website/${slug}/world.html` : null),
        createdAt: raw.createdAt || null,
      });
    }
    normalized.sort((a, b) => {
      const tsB = b.createdAt ? Date.parse(b.createdAt) || 0 : 0;
      const tsA = a.createdAt ? Date.parse(a.createdAt) || 0 : 0;
      return (b.generationNumber - a.generationNumber) || (tsB - tsA);
    });
    return normalized;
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

    const recipientGender =
      cleanedText.recipientGender || cleanedText.personalDetails?.recipientGender || "female";

    return {
      schemaVersion: 5,
      personName: cleanedText.personName,
      partnerName: cleanedText.partnerName,
      recipientGender,
      personalDetails: {
        ...(cleanedText.personalDetails || {}),
        personName: cleanedText.personName,
        partnerName: cleanedText.partnerName,
        recipientGender,
      },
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
        const rb = await this._rollbackGenerationSlot({
          websiteId,
          licenseId,
          sessionTokenHash: auth.sessionTokenHash,
          cleanupMedia: true,
        });
        return {
          ok: false,
          status: 500,
          rolledBack: rb.rolledBack,
          generationsUsed: rb.generationsUsed,
          generationsRemaining: rb.generationsRemaining,
          errors: [committed.errorMessage || "Failed to save website snapshot."],
        };
      }

      const websites = this._normalizeWebsiteHistoryList(
        await this.repo.listWebsitesForLicense(licenseId, { sessionTokenHash: auth.sessionTokenHash })
      );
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
      const rb = await this._rollbackGenerationSlot({
        websiteId,
        licenseId,
        sessionTokenHash: auth.sessionTokenHash,
        cleanupMedia: true,
      });
      return {
        ok: false,
        status: err?.statusCode || 500,
        code: "GENERATION_ROLLED_BACK",
        rolledBack: rb.rolledBack,
        generationsUsed: rb.generationsUsed,
        generationsRemaining: rb.generationsRemaining,
        ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
        errors: [
          err?.publicMessage ||
            err?.message ||
            (rb.rolledBack
              ? "Upload failed. Generation credit was restored safely."
              : "Upload failed and automatic credit rollback could not be verified."),
        ],
      };
    }
  }

  async _rollbackGenerationSlot({ websiteId, licenseId, sessionTokenHash = "", cleanupMedia = true } = {}) {
    if (cleanupMedia) {
      try {
        await this.repo.deletePermanentMediaPrefix({ licenseId, websiteId, sessionTokenHash });
      } catch (cleanErr) {
        console.error("[saas:rollback]", {
          stage: "cleanup_media",
          message: String(cleanErr?.message || "Failed to delete staged media prefix").slice(0, 180),
        });
      }
    }
    try {
      const rb = await this.repo.abortGeneration({ websiteId, licenseId });
      return {
        rolledBack: Boolean(rb?.rolledBack),
        generationsUsed: rb?.generationsUsed,
        generationsRemaining: rb?.generationsRemaining,
        rollbackError: rb?.rollbackError || null,
      };
    } catch (rbErr) {
      const msg = String(rbErr?.publicMessage || rbErr?.message || "Generation credit rollback failed").slice(0, 200);
      console.error("[saas:rollback]", {
        stage: "abort_generation",
        message: msg,
      });
      return {
        rolledBack: false,
        generationsUsed: undefined,
        generationsRemaining: undefined,
        rollbackError: msg,
      };
    }
  }

  _getUploadTicketKey() {
    const rawAdmin =
      typeof this._adminSecretOrFn === "function"
        ? String(this._adminSecretOrFn() || "")
        : String(this._adminSecretOrFn || "");
    const parts = [
      "olw-upload-ticket-v1",
      rawAdmin,
      String(this.repo?.serviceRoleKey || ""),
      String(this.repo?.anonKey || ""),
      String(process.env.ADMIN_ACCESS_SECRET || ""),
      String(process.env.SUPABASE_SERVICE_ROLE_KEY || ""),
      String(process.env.SUPABASE_ANON_KEY || ""),
    ];
    return crypto.createHash("sha256").update(parts.join("|")).digest();
  }

  _signUploadTicket({ sessionTokenHash, licenseId, websiteId, slotKey, storagePath, mimeType, byteSize, expMs }) {
    const body = Buffer.from(
      JSON.stringify({
        s: sessionTokenHash,
        l: licenseId,
        w: websiteId,
        k: slotKey,
        p: storagePath,
        m: mimeType,
        z: Number(byteSize || 0),
        e: Number(expMs),
      })
    ).toString("base64url");
    const sig = crypto.createHmac("sha256", this._getUploadTicketKey()).update(body).digest("base64url");
    return `${body}.${sig}`;
  }

  _verifyUploadTicket(ticket, expected = {}) {
    const raw = String(ticket || "").trim();
    const dot = raw.indexOf(".");
    if (dot <= 0) return { ok: false, error: "Invalid upload authorization ticket." };
    const body = raw.slice(0, dot);
    const sig = raw.slice(dot + 1);
    const expectedSig = crypto.createHmac("sha256", this._getUploadTicketKey()).update(body).digest("base64url");
    const a = Buffer.from(sig);
    const b = Buffer.from(expectedSig);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: "Tampered or invalid upload authorization ticket." };
    }
    let claims;
    try {
      claims = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    } catch {
      return { ok: false, error: "Corrupted upload authorization ticket." };
    }
    if (!claims || Date.now() > Number(claims.e || 0)) {
      return { ok: false, error: "Upload authorization expired." };
    }
    if (
      claims.s !== expected.sessionTokenHash ||
      claims.l !== expected.licenseId ||
      claims.w !== expected.websiteId ||
      claims.k !== expected.slotKey ||
      claims.p !== expected.storagePath
    ) {
      return { ok: false, error: "Upload authorization does not match customer or target object path." };
    }
    return { ok: true, claims };
  }

  _validateMediaManifest(manifest = []) {
    const errors = [];
    const items = [];
    const seenSlots = new Set();
    for (const raw of Array.isArray(manifest) ? manifest : []) {
      if (!raw || typeof raw !== "object") continue;
      const kind = String(raw.kind || "").trim().toLowerCase();
      const size = Number(raw.size || 0);
      const fileName = String(raw.fileName || "").trim();
      const mimeType = String(raw.mimeType || "").trim().toLowerCase();

      if (kind === "slot") {
        const slotIndex = Number(raw.slotIndex);
        if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= PHOTO_SLOT_COUNT) {
          errors.push(`Invalid photo/video slot index: ${raw.slotIndex}`);
          continue;
        }
        const slotKey = `photo-${String(slotIndex + 1).padStart(2, "0")}`;
        if (seenSlots.has(slotKey)) continue;
        const check = validateHallMediaInput({ fileName: fileName || `slot-${slotIndex + 1}`, mimeType, size });
        if (!check.valid) {
          errors.push(`Gallery Slot ${slotIndex + 1}: ${check.error}`);
          continue;
        }
        seenSlots.add(slotKey);
        items.push({
          kind: "slot",
          slotIndex,
          slotKey,
          mediaKind: check.mediaKind || "image",
          ext: check.ext || "",
          mimeType: check.mimeType,
          fileName: check.safeName,
          byteSize: size,
          title: String(raw.title || `Memory ${String(slotIndex + 1).padStart(2, "0")}`).slice(0, 48),
        });
      } else if (kind === "portrait") {
        if (seenSlots.has("portrait-artwork")) continue;
        const check = validatePhotoInput({ fileName: fileName || "portrait.jpg", mimeType, size });
        if (!check.valid) {
          errors.push(`Personal Portrait: ${check.error}`);
          continue;
        }
        seenSlots.add("portrait-artwork");
        items.push({
          kind: "portrait",
          slotIndex: null,
          slotKey: "portrait-artwork",
          mediaKind: "image",
          ext: check.ext || ".jpg",
          mimeType: check.mimeType,
          fileName: check.safeName,
          byteSize: size,
          title: "Personal Portrait",
        });
      } else if (kind === "music") {
        if (seenSlots.has("background-music")) continue;
        const check = validateAudioInput({ fileName: fileName || "music.mp3", mimeType, size });
        if (!check.valid) {
          errors.push(`Background Music: ${check.error}`);
          continue;
        }
        seenSlots.add("background-music");
        items.push({
          kind: "music",
          slotIndex: null,
          slotKey: "background-music",
          mediaKind: "audio",
          ext: check.ext || ".mp3",
          mimeType: check.mimeType,
          fileName: check.safeName,
          byteSize: size,
          title: "Background Music",
        });
      } else {
        errors.push("Unsupported media manifest kind.");
      }
    }
    return { errors, items };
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
    const manifestCheck = this._validateMediaManifest(payload.mediaManifest || []);
    if (manifestCheck.errors.length > 0) {
      return { ok: false, status: 400, errors: manifestCheck.errors };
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

    let uploadGrants = [];
    if (manifestCheck.items.length > 0) {
      const expMs = Date.now() + 15 * 60 * 1000;
      const maxSigningConcurrency = 4;
      const items = manifestCheck.items;
      const results = new Array(items.length);
      let nextIdx = 0;
      let firstError = null;

      const worker = async () => {
        while (true) {
          if (firstError) return;
          const idx = nextIdx;
          nextIdx += 1;
          if (idx >= items.length) return;
          const item = items[idx];
          try {
            const authGrant = await this.repo.createDirectUploadAuthorization({
              licenseId,
              websiteId,
              slotKey: item.slotKey,
              mediaKind: item.mediaKind,
              ext: item.ext,
              mimeType: item.mimeType,
              fileName: item.fileName,
              byteSize: item.byteSize,
              sessionTokenHash: auth.sessionTokenHash,
            });
            const expectedPath = buildSaasStoragePath(licenseId, websiteId, item.slotKey, item.ext);
            const uploadTicket = this._signUploadTicket({
              sessionTokenHash: auth.sessionTokenHash,
              licenseId,
              websiteId,
              slotKey: item.slotKey,
              storagePath: expectedPath,
              mimeType: item.mimeType,
              byteSize: item.byteSize,
              expMs,
            });
            results[idx] = {
              ...authGrant,
              kind: item.kind,
              slotIndex: item.slotIndex,
              title: item.title,
              ext: item.ext,
              fileName: item.fileName,
              byteSize: item.byteSize,
              prefersTus: item.mediaKind === "audio" || item.byteSize > 4 * 1024 * 1024,
              uploadTicket,
            };
          } catch (itemErr) {
            if (!firstError) firstError = itemErr;
            return;
          }
        }
      };

      try {
        await Promise.all(
          Array.from({ length: Math.min(maxSigningConcurrency, items.length) }, () => worker())
        );
        if (firstError) throw firstError;
        uploadGrants = results;
      } catch (err) {
        const rb = await this._rollbackGenerationSlot({
          websiteId,
          licenseId,
          sessionTokenHash: auth.sessionTokenHash,
          cleanupMedia: false,
        });
        const baseMsg = err?.publicMessage || err?.message || "Could not authorize media uploads.";
        return {
          ok: false,
          status: err?.statusCode || 500,
          code: "UPLOAD_AUTH_FAILED",
          rolledBack: rb.rolledBack,
          generationsUsed: rb.generationsUsed,
          generationsRemaining: rb.generationsRemaining,
          ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
          errors: [
            rb.rolledBack
              ? `${baseMsg} Generation credit was safely restored.`
              : `${baseMsg} Automatic credit rollback could not be confirmed (${rb.rollbackError || "unknown error"}).`,
          ],
        };
      }
    }

    return {
      ok: true,
      status: 200,
      websiteId,
      generationNumber: reserve.generationNumber,
      generationsUsed: reserve.generationsUsed,
      generationsRemaining: reserve.generationsRemaining,
      uploadGrants,
    };
  }

  async acceptDirectLocalUpload({ sessionToken, expectedUrlToken = null, uploadToken, websiteId = null, bytes, mimeType } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken: expectedUrlToken || null,
    });
    if (!auth) {
      return { ok: false, status: 401, errors: ["Valid active license session required."] };
    }
    if (typeof this.repo?.acceptDirectLocalUpload !== "function") {
      return { ok: false, status: 400, errors: ["Direct uploads must target Supabase Storage in production."] };
    }
    if (!bytes || !bytes.length) {
      return { ok: false, status: 400, errors: ["Empty direct upload payload."] };
    }
    try {
      const saved = await this.repo.acceptDirectLocalUpload({
        uploadToken,
        licenseId: auth.license.id,
        websiteId,
        bytes,
        mimeType,
      });
      return { ok: true, status: 200, uploaded: saved };
    } catch (err) {
      return {
        ok: false,
        status: err?.statusCode || 403,
        errors: [err?.publicMessage || err?.message || "Direct local upload rejected."],
      };
    }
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
    try {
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
    } catch (err) {
      const rb = await this._rollbackGenerationSlot({
        websiteId,
        licenseId: auth.license.id,
        sessionTokenHash: auth.sessionTokenHash,
        cleanupMedia: true,
      });
      return {
        ok: false,
        status: err?.statusCode || 500,
        code: "GENERATION_ROLLED_BACK",
        rolledBack: rb.rolledBack,
        generationsUsed: rb.generationsUsed,
        generationsRemaining: rb.generationsRemaining,
        ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
        errors: [err?.publicMessage || err?.message || "Media upload failed. Generation credit was restored safely."],
      };
    }
  }

  async commitChunkedGeneration({
    sessionToken,
    expectedUrlToken = null,
    websiteId,
    payload = {},
    uploadedMedia = [],
    directUploads = [],
    carryMedia = [],
  } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, {
      expectedUrlToken: expectedUrlToken || payload?.expectedUrlToken || null,
    });
    if (!auth || !websiteId) {
      return { ok: false, status: 401, errors: ["Valid session and websiteId required."] };
    }
    const rollbackAndFail = async (status, message) => {
      const rb = await this._rollbackGenerationSlot({
        websiteId,
        licenseId: auth.license.id,
        sessionTokenHash: auth.sessionTokenHash,
        cleanupMedia: true,
      });
      return {
        ok: false,
        status,
        code: "GENERATION_ROLLED_BACK",
        rolledBack: rb.rolledBack,
        generationsUsed: rb.generationsUsed,
        generationsRemaining: rb.generationsRemaining,
        ...(rb.rollbackError ? { rollbackError: rb.rollbackError } : {}),
        errors: [message],
      };
    };

    const textCheck = validateCustomizationFields(payload);
    if (!textCheck.valid) {
      return rollbackAndFail(400, textCheck.errors.join(" "));
    }

    const finalMediaItems = Array.isArray(uploadedMedia) ? [...uploadedMedia] : [];
    const seenFinalKeys = new Set(finalMediaItems.map((m) => m?.slotKey).filter(Boolean));

    // Verify every direct-to-Storage upload using HMAC uploadTicket + canonical server-side path + Storage check
    for (const item of Array.isArray(directUploads) ? directUploads : []) {
      if (!item || typeof item !== "object") continue;
      const manifestCheck = this._validateMediaManifest([
        {
          kind: item.kind,
          slotIndex: item.slotIndex,
          fileName: item.fileName,
          mimeType: item.mimeType,
          size: item.byteSize,
          title: item.title,
        },
      ]);
      if (manifestCheck.errors.length > 0 || manifestCheck.items.length === 0) {
        return rollbackAndFail(400, manifestCheck.errors.join(" ") || "Invalid uploaded media metadata.");
      }
      const checked = manifestCheck.items[0];
      const expectedPath = buildSaasStoragePath(auth.license.id, websiteId, checked.slotKey, checked.ext);
      if (String(item.storagePath || "") !== expectedPath) {
        return rollbackAndFail(403, "Rejected unauthorized or mismatched storage path.");
      }
      const ticketCheck = this._verifyUploadTicket(item.uploadTicket, {
        sessionTokenHash: auth.sessionTokenHash,
        licenseId: auth.license.id,
        websiteId,
        slotKey: checked.slotKey,
        storagePath: expectedPath,
      });
      if (!ticketCheck.ok) {
        return rollbackAndFail(403, ticketCheck.error);
      }
      if (typeof this.repo?.verifyUploadedMediaObject === "function") {
        const exists = await this.repo.verifyUploadedMediaObject({
          licenseId: auth.license.id,
          websiteId,
          slotKey: checked.slotKey,
          storagePath: expectedPath,
          sessionTokenHash: auth.sessionTokenHash,
        });
        if (!exists) {
          return rollbackAndFail(400, `Uploaded file for ${checked.slotKey} was not found in Storage. Generation credit was restored.`);
        }
      }
      if (!seenFinalKeys.has(checked.slotKey)) {
        seenFinalKeys.add(checked.slotKey);
        finalMediaItems.push({
          websiteId,
          licenseId: auth.license.id,
          slotKey: checked.slotKey,
          kind: checked.kind,
          slotIndex: checked.slotIndex,
          title: checked.title,
          mediaKind: checked.mediaKind,
          storageBucket: SAAS_STORAGE_BUCKET,
          storagePath: expectedPath,
          mimeType: checked.mimeType,
          fileName: checked.fileName,
          byteSize: Number(item.byteSize || 1),
        });
      }
    }

    // Carry over media from a previous version owned by THIS license (server-to-server copy; zero bytes through Vercel)
    if (Array.isArray(carryMedia) && carryMedia.length > 0) {
      const ownedSites = await this.repo.listWebsitesForLicense(auth.license.id, {
        sessionTokenHash: auth.sessionTokenHash,
      });
      const ownedSlugs = new Set((ownedSites || []).map((w) => String(w.publicSlug || "").trim()).filter(Boolean));
      for (const carry of carryMedia) {
        if (!carry || typeof carry !== "object") continue;
        const srcSlug = String(carry.sourceSlug || "").trim();
        const srcSlotKey = String(carry.sourceSlotKey || "").trim();
        if (!srcSlug || !srcSlotKey || !ownedSlugs.has(srcSlug)) {
          return rollbackAndFail(403, "Rejected unauthorized media carry-over reference.");
        }
        const targetKind = String(carry.kind || "slot").toLowerCase();
        const targetSlotIndex = targetKind === "slot" ? Number(carry.slotIndex) : null;
        const targetSlotKey =
          targetKind === "portrait"
            ? "portrait-artwork"
            : targetKind === "music"
              ? "background-music"
              : `photo-${String(targetSlotIndex + 1).padStart(2, "0")}`;
        if (seenFinalKeys.has(targetSlotKey)) continue;
        if (targetKind === "slot" && (!Number.isInteger(targetSlotIndex) || targetSlotIndex < 0 || targetSlotIndex >= PHOTO_SLOT_COUNT)) {
          return rollbackAndFail(400, "Invalid carry-over slot index.");
        }
        if (typeof this.repo?.copyOwnedMediaObject !== "function") {
          return rollbackAndFail(500, "Media carry-over not supported by active storage adapter.");
        }
        const ext = path.posix.extname(String(carry.fileName || "")) || "";
        const copied = await this.repo.copyOwnedMediaObject({
          sourcePublicSlug: srcSlug,
          sourceSlotKey: srcSlotKey,
          expectedLicenseId: auth.license.id,
          targetWebsiteId: websiteId,
          targetSlotKey,
          ext,
          fileName: carry.fileName || "",
          sessionTokenHash: auth.sessionTokenHash,
        });
        if (!copied) {
          return rollbackAndFail(404, `Could not transfer previous media (${srcSlotKey}).`);
        }
        seenFinalKeys.add(targetSlotKey);
        finalMediaItems.push({
          ...copied,
          kind: targetKind,
          slotIndex: targetSlotIndex,
          title: carry.title || targetSlotKey,
        });
      }
    }

    const publicSlug = generatePublicWebsiteSlug();
    const snapshotConfig = this._buildSnapshotConfig(textCheck.cleaned, publicSlug, finalMediaItems);
    try {
      const committed = await this.repo.commitGeneration({
        websiteId,
        licenseId: auth.license.id,
        displayName: textCheck.cleaned.personName,
        partnerName: textCheck.cleaned.partnerName,
        snapshotConfig,
        publicSlug,
        mediaItems: finalMediaItems,
      });
      if (!committed.ok) {
        return rollbackAndFail(500, committed.errorMessage);
      }
      const websites = this._normalizeWebsiteHistoryList(
        await this.repo.listWebsitesForLicense(auth.license.id, { sessionTokenHash: auth.sessionTokenHash })
      );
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
      return rollbackAndFail(
        err?.statusCode || 500,
        err?.publicMessage || err?.message || "Failed to save website snapshot. Credit was restored safely."
      );
    }
  }

  async abortChunkedGeneration({ sessionToken, expectedUrlToken = null, websiteId } = {}) {
    const auth = await this.validateCustomerSession(sessionToken, { expectedUrlToken: expectedUrlToken || null });
    if (!auth || !websiteId) return { ok: false, rolledBack: false };
    const rb = await this._rollbackGenerationSlot({
      websiteId,
      licenseId: auth.license.id,
      sessionTokenHash: auth.sessionTokenHash,
      cleanupMedia: true,
    });
    return { ok: rb.rolledBack || !rb.rollbackError, ...rb };
  }

  async getPublishedSite(publicSlug) {
    const rec = await this.repo.getPublishedWebsiteBySlug(publicSlug);
    if (!rec) return null;
    let snap = rec.snapshot || {};
    if (typeof snap === "string") {
      try {
        snap = JSON.parse(snap);
      } catch {
        snap = {};
      }
    }
    if (!snap || typeof snap !== "object") snap = {};
    const recipientGender =
      snap.recipientGender === "male" || snap.personalDetails?.recipientGender === "male" ? "male" : "female";
    return {
      websiteId: rec.websiteId,
      publicSlug: rec.publicSlug,
      generationNumber: rec.generationNumber,
      publicUrl: `/website/${rec.publicSlug}`,
      worldUrl: `/website/${rec.publicSlug}/world.html`,
      personName: snap.personName || rec.displayName || "",
      partnerName: snap.partnerName || rec.partnerName || "",
      recipientGender,
      personalDetails: {
        ...(snap.personalDetails || { personName: rec.displayName, partnerName: rec.partnerName }),
        recipientGender,
      },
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

  async getPublishedMediaRedirectUrl(publicSlug, slotKey, { redirectAllTypes = false } = {}) {
    if (typeof this.repo?.createPublishedMediaSignedUrl !== "function") return null;
    return this.repo.createPublishedMediaSignedUrl({ publicSlug, slotKey, redirectAllTypes });
  }
}
