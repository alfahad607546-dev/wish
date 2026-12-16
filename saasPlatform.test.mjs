import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockSaasRepository, buildSaasStoragePath } from "./saasRepository.js";
import { SaasService } from "./saasService.js";
import { CustomizationService } from "./customizationService.js";
import { MockCustomerRepository } from "./customerRepository.js";
import { createRequestHandler } from "./serve.mjs";
import { validateHallMediaInput } from "./mediaValidation.js";
import { buildReviewCustomizationFromDraft, cleanupReviewObjectUrls } from "./publicSiteLoader.js";
import adminLicensesHandler from "./api/admin-licenses.js";
import { resetCachedSaasServiceForTest } from "./saasFactory.js";
import { clearRateLimitsForTest } from "./repositoryFactory.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ADMIN_SECRET = "Test-Admin-Secret-2026";

const TINY_PNG_DATA_URL =
  "data:image/png;base64," +
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString("base64");
const TINY_JPG_DATA_URL =
  "data:image/jpeg;base64," +
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString("base64");
const TINY_MP4_DATA_URL =
  "data:video/mp4;base64," +
  Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x6d, 0x70, 0x34, 0x32, 0x00, 0x00, 0x00, 0x00]).toString("base64");
const TINY_MP3_DATA_URL =
  "data:audio/mpeg;base64," +
  Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x54, 0x41, 0x47, 0x31, 0x32, 0x33]).toString("base64");

function createSaasHarness() {
  const saasRepo = new MockSaasRepository({ persistenceDir: null });
  const saasService = new SaasService(saasRepo, { adminSecret: ADMIN_SECRET });
  const legacyService = new CustomizationService(new MockCustomerRepository({ persistenceDir: null }));
  const handler = createRequestHandler(legacyService, { saasService });
  return { saasRepo, saasService, handler };
}

async function callHttp(handler, method, url, body = null, headers = {}) {
  let statusCode = 0;
  let resHeaders = {};
  let resBody = null;
  await handler(
    { method, url, headers: { host: "127.0.0.1:4173", ...headers }, body },
    {
      writeHead(c, h = {}) {
        statusCode = c;
        resHeaders = h;
      },
      end(d) {
        resBody = d;
      },
    }
  );
  return { statusCode, headers: resHeaders, body: resBody };
}

function cookiePairHeader(setCookieHeaders = []) {
  return (Array.isArray(setCookieHeaders) ? setCookieHeaders : [setCookieHeaders])
    .filter(Boolean)
    .map((c) => String(c).split(";")[0])
    .join("; ");
}

function sampleSitePayload(name, overrides = {}) {
  return {
    personName: name,
    partnerName: "Creator",
    cards: [
      { heading: `Happy Birthday ${name}`, message: `Wishes for ${name}.` },
      { heading: "Always You", message: `Special note for ${name}.` },
    ],
    cardTheme: { primaryColor: "#064e3b" },
    proposal: {
      questionHeading: `Forever with ${name}?`,
      description: "Every moment shines with you.",
      yesButtonText: "YES FOREVER",
      noButtonText: "MAYBE",
      celebrationHeading: `Cheers ${name}!`,
      celebrationMessage: "Celebrating together!",
    },
    photos: [{ slotIndex: 0, action: "set", fileName: "mem-01.png", data: TINY_PNG_DATA_URL }],
    ...overrides,
  };
}

test("SaaS Admin generates unique licenses, protects admin endpoints, and revokes/disables sessions", async () => {
  const { handler, saasRepo } = createSaasHarness();

  // Unauthorized admin attempts blocked cleanly
  const unauthCreate = await callHttp(handler, "POST", "/api/admin/licenses", { customerLabel: "Priya" });
  assert.equal(unauthCreate.statusCode, 401);
  const badLogin = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { secret: "wrong-pass" });
  assert.equal(badLogin.statusCode, 401);

  // Admin logs in -> gets HttpOnly session cookie
  const login = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { secret: ADMIN_SECRET });
  assert.equal(login.statusCode, 200);
  const adminCookie = cookiePairHeader(login.headers["Set-Cookie"]);
  assert.match(adminCookie, /olw_admin_session=/);

  // Create two distinct licenses -> guaranteed unique cryptographic BDAY-XXXX-YYYY codes
  const c1 = await callHttp(handler, "POST", "/api/admin/licenses", { customerLabel: "Priya", maxGenerations: 3 }, { cookie: adminCookie });
  const c2 = await callHttp(handler, "POST", "/api/admin/licenses", { customerLabel: "Asha", maxGenerations: 3 }, { cookie: adminCookie });
  assert.equal(c1.statusCode, 201);
  assert.equal(c2.statusCode, 201);

  const l1 = JSON.parse(c1.body).license;
  const l2 = JSON.parse(c2.body).license;
  assert.match(l1.accessCode, /^BDAY-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}-[23456789ABCDEFGHJKLMNPQRSTUVWXYZ]{4}$/);
  assert.notEqual(l1.accessCode, l2.accessCode);
  assert.notEqual(l1.id, l2.id);
  assert.equal(l1.maxGenerations, 3);
  assert.equal(l1.generationsRemaining, 3);

  // Verify database never stores plaintext accessCode as verification hash
  const dbLic = await saasRepo.findLicenseById(l1.id);
  assert.notEqual(dbLic.codeHash, l1.accessCode);
  assert.equal(dbLic.codeHash.length, 64);

  // Disable & revoke invalidates customer session immediately
  const act = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: l1.accessCode });
  assert.equal(act.statusCode, 200);
  const custCookie = cookiePairHeader(act.headers["Set-Cookie"]);

  const revoke = await callHttp(handler, "PATCH", "/api/admin/licenses", { licenseId: l1.id, activationStatus: "revoked" }, { cookie: adminCookie });
  assert.equal(revoke.statusCode, 200);

  const checkAfterRevoke = await callHttp(handler, "GET", "/api/license/session", null, { cookie: custCookie });
  assert.equal(JSON.parse(checkAfterRevoke.body).authenticated, false);
});

test("Customer license activation, returning session, different-browser code prompt, invalid code rejection & recovery", async () => {
  const { handler, saasService } = createSaasHarness();
  const { license } = await saasService.adminCreateLicense({ customerLabel: "Diya", maxGenerations: 3 });

  // Invalid license rejected
  const invalid = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: "BDAY-0000-ZZZZ" });
  assert.equal(invalid.statusCode, 401);

  // Device A activates successfully
  const actA = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: license.accessCode, deviceLabel: "Chrome Mac" });
  assert.equal(actA.statusCode, 200);
  const actBody = JSON.parse(actA.body);
  assert.equal(actBody.license.activationStatus, "active");
  assert.match(actBody.recoveryCode, /^SRK-[0-9A-F]{12}$/);
  const cookieA = cookiePairHeader(actA.headers["Set-Cookie"]);

  // Returning session on Device A skips code re-entry
  const returningA = await callHttp(handler, "GET", "/api/license/session", null, { cookie: cookieA });
  const retBody = JSON.parse(returningA.body);
  assert.equal(retBody.authenticated, true);
  assert.equal(retBody.license.id, license.id);

  // Device B (no cookie / different browser) is unauthenticated and requires license code again
  const deviceBCheck = await callHttp(handler, "GET", "/api/license/session", null, {});
  assert.equal(JSON.parse(deviceBCheck.body).authenticated, false);

  // Recovery flow when browser cookies/storage cleared mints new session and revokes lost cookie A
  const recovered = await callHttp(handler, "POST", "/api/license/recover", {
    licenseCode: license.accessCode,
    recoveryCode: actBody.recoveryCode,
  });
  assert.equal(recovered.statusCode, 200);
  const newCookie = cookiePairHeader(recovered.headers["Set-Cookie"]);

  const staleCheck = await callHttp(handler, "GET", "/api/license/session", null, { cookie: cookieA });
  assert.equal(JSON.parse(staleCheck.body).authenticated, false);
  const validNew = await callHttp(handler, "GET", "/api/license/session", null, { cookie: newCookie });
  assert.equal(JSON.parse(validNew.body).authenticated, true);
});

test("Temporary Live Review uses browser object URLs with ZERO DB writes, ZERO Storage uploads, and ZERO credits consumed", async () => {
  const { handler, saasRepo, saasService } = createSaasHarness();
  const { license } = await saasService.adminCreateLicense({ customerLabel: "Kavya", maxGenerations: 3 });

  // Mock URL.createObjectURL / revokeObjectURL to confirm clean browser-memory lifecycle
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  const createdUrls = [];
  const revokedUrls = [];
  let seq = 0;
  URL.createObjectURL = (blob) => {
    const u = `blob:mock-${++seq}-${blob?.type || "bin"}`;
    createdUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => revokedUrls.push(u);

  try {
    // 1. /review and /review/world.html routes serve clean review pages without creating DB entries
    const revEntry = await callHttp(handler, "GET", "/review");
    const revWorld = await callHttp(handler, "GET", "/review/world.html");
    assert.equal(revEntry.statusCode, 200);
    assert.equal(revWorld.statusCode, 200);

    // 2. Temporary photo + video + portrait + music object URLs built in memory
    const fakePhotoBlob = { type: "image/png", size: 64 };
    const fakeVideoBlob = { type: "video/mp4", size: 128 };
    const fakeMusicBlob = { type: "audio/mpeg", size: 96 };

    const reviewData = buildReviewCustomizationFromDraft({
      draftConfig: {
        personName: "Kavya Draft",
        partnerName: "Dev",
        photos: Array.from({ length: 10 }, (_, idx) => ({
          slotIndex: idx,
          mediaType: idx === 7 ? "video" : "image",
        })),
      },
      photoBlobs: [fakePhotoBlob, null, null, null, null, null, null, fakeVideoBlob],
      musicBlob: fakeMusicBlob,
    });

    assert.equal(reviewData.isReviewDraft, true);
    assert.match(reviewData.photos[0].url, /^blob:mock-/);
    assert.equal(reviewData.photos[7].mediaType, "video");
    assert.match(reviewData.photos[7].url, /^blob:mock-/);
    assert.match(reviewData.music.url, /^blob:mock-/);

    // Updating draft revokes previous object URLs cleanly
    buildReviewCustomizationFromDraft({ draftConfig: { personName: "Kavya Edit 2", photos: [] } });
    assert.equal(revokedUrls.length, 3);
    cleanupReviewObjectUrls();

    // ZERO DB records & ZERO permanent storage uploads created during review
    const licAfterReview = await saasRepo.findLicenseById(license.id);
    assert.equal(licAfterReview.generationsUsed, 0);
    assert.equal(saasRepo.websitesById.size, 0);
    assert.equal(saasRepo.mediaByKey.size, 0);
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

test("3-generation limit, immutable independent snapshots, video uploads, concurrent lock, failed upload rollback, and cross-customer isolation", async () => {
  const { handler, saasRepo, saasService } = createSaasHarness();
  const licA = (await saasService.adminCreateLicense({ customerLabel: "Customer A", maxGenerations: 3 })).license;
  const licB = (await saasService.adminCreateLicense({ customerLabel: "Customer B", maxGenerations: 3 })).license;

  const actA = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: licA.accessCode });
  const actB = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: licB.accessCode });
  const cookieA = cookiePairHeader(actA.headers["Set-Cookie"]);
  const cookieB = cookiePairHeader(actB.headers["Set-Cookie"]);
  const sessTokenA = (await saasService.activateLicense({ licenseCode: licA.accessCode })).sessionToken;

  // Video validation works cleanly for gallery slots
  const videoCheck = validateHallMediaInput({ fileName: "clip.mp4", mimeType: "video/mp4", size: 2048 });
  assert.equal(videoCheck.valid, true);
  assert.equal(videoCheck.mediaKind, "video");

  // Failed upload triggers complete rollback (0 credits consumed, Storage folder cleaned)
  const failedGen = await saasService.generateWebsite({
    sessionToken: sessTokenA,
    payload: sampleSitePayload("RollbackTest", {
      photos: [
        { slotIndex: 0, action: "set", fileName: "p1.png", data: TINY_PNG_DATA_URL },
        { slotIndex: 1, action: "set", fileName: "p2.jpg", data: TINY_JPG_DATA_URL },
      ],
    }),
    simulateUploadFailureForTest: async (_item, index) => {
      if (index === 1) throw new Error("Simulated network error during photo 2 upload");
    },
  });
  assert.equal(failedGen.ok, false);
  assert.equal(failedGen.rolledBack, true);
  assert.equal(failedGen.generationsUsed, 0);
  assert.equal(failedGen.generationsRemaining, 3);
  assert.equal(saasRepo.mediaByKey.size, 0);

  // Generation 1 (includes BOTH image & MP4 video + audio): 2 remaining
  const gen1Res = await callHttp(
    handler,
    "POST",
    "/api/websites/generate",
    sampleSitePayload("Meera V1", {
      photos: [
        { slotIndex: 0, action: "set", fileName: "v1.png", data: TINY_PNG_DATA_URL },
        { slotIndex: 7, action: "set", fileName: "clip.mp4", data: TINY_MP4_DATA_URL },
      ],
      music: { action: "set", fileName: "bgm.mp3", data: TINY_MP3_DATA_URL },
    }),
    { cookie: cookieA }
  );
  assert.equal(gen1Res.statusCode, 201);
  const g1 = JSON.parse(gen1Res.body);
  assert.equal(g1.generationNumber, 1);
  assert.equal(g1.generationsRemaining, 2);

  // Verify permanent storage path uses `{license_id}/{website_id}/{slot_key}{ext}`
  assert.equal(buildSaasStoragePath(licA.id, g1.websiteId, "photo-01", ".png"), `${licA.id}/${g1.websiteId}/photo-01.png`);
  assert.ok(saasRepo.mediaByKey.has(`${g1.websiteId}/photo-01`));
  assert.ok(saasRepo.mediaByKey.has(`${g1.websiteId}/photo-08`));

  // Generation 2 with completely changed content: 1 remaining (Link 1 stays unchanged!)
  const gen2Res = await callHttp(
    handler,
    "POST",
    "/api/websites/generate",
    sampleSitePayload("Meera V2", {
      cardTheme: { primaryColor: "#4f1323" },
      photos: [{ slotIndex: 0, action: "set", fileName: "v2.jpg", data: TINY_JPG_DATA_URL }],
    }),
    { cookie: cookieA }
  );
  assert.equal(gen2Res.statusCode, 201);
  const g2 = JSON.parse(gen2Res.body);
  assert.equal(g2.generationNumber, 2);
  assert.equal(g2.generationsRemaining, 1);

  // Verify snapshot independence: Link 1 STILL shows "Meera V1" while Link 2 shows "Meera V2"
  const pub1 = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${g1.publicSlug}`)).body);
  const pub2 = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${g2.publicSlug}`)).body);
  assert.equal(pub1.personName, "Meera V1");
  assert.equal(pub2.personName, "Meera V2");
  assert.equal(pub1.photos[7].mediaType, "video");
  assert.equal(pub1.licenseId, undefined);

  // Public visitor CAN view media read-only (no license cookie required)
  const vidServe = await callHttp(handler, "GET", pub1.photos[7].url, null, { range: "bytes=0-3" });
  assert.equal(vidServe.statusCode, 206);
  assert.equal(vidServe.headers["Content-Type"], "video/mp4");

  // Concurrency stress test when 1 credit remains: 4 simultaneous requests -> strictly 1 succeeds (#3), 3 blocked!
  const concurrentResults = await Promise.all(
    Array.from({ length: 4 }, (_, i) =>
      callHttp(handler, "POST", "/api/websites/generate", sampleSitePayload(`Concurrent-${i}`), { cookie: cookieA })
    )
  );
  const successes = concurrentResults.filter((r) => r.statusCode === 201);
  const blocked = concurrentResults.filter((r) => r.statusCode === 403);
  assert.equal(successes.length, 1);
  assert.equal(blocked.length, 3);
  assert.equal(JSON.parse(successes[0].body).generationsRemaining, 0);

  // Generation 4 blocked explicitly
  const gen4 = await callHttp(handler, "POST", "/api/websites/generate", sampleSitePayload("Blocked4"), { cookie: cookieA });
  assert.equal(gen4.statusCode, 403);
  assert.equal(JSON.parse(gen4.body).code, "GENERATION_LIMIT_REACHED");

  // Customer B isolation: B still has all 3 credits & cannot see A's generated websites
  const sessB = JSON.parse((await callHttp(handler, "GET", "/api/license/session", null, { cookie: cookieB })).body);
  assert.equal(sessB.license.generationsRemaining, 3);
  assert.equal(sessB.websites.length, 0);

  // Unauthorized / public visitor cannot mutate via /api/edit or access admin
  const unauthEdit = await callHttp(handler, "PUT", `/api/edit?slug=${g1.publicSlug}&token=invalid`, { personName: "Hacker" });
  assert.equal(unauthEdit.statusCode, 401);
});

test("Supabase Edge Functions and SQL migration include atomic transaction lock and private storage rules", async () => {
  const sql = await fs.readFile(path.join(__dirname, "supabase-saas-migration.sql"), "utf8");
  for (const tbl of ["licenses", "customer_sessions", "customer_websites", "generated_links", "website_media"]) {
    assert.ok(sql.includes(`public.${tbl}`), `Missing table public.${tbl}`);
  }
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /saas_reserve_generation_slot/);
  assert.match(sql, /saas_commit_generation/);
  assert.match(sql, /saas_abort_generation/);
  assert.match(sql, /saas_get_published_site/);
  assert.match(sql, /customer-media/);

  for (const fnName of ["create-license", "activate-license", "validate-session", "generate-website", "get-published-site"]) {
    const exists = await fs
      .stat(path.join(__dirname, "supabase", "functions", fnName, "index.ts"))
      .then(() => true)
      .catch(() => false);
    assert.equal(exists, true, `Missing Edge Function supabase/functions/${fnName}/index.ts`);
  }
});

test("Simplified Admin UI & API generate non-localhost URLs, enforce license-bound access codes, idempotency & code replacement", async () => {
  const adminHtml = await fs.readFile(path.join(__dirname, "admin.html"), "utf8");
  assert.match(adminHtml, /id="lic-customer-name"/);
  assert.match(adminHtml, /id="lic-max-gen"/);
  assert.match(adminHtml, /Generate Customer Link/);
  assert.doesNotMatch(adminHtml, /lic-expiry-days/);
  assert.doesNotMatch(adminHtml, /lic-notes/);

  const { handler, saasRepo } = createSaasHarness();
  const login = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { secret: ADMIN_SECRET });
  const adminCookie = cookiePairHeader(login.headers["Set-Cookie"]);

  // Production domain resolution + idempotent duplicate-click guard
  const reqId = "req-rahul-001";
  const createRahul1 = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses",
    { customerName: "Rahul", maxGenerations: 3, clientRequestId: reqId },
    { cookie: adminCookie, "x-forwarded-host": "birthday4-nine.vercel.app", "x-forwarded-proto": "https" }
  );
  const createRahulDuplicate = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses",
    { customerName: "Rahul", maxGenerations: 3, clientRequestId: reqId },
    { cookie: adminCookie, "x-forwarded-host": "birthday4-nine.vercel.app", "x-forwarded-proto": "https" }
  );
  assert.equal(createRahul1.statusCode, 201);
  const rahul = JSON.parse(createRahul1.body).license;
  const rahulDup = JSON.parse(createRahulDuplicate.body).license;
  assert.equal(rahul.id, rahulDup.id, "Duplicate clicks with same clientRequestId must not create duplicate licenses");
  assert.equal(rahul.customerName, "Rahul");
  assert.equal(rahul.customerUrl, `https://birthday4-nine.vercel.app/customer?license=${rahul.id}`);
  assert.doesNotMatch(rahul.customerUrl, /localhost|127\.0\.0\.1/);
  assert.equal(rahul.maxGenerations, 3);
  assert.equal(rahul.generationsUsed, 0);
  assert.equal(rahul.generationsRemaining, 3);

  // Even when called from 127.0.0.1 locally, customerUrl resolves to configured production domain (never localhost)
  const createLocal = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses",
    { customerName: "Ananya", maxGenerations: 2 },
    { cookie: adminCookie }
  );
  const ananya = JSON.parse(createLocal.body).license;
  assert.equal(ananya.customerUrl, `https://birthday4-nine.vercel.app/customer?license=${ananya.id}`);
  assert.doesNotMatch(ananya.customerUrl, /127\.0\.0\.1|localhost/);
  assert.notEqual(rahul.customerUrl, ananya.customerUrl);
  assert.notEqual(rahul.accessCode, ananya.accessCode);

  // Admin list returns masked prefix (never plain-text code in DB)
  const listRes = JSON.parse((await callHttp(handler, "GET", "/api/admin/licenses", null, { cookie: adminCookie })).body);
  assert.equal(listRes.licenses.length, 2);
  assert.equal(listRes.licenses[0].accessCode, undefined);
  assert.ok(saasRepo.licensesById.get(rahul.id).codeCiphertext === undefined);

  // /customer?license=<id> serves Studio HTML cleanly & exposes only safe prompt name
  const custPage = await callHttp(handler, "GET", `/customer?license=${rahul.id}`);
  assert.equal(custPage.statusCode, 200);
  const promptSess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?license=${rahul.id}`)).body);
  assert.equal(promptSess.authenticated, false);
  assert.equal(promptSess.targetLicense.customerName, "Rahul");

  // Cross-license code isolation: Ananya's access code CANNOT unlock Rahul's license URL!
  const crossUnlock = await callHttp(handler, "POST", "/api/license/activate", {
    licenseId: rahul.id,
    licenseCode: ananya.accessCode,
  });
  assert.equal(crossUnlock.statusCode, 401);

  // Rahul activates his own URL with his own code -> valid session
  const rahulUnlock = await callHttp(handler, "POST", "/api/license/activate", {
    licenseId: rahul.id,
    licenseCode: rahul.accessCode,
  });
  assert.equal(rahulUnlock.statusCode, 200);
  const rahulCookie = cookiePairHeader(rahulUnlock.headers["Set-Cookie"]);

  // Admin issues replacement access code for Rahul -> invalidates previous session & old code
  const reissue = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses?action=reissue",
    { licenseId: rahul.id },
    { cookie: adminCookie }
  );
  assert.equal(reissue.statusCode, 200);
  const reissuedLic = JSON.parse(reissue.body).license;
  assert.notEqual(reissuedLic.accessCode, rahul.accessCode);

  const oldSessCheck = JSON.parse((await callHttp(handler, "GET", "/api/license/session", null, { cookie: rahulCookie })).body);
  assert.equal(oldSessCheck.authenticated, false);
  const oldCodeRetry = await callHttp(handler, "POST", "/api/license/activate", {
    licenseId: rahul.id,
    licenseCode: rahul.accessCode,
  });
  assert.equal(oldCodeRetry.statusCode, 401);
  const newCodeOk = await callHttp(handler, "POST", "/api/license/activate", {
    licenseId: rahul.id,
    licenseCode: reissuedLic.accessCode,
  });
  assert.equal(newCodeOk.statusCode, 200);
});

test("Vercel Admin handler reads process.env.ADMIN_ACCESS_SECRET cleanly without length trap or hardcoded fallback", async () => {
  const adminJs = await fs.readFile(path.join(__dirname, "admin.js"), "utf8");
  const adminHtml = await fs.readFile(path.join(__dirname, "admin.html"), "utf8");
  assert.doesNotMatch(adminJs, /ADMIN_ACCESS_SECRET|DEV-ADMIN-/);
  assert.doesNotMatch(adminHtml, /DEV-ADMIN-/);

  const prevVercel = process.env.VERCEL;
  const prevSecret = process.env.ADMIN_ACCESS_SECRET;
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  const prevSvc = process.env.SUPABASE_SERVICE_ROLE_KEY;

  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.VERCEL = "1";
  resetCachedSaasServiceForTest();
  clearRateLimitsForTest();

  const runApi = (method, url, body = null, headers = {}) =>
    callHttp(adminLicensesHandler, method, url, body, {
      "x-forwarded-proto": "https",
      "x-forwarded-host": "birthday4-nine.vercel.app",
      ...headers,
    });

  try {
    // 1. Missing ADMIN_ACCESS_SECRET on Vercel returns clear 503 error (never uses a fallback password)
    delete process.env.ADMIN_ACCESS_SECRET;
    resetCachedSaasServiceForTest();
    const missingEnvRes = await runApi("POST", "/api/admin-licenses?action=login", { secret: "anything" });
    assert.equal(missingEnvRes.statusCode, 503);
    assert.match(JSON.parse(missingEnvRes.body).errors[0], /ADMIN_ACCESS_SECRET/);

    // 2. Short passcode (<8 chars) with accidental CRLF/whitespace in env validates accurately
    process.env.ADMIN_ACCESS_SECRET = "  sujan\r\n ";
    const badAttempt = await runApi("POST", "/api/admin-licenses?action=login", { secret: "wrong" });
    assert.equal(badAttempt.statusCode, 401);
    assert.equal(badAttempt.body.includes("sujan"), false);

    const shortOk = await runApi("POST", "/api/admin-licenses?action=login", { secret: "sujan" });
    assert.equal(shortOk.statusCode, 200);
    const shortCookie = cookiePairHeader(shortOk.headers["Set-Cookie"]);
    assert.match(shortCookie, /olw_admin_session=/);
    const setCookieRaw = String((shortOk.headers["Set-Cookie"] || [])[0] || "");
    assert.match(setCookieRaw, /HttpOnly/i);
    assert.match(setCookieRaw, /Secure/i);

    // 3. Updating process.env.ADMIN_ACCESS_SECRET takes effect dynamically even on a cached service instance
    process.env.ADMIN_ACCESS_SECRET = "NewProdSecret!2026";
    const oldStillWorksCheck = await runApi("GET", "/api/admin-licenses", null, { cookie: shortCookie });
    assert.equal(JSON.parse(oldStillWorksCheck.body).authenticated, false);

    const rotatedLogin = await runApi("POST", "/api/admin-licenses?action=login", { secret: "NewProdSecret!2026" });
    assert.equal(rotatedLogin.statusCode, 200);
    const rotatedCookie = cookiePairHeader(rotatedLogin.headers["Set-Cookie"]);
    const authedGet = await runApi("GET", "/api/admin-licenses", null, { cookie: rotatedCookie });
    assert.equal(JSON.parse(authedGet.body).authenticated, true);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
    if (prevSecret === undefined) delete process.env.ADMIN_ACCESS_SECRET;
    else process.env.ADMIN_ACCESS_SECRET = prevSecret;
    if (prevUrl !== undefined) process.env.SUPABASE_URL = prevUrl;
    if (prevAnon !== undefined) process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevSvc !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc;
    resetCachedSaasServiceForTest();
    clearRateLimitsForTest();
  }
});
