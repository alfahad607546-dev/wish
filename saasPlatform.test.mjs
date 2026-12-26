import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockSaasRepository, SupabaseSaasRepository, buildSaasStoragePath } from "./saasRepository.js";
import { SaasService } from "./saasService.js";
import { CustomizationService } from "./customizationService.js";
import { MockCustomerRepository } from "./customerRepository.js";
import { createRequestHandler } from "./serve.mjs";
import { validateHallMediaInput } from "./mediaValidation.js";
import { buildReviewCustomizationFromDraft, cleanupReviewObjectUrls } from "./publicSiteLoader.js";
import adminLicensesHandler from "./api/admin-licenses.js";
import { getSaasService, resetCachedSaasServiceForTest } from "./saasFactory.js";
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

test("Simplified Admin UI & API generate unique /customer/:token URLs, hashed token+code credentials, idempotency & cross-customer isolation", async () => {
  const adminHtml = await fs.readFile(path.join(__dirname, "admin.html"), "utf8");
  assert.match(adminHtml, /id="lic-customer-name"/);
  assert.match(adminHtml, /id="lic-max-gen"/);
  assert.match(adminHtml, /Generate Customer Link/);
  assert.doesNotMatch(adminHtml, /lic-expiry-days/);
  assert.doesNotMatch(adminHtml, /lic-notes/);

  const { handler, saasRepo } = createSaasHarness();
  const login = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { secret: ADMIN_SECRET });
  const adminCookie = cookiePairHeader(login.headers["Set-Cookie"]);

  // Production domain resolution + idempotent duplicate-click guard + cryptographic token URL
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
  const rahulTokenMatch = /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\/([A-Za-z0-9_-]{24,64})$/.exec(rahul.customerUrl);
  assert.ok(rahulTokenMatch, `Expected cryptographic /customer/:uniqueToken URL, got ${rahul.customerUrl}`);
  const rahulUrlToken = rahulTokenMatch[1];
  assert.notEqual(rahulUrlToken, rahul.id, "URL token must be independent from DB license UUID");
  assert.doesNotMatch(rahul.customerUrl, /localhost|127\.0\.0\.1|birthday4-nine\.vercel\.app/);
  assert.equal(rahul.maxGenerations, 3);
  assert.equal(rahul.generationsRemaining, 3);

  // Even when called from 127.0.0.1 locally or preview hosts, customerUrl resolves to canonical wish-rouge-tau domain
  const createLocal = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses",
    { customerName: "Ananya", maxGenerations: 2 },
    { cookie: adminCookie }
  );
  const ananya = JSON.parse(createLocal.body).license;
  const ananyaTokenMatch = /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\/([A-Za-z0-9_-]{24,64})$/.exec(ananya.customerUrl);
  assert.ok(ananyaTokenMatch, `Expected canonical /customer/:token URL, got ${ananya.customerUrl}`);
  const ananyaUrlToken = ananyaTokenMatch[1];
  assert.notEqual(rahul.customerUrl, ananya.customerUrl);
  assert.notEqual(rahul.accessCode, ananya.accessCode);

  // Admin list & database NEVER store or expose plain-text access codes or raw URL tokens
  const storedRahul = saasRepo.licensesById.get(rahul.id);
  assert.equal(storedRahul.codeCiphertext, undefined);
  assert.equal(storedRahul.rawUrlToken, undefined);
  assert.equal(storedRahul.urlTokenHash.length, 64);
  assert.notEqual(storedRahul.urlTokenHash, rahulUrlToken);
  const listRes = JSON.parse((await callHttp(handler, "GET", "/api/admin/licenses", null, { cookie: adminCookie })).body);
  assert.equal(listRes.licenses.length, 2);
  assert.equal(listRes.licenses[0].accessCode, undefined);
  assert.equal(listRes.licenses[0].customerUrl, null);

  // /customer/:token serves Customer Code Verification HTML ONLY (never Studio) & exposes only safe prompt name
  const custPage = await callHttp(handler, "GET", `/customer/${rahulUrlToken}`);
  assert.equal(custPage.statusCode, 200);
  const custHtml = Buffer.from(custPage.body).toString("utf8");
  assert.match(custHtml, /id="license-gate-panel"/);
  assert.doesNotMatch(custHtml, /id="studio-workspace"/);
  const promptSess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${rahulUrlToken}`)).body);
  assert.equal(promptSess.authenticated, false);
  assert.equal(promptSess.targetLicense.customerName, "Rahul");

  // Cross-license code isolation: Ananya's access code CANNOT unlock Rahul's /customer/:token URL!
  const crossUnlock = await callHttp(handler, "POST", "/api/license/activate", {
    urlToken: rahulUrlToken,
    licenseCode: ananya.accessCode,
  });
  assert.equal(crossUnlock.statusCode, 401);

  // Rahul activates his own URL token with his own code -> valid session bound to Rahul's token
  const rahulUnlock = await callHttp(handler, "POST", "/api/license/activate", {
    urlToken: rahulUrlToken,
    licenseCode: rahul.accessCode,
  });
  assert.equal(rahulUnlock.statusCode, 200);
  const rahulCookie = cookiePairHeader(rahulUnlock.headers["Set-Cookie"]);

  // Rahul's session cookie works on Rahul's /customer/:token/studio check, but FAILS on Ananya's token!
  const rahulValidCheck = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${rahulUrlToken}`, null, { cookie: rahulCookie })).body);
  assert.equal(rahulValidCheck.authenticated, true);
  const crossSessionCheck = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${ananyaUrlToken}`, null, { cookie: rahulCookie })).body);
  assert.equal(crossSessionCheck.authenticated, false);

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

  const oldSessCheck = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${rahulUrlToken}`, null, { cookie: rahulCookie })).body);
  assert.equal(oldSessCheck.authenticated, false);
  const oldCodeRetry = await callHttp(handler, "POST", "/api/license/activate", {
    urlToken: rahulUrlToken,
    licenseCode: rahul.accessCode,
  });
  assert.equal(oldCodeRetry.statusCode, 401);
  const newCodeOk = await callHttp(handler, "POST", "/api/license/activate", {
    urlToken: rahulUrlToken,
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
    // 0. Missing Supabase env on Vercel throws explicit 503 SUPABASE_CONFIG_MISSING (never falls back to .mock-db)
    delete process.env.ADMIN_ACCESS_SECRET;
    resetCachedSaasServiceForTest();
    const missingSupaRes = await runApi("POST", "/api/admin-licenses?action=login", { secret: "anything" });
    assert.equal(missingSupaRes.statusCode, 503);
    assert.equal(JSON.parse(missingSupaRes.body).code, "SUPABASE_CONFIG_MISSING");
    assert.match(JSON.parse(missingSupaRes.body).errors[0], /SUPABASE_URL and SUPABASE_ANON_KEY/);

    // Configure Supabase env on Vercel -> selects SupabaseSaasRepository, never MockSaasRepository / .mock-db
    process.env.SUPABASE_URL = "https://example-project.supabase.co";
    process.env.SUPABASE_ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.placeholder-anon-key";
    assert.ok(getSaasService().repo instanceof SupabaseSaasRepository);
    resetCachedSaasServiceForTest();

    // 1. Missing ADMIN_ACCESS_SECRET on Vercel returns clear 503 error (never uses a fallback password)
    const missingEnvRes = await runApi("POST", "/api/admin-licenses?action=login", { secret: "anything" });
    assert.equal(missingEnvRes.statusCode, 503);
    assert.match(JSON.parse(missingEnvRes.body).errors[0], /Supabase Administrator email|ADMIN_ACCESS_SECRET/);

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

    process.env.VERCEL = "1";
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
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevAnon;
    if (prevSvc === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevSvc;
    resetCachedSaasServiceForTest();
    clearRateLimitsForTest();
  }
});

test("Production adapter selection: Vercel forbids .mock-db and selects Supabase cleanly; local dev uses MockSaasRepository", async () => {
  // 1. Serverless without Supabase env -> throws 503 SUPABASE_CONFIG_MISSING (never constructs MockSaasRepository)
  assert.throws(
    () => getSaasService({ env: { VERCEL_ENV: "production" } }),
    (err) => err?.statusCode === 503 && err?.code === "SUPABASE_CONFIG_MISSING"
  );

  // 2. Serverless with whitespace/quoted SUPABASE_URL or NEXT_PUBLIC_* fallback -> SupabaseSaasRepository
  const prodSvc = getSaasService({
    env: {
      VERCEL: "1",
      NEXT_PUBLIC_SUPABASE_URL: ' "https://testqdlanedanlvgaaye.supabase.co"\r\n ',
      NEXT_PUBLIC_SUPABASE_ANON_KEY: " 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.anonkey123456' ",
    },
  });
  assert.ok(prodSvc.repo instanceof SupabaseSaasRepository);
  assert.equal(prodSvc.repo.baseUrl, "https://testqdlanedanlvgaaye.supabase.co");

  // 3. Local development (!VERCEL) without Supabase env -> MockSaasRepository cleanly isolated from Vercel
  const localSvc = getSaasService({
    rootDir: "/tmp/local-dev-check",
    env: {},
  });
  assert.ok(localSvc.repo instanceof MockSaasRepository);

  // 4. Direct MockSaasRepository persistence guard refuses /var/task writes in serverless runtime
  const prevVercel = process.env.VERCEL;
  process.env.VERCEL = "1";
  try {
    const blockedMock = new MockSaasRepository({ persistenceDir: "/var/task/.mock-db" });
    await assert.rejects(() => blockedMock._persist(), /disabled in serverless production/i);
  } finally {
    if (prevVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = prevVercel;
  }
});

test("Supabase Auth admin login checks public.admin_users by authenticated user_id without ADMIN_EMAIL bypass", async () => {
  const indexHtml = await fs.readFile(path.join(__dirname, "index.html"), "utf8");
  const adminLoginJs = await fs.readFile(path.join(__dirname, "adminLogin.js"), "utf8");
  const adminAuthClientJs = await fs.readFile(path.join(__dirname, "adminAuthClient.js"), "utf8");
  const saasRepoCode = await fs.readFile(path.join(__dirname, "saasRepository.js"), "utf8");
  const saasSvcCode = await fs.readFile(path.join(__dirname, "saasService.js"), "utf8");
  const saasFacCode = await fs.readFile(path.join(__dirname, "saasFactory.js"), "utf8");
  const sql = await fs.readFile(path.join(__dirname, "supabase-saas-migration.sql"), "utf8");

  assert.match(indexHtml, /id="admin-email-input"/);
  assert.match(indexHtml, /id="admin-password-input"/);
  assert.match(indexHtml, /supabase\.umd\.js/);
  assert.match(adminLoginJs, /signInWithPassword/);
  assert.doesNotMatch(adminLoginJs, /@gmail\.com|@yahoo\.com|password\s*[:=]\s*["'][^"']+["']/i);
  assert.doesNotMatch(adminAuthClientJs, /SUPABASE_SERVICE_ROLE_KEY|ADMIN_ACCESS_SECRET/);
  assert.doesNotMatch(saasRepoCode, /ADMIN_EMAIL/);
  assert.doesNotMatch(saasSvcCode, /ADMIN_EMAIL/);
  assert.doesNotMatch(saasFacCode, /ADMIN_EMAIL/);
  assert.match(sql, /public\.admin_users/);
  assert.match(sql, /WHERE au\.user_id = v_uid/);

  const jsonResponse = (data, status = 200) =>
    new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json" } });

  const mockFetch = async (url, opts = {}) => {
    const u = String(url);
    const authHdr = String(opts?.headers?.Authorization || "");
    if (u.endsWith("/auth/v1/user")) {
      if (authHdr === "Bearer jwt-ordinary-user") {
        return jsonResponse({ id: "user-regular", email: "user@example.com", app_metadata: { role: "admin" } });
      }
      if (authHdr === "Bearer jwt-db-admin") {
        return jsonResponse({ id: "8899722b-ea35-4c90-967b-4a8ceaa132cb", email: "alfahad607.546@gmail.com", app_metadata: {} });
      }
      if (authHdr === "Bearer jwt-mismatched-uid") {
        return jsonResponse({ id: "other-uid-999", email: "alfahad607.546@gmail.com", app_metadata: {} });
      }
      return jsonResponse({ message: "Invalid JWT" }, 401);
    }
    if (u.endsWith("/rest/v1/rpc/saas_verify_admin_user")) {
      if (authHdr === "Bearer jwt-db-admin") {
        return jsonResponse([{ is_admin: true, role: "admin", user_id: "8899722b-ea35-4c90-967b-4a8ceaa132cb", email: "alfahad607.546@gmail.com" }]);
      }
      if (authHdr === "Bearer jwt-mismatched-uid") {
        return jsonResponse([{ is_admin: true, role: "admin", user_id: "8899722b-ea35-4c90-967b-4a8ceaa132cb" }]);
      }
      return jsonResponse([{ is_admin: false, role: null }]);
    }
    if (u.endsWith("/rest/v1/rpc/saas_admin_list_licenses")) {
      return jsonResponse([]);
    }
    return jsonResponse({}, 404);
  };

  const repo = new SupabaseSaasRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    apiKey: "anon-key-placeholder-1234567890",
    fetchImpl: mockFetch,
  });
  const svc = new SaasService(repo);
  const legacySvc = new CustomizationService(new MockCustomerRepository({ persistenceDir: null }));
  const handler = createRequestHandler(legacySvc, { saasService: svc });

  // 1. Public config exposes ONLY Supabase URL & anon key (zero service/admin secrets)
  const cfgRes = await callHttp(handler, "GET", "/api/admin/licenses?action=config");
  const cfg = JSON.parse(cfgRes.body);
  assert.equal(cfg.authMode, "supabase");
  assert.equal(cfg.supabaseUrl, "https://testqdlanedanlvgaaye.supabase.co");
  assert.equal(cfg.supabaseAnonKey, "anon-key-placeholder-1234567890");

  // 2. Ordinary user NOT in public.admin_users MUST be rejected (403) even if app_metadata is spoofed
  const ordinaryLogin = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses?action=login",
    { accessToken: "jwt-ordinary-user" },
    { authorization: "Bearer jwt-ordinary-user" }
  );
  assert.equal(ordinaryLogin.statusCode, 403);
  assert.match(JSON.parse(ordinaryLogin.body).errors[0], /public\.admin_users/i);

  const ordinaryGet = await callHttp(handler, "GET", "/api/admin/licenses", null, {
    authorization: "Bearer jwt-ordinary-user",
  });
  assert.equal(JSON.parse(ordinaryGet.body).authenticated, false);

  // 3. Mismatched user_id check is rejected (403) & invalid JWT rejected (401)
  const mismatchRes = await callHttp(handler, "POST", "/api/admin/licenses?action=login", {
    accessToken: "jwt-mismatched-uid",
  });
  assert.equal(mismatchRes.statusCode, 403);

  const badJwt = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { accessToken: "forged-jwt" });
  assert.equal(badJwt.statusCode, 401);

  // 4. DB-verified admin (user_id matched in public.admin_users via saas_verify_admin_user) succeeds & sets HttpOnly cookie
  const dbAdminLogin = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses?action=login",
    { accessToken: "jwt-db-admin" },
    { authorization: "Bearer jwt-db-admin", "x-forwarded-proto": "https" }
  );
  assert.equal(dbAdminLogin.statusCode, 200);
  const dbAdminCookie = cookiePairHeader(dbAdminLogin.headers["Set-Cookie"]);
  assert.match(dbAdminCookie, /olw_admin_jwt=/);

  const authedList = await callHttp(handler, "GET", "/api/admin/licenses", null, { cookie: dbAdminCookie });
  assert.equal(JSON.parse(authedList.body).authenticated, true);
  assert.equal(JSON.parse(authedList.body).user.id, "8899722b-ea35-4c90-967b-4a8ceaa132cb");
  assert.equal(JSON.parse(authedList.body).user.email, "alfahad607.546@gmail.com");

  // 5. Partial DB schema (`saas_admin_list_licenses` missing) still keeps verified admin authenticated (no redirect loop!)
  const partialMockFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith("/rest/v1/rpc/saas_admin_list_licenses")) {
      return jsonResponse({ code: "PGRST202", message: "Could not find function public.saas_admin_list_licenses" }, 404);
    }
    return mockFetch(url, opts);
  };
  const partialRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    apiKey: "anon-key-placeholder-1234567890",
    fetchImpl: partialMockFetch,
  });
  const partialHandler = createRequestHandler(legacySvc, { saasService: new SaasService(partialRepo) });
  const getWithWarning = await callHttp(partialHandler, "GET", "/api/admin/licenses", null, {
    authorization: "Bearer jwt-db-admin",
    "x-forwarded-proto": "https",
  });
  assert.equal(getWithWarning.statusCode, 200);
  const warnBody = JSON.parse(getWithWarning.body);
  assert.equal(warnBody.authenticated, true);
  assert.match(warnBody.dbWarning, /supabase-saas-migration\.sql/i);
  assert.match(cookiePairHeader(getWithWarning.headers["Set-Cookie"]), /olw_admin_jwt=/);

  // 6. Browser client persistence, single onAuthStateChange listener & logout checks
  assert.match(adminAuthClientJs, /persistSession:\s*true/);
  assert.match(adminAuthClientJs, /autoRefreshToken:\s*true/);
  assert.match(adminAuthClientJs, /waitForSupabaseSession/);
  assert.match(adminAuthClientJs, /activeAuthSubscription\.unsubscribe/);
  assert.match(adminLoginJs, /waitForSupabaseSession/);
  const adminJsCode = await fs.readFile(path.join(__dirname, "admin.js"), "utf8");
  assert.match(adminJsCode, /isLoadingSession/);
  assert.match(adminJsCode, /logoutAdminSession/);

  // 7. POST /api/admin/licenses forwards authenticated admin JWT to all admin RPCs & SQL avoids CASCADE drops
  assert.doesNotMatch(sql, /DROP FUNCTION[^\n]+CASCADE/i);
  assert.doesNotMatch(sql, /DROP TABLE/i);
  assert.match(sql, /WHEN insufficient_privilege THEN/);
  assert.match(sql, /REVOKE ALL ON FUNCTION public\.saas_admin_create_license\([^)]+\) FROM PUBLIC, anon;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.saas_admin_create_license\([^)]+\) TO authenticated, service_role;/);
  assert.match(sql, /NOTIFY pgrst, 'reload schema';/);

  const seenAuthByRpc = new Map();
  const inMemDb = [];
  const createRpcFetch = async (url, opts = {}) => {
    const u = String(url);
    const authHdr =
      opts?.headers instanceof Headers
        ? String(opts.headers.get("Authorization") || opts.headers.get("authorization") || "")
        : String(opts?.headers?.Authorization || opts?.headers?.authorization || "");
    if (u.endsWith("/rest/v1/rpc/saas_admin_create_license")) {
      seenAuthByRpc.set("saas_admin_create_license", authHdr);
      const body = JSON.parse(String(opts.body || "{}"));
      const row = {
        id: body.p_id,
        url_token_prefix: body.p_url_token_prefix,
        code_prefix: body.p_code_prefix,
        customer_label: body.p_customer_label,
        activation_status: "issued",
        max_generations: body.p_max_generations,
        generations_used: 0,
        created_at: new Date().toISOString(),
        websites: [],
      };
      inMemDb.unshift(row);
      return jsonResponse([row]);
    }
    if (u.endsWith("/rest/v1/rpc/saas_admin_list_licenses")) {
      seenAuthByRpc.set("saas_admin_list_licenses", authHdr);
      return jsonResponse(inMemDb);
    }
    if (u.endsWith("/rest/v1/rpc/saas_admin_reissue_code")) {
      seenAuthByRpc.set("saas_admin_reissue_code", authHdr);
      const body = JSON.parse(String(opts.body || "{}"));
      const row = inMemDb.find((r) => r.id === body.p_license_id);
      if (row) row.code_prefix = body.p_new_code_prefix;
      return jsonResponse(row ? [row] : []);
    }
    if (u.endsWith("/rest/v1/rpc/saas_admin_set_status")) {
      seenAuthByRpc.set("saas_admin_set_status", authHdr);
      const body = JSON.parse(String(opts.body || "{}"));
      const row = inMemDb.find((r) => r.id === body.p_license_id);
      if (row) row.activation_status = body.p_activation_status;
      return jsonResponse(row ? [row] : []);
    }
    return mockFetch(url, opts);
  };
  const createRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    apiKey: "anon-key-placeholder-1234567890",
    fetchImpl: createRpcFetch,
  });
  const createHandler = createRequestHandler(legacySvc, { saasService: new SaasService(createRepo) });

  const createRes = await callHttp(
    createHandler,
    "POST",
    "/api/admin/licenses",
    { customerName: "Rahul", maxGenerations: 3 },
    { cookie: dbAdminCookie }
  );
  assert.equal(createRes.statusCode, 201);
  assert.equal(seenAuthByRpc.get("saas_admin_create_license"), "Bearer jwt-db-admin");
  const createdLic = JSON.parse(createRes.body).license;
  assert.equal(createdLic.customerName, "Rahul");
  assert.match(createdLic.accessCode, /^BDAY-/);
  assert.match(createdLic.customerUrl, /\/customer\/[A-Za-z0-9_-]{24,64}$/);

  const listAfterCreate = await callHttp(createHandler, "GET", "/api/admin/licenses", null, { cookie: dbAdminCookie });
  assert.equal(listAfterCreate.statusCode, 200);
  assert.equal(seenAuthByRpc.get("saas_admin_list_licenses"), "Bearer jwt-db-admin");
  assert.equal(JSON.parse(listAfterCreate.body).licenses[0].id, createdLic.id);

  const reissueRes = await callHttp(
    createHandler,
    "POST",
    "/api/admin/licenses?action=reissue",
    { licenseId: createdLic.id },
    { cookie: dbAdminCookie }
  );
  assert.equal(reissueRes.statusCode, 200);
  assert.equal(seenAuthByRpc.get("saas_admin_reissue_code"), "Bearer jwt-db-admin");
  assert.notEqual(JSON.parse(reissueRes.body).license.accessCode, createdLic.accessCode);

  const revokeRes = await callHttp(
    createHandler,
    "PATCH",
    "/api/admin/licenses",
    { licenseId: createdLic.id, activationStatus: "revoked" },
    { cookie: dbAdminCookie }
  );
  assert.equal(revokeRes.statusCode, 200);
  assert.equal(seenAuthByRpc.get("saas_admin_set_status"), "Bearer jwt-db-admin");
  assert.equal(JSON.parse(revokeRes.body).license.activationStatus, "revoked");
});

test("Vercel /customer/:token routing, SupabaseSaasRepository public lookup, status gates & cross-customer isolation", async () => {
  const vercelCfg = JSON.parse(await fs.readFile(path.join(__dirname, "vercel.json"), "utf8"));
  const rewriteSources = vercelCfg.rewrites.map((r) => [r.source, r.destination]);
  assert.ok(rewriteSources.some(([s, d]) => s === "/customer/:token" && d === "/customer.html"));
  assert.ok(rewriteSources.some(([s, d]) => s === "/customer/:token/" && d === "/customer.html"));
  assert.ok(rewriteSources.some(([s, d]) => s === "/customer/:token/studio" && d === "/studio.html"));
  assert.ok(rewriteSources.some(([s, d]) => s === "/api/license/:action" && d === "/api/license-session?action=:action"));

  const seenLookupArgs = [];
  const mockSupabaseFetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.endsWith("/rest/v1/rpc/saas_lookup_license_public")) {
      const body = JSON.parse(String(opts.body || "{}"));
      seenLookupArgs.push(body);
      if (body.p_token_hash === "a".repeat(64)) {
        return new Response(
          JSON.stringify([
            {
              id: "11111111-1111-4111-8111-111111111111",
              customer_label: "Alfahad",
              url_token_prefix: "tok-pref",
              code_prefix: "BDAY-****-9Q2K",
              activation_status: "issued",
            },
          ]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    return new Response(JSON.stringify({ message: "Unexpected RPC" }), {
      status: 500,
      headers: { "Content-Type": "application/json" },
    });
  };
  const supaRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    apiKey: "anon-key-placeholder-1234567890",
    fetchImpl: mockSupabaseFetch,
  });
  const foundSupa = await supaRepo.findLicenseByTokenHash("a".repeat(64));
  assert.equal(foundSupa?.customerLabel, "Alfahad");
  assert.equal(foundSupa?.activationStatus, "issued");
  assert.equal(await supaRepo.findLicenseByTokenHash("bad-short-hash"), null);
  assert.equal(await supaRepo.findLicenseById("not-a-uuid"), null);
  assert.equal(seenLookupArgs.length, 1);

  const { handler } = createSaasHarness();
  const login = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { passcode: ADMIN_SECRET });
  const adminCookie = cookiePairHeader(login.headers["Set-Cookie"]);

  const resA = await callHttp(handler, "POST", "/api/admin/licenses", { customerName: "Customer A", maxGenerations: 1 }, { cookie: adminCookie });
  const resB = await callHttp(handler, "POST", "/api/admin/licenses", { customerName: "Customer B", maxGenerations: 2 }, { cookie: adminCookie });
  const licA = JSON.parse(resA.body).license;
  const licB = JSON.parse(resB.body).license;
  const tokA = licA.customerUrl.split("/customer/")[1];
  const tokB = licB.customerUrl.split("/customer/")[1];

  // 1. Valid customer link (and trailing slash) opens customer.html & prompt session
  for (const p of [`/customer/${tokA}`, `/customer/${tokA}/`]) {
    const page = await callHttp(handler, "GET", p);
    assert.equal(page.statusCode, 200);
    assert.match(Buffer.from(page.body).toString("utf8"), /id="license-gate-panel"/);
  }
  const sessA = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tokA}`)).body);
  assert.equal(sessA.authenticated, false);
  assert.equal(sessA.targetLicense.customerName, "Customer A");

  // 2. Short & unknown tokens serve friendly customer page (not 404) with targetLicense null
  for (const badPath of ["/customer/bad", "/customer/nonexistent-token-999"]) {
    const badPage = await callHttp(handler, "GET", badPath);
    assert.equal(badPage.statusCode, 200);
    assert.match(Buffer.from(badPage.body).toString("utf8"), /customerVerify\.js/);
  }
  const badSess = JSON.parse((await callHttp(handler, "GET", "/api/license/session?token=bad")).body);
  assert.equal(badSess.targetLicense, null);

  // 3. Wrong code rejected; 4. Cross-customer code rejected
  const wrongCode = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tokA, licenseCode: "BDAY-0000-0000" });
  assert.equal(wrongCode.statusCode, 401);
  const crossCode = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tokA, licenseCode: licB.accessCode });
  assert.equal(crossCode.statusCode, 401);

  // 5. Valid Customer A code activates -> 1 generation allowed, 2nd blocked; cannot open B's session
  const actA = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tokA, licenseCode: licA.accessCode });
  assert.equal(actA.statusCode, 200);
  const cookieA = cookiePairHeader(actA.headers["Set-Cookie"]);
  const bCheck = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tokB}`, null, { cookie: cookieA })).body);
  assert.equal(bCheck.authenticated, false);
  const g1 = await callHttp(handler, "POST", "/api/websites/generate", sampleSitePayload("Site A1"), { cookie: cookieA });
  assert.equal(g1.statusCode, 201);
  const g2 = await callHttp(handler, "POST", "/api/websites/generate", sampleSitePayload("Site A2"), { cookie: cookieA });
  assert.equal(g2.statusCode, 403);

  // 6. Disabled & Revoked licenses blocked from page prompt & activation
  await callHttp(handler, "PATCH", "/api/admin/licenses", { licenseId: licB.id, activationStatus: "disabled" }, { cookie: adminCookie });
  const disSess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tokB}`)).body);
  assert.equal(disSess.targetLicense.activationStatus, "disabled");
  assert.equal((await callHttp(handler, "POST", "/api/license/activate", { urlToken: tokB, licenseCode: licB.accessCode })).statusCode, 403);

  await callHttp(handler, "PATCH", "/api/admin/licenses", { licenseId: licB.id, activationStatus: "revoked" }, { cookie: adminCookie });
  const revSess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tokB}`)).body);
  assert.equal(revSess.targetLicense.activationStatus, "revoked");
  assert.equal((await callHttp(handler, "POST", "/api/license/activate", { urlToken: tokB, licenseCode: licB.accessCode })).statusCode, 403);
});

test("Multi-customer scalability (6 independent customers): canonical URL, isolated tokens, independent sites & invalid tokens", async () => {
  const { handler } = createSaasHarness();
  const login = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { passcode: ADMIN_SECRET });
  const adminCookie = cookiePairHeader(login.headers["Set-Cookie"]);

  const themes = ["#0f4c3a", "#4f1323", "#1e3a5f", "#3b235a", "#5c3a16", "#164e63"];
  const customers = [];

  for (let i = 1; i <= 6; i += 1) {
    const hostHint = i % 2 === 0 ? "birthday4-nine.vercel.app" : "wish-nzd6.vercel.app";
    const created = await callHttp(
      handler,
      "POST",
      "/api/admin/licenses",
      { customerName: `Customer-${i}`, maxGenerations: 2 },
      { cookie: adminCookie, "x-forwarded-host": hostHint, "x-forwarded-proto": "https" }
    );
    assert.equal(created.statusCode, 201);
    const lic = JSON.parse(created.body).license;
    assert.match(lic.customerUrl, /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\/[A-Za-z0-9_-]{24,64}$/);
    const token = lic.customerUrl.split("/customer/")[1];

    // Dynamic /customer/:token page serves HTTP 200 and resolves ONLY this customer's prompt info
    const gateRes = await callHttp(handler, "GET", `/customer/${token}`);
    assert.equal(gateRes.statusCode, 200);
    const promptRes = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${token}`)).body);
    assert.equal(promptRes.targetLicense.customerName, `Customer-${i}`);

    // Activate & bind session strictly for Customer i
    const actRes = await callHttp(handler, "POST", "/api/license/activate", {
      urlToken: token,
      licenseCode: lic.accessCode,
    });
    assert.equal(actRes.statusCode, 200);
    const cookie = cookiePairHeader(actRes.headers["Set-Cookie"]);

    // Studio opens and generates independent website with customer-specific theme, text, and photo
    const studioRes = await callHttp(handler, "GET", `/customer/${token}/studio`);
    assert.equal(studioRes.statusCode, 200);
    const genRes = await callHttp(
      handler,
      "POST",
      "/api/websites/generate",
      sampleSitePayload(`Honoree-${i}`, {
        partnerName: `Partner-${i}`,
        cardTheme: { primaryColor: themes[i - 1] },
        photos: [{ slotIndex: 0, action: "set", fileName: `cust${i}.png`, data: TINY_PNG_DATA_URL }],
      }),
      { cookie }
    );
    assert.equal(genRes.statusCode, 201);
    const site = JSON.parse(genRes.body);
    customers.push({ i, lic, token, cookie, site, theme: themes[i - 1] });
  }

  // Verify all 6 tokens & slugs are strictly unique and isolated
  assert.equal(new Set(customers.map((c) => c.token)).size, 6);
  assert.equal(new Set(customers.map((c) => c.site.publicSlug)).size, 6);

  for (const c of customers) {
    const pub = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${c.site.publicSlug}`)).body);
    assert.equal(pub.personName, `Honoree-${c.i}`);
    assert.equal(pub.partnerName, `Partner-${c.i}`);
    assert.equal(pub.cardTheme.primaryColor, c.theme);
    assert.equal(pub.photos[0].fileName, `cust${c.i}.png`);
  }

  // Cross-customer session token mismatch is blocked on generate too
  const crossGen = await callHttp(
    handler,
    "POST",
    "/api/websites/generate",
    { ...sampleSitePayload("Hijack"), expectedUrlToken: customers[1].token },
    { cookie: customers[0].cookie }
  );
  assert.equal(crossGen.statusCode, 401);

  // Unknown/invalid token returns friendly verification page (200) and targetLicense null
  const invalidGate = await callHttp(handler, "GET", "/customer/completely-unknown-token-999");
  assert.equal(invalidGate.statusCode, 200);
  const invalidPrompt = JSON.parse(
    (await callHttp(handler, "GET", "/api/license/session?token=completely-unknown-token-999")).body
  );
  assert.equal(invalidPrompt.targetLicense, null);
});

test("Regression: saas_commit_generation and saas_abort_generation avoid PL/pgSQL column ambiguity and roll back cleanly on 42702", async () => {
  // 1. Verify SQL definitions in supabase-saas-migration.sql qualify all ambiguous OUT-parameter column names
  const sql = await fs.readFile(path.join(__dirname, "supabase-saas-migration.sql"), "utf8");
  const commitMatch = /CREATE OR REPLACE FUNCTION public\.saas_commit_generation\([\s\S]*?\$\$;/i.exec(sql);
  assert.ok(commitMatch, "Missing public.saas_commit_generation function in supabase-saas-migration.sql");
  const commitBody = commitMatch[0];

  // Exact signature & parameter order preserved
  assert.match(
    commitBody,
    /p_website_id UUID,\s*p_license_id UUID,\s*p_display_name TEXT,\s*p_partner_name TEXT,\s*p_snapshot_config JSONB,\s*p_public_slug TEXT,\s*p_media_items JSONB DEFAULT '\[\]'::jsonb/
  );
  // Regression check: UPDATE generation_reservations MUST qualify website_id (never bare WHERE website_id = p_website_id)
  assert.doesNotMatch(commitBody, /WHERE\s+website_id\s*=\s*p_website_id/i);
  assert.match(commitBody, /UPDATE public\.generation_reservations gr\s+SET status = 'committed', updated_at = NOW\(\)\s+WHERE gr\.website_id = p_website_id/);

  const abortMatch = /CREATE OR REPLACE FUNCTION public\.saas_abort_generation\([\s\S]*?\$\$;/i.exec(sql);
  assert.ok(abortMatch, "Missing public.saas_abort_generation function in supabase-saas-migration.sql");
  const abortBody = abortMatch[0];
  assert.doesNotMatch(abortBody, /GREATEST\(0,\s*generations_used\s*-\s*1\)/i);
  assert.match(abortBody, /UPDATE public\.licenses l\s+SET generations_used = GREATEST\(0,\s*l\.generations_used\s*-\s*1\)/);

  // 2. Reproduce exact PostgreSQL 42702 failure from unpatched saas_commit_generation -> clean rollback & retry recovery
  let sqlPatched = false;
  let licenseUsed = 0;
  const maxGen = 3;
  const reservations = new Map();
  const committedSites = [];
  const licenseId = "11111111-1111-4111-8111-111111111111";
  const urlTokenHash = "a".repeat(64);
  const codeHash = "b".repeat(64);

  const repo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: "sb_publishable_regression_test_key",
    fetchImpl: async (url, init) => {
      const u = String(url);
      const okJson = (payload) =>
        new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
      const errJson = (status, payload) =>
        new Response(JSON.stringify(payload), { status, headers: { "content-type": "application/json" } });

      if (u.includes("/storage/v1/object/list/")) {
        return okJson([]);
      }
      if (u.includes("/storage/v1/object/")) {
        return okJson({ Key: "customer-media/ok" });
      }
      const body = typeof init?.body === "string" ? JSON.parse(init.body) : {};

      if (u.includes("saas_validate_session")) {
        return okJson([{
          valid: true,
          license_id: licenseId,
          url_token_prefix: "tok12345",
          code_prefix: "BDAY-****-1234",
          customer_label: "Regression Customer",
          activation_status: "active",
          max_generations: maxGen,
          generations_used: licenseUsed,
          device_label: "Test Browser",
          websites: committedSites,
        }]);
      }
      if (u.includes("saas_reserve_generation_slot")) {
        if (licenseUsed >= maxGen) {
          return okJson([{ ok: false, error_code: "GENERATION_LIMIT_REACHED", generations_used: licenseUsed, max_generations: maxGen, generations_remaining: 0 }]);
        }
        licenseUsed += 1;
        reservations.set(body.p_website_id, { generationNumber: licenseUsed, status: "reserved" });
        return okJson([{
          ok: true,
          error_code: "RESERVED",
          generation_number: licenseUsed,
          max_generations: maxGen,
          generations_used: licenseUsed,
          generations_remaining: maxGen - licenseUsed,
        }]);
      }
      if (u.includes("saas_commit_generation")) {
        if (!sqlPatched) {
          return errJson(400, {
            code: "42702",
            message: 'column reference "website_id" is ambiguous',
            details: "It could refer to either a PL/pgSQL variable or a table column.",
          });
        }
        const resv = reservations.get(body.p_website_id);
        resv.status = "committed";
        const site = {
          websiteId: body.p_website_id,
          generationNumber: resv.generationNumber,
          displayName: body.p_display_name,
          partnerName: body.p_partner_name,
          publicSlug: body.p_public_slug,
        };
        committedSites.push(site);
        return okJson([{
          ok: true,
          error_code: "COMMITTED",
          website_id: body.p_website_id,
          public_slug: body.p_public_slug,
          generation_number: resv.generationNumber,
          max_generations: maxGen,
          generations_used: licenseUsed,
          generations_remaining: maxGen - licenseUsed,
        }]);
      }
      if (u.includes("saas_abort_generation")) {
        const resv = reservations.get(body.p_website_id);
        if (resv && resv.status === "reserved") {
          resv.status = "rolled_back";
          licenseUsed = Math.max(0, licenseUsed - 1);
          return okJson([{ rolled_back: true, generations_used: licenseUsed, generations_remaining: maxGen - licenseUsed }]);
        }
        return okJson([{ rolled_back: false, generations_used: licenseUsed, generations_remaining: maxGen - licenseUsed }]);
      }
      if (u.includes("saas_lookup_license_public")) {
        return okJson([{ id: licenseId, url_token_prefix: "tok", code_prefix: "BDAY", activation_status: "active", max_generations: maxGen, generations_used: licenseUsed, websites: committedSites }]);
      }
      if (u.includes("/storage/v1/object/list/")) {
        return okJson([]);
      }
      throw new Error("Unexpected RPC/endpoint in regression test: " + u);
    },
  });

  const svc = new SaasService(repo);
  const failedAttempt = await svc.generateWebsite({
    sessionToken: urlTokenHash + codeHash,
    payload: sampleSitePayload("Priya"),
  });
  assert.equal(failedAttempt.ok, false);
  assert.equal(failedAttempt.rolledBack, true);
  assert.match(failedAttempt.errors.join(" "), /Commit website generation failed: column reference "website_id" is ambiguous/);
  assert.equal(licenseUsed, 0);
  assert.equal(committedSites.length, 0);

  // Now with fixed SQL RPC active, generation consumes 1 credit and commits cleanly as Generation #1
  sqlPatched = true;
  const succeeded = await svc.generateWebsite({
    sessionToken: urlTokenHash + codeHash,
    payload: sampleSitePayload("Priya"),
  });
  assert.equal(succeeded.ok, true);
  assert.equal(succeeded.status, 201);
  assert.equal(succeeded.generationNumber, 1);
  assert.equal(succeeded.generationsUsed, 1);
  assert.equal(succeeded.generationsRemaining, 2);
  assert.equal(committedSites.length, 1);
});

test("Studio editor prevents accidental auto-generation via Enter key, Space, form submit, or rapid duplicate clicks", async () => {
  const studioHtml = await fs.readFile(path.join(__dirname, "studio.html"), "utf8");
  const studioJs = await fs.readFile(path.join(__dirname, "studio.js"), "utf8");

  // 1. Primary generate button inside customization-form must NOT be type="submit" (prevents HTML5 implicit Enter submit)
  assert.match(studioHtml, /<button\s+type="button"\s+id="create-website-btn"/);
  assert.doesNotMatch(studioHtml, /<button\s+type="submit"\s+id="create-website-btn"/);
  assert.match(studioHtml, /<form[^>]*id="customization-form"[^>]*onsubmit="return false;"/);

  // 2. StudioController must require explicitButtonClick === true, suppress implicit submit, Enter, & Space on Generate button
  assert.match(studioJs, /this\.formEl\.addEventListener\("submit",\s*\(e\)\s*=>\s*\{[\s\S]*?e\.preventDefault\(\)/);
  assert.match(studioJs, /e\.key\s*===\s*"Enter"\s*&&\s*e\.target\?\.tagName\s*!==\s*"TEXTAREA"/);
  assert.match(studioJs, /this\.handleSubmit\(e,\s*\{\s*explicitButtonClick:\s*true\s*\}\)/);
  assert.match(studioJs, /async handleSubmit\(e,\s*\{\s*explicitButtonClick\s*=\s*false\s*\}\s*=\s*\{\}\)\s*\{[\s\S]*?if\s*\(explicitButtonClick\s*!==\s*true\)\s*return;/);
  assert.match(studioJs, /now\s*-\s*this\.lastSubmitAttemptAt\s*<\s*1200/);

  // 3. Verify Live Review sync functions NEVER invoke /api/websites/generate
  const liveReviewRegion = studioJs.slice(
    studioJs.indexOf("buildTemporaryReviewPacket("),
    studioJs.indexOf("async initModeFromUrl(")
  );
  assert.doesNotMatch(liveReviewRegion, /websites\/generate|fetch\(/);

  // 4. Runtime StudioController test with mocked DOM & fetch (0 real credits consumed)
  const makeMockEl = (tagName = "div", value = "") => {
    const listeners = new Map();
    const classes = new Set();
    return {
      tagName: tagName.toUpperCase(),
      value,
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      checked: false,
      href: "",
      files: [],
      dataset: {},
      style: { setProperty() {}, overflow: "" },
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f ? classes.add(k) : classes.delete(k)),
        contains: (k) => classes.has(k),
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, eventObj = {}) {
        const ev = {
          preventDefaultCalled: false,
          stopPropagationCalled: false,
          preventDefault() { this.preventDefaultCalled = true; },
          stopPropagation() { this.stopPropagationCalled = true; },
          currentTarget: this,
          target: this,
          ...eventObj,
        };
        for (const fn of listeners.get(type) || []) fn(ev);
        return ev;
      },
      closest: () => null,
      getAttribute: () => null,
      removeAttribute: () => {},
      appendChild: () => {},
      blur: () => {},
      focus: () => {},
      select: () => {},
    };
  };

  const elements = new Map();
  const getOrCreate = (id, tag = "div", val = "") => {
    if (!elements.has(id)) elements.set(id, makeMockEl(tag, val));
    return elements.get(id);
  };
  // Pre-seed required form inputs & buttons cleanly
  getOrCreate("person-name-input", "INPUT", "Ananya");
  getOrCreate("partner-name-input", "INPUT", "Rohan");
  getOrCreate("card1-heading-input", "INPUT", "Happy Birthday!");
  getOrCreate("card1-message-input", "TEXTAREA", "Wishing you all happiness.");
  getOrCreate("card1-secondary-input", "TEXTAREA", "With care");
  getOrCreate("card1-signature-input", "INPUT", "Rohan");
  getOrCreate("card2-heading-input", "INPUT", "All About You");
  getOrCreate("card2-message-input", "TEXTAREA", "You shine brightly.");
  getOrCreate("card2-secondary-input", "TEXTAREA", "Forever");
  getOrCreate("card2-signature-input", "INPUT", "Yours");
  getOrCreate("proposal-question-input", "INPUT", "Will You Be Mine Forever?");
  getOrCreate("proposal-description-input", "TEXTAREA", "A lifetime together.");
  getOrCreate("proposal-yes-input", "INPUT", "YES");
  getOrCreate("proposal-no-input", "INPUT", "NO");
  getOrCreate("celebration-heading-input", "INPUT", "You Said YES!");
  getOrCreate("celebration-message-input", "TEXTAREA", "Cheers!");
  getOrCreate("card-theme-hex", "INPUT", "#064E3B");
  getOrCreate("card-theme-picker", "INPUT", "#064e3b");
  getOrCreate("create-website-btn", "BUTTON", "");
  getOrCreate("customization-form", "FORM", "");

  const apiCalls = [];
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origFetch = globalThis.fetch;

  globalThis.document = {
    body: { style: {} },
    getElementById: (id) => getOrCreate(id),
    querySelectorAll: () => [],
    createElement: (t) => makeMockEl(t),
  };
  globalThis.window = {
    location: { pathname: "/customer/tok12345678/studio", search: "", origin: "https://example.test", replace() {} },
    innerWidth: 1280,
    addEventListener: () => {},
    open: () => null,
    setTimeout,
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    apiCalls.push(u);
    if (u.includes("/api/license/session")) {
      return new Response(JSON.stringify({
        authenticated: true,
        license: { id: "lic-1", codePrefix: "BDAY-****", activationStatus: "active", maxGenerations: 3, generationsUsed: 0, generationsRemaining: 3 },
        websites: [],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/api/websites/generate") && u.includes("phase=begin")) {
      return new Response(JSON.stringify({
        ok: true,
        websiteId: "w-begin-1",
        generationNumber: 1,
        generationsUsed: 1,
        generationsRemaining: 2,
        uploadGrants: [],
      }), { status: 200, headers: { "content-type": "application/json" } });
    }
    if (u.includes("/api/websites/generate")) {
      return new Response(JSON.stringify({
        ok: true,
        publicUrl: "/website/ananya-test",
        generationNumber: 1,
        maxGenerations: 3,
        generationsUsed: 1,
        generationsRemaining: 2,
        websites: [],
      }), { status: 201, headers: { "content-type": "application/json" } });
    }
    return new Response("{}", { status: 200 });
  };

  let ctrl = null;
  try {
    const { StudioController } = await import("./studio.js");
    ctrl = new StudioController();
    await new Promise((r) => setTimeout(r, 15));

    const genCalls = () => apiCalls.filter((u) => u.includes("/api/websites/generate") && !u.includes("phase=begin") && !u.includes("phase=abort")).length;
    const allGenTraffic = () => apiCalls.filter((u) => u.includes("/api/websites/generate")).length;
    assert.equal(allGenTraffic(), 0, "Page initialization must never trigger website generation");

    // Typing, focus, blur, Enter in inputs, form submit, Live Review, Space/Enter on Generate button -> ALL 0 gen calls
    getOrCreate("person-name-input").value = "Ananya Updated";
    getOrCreate("person-name-input").dispatch("input");
    getOrCreate("card1-message-input").dispatch("input");
    getOrCreate("card-theme-hex").dispatch("blur");
    const enterInputEv = getOrCreate("customization-form").dispatch("keydown", { key: "Enter", target: getOrCreate("person-name-input") });
    assert.equal(enterInputEv.preventDefaultCalled, true);

    const submitEv = getOrCreate("customization-form").dispatch("submit");
    assert.equal(submitEv.preventDefaultCalled, true);

    getOrCreate("open-live-review-btn").dispatch("click");
    await ctrl.handleSubmit({ preventDefault() {} }); // direct call without explicitButtonClick

    // Programmatic/untrusted script click must NEVER trigger generation
    const btn = getOrCreate("create-website-btn");
    btn.dispatch("click", { isTrusted: false, detail: 1 });
    assert.equal(genCalls(), 0, "Untrusted/synthetic click must NEVER trigger generation");

    // Keyboard Enter or Space while focused on GENERATE WEBSITE button must NOT trigger generation
    const keyEnterBtn = btn.dispatch("keydown", { key: "Enter" });
    assert.equal(keyEnterBtn.preventDefaultCalled, true);
    btn.dispatch("click", { isTrusted: true, detail: 0 });
    const keySpaceBtn = btn.dispatch("keydown", { key: " ", code: "Space" });
    assert.equal(keySpaceBtn.preventDefaultCalled, true);
    btn.dispatch("click", { isTrusted: true, detail: 0 });

    assert.equal(genCalls(), 0, "Editing, Enter, Space, Live Review, and form submit must NEVER call /api/websites/generate");

    // Wait past 500ms blocked-key window, then perform genuine physical pointer/touch click -> generates ONCE, second click debounced
    await new Promise((r) => setTimeout(r, 520));
    btn.dispatch("pointerdown");
    btn.dispatch("click", { isTrusted: true, detail: 1 });
    btn.dispatch("pointerdown");
    btn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(genCalls(), 1, "Only explicit physical button click generates (and duplicate click is ignored)");
  } finally {
    ctrl?.reviewChannel?.close?.();
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.fetch = origFetch;
  }
});

test("Continuous Studio editing across 3 generations, newest-first website history, zero-credit editor access, and customer isolation", async () => {
  const { saasService: saas, handler } = createSaasHarness();

  // Issue two isolated customer licenses (Customer A has 3 credits, Customer B has 3 credits)
  const licARes = await saas.adminCreateLicense({
    customerName: "Ananya",
    maxGenerations: 3,
    baseUrl: "https://wish-rouge-tau.vercel.app",
  });
  const licBRes = await saas.adminCreateLicense({
    customerName: "Kavya",
    maxGenerations: 3,
    baseUrl: "https://wish-rouge-tau.vercel.app",
  });
  const tokenA = decodeURIComponent(licARes.license.customerPath.split("/").pop());
  const tokenB = decodeURIComponent(licBRes.license.customerPath.split("/").pop());

  const actA = await callHttp(handler, "POST", "/api/license/activate", {
    licenseCode: licARes.license.accessCode,
    urlToken: tokenA,
  });
  const cookieA = cookiePairHeader(actA.headers["set-cookie"] || actA.headers["Set-Cookie"]);
  const actB = await callHttp(handler, "POST", "/api/license/activate", {
    licenseCode: licBRes.license.accessCode,
    urlToken: tokenB,
  });
  const cookieB = cookiePairHeader(actB.headers["set-cookie"] || actB.headers["Set-Cookie"]);

  // Build real-enough DOM harness backed by actual live local HTTP handler via fetch mock
  const makeNode = (tag = "div", value = "") => {
    const listeners = new Map();
    const classes = new Set();
    let _innerHTML = "";
    const el = {
      tagName: String(tag).toUpperCase(),
      value,
      textContent: "",
      get innerHTML() {
        return _innerHTML;
      },
      set innerHTML(v) {
        _innerHTML = String(v ?? "");
        if (!_innerHTML) this.children = [];
      },
      href: "",
      hidden: false,
      disabled: false,
      readOnly: false,
      checked: false,
      style: { setProperty() {} },
      dataset: {},
      children: [],
      className: "",
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (x, f) => (f ? classes.add(x) : classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, eventObj = {}) {
        const ev = {
          type,
          preventDefaultCalled: false,
          preventDefault() { this.preventDefaultCalled = true; },
          stopPropagation() {},
          stopImmediatePropagation() {},
          isTrusted: true,
          detail: 1,
          currentTarget: el,
          target: el,
          ...eventObj,
        };
        for (const fn of listeners.get(type) || []) fn(ev);
        return ev;
      },
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {},
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        this.children.push(...nodes);
      },
      closest: () => null,
      scrollIntoView() {},
      blur() {},
      focus() {},
      select() {},
    };
    return el;
  };

  const elements = new Map();
  const getOrCreate = (id, tag = "div", val = "") => {
    if (!elements.has(id)) elements.set(id, makeNode(tag, val));
    return elements.get(id);
  };
  getOrCreate("person-name-input", "INPUT", "Ananya");
  getOrCreate("partner-name-input", "INPUT", "Rohan");
  getOrCreate("card1-heading-input", "INPUT", "Happy Birthday v1");
  getOrCreate("card1-message-input", "TEXTAREA", "First version heartfelt birthday wish.");
  getOrCreate("card1-secondary-input", "TEXTAREA", "Warmth always");
  getOrCreate("card1-signature-input", "INPUT", "Rohan");
  getOrCreate("card2-heading-input", "INPUT", "About You");
  getOrCreate("card2-message-input", "TEXTAREA", "Every moment shines with you.");
  getOrCreate("card2-secondary-input", "TEXTAREA", "Forever");
  getOrCreate("card2-signature-input", "INPUT", "Yours");
  getOrCreate("proposal-question-input", "INPUT", "Will You Be Mine Forever?");
  getOrCreate("proposal-description-input", "TEXTAREA", "A lifetime together.");
  getOrCreate("proposal-yes-input", "INPUT", "YES");
  getOrCreate("proposal-no-input", "INPUT", "NO");
  getOrCreate("celebration-heading-input", "INPUT", "You Said YES!");
  getOrCreate("celebration-message-input", "TEXTAREA", "Cheers to forever!");
  getOrCreate("card-theme-hex", "INPUT", "#064E3B");
  getOrCreate("card-theme-picker", "INPUT", "#064e3b");
  getOrCreate("create-website-btn", "BUTTON", "");
  getOrCreate("customization-form", "FORM", "");

  const historyCalls = [];
  const generateCalls = [];
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origFetch = globalThis.fetch;

  globalThis.document = {
    body: { style: {} },
    getElementById: (id) => getOrCreate(id),
    querySelectorAll: () => [],
    createElement: (t) => makeNode(t),
  };
  globalThis.window = {
    location: { pathname: `/customer/${tokenA}/studio`, search: "", origin: "https://wish-rouge-tau.vercel.app", replace() {} },
    innerWidth: 1280,
    addEventListener: () => {},
    open: () => null,
    setTimeout,
  };
  globalThis.fetch = async (url, init = {}) => {
    const rawUrl = String(url);
    const parsedUrl = new URL(rawUrl, "https://wish-rouge-tau.vercel.app");
    if (rawUrl.includes("/api/license/websites")) historyCalls.push(rawUrl);
    if (rawUrl.includes("/api/websites/generate") && rawUrl.includes("phase=commit")) generateCalls.push(rawUrl);
    const method = (init?.method || "GET").toUpperCase();
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const res = await callHttp(handler, method, parsedUrl.pathname + parsedUrl.search, body, { cookie: cookieA });
    return new Response(res.body, { status: res.statusCode, headers: { "content-type": "application/json" } });
  };

  let ctrl = null;
  try {
    const { StudioController } = await import("./studio.js");
    ctrl = new StudioController();
    await new Promise((r) => setTimeout(r, 30));

    // Initial state: 0 generated websites, empty state visible, editor visible
    assert.equal(getOrCreate("studio-workspace").hidden, false);
    assert.equal(getOrCreate("generated-websites-card").hidden, false);
    assert.equal(getOrCreate("generated-websites-empty").hidden, false);
    assert.equal(generateCalls.length, 0);

    // Verify studio.html places MY GENERATED WEBSITES directly below #studio-workspace
    const studioHtmlRaw = await fs.readFile(path.join(__dirname, "studio.html"), "utf8");
    const wsCloseIdx = studioHtmlRaw.indexOf("</section>", studioHtmlRaw.indexOf('id="studio-workspace"'));
    const histIdx = studioHtmlRaw.indexOf('id="generated-websites-card"');
    assert.ok(histIdx > wsCloseIdx && wsCloseIdx > 0, "MY GENERATED WEBSITES must sit directly below #studio-workspace");

    // 1. First generation (3 -> 2 credits)
    const genBtn = getOrCreate("create-website-btn");
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(generateCalls.length, 1);
    assert.equal(historyCalls.length, 1, "GET /api/license/websites must run automatically after Version 1 generation");
    assert.equal(ctrl.activeLicense.generationsUsed, 1);
    assert.equal(ctrl.activeLicense.generationsRemaining, 2);
    assert.match(getOrCreate("saas-credits-pill").textContent, /2 of 3 Credits Remaining/);
    // CRITICAL: Editor MUST stay visible & editable right after generation
    assert.equal(getOrCreate("studio-workspace").hidden, false);
    assert.equal(getOrCreate("success-screen").hidden, false);
    assert.equal(getOrCreate("inline-generation-notice").hidden, false);
    assert.equal(genBtn.disabled, false);

    // Verify website #1 rendered directly into MY GENERATED WEBSITES DOM with URL, Copy, Open, Edit/Next Version
    const listBox = getOrCreate("generated-websites-list");
    assert.equal(listBox.children.length, 1);
    assert.equal(listBox.children[0].dataset.versionNumber, "1");
    assert.match(listBox.children[0].children[3].children[0].value, /\/website\/w-/);
    assert.equal(listBox.children[0].children[3].children[1].textContent, "Copy");
    assert.match(listBox.children[0].children[4].children[0].textContent, /OPEN WEBSITE/);
    assert.equal(listBox.children[0].children[4].children[1].textContent, "EDIT / CREATE NEXT VERSION");

    // Verify failed generation (validation error) consumes 0 credits & leaves editor unlocked
    const badNamePrev = getOrCreate("person-name-input").value;
    getOrCreate("person-name-input").value = "";
    await new Promise((r) => setTimeout(r, 1250));
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(ctrl.activeLicense.generationsRemaining, 2);
    assert.equal(generateCalls.length, 1);

    // 2. Continue editing right in Studio & generate Version 2 (2 -> 1 credits), simulating mobile touch + detail: 0 click after 1.7s
    getOrCreate("person-name-input").value = badNamePrev;
    getOrCreate("card1-heading-input").value = "Happy Birthday v2";
    getOrCreate("card1-heading-input").dispatch("input");
    assert.equal(generateCalls.length, 1, "Editing must not trigger generation");
    await new Promise((r) => setTimeout(r, 1250));
    genBtn.dispatch("touchend");
    await new Promise((r) => setTimeout(r, 1700));
    genBtn.dispatch("click", { isTrusted: true, detail: 0 });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(generateCalls.length, 2, "Valid delayed mobile touchend + detail:0 tap must trigger generation");
    assert.equal(ctrl.activeLicense.generationsUsed, 2);
    assert.equal(ctrl.activeLicense.generationsRemaining, 1);
    assert.equal(getOrCreate("studio-workspace").hidden, false);
    assert.equal(genBtn.disabled, false);
    assert.equal(listBox.children.length, 2);
    assert.equal(listBox.children[0].dataset.versionNumber, "2");
    assert.equal(listBox.children[1].dataset.versionNumber, "1");

    // 3. Load Version 1 into draft via EDIT / CREATE NEXT VERSION (0 credits used, no generate call)
    const v1EditBtn = listBox.children[1].children[4].children[1];
    assert.equal(v1EditBtn.textContent, "EDIT / CREATE NEXT VERSION");
    v1EditBtn.dispatch("click");
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(generateCalls.length, 2, "Loading previous version must NEVER trigger generation");
    assert.equal(getOrCreate("card1-heading-input").value, "Happy Birthday v1");
    assert.equal(getOrCreate("draft-version-banner").hidden, false);

    // 4. Generate final allowed Version 3 (1 -> 0 credits)
    getOrCreate("card1-heading-input").value = "Happy Birthday v3 Final";
    await new Promise((r) => setTimeout(r, 1250));
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 50));

    assert.equal(generateCalls.length, 3);
    assert.equal(historyCalls.length, 3, "GET /api/license/websites must run automatically after every generation");
    assert.equal(ctrl.activeLicense.generationsUsed, 3);
    assert.equal(ctrl.activeLicense.generationsRemaining, 0);
    // Editor stays open & inputs remain accessible even at 0 credits; only generate button is disabled
    assert.equal(getOrCreate("studio-workspace").hidden, false);
    assert.equal(getOrCreate("person-name-input").disabled, false);
    assert.equal(genBtn.disabled, true);
    assert.match(genBtn.textContent, /GENERATION LIMIT REACHED/);

    // Check all 3 versions appear in newest-first order: 3 -> 2 -> 1 with complete URLs & action buttons
    assert.equal(listBox.children.length, 3);
    assert.deepEqual(
      listBox.children.map((c) => c.dataset.versionNumber),
      ["3", "2", "1"]
    );
    for (const card of listBox.children) {
      const slug = card.dataset.publicSlug;
      assert.equal(card.children[3].children[0].value, `https://wish-rouge-tau.vercel.app/website/${slug}`);
      assert.equal(card.children[4].children[0].href, `/website/${slug}`);
      assert.equal(card.children[4].children[1].textContent, "EDIT / CREATE NEXT VERSION");
    }

    // Returning to studio via Continue Editing / Dismiss never triggers generation
    getOrCreate("continue-editing-btn").dispatch("click");
    getOrCreate("create-another-btn").dispatch("click");
    assert.equal(getOrCreate("success-screen").hidden, true);
    assert.equal(getOrCreate("studio-workspace").hidden, false);
    assert.equal(generateCalls.length, 3);

    // Verify Customer B's Studio DOM shows ONLY Customer B's own generated websites (zero cross-customer leakage)
    elements.clear();
    getOrCreate("person-name-input", "INPUT", "Kavya");
    getOrCreate("partner-name-input", "INPUT", "Meera");
    getOrCreate("card1-heading-input", "INPUT", "Happy Birthday Kavya");
    getOrCreate("card1-message-input", "TEXTAREA", "Wishing Kavya joy.");
    getOrCreate("card2-heading-input", "INPUT", "Always Kavya");
    getOrCreate("card2-message-input", "TEXTAREA", "Special celebration.");
    getOrCreate("card-theme-hex", "INPUT", "#064E3B");
    getOrCreate("card-theme-picker", "INPUT", "#064e3b");
    getOrCreate("create-website-btn", "BUTTON", "");
    getOrCreate("customization-form", "FORM", "");

    globalThis.window.location = {
      pathname: `/customer/${tokenB}/studio`,
      search: "",
      origin: "https://wish-rouge-tau.vercel.app",
      replace() {},
    };
    globalThis.fetch = async (url, init = {}) => {
      const rawUrl = String(url);
      const parsedUrl = new URL(rawUrl, "https://wish-rouge-tau.vercel.app");
      const method = (init?.method || "GET").toUpperCase();
      const body = init?.body ? JSON.parse(init.body) : undefined;
      const res = await callHttp(handler, method, parsedUrl.pathname + parsedUrl.search, body, { cookie: cookieB });
      return new Response(res.body, { status: res.statusCode, headers: { "content-type": "application/json" } });
    };

    const ctrlB = new StudioController();
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(getOrCreate("generated-websites-list").children.length, 0, "Customer B must start with 0 cards in DOM");
    assert.equal(getOrCreate("generated-websites-empty").hidden, false);

    const btnB = getOrCreate("create-website-btn");
    btnB.dispatch("pointerdown");
    btnB.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 60));

    const bCards = getOrCreate("generated-websites-list").children;
    assert.equal(bCards.length, 1, "Customer B must immediately see only Customer B's Version 1 in DOM");
    assert.match(bCards[0].children[1].textContent, /Kavya/);
    ctrlB?.reviewChannel?.close?.();

    // Verify customer A cannot retrieve websites using Customer B's session or missing session
    const unauthHist = await callHttp(handler, "GET", `/api/license/websites?token=${tokenA}`);
    assert.equal(unauthHist.statusCode, 401);
    const crossTokenAttempt = await callHttp(handler, "GET", `/api/license/websites?token=${tokenA}`, undefined, { cookie: cookieB });
    assert.equal(crossTokenAttempt.statusCode, 401, "Customer B cannot query Customer A's website history");

    // Returning to studio via Continue Editing / Dismiss never triggers generation
    ctrl.personNameInput = makeNode("INPUT", "Ananya");
    assert.equal(generateCalls.length, 3);
    assert.equal(historyCalls.length, 3);
  } finally {
    ctrl?.reviewChannel?.close?.();
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.fetch = origFetch;
  }
});

test("Generated public website /website/:slug renders saved customer snapshot content without auth or credit consumption", async () => {
  const { handler, saasService } = createSaasHarness();
  const { applyCustomerToWorldDocument } = await import("./publicSiteLoader.js");

  const lic = await saasService.adminCreateLicense({ customerName: "Riya", maxGenerations: 3 });
  const tok = decodeURIComponent(lic.license.customerPath.split("/").pop());
  const act = await callHttp(handler, "POST", "/api/license/activate", {
    licenseCode: lic.license.accessCode,
    urlToken: tok,
  });
  const cookie = cookiePairHeader(act.headers["set-cookie"] || act.headers["Set-Cookie"]);

  const genRes = await callHttp(
    handler,
    "POST",
    "/api/websites/generate",
    sampleSitePayload("Riya", {
      partnerName: "Aarav",
      portrait: { action: "set", fileName: "portrait.png", mimeType: "image/png", data: TINY_PNG_DATA_URL },
      music: { action: "set", fileName: "song.mp3", mimeType: "audio/mpeg", data: TINY_MP3_DATA_URL },
    }),
    { cookie }
  );
  assert.equal(genRes.statusCode, 201);
  const generated = JSON.parse(genRes.body);
  assert.equal(generated.generationsUsed, 1);

  // Public access (NO cookie / NO login) serves entry.html, world.html, static assets, and API snapshot
  for (const pubPath of [
    generated.publicUrl,
    `${generated.publicUrl}/`,
    generated.worldUrl,
    "/website/styles.css",
    "/website/main.js",
    `/website/${generated.publicSlug}/world.css`,
    `/website/${generated.publicSlug}/worldMain.js`,
  ]) {
    const r = await callHttp(handler, "GET", pubPath);
    assert.equal(r.statusCode, 200, `${pubPath} must return HTTP 200`);
  }

  const entryRes = await callHttp(handler, "GET", generated.publicUrl);
  const entryHtml = Buffer.isBuffer(entryRes.body) ? entryRes.body.toString("utf8") : String(entryRes.body);
  assert.match(entryHtml, /id="heart-button"/);
  assert.match(entryHtml, /src="\/main\.js\?v=[^"]+"/);

  const apiRes = await callHttp(handler, "GET", `/api/public/sites/${generated.publicSlug}`);
  assert.equal(apiRes.statusCode, 200);
  const pubJson = JSON.parse(apiRes.body);
  assert.equal(pubJson.personName, "Riya");
  assert.equal(pubJson.partnerName, "Aarav");
  assert.match(pubJson.photos[0].url, /^\/api\/media\//);
  assert.match(pubJson.portrait.url, /^\/api\/media\//);
  assert.match(pubJson.music.url, /^\/api\/media\//);

  // Viewing public site and media does NOT consume any license credits
  const sessAfter = await callHttp(handler, "GET", `/api/license/session?token=${tok}`, undefined, { cookie });
  assert.equal(JSON.parse(sessAfter.body).license.generationsUsed, 1);
  assert.equal(JSON.parse(sessAfter.body).license.generationsRemaining, 2);

  // Supabase stringified snapshot_config parsing check
  const supaRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: "anon-key-placeholder-len-20-ok",
    fetchImpl: async () =>
      new Response(
        JSON.stringify([
          {
            website_id: "w-1",
            public_slug: "riya-snap",
            generation_number: 1,
            display_name: "Riya",
            partner_name: "Aarav",
            snapshot_config: JSON.stringify({ personName: "Riya", partnerName: "Aarav", cards: [{ heading: "Hi", message: "Msg" }] }),
            created_at: new Date().toISOString(),
          },
        ]),
        { status: 200, headers: { "content-type": "application/json" } }
      ),
  });
  const parsedRow = await supaRepo.getPublishedWebsiteBySlug("riya-snap");
  assert.equal(parsedRow.snapshot.personName, "Riya");

  // Hydrate world DOM and confirm personalized heading, letter, proposal, and media URLs actually render
  const mkEl = (tag = "div") => {
    const el = {
      tagName: String(tag).toUpperCase(),
      textContent: "",
      innerHTML: "",
      attrs: {},
      children: [],
      hidden: true,
      dataset: {},
      style: { setProperty(k, v) { this[k] = v; } },
      classList: { add() {}, remove() {} },
      setAttribute(k, v) { this.attrs[k] = v; },
      appendChild(c) { this.children.push(c); return c; },
      querySelector() { return null; },
    };
    return el;
  };
  const headingEl = mkEl("h1");
  const msgEl = mkEl("p");
  const wishHeading = mkEl("h3");
  const wishBody = mkEl("div");
  const wishSig = mkEl("span");
  const wishCard = { querySelector: (s) => (s === ".letter-inside-heading" ? wishHeading : s === ".letter-signature" ? wishSig : null) };
  const lettersGrid = mkEl("div");
  const propQ = mkEl("h2");
  const propD = mkEl("p");
  const finalWrap = mkEl("div");
  const mockDoc = {
    createElement: (t) => mkEl(t),
    getElementById: (id) =>
      id === "birthday-name" ? headingEl :
      id === "wish-message-body" ? wishBody :
      id === "proposal-question-heading" ? propQ :
      id === "proposal-description" ? propD :
      id === "final-birthday-message" ? finalWrap : null,
    querySelector: (s) =>
      s === ".birthday-message" ? msgEl :
      s === '[data-letter-card="wish"]' ? wishCard :
      s === ".letters-grid" ? lettersGrid : null,
    querySelectorAll: () => [],
  };
  const applied = applyCustomerToWorldDocument(mockDoc, pubJson);
  assert.equal(headingEl.attrs["aria-label"], "RIYA");
  assert.equal(msgEl.textContent, "Happy Birthday Riya!");
  assert.equal(wishHeading.textContent, "Happy Birthday Riya");
  assert.equal(propQ.textContent, "Forever with Riya?");
  assert.equal(applied.customZones[0].photos[0].src, pubJson.photos[0].url);
  assert.equal(applied.portraitUrl, pubJson.portrait.url);
  assert.equal(applied.customTrackUrl, pubJson.music.url);

  // Verify vercel.json supports trailing slash routes & worldMain readyState bootstrap
  const vercelCfg = JSON.parse(await fs.readFile(path.join(__dirname, "vercel.json"), "utf8"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/website/:slug/" && r.destination === "/entry.html"));
  const worldMainSrc = await fs.readFile(path.join(__dirname, "worldMain.js"), "utf8");
  assert.match(worldMainSrc, /document\.readyState === "loading"/);
});

test("Strict temporary-preview vs final-publish separation: zero DB/Storage writes during text, theme, media selection & Live Preview; rollback on failed generation", async () => {
  clearRateLimitsForTest();
  const { saasRepo, saasService, handler } = createSaasHarness();
  const { fetchTemporaryReviewSite } = await import("./publicSiteLoader.js");

  const licA = await saasService.adminCreateLicense({ customerName: "Diya", maxGenerations: 3 });
  const licB = await saasService.adminCreateLicense({ customerName: "Tara", maxGenerations: 3 });
  const tokenA = decodeURIComponent(licA.license.customerPath.split("/").pop());
  const tokenB = decodeURIComponent(licB.license.customerPath.split("/").pop());

  const actA = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: licA.license.accessCode, urlToken: tokenA });
  const cookieA = cookiePairHeader(actA.headers["set-cookie"] || actA.headers["Set-Cookie"]);
  const actB = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: licB.license.accessCode, urlToken: tokenB });
  const cookieB = cookiePairHeader(actB.headers["set-cookie"] || actB.headers["Set-Cookie"]);

  // Build ephemeral Studio DOM + sessionStorage + FileReader + URL.createObjectURL harness
  const memSessionStorage = new Map();
  const sessionStorageMock = {
    getItem: (k) => (memSessionStorage.has(k) ? memSessionStorage.get(k) : null),
    setItem: (k, v) => memSessionStorage.set(k, String(v)),
    removeItem: (k) => memSessionStorage.delete(k),
  };

  const makeEl = (tag = "div", value = "") => {
    const listeners = new Map();
    const classes = new Set();
    let _html = "";
    const el = {
      tagName: String(tag).toUpperCase(),
      value,
      textContent: "",
      files: [],
      children: [],
      hidden: false,
      disabled: false,
      checked: false,
      dataset: {},
      style: { setProperty() {} },
      get innerHTML() {
        return _html;
      },
      set innerHTML(v) {
        _html = String(v ?? "");
        if (!_html) this.children = [];
      },
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        toggle: (x, f) => (f ? classes.add(x) : classes.delete(x)),
        contains: (x) => classes.has(x),
      },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, evObj = {}) {
        const ev = {
          type,
          preventDefault() {},
          stopPropagation() {},
          stopImmediatePropagation() {},
          isTrusted: true,
          detail: 1,
          currentTarget: el,
          target: el,
          ...evObj,
        };
        for (const fn of listeners.get(type) || []) fn(ev);
        return ev;
      },
      setAttribute() {},
      getAttribute: () => null,
      removeAttribute() {},
      appendChild(c) {
        this.children.push(c);
        return c;
      },
      closest: () => null,
      scrollIntoView() {},
      blur() {},
      focus() {},
      select() {},
    };
    return el;
  };

  const elements = new Map();
  const el = (id, tag = "div", val = "") => {
    if (!elements.has(id)) elements.set(id, makeEl(tag, val));
    return elements.get(id);
  };
  el("person-name-input", "INPUT", "Diya");
  el("partner-name-input", "INPUT", "Arjun");
  el("card1-heading-input", "INPUT", "Happy Birthday Diya");
  el("card1-message-input", "TEXTAREA", "Wishing you sunshine.");
  el("card1-secondary-input", "TEXTAREA", "Warmth");
  el("card1-signature-input", "INPUT", "Arjun");
  el("card2-heading-input", "INPUT", "About You");
  el("card2-message-input", "TEXTAREA", "Forever wonderful.");
  el("card2-secondary-input", "TEXTAREA", "Care");
  el("card2-signature-input", "INPUT", "Yours");
  el("proposal-question-input", "INPUT", "Be Mine?");
  el("proposal-description-input", "TEXTAREA", "Forever.");
  el("proposal-yes-input", "INPUT", "YES");
  el("proposal-no-input", "INPUT", "NO");
  el("celebration-heading-input", "INPUT", "Yay!");
  el("celebration-message-input", "TEXTAREA", "Celebrate!");
  el("card-theme-hex", "INPUT", "#064E3B");
  el("card-theme-picker", "INPUT", "#064e3b");
  el("create-website-btn", "BUTTON", "");
  el("customization-form", "FORM", "");

  const networkLog = [];
  const createdBlobUrls = [];
  const origWindow = globalThis.window;
  const origDocument = globalThis.document;
  const origFetch = globalThis.fetch;
  const origSessionStorage = globalThis.sessionStorage;
  const origFileReader = globalThis.FileReader;
  const origCreateObjUrl = URL.createObjectURL;
  const origRevokeObjUrl = URL.revokeObjectURL;

  URL.createObjectURL = (blob) => {
    const u = `blob:temp-${createdBlobUrls.length + 1}-${blob?.size || 0}`;
    createdBlobUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = () => {};
  globalThis.FileReader = class {
    readAsDataURL(blob) {
      Promise.resolve(blob.arrayBuffer()).then((buf) => {
        const b64 = Buffer.from(buf).toString("base64");
        this.result = `data:${blob.type || "application/octet-stream"};base64,${b64}`;
        this.onload?.();
      });
    }
  };
  globalThis.sessionStorage = sessionStorageMock;
  globalThis.document = {
    body: { style: {} },
    getElementById: (id) => el(id),
    querySelectorAll: () => [],
    createElement: (t) => makeEl(t),
  };
  globalThis.window = {
    location: { pathname: `/customer/${tokenA}/studio`, search: "", origin: "https://wish-rouge-tau.vercel.app", replace() {} },
    innerWidth: 1280,
    addEventListener: () => {},
    open: () => null,
    setTimeout,
    clearTimeout,
  };
  globalThis.fetch = async (url, init = {}) => {
    const method = (init?.method || "GET").toUpperCase();
    const parsedUrl = new URL(String(url), "https://wish-rouge-tau.vercel.app");
    networkLog.push(`${method} ${parsedUrl.pathname}${parsedUrl.search}`);
    let body = undefined;
    if (typeof init?.body === "string") {
      body = JSON.parse(init.body);
    } else if (init?.body && typeof init.body.arrayBuffer === "function") {
      body = Buffer.from(await init.body.arrayBuffer());
    } else if (init?.body instanceof Uint8Array) {
      body = Buffer.from(init.body);
    }
    const res = await callHttp(handler, method, parsedUrl.pathname + parsedUrl.search, body, {
      cookie: cookieA,
      ...(init?.headers || {}),
    });
    return new Response(res.body, { status: res.statusCode, headers: { "content-type": "application/json" } });
  };

  let ctrl = null;
  try {
    const { StudioController } = await import("./studio.js");
    ctrl = new StudioController();
    await new Promise((r) => setTimeout(r, 40));

    const snapshotDbState = () => ({
      websites: saasRepo.websitesById.size,
      links: saasRepo.linkBySlug.size,
      media: saasRepo.mediaByKey.size,
      reservations: saasRepo.reservations.size,
      usedA: saasRepo.licensesById.get(licA.license.id).generationsUsed,
    });
    const baseline = snapshotDbState();
    assert.deepEqual(baseline, { websites: 0, links: 0, media: 0, reservations: 0, usedA: 0 });
    const countWriteRequests = () => networkLog.filter((l) => l.startsWith("POST ") || l.startsWith("PUT ") || l.startsWith("PATCH ")).length;
    assert.equal(countWriteRequests(), 0, "Opening Studio must trigger ZERO DB write requests");

    // 1. Typing text edits -> ZERO network requests & ZERO DB writes
    el("person-name-input").value = "Diya Live Edit";
    el("person-name-input").dispatch("input");
    el("card1-message-input").value = "Temporary preview draft only!";
    el("card1-message-input").dispatch("input");
    el("proposal-question-input").value = "Will You Be Mine Live?";
    el("proposal-question-input").dispatch("input");
    assert.equal(countWriteRequests(), 0);
    assert.deepEqual(snapshotDbState(), baseline);

    // 2. Changing themes -> ZERO DB writes
    el("card-theme-picker").value = "#7c2d12";
    el("card-theme-picker").dispatch("input");
    el("card-theme-hex").value = "#4C1D95";
    el("card-theme-hex").dispatch("input");
    assert.equal(ctrl.cardTheme.primaryColor, "#4c1d95");
    assert.equal(countWriteRequests(), 0);
    assert.deepEqual(snapshotDbState(), baseline);

    // 3. Selecting preview photo, portrait, and music -> uses temporary object URLs ONLY, ZERO uploads or DB writes
    const pngBytes = Buffer.from(TINY_PNG_DATA_URL.split(",")[1], "base64");
    const mp3Bytes = Buffer.from(TINY_MP3_DATA_URL.split(",")[1], "base64");
    const photoFile = new File([pngBytes], "preview-shot.png", { type: "image/png" });
    const portraitFile = new File([pngBytes], "preview-portrait.png", { type: "image/png" });
    const musicFile = new File([mp3Bytes], "preview-bgm.mp3", { type: "audio/mpeg" });

    el("photo-slots-grid").dispatch("change", {
      target: { getAttribute: (n) => (n === "data-slot-input" ? "0" : null), files: [photoFile] },
    });
    el("portrait-file-input").files = [portraitFile];
    el("portrait-file-input").dispatch("change");
    el("music-file-input").files = [musicFile];
    el("music-file-input").dispatch("change");

    assert.match(ctrl.photoSlots[0].objectUrl, /^blob:temp-/);
    assert.match(ctrl.portraitState.objectUrl, /^blob:temp-/);
    assert.match(ctrl.musicState.objectUrl, /^blob:temp-/);
    assert.equal(countWriteRequests(), 0, "Selecting preview media must never upload to Storage");
    assert.deepEqual(snapshotDbState(), baseline);

    // 4. Opening Live Preview / Live Review -> uses ephemeral sessionStorage only, ZERO DB writes or credit usage
    el("open-live-review-btn").dispatch("click");
    el("open-live-review-top-btn").dispatch("click");
    const loadedReviewDraft = await fetchTemporaryReviewSite({ timeoutMs: 25 });
    assert.equal(loadedReviewDraft.personName, "Diya Live Edit");
    assert.equal(loadedReviewDraft.cardTheme.primaryColor, "#4c1d95");
    assert.equal(loadedReviewDraft.isReviewDraft, true);
    assert.equal(countWriteRequests(), 0, "Opening Live Review must never write to DB");
    assert.deepEqual(snapshotDbState(), baseline);

    // 5. Clicking GENERATE WEBSITE -> executes direct-to-Storage upload grants + ONE final commit with zero media bytes in Vercel JSON
    const genBtn = el("create-website-btn");
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 80));

    const commitLogs = networkLog.filter((l) => l.includes("phase=commit"));
    assert.equal(commitLogs.length, 1, "Explicit Generate click executes exactly one commit phase");
    assert.equal(saasRepo.websitesById.size, 1);
    assert.equal(saasRepo.linkBySlug.size, 1);
    assert.equal(saasRepo.mediaByKey.size, 3); // photo-01 + portrait-artwork + background-music
    assert.equal(saasRepo.licensesById.get(licA.license.id).generationsUsed, 1);
    assert.equal(saasRepo.licensesById.get(licB.license.id).generationsUsed, 0, "Customer B remains untouched");

    // 6. Failed generation rolls back reserved credit & cleans partial uploads, preserving existing Version 1
    const sessionTokenA = decodeURIComponent(cookieA.split("=")[1]);
    const failedRes = await saasService.generateWebsite({
      sessionToken: sessionTokenA,
      payload: sampleSitePayload("Diya Fail"),
      simulateUploadFailureForTest: async () => {
        throw new Error("Simulated storage outage");
      },
    });
    assert.equal(failedRes.ok, false);
    assert.equal(failedRes.rolledBack, true);
    assert.equal(saasRepo.websitesById.size, 1, "Failed generation must not publish a website");
    assert.equal(saasRepo.mediaByKey.size, 3, "Failed upload must not leave orphaned permanent media");
    assert.equal(saasRepo.licensesById.get(licA.license.id).generationsUsed, 1, "Credit must roll back cleanly");

    // Customer B isolation on /api/license/websites
    const histB = await callHttp(handler, "GET", `/api/license/websites?token=${tokenB}`, undefined, { cookie: cookieB });
    assert.equal(histB.statusCode, 200);
    assert.equal(JSON.parse(histB.body).websites.length, 0);
  } finally {
    ctrl?.reviewChannel?.close?.();
    URL.createObjectURL = origCreateObjUrl;
    URL.revokeObjectURL = origRevokeObjUrl;
    globalThis.FileReader = origFileReader;
    globalThis.sessionStorage = origSessionStorage;
    globalThis.window = origWindow;
    globalThis.document = origDocument;
    globalThis.fetch = origFetch;
  }
});

test("Strict 3-attempt access code limit persists across reloads, blocks valid code during lockout, prevents enumeration & concurrent races", async () => {
  const os = await import("node:os");
  const tempDir = await fs.mkdtemp(path.join(os.default.tmpdir(), "olw-lockout-"));
  const loggedLines = [];
  const origWarn = console.warn;
  const origInfo = console.info;
  console.warn = (...a) => loggedLines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));
  console.info = (...a) => loggedLines.push(a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" "));

  try {
    const repo1 = new MockSaasRepository({ persistenceDir: tempDir, maxAttempts: 3, lockoutMs: 120 });
    const svc1 = new SaasService(repo1, { adminSecret: ADMIN_SECRET });
    const handler1 = createRequestHandler(new CustomizationService(new MockCustomerRepository({ persistenceDir: null })), {
      saasService: svc1,
    });
    const { license } = await svc1.adminCreateLicense({ customerLabel: "Aarav", maxGenerations: 3 });
    const extractTok = (lic) => /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\/([A-Za-z0-9_-]{24,64})$/.exec(lic.customerUrl)[1];
    const urlTok = extractTok(license);

    // Wrong try #1 (normal format) & #2 (short input cannot bypass!)
    const w1 = await callHttp(handler1, "POST", "/api/license/activate", { urlToken: urlTok, licenseCode: "BDAY-WRONG-0001" });
    const w2 = await callHttp(handler1, "POST", "/api/license/activate", { urlToken: urlTok, licenseCode: "BAD" });
    assert.equal(w1.statusCode, 401);
    assert.equal(w2.statusCode, 401);
    assert.equal(JSON.parse(w1.body).errors[0], JSON.parse(w2.body).errors[0]);

    // Reload / fresh server instance reading persisted disk state
    const repo2 = new MockSaasRepository({ persistenceDir: tempDir, maxAttempts: 3, lockoutMs: 120 });
    const svc2 = new SaasService(repo2, { adminSecret: ADMIN_SECRET });
    const handler2 = createRequestHandler(new CustomizationService(new MockCustomerRepository({ persistenceDir: null })), {
      saasService: svc2,
    });

    // Wrong try #3 -> triggers temporary lockout (429)
    const w3 = await callHttp(handler2, "POST", "/api/license/activate", { urlToken: urlTok, licenseCode: "BDAY-WRONG-0003" });
    assert.equal(w3.statusCode, 429);
    assert.equal(JSON.parse(w3.body).code, "ACCESS_LOCKED");
    assert.ok(w3.headers["Retry-After"], "Expected Retry-After header on 429 lockout");

    // 4th try EVEN WITH CORRECT ACCESS CODE is blocked while lockout is active
    const blockedValid = await callHttp(handler2, "POST", "/api/license/activate", {
      urlToken: urlTok,
      licenseCode: license.accessCode,
    });
    assert.equal(blockedValid.statusCode, 429);
    assert.equal(JSON.parse(blockedValid.body).authenticated, undefined);

    // Unknown token returns identical non-enumerating responses & also locks at 3 attempts
    const fakeToken = "nonexistent-customer-token-999999";
    const f1 = await callHttp(handler2, "POST", "/api/license/activate", { urlToken: fakeToken, licenseCode: "BDAY-0000-1111" });
    const f2 = await callHttp(handler2, "POST", "/api/license/activate", { urlToken: fakeToken, licenseCode: "BDAY-0000-2222" });
    const f3 = await callHttp(handler2, "POST", "/api/license/activate", { urlToken: fakeToken, licenseCode: "BDAY-0000-3333" });
    assert.equal(f1.statusCode, 401);
    assert.equal(f2.statusCode, 401);
    assert.equal(f3.statusCode, 429);
    assert.equal(JSON.parse(f1.body).errors[0], JSON.parse(w1.body).errors[0], "Must not leak whether customer token exists");

    // Once temporary lockout expires, correct code succeeds & resets counter
    await new Promise((r) => setTimeout(r, 150));
    const afterExpiry = await callHttp(handler2, "POST", "/api/license/activate", {
      urlToken: urlTok,
      licenseCode: license.accessCode,
    });
    assert.equal(afterExpiry.statusCode, 200);
    assert.equal(JSON.parse(afterExpiry.body).authenticated, true);

    // Verify correct code works cleanly before 3rd failure (2 wrong tries then right)
    const { license: lic2 } = await svc2.adminCreateLicense({ customerLabel: "Meera", maxGenerations: 3 });
    const tok2 = extractTok(lic2);
    assert.equal((await callHttp(handler2, "POST", "/api/license/activate", { urlToken: tok2, licenseCode: "BAD-1" })).statusCode, 401);
    assert.equal((await callHttp(handler2, "POST", "/api/license/activate", { urlToken: tok2, licenseCode: "BAD-2" })).statusCode, 401);
    const okBeforeLock = await callHttp(handler2, "POST", "/api/license/activate", { urlToken: tok2, licenseCode: lic2.accessCode });
    assert.equal(okBeforeLock.statusCode, 200);

    // Concurrent requests cannot bypass the 3-attempt limit
    const { license: licRace } = await svc2.adminCreateLicense({ customerLabel: "RaceTest", maxGenerations: 3 });
    const tokRace = extractTok(licRace);
    const raceCalls = Array.from({ length: 8 }, (_, idx) =>
      callHttp(handler2, "POST", "/api/license/activate", {
        urlToken: tokRace,
        licenseCode: `BDAY-RACE-${String(idx).padStart(4, "0")}`,
      })
    );
    const raceResults = await Promise.all(raceCalls);
    const count401 = raceResults.filter((r) => r.statusCode === 401).length;
    const count429 = raceResults.filter((r) => r.statusCode === 429).length;
    assert.equal(count401, 2, "Only first 2 failures return 401");
    assert.equal(count429, 6, "3rd through 8th concurrent attempts must all be locked (429)");

    // Ensure diagnostic logs never contain plaintext access code or URL token
    const allLogs = loggedLines.join("\n");
    assert.equal(allLogs.includes(license.accessCode), false);
    assert.equal(allLogs.includes(licRace.accessCode), false);
    assert.equal(allLogs.includes(urlTok), false);
  } finally {
    console.warn = origWarn;
    console.info = origInfo;
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("SupabaseSaasRepository enforces 3-attempt fallback & RPC ACCESS_LOCKED without exposing secrets", async () => {
  let rpcCount = 0;
  const fakeFetch = async (url, init = {}) => {
    const u = String(url);
    if (u.includes("/rest/v1/rpc/saas_activate_license")) {
      rpcCount += 1;
      const code = rpcCount >= 3 ? "ACCESS_LOCKED" : "INVALID_LICENSE";
      return new Response(
        JSON.stringify([
          {
            ok: false,
            error_code: code,
            error_message: code === "ACCESS_LOCKED" ? "Too many incorrect access code attempts." : "Invalid customer access code or link.",
          },
        ]),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
  };

  const supaRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: "anon-test-key",
    fetchImpl: fakeFetch,
    maxAttempts: 3,
    lockoutMs: 1000,
  });
  const svc = new SaasService(supaRepo, { adminSecret: ADMIN_SECRET });

  const r1 = await svc.activateLicense({ urlToken: "tok-a", licenseCode: "BDAY-WRONG-0001" });
  const r2 = await svc.activateLicense({ urlToken: "tok-a", licenseCode: "BDAY-WRONG-0002" });
  const r3 = await svc.activateLicense({ urlToken: "tok-a", licenseCode: "BDAY-WRONG-0003" });
  const r4 = await svc.activateLicense({ urlToken: "tok-a", licenseCode: "BDAY-RIGHT-9999" });

  assert.equal(r1.status, 401);
  assert.equal(r2.status, 401);
  assert.equal(r3.status, 429);
  assert.equal(r4.status, 429);
  assert.equal(rpcCount, 3, "Locked 4th request is blocked before calling Supabase RPC again");
});

test("Persistent same-device HttpOnly session auto-restores after browser restart, rejects expired/revoked/logged-out sessions, and never stores plaintext codes", async () => {
  const os = await import("node:os");
  const tempDir = await fs.mkdtemp(path.join(os.default.tmpdir(), "olw-persist-sess-"));

  try {
    const repo1 = new MockSaasRepository({ persistenceDir: tempDir });
    const svc1 = new SaasService(repo1, { adminSecret: ADMIN_SECRET });
    const handler1 = createRequestHandler(new CustomizationService(new MockCustomerRepository({ persistenceDir: null })), {
      saasService: svc1,
    });

    const { license: licA } = await svc1.adminCreateLicense({ customerLabel: "Customer A", maxGenerations: 3 });
    const { license: licB } = await svc1.adminCreateLicense({ customerLabel: "Customer B", maxGenerations: 3 });
    const tokA = /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\/([A-Za-z0-9_-]{24,64})$/.exec(licA.customerUrl)[1];
    const tokB = /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\/([A-Za-z0-9_-]{24,64})$/.exec(licB.customerUrl)[1];

    // Login over HTTPS (as in Vercel production) -> verify HttpOnly, SameSite=Lax, Secure, persistent Max-Age cookie
    const actRes = await callHttp(
      handler1,
      "POST",
      "/api/license/activate",
      { urlToken: tokA, licenseCode: licA.accessCode },
      { "x-forwarded-proto": "https" }
    );
    assert.equal(actRes.statusCode, 200);
    const setCookies = Array.isArray(actRes.headers["Set-Cookie"])
      ? actRes.headers["Set-Cookie"]
      : [actRes.headers["Set-Cookie"]];
    const cookieAttrStr = setCookies[0] || "";
    assert.match(cookieAttrStr, /olw_saas_session=/);
    assert.match(cookieAttrStr, /HttpOnly/i);
    assert.match(cookieAttrStr, /SameSite=Lax/i);
    assert.match(cookieAttrStr, /Secure/i);
    assert.match(cookieAttrStr, /Max-Age=7776000/i);

    const cookieA = cookiePairHeader(actRes.headers["Set-Cookie"]);

    // Verify customerVerify.js auto-redirects on same-device revisit without access code, and never stores access code in storage
    const origWin = globalThis.window;
    const origDoc = globalThis.document;
    const origSession = globalThis.sessionStorage;
    const origLocal = globalThis.localStorage;
    const origFetch = globalThis.fetch;
    const lsStore = new Map();
    const ssStore = new Map();
    const fakeLocalStorage = {
      getItem: (k) => lsStore.get(k) ?? null,
      setItem: (k, v) => lsStore.set(k, String(v)),
      removeItem: (k) => lsStore.delete(k),
    };
    const fakeSessionStorage = {
      getItem: (k) => ssStore.get(k) ?? null,
      setItem: (k, v) => ssStore.set(k, String(v)),
      removeItem: (k) => ssStore.delete(k),
    };
    let redirectedTo = null;
    try {
      let domContentLoadedCb = null;
      globalThis.localStorage = fakeLocalStorage;
      globalThis.sessionStorage = fakeSessionStorage;
      globalThis.document = {
        getElementById: () => ({ hidden: false, textContent: "", value: "", disabled: false, classList: { toggle: () => {} }, addEventListener: () => {} }),
      };
      globalThis.window = {
        location: {
          pathname: `/customer/${tokA}`,
          search: "",
          replace: (u) => {
            redirectedTo = u;
          },
        },
        addEventListener: (ev, fn) => {
          if (ev === "DOMContentLoaded") domContentLoadedCb = fn;
        },
      };

      // Simulate browser reopen + fresh server restart with persisted session cookie
      const repo2 = new MockSaasRepository({ persistenceDir: tempDir });
      const svc2 = new SaasService(repo2, { adminSecret: ADMIN_SECRET });
      const handler2 = createRequestHandler(new CustomizationService(new MockCustomerRepository({ persistenceDir: null })), {
        saasService: svc2,
      });

      globalThis.fetch = async (url, init = {}) => {
        const out = await callHttp(handler2, init.method || "GET", url, init.body ? JSON.parse(init.body) : null, {
          cookie: cookieA,
        });
        return new Response(out.body, { status: out.statusCode, headers: { "Content-Type": "application/json" } });
      };

      await import(`./customerVerify.js?reopen=${Date.now()}`);
      await domContentLoadedCb?.();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(redirectedTo, `/customer/${encodeURIComponent(tokA)}/studio`, "Reopened browser auto-restores into Studio without code prompt");

      // Never store plaintext access code in localStorage or sessionStorage
      const combinedStorage = JSON.stringify([...lsStore.entries(), ...ssStore.entries()]);
      assert.equal(combinedStorage.includes(licA.accessCode), false);

      // Customer isolation: Customer A cookie must NOT unlock Customer B
      const cross = await callHttp(handler2, "GET", `/api/license/session?token=${tokB}`, null, { cookie: cookieA });
      assert.equal(JSON.parse(cross.body).authenticated, false);

      // Expired session requires authentication again
      for (const s of repo2.sessionsByTokenHash.values()) {
        s.expiresAt = new Date(Date.now() - 60_000).toISOString();
      }
      const expCheck = await callHttp(handler2, "GET", `/api/license/session?token=${tokA}`, null, { cookie: cookieA });
      assert.equal(JSON.parse(expCheck.body).authenticated, false);

      // Restore expiry & verify logout revokes session permanently
      for (const s of repo2.sessionsByTokenHash.values()) {
        s.expiresAt = new Date(Date.now() + 3600_000).toISOString();
      }
      assert.equal(JSON.parse((await callHttp(handler2, "GET", `/api/license/session?token=${tokA}`, null, { cookie: cookieA })).body).authenticated, true);

      const logoutRes = await callHttp(handler2, "POST", "/api/license/logout", {}, { cookie: cookieA });
      assert.equal(logoutRes.statusCode, 200);
      assert.match(String(logoutRes.headers["Set-Cookie"]), /Max-Age=0/i);
      const afterLogout = await callHttp(handler2, "GET", `/api/license/session?token=${tokA}`, null, { cookie: cookieA });
      assert.equal(JSON.parse(afterLogout.body).authenticated, false);
    } finally {
      globalThis.window = origWin;
      globalThis.document = origDoc;
      globalThis.sessionStorage = origSession;
      globalThis.localStorage = origLocal;
      globalThis.fetch = origFetch;
    }
  } finally {
    await fs.rm(tempDir, { recursive: true, force: true }).catch(() => {});
  }
});

test("Admin Generate Customer Link surfaces actionable backend/network diagnostics and creates license when backend responds", async () => {
  const { handler } = createSaasHarness();
  const loginRes = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { secret: ADMIN_SECRET });
  assert.equal(loginRes.statusCode, 200);
  const adminCookie = cookiePairHeader(loginRes.headers["Set-Cookie"]);

  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  const origFetch = globalThis.fetch;

  const makeEl = (id) => {
    const listeners = new Map();
    return {
      id,
      value: "",
      textContent: "",
      innerHTML: "",
      hidden: true,
      disabled: false,
      classList: { toggle: () => {} },
      children: [],
      appendChild(child) {
        this.children.push(child);
        return child;
      },
      append(...nodes) {
        this.children.push(...nodes);
      },
      querySelector() {
        return makeEl("q");
      },
      querySelectorAll() {
        return [];
      },
      setAttribute() {},
      addEventListener: (ev, fn) => {
        const list = listeners.get(ev) || [];
        list.push(fn);
        listeners.set(ev, list);
      },
      dispatch: async (ev, eventObj = {}) => {
        for (const fn of listeners.get(ev) || []) {
          await fn({ preventDefault: () => {}, ...eventObj });
        }
      },
    };
  };

  const els = new Map(
    [
      "admin-status-pill",
      "admin-logout-btn",
      "admin-login-section",
      "admin-workspace",
      "admin-login-form",
      "admin-passcode-input",
      "admin-login-btn",
      "admin-login-error",
      "create-license-form",
      "lic-customer-name",
      "lic-max-gen",
      "create-license-btn",
      "create-license-error",
      "newly-issued-banner",
      "result-banner-title",
      "issued-customer-name",
      "issued-customer-url",
      "issued-access-code",
      "issued-max-gen",
      "issued-used-gen",
      "issued-rem-gen",
      "copy-new-link-btn",
      "copy-new-code-btn",
      "admin-search-input",
      "admin-refresh-btn",
      "licenses-table-body",
    ].map((id) => [id, makeEl(id)])
  );
  els.get("lic-customer-name").value = "Kavya";
  els.get("lic-max-gen").value = "4";

  try {
    let mode = "ok";
    let domLoadedCb = null;
    globalThis.document = {
      getElementById: (id) => els.get(id) || makeEl(id),
      createElement: (tag) => makeEl(tag),
    };
    globalThis.window = {
      location: { origin: "http://127.0.0.1:4173", pathname: "/admin", replace: () => {} },
      addEventListener: (ev, fn) => {
        if (ev === "DOMContentLoaded") domLoadedCb = fn;
      },
    };
    globalThis.fetch = async (url, init = {}) => {
      const u = String(url);
      if (mode === "down") {
        throw new TypeError("Failed to fetch");
      }
      if (mode === "post-dropped" && u === "/api/admin/licenses" && init.method === "POST") {
        throw new TypeError("Failed to fetch");
      }
      if (mode === "bad-gateway" && u === "/api/admin/licenses" && init.method === "POST") {
        return new Response("<html>504 Gateway Time-out</html>", { status: 504 });
      }
      const out = await callHttp(handler, init.method || "GET", u, init.body ? JSON.parse(init.body) : null, {
        cookie: adminCookie,
      });
      return new Response(out.body, { status: out.statusCode, headers: { "Content-Type": "application/json" } });
    };

    await import(`./admin.js?t=${Date.now()}`);
    await domLoadedCb?.();
    await new Promise((r) => setTimeout(r, 25));

    // 1. Real backend creates customer license cleanly
    await els.get("create-license-form").dispatch("submit");
    assert.equal(els.get("create-license-error").hidden, true);
    assert.match(els.get("issued-customer-url").value, /^https:\/\/wish-rouge-tau\.vercel\.app\/customer\//);
    assert.match(els.get("issued-access-code").value, /^BDAY-/);

    // 2. Unreachable backend prints clear origin guidance
    els.get("lic-customer-name").value = "Kavya";
    mode = "down";
    await els.get("create-license-form").dispatch("submit");
    assert.equal(els.get("create-license-error").hidden, false);
    assert.match(els.get("create-license-error").textContent, /Unable to reach backend API at http:\/\/127\.0\.0\.1:4173/);

    // 3. Server reachable but POST dropped reports exact POST interruption
    mode = "post-dropped";
    await els.get("create-license-form").dispatch("submit");
    assert.match(els.get("create-license-error").textContent, /POST \/api\/admin\/licenses was interrupted or timed out/);

    // 4. Non-JSON 504 response preserves HTTP status and text preview
    mode = "bad-gateway";
    await els.get("create-license-form").dispatch("submit");
    assert.match(els.get("create-license-error").textContent, /HTTP 504.*Gateway Time-out/);
  } finally {
    globalThis.window = origWin;
    globalThis.document = origDoc;
    globalThis.fetch = origFetch;
  }
});

test("Canonical Memory Hall & asset versioning apply identically across Live Review (A), fresh customer site (B), and older customer snapshot (C)", async () => {
  const { saasRepo, saasService, handler } = createSaasHarness();
  const { license: licNew } = await saasService.adminCreateLicense({ customerName: "Neha", maxGenerations: 3 });
  const { license: licOld } = await saasService.adminCreateLicense({ customerName: "LegacyCustomer", maxGenerations: 3 });

  const actNew = await saasService.activateLicense({ licenseCode: licNew.accessCode });
  assert.equal(actNew.ok, true);

  // Scenario A: Current / Live Review Hall
  const reviewWorldRes = await callHttp(handler, "GET", "/review/world.html");
  const reviewHtml = Buffer.from(reviewWorldRes.body).toString("utf8");
  assert.equal(reviewWorldRes.statusCode, 200);

  // Scenario B: Generate a fresh customer website
  const genRes = await callHttp(
    handler,
    "POST",
    "/api/websites/generate",
    {
      personName: "Neha",
      partnerName: "Rohan",
      cards: [
        { heading: "Happy Birthday Neha", message: "Fresh card 1", signature: "Rohan" },
        { heading: "Always You", message: "Fresh card 2", signature: "Rohan" },
      ],
      photos: [{ slotIndex: 0, fileName: "neha.png", mimeType: "image/png", data: TINY_PNG_DATA_URL, title: "Neha Moment 1" }],
    },
    { cookie: `olw_saas_session=${encodeURIComponent(actNew.sessionToken)}` }
  );
  assert.equal(genRes.statusCode, 201);
  const generated = JSON.parse(genRes.body);
  const freshWorldRes = await callHttp(handler, "GET", generated.worldUrl);
  const freshWorldTrailingRes = await callHttp(handler, "GET", `${generated.worldUrl}/`);
  assert.equal(freshWorldRes.statusCode, 200);
  assert.equal(freshWorldTrailingRes.statusCode, 200);
  const freshHtml = Buffer.from(freshWorldRes.body).toString("utf8");

  // Scenario C: Older customer website record (schemaVersion 3) preserves legacy snapshot content while serving identical canonical redesigned Hall
  const oldWebsiteId = "11111111-1111-4111-8111-111111111111";
  const oldSlug = "legacy-customer-01";
  saasRepo.websitesById.set(oldWebsiteId, {
    id: oldWebsiteId,
    licenseId: licOld.id,
    generationNumber: 1,
    displayName: "Sana (Old)",
    partnerName: "Kabir",
    snapshotConfig: {
      schemaVersion: 3,
      personName: "Sana (Old)",
      partnerName: "Kabir",
      cards: [
        { heading: "Old Letter 1", message: "Preserved legacy message 1", signature: "Kabir" },
        { heading: "Old Letter 2", message: "Preserved legacy message 2", signature: "Kabir" },
      ],
      photos: [{ slotIndex: 0, url: "/api/media/legacy-customer-01/photo-01", title: "Legacy Photo 1" }],
    },
    status: "published",
    createdAt: "2026-01-01T00:00:00.000Z",
  });
  saasRepo.linkBySlug.set(oldSlug, { websiteId: oldWebsiteId, licenseId: licOld.id, publicSlug: oldSlug, isActive: true, viewCount: 0 });
  saasRepo.linkByWebsiteId.set(oldWebsiteId, saasRepo.linkBySlug.get(oldSlug));

  const oldWorldRes = await callHttp(handler, "GET", `/website/${oldSlug}/world.html`);
  assert.equal(oldWorldRes.statusCode, 200);
  const oldHtml = Buffer.from(oldWorldRes.body).toString("utf8");
  const oldPublicApi = await callHttp(handler, "GET", `/api/public/sites/${oldSlug}`);
  assert.equal(oldPublicApi.statusCode, 200);
  const oldSnapshot = JSON.parse(oldPublicApi.body);
  assert.equal(oldSnapshot.personName, "Sana (Old)");
  assert.equal(oldSnapshot.cards[0].message, "Preserved legacy message 1");
  assert.equal(oldSnapshot.photos[0].url, "/api/media/legacy-customer-01/photo-01");

  // All 3 scenarios serve the IDENTICAL canonical redesigned Hall + mobile landscape + versioned cache-busted assets
  assert.equal(freshHtml, reviewHtml);
  assert.equal(oldHtml, reviewHtml);
  assert.match(freshHtml, /href="\/world\.css\?v=[^"]+"/);
  assert.match(freshHtml, /src="\/worldMain\.js\?v=[^"]+"/);
  assert.match(freshHtml, /id="mobile-rotate-overlay"/);
  assert.match(freshHtml, /"\/MemoryHall\.js":\s*"\/MemoryHall\.js\?v=[^"]+"/);
  assert.match(freshHtml, /"\/FloralDecor\.js":\s*"\/FloralDecor\.js\?v=[^"]+"/);
  assert.match(freshHtml, /"\/mobileLandscape\.js":\s*"\/mobileLandscape\.js\?v=[^"]+"/);

  // Confirm root canonical assets + Vercel rewrites & cache headers all resolve cleanly
  for (const assetPath of [
    "/world.css?v=20261223",
    "/worldMain.js?v=20261223",
    "/MemoryHall.js?v=20261223",
    "/FloralDecor.js?v=20261223",
    "/CharacterController.js?v=20261223",
    "/mobileLandscape.js?v=20261223",
    "/publicSiteLoader.js?v=20261223",
    "/styles.css?v=20261223",
    "/main.js?v=20261223",
    "/studio.css?v=13",
    "/studio.js?v=15",
    "/directMediaUpload.js",
    "/boy.glb",
    "/girl.glb",
    "/gift-box.glb",
    "/portrait-artwork.jpg",
    "/background-music.mp3",
    "/review/entry.html",
    `/website/${generated.publicSlug}/entry.html`,
  ]) {
    const res = await callHttp(handler, "GET", assetPath);
    assert.equal(res.statusCode, 200, `${assetPath} must serve HTTP 200`);
  }

  const vercelCfg = JSON.parse(await fs.readFile(path.join(__dirname, "vercel.json"), "utf8"));
  assert.ok(
    vercelCfg.headers?.some(
      (h) => String(h.source).includes("html") && h.headers?.some((kv) => kv.key === "Cache-Control" && /must-revalidate/i.test(kv.value))
    ),
    "vercel.json must revalidate HTML/CSS/JS assets cleanly on updates"
  );
});

test("Studio required recipientGender selection, backend persistence across male/female sites, and legacy website fallback", async () => {
  const studioHtml = await fs.readFile(path.join(__dirname, "studio.html"), "utf8");
  assert.match(studioHtml, /Who is receiving this gift\?/);
  assert.match(studioHtml, /id="recipient-gender-male"[^>]*value="male"[^>]*required/);
  assert.match(studioHtml, /id="recipient-gender-female"[^>]*value="female"[^>]*required/);

  const { validateCustomizationFields } = await import("./mediaValidation.js");
  assert.equal(validateCustomizationFields({
    personName: "Aarav",
    partnerName: "Meera",
    recipientGender: "male",
    cards: [
      { heading: "Wish", message: "Happy Birthday!" },
      { heading: "You", message: "Best friend forever." },
    ],
  }).cleaned.recipientGender, "male");

  assert.equal(validateCustomizationFields({
    personName: "Meera",
    partnerName: "Aarav",
    cards: [
      { heading: "Wish", message: "Happy Birthday!" },
      { heading: "You", message: "Best friend forever." },
    ],
  }).cleaned.recipientGender, "female");

  assert.equal(validateCustomizationFields({
    personName: "Meera",
    partnerName: "Aarav",
    recipientGender: "invalid-value",
    cards: [
      { heading: "Wish", message: "Happy Birthday!" },
      { heading: "You", message: "Best friend forever." },
    ],
  }).valid, false);

  const { saasService: saas, saasRepo, handler } = createSaasHarness();
  const licRes = await saas.adminCreateLicense({
    customerName: "Zayd",
    maxGenerations: 3,
    baseUrl: "https://wish-rouge-tau.vercel.app",
  });
  const urlToken = decodeURIComponent(licRes.license.customerPath.split("/").pop());
  const actRes = await callHttp(handler, "POST", "/api/license/activate", {
    licenseCode: licRes.license.accessCode,
    urlToken,
  });
  const cookieHeader = cookiePairHeader(actRes.headers["set-cookie"] || actRes.headers["Set-Cookie"]);

  // Mock Studio DOM WITH real <INPUT> radio elements so required recipientGender validation runs live
  const makeEl = (tagName = "div", value = "") => {
    const listeners = new Map();
    const classes = new Set();
    return {
      tagName: tagName.toUpperCase(),
      value,
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      checked: false,
      href: "",
      files: [],
      dataset: {},
      style: { setProperty() {}, overflow: "" },
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f ? classes.add(k) : classes.delete(k)),
        contains: (k) => classes.has(k),
      },
      addEventListener: (type, fn) => {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      dispatch(type, eventObj = {}) {
        const ev = {
          preventDefaultCalled: false,
          stopPropagationCalled: false,
          preventDefault() { this.preventDefaultCalled = true; },
          stopPropagation() { this.stopPropagationCalled = true; },
          currentTarget: this,
          target: this,
          ...eventObj,
        };
        for (const fn of listeners.get(type) || []) fn(ev);
        return ev;
      },
      closest: () => null,
      getAttribute: () => null,
      removeAttribute: () => {},
      appendChild: () => {},
      blur: () => {},
      focus: () => {},
      select: () => {},
    };
  };

  const els = new Map();
  const el = (id, tag = "div", val = "") => {
    if (!els.has(id)) els.set(id, makeEl(tag, val));
    return els.get(id);
  };
  el("person-name-input", "INPUT", "Zayd");
  el("partner-name-input", "INPUT", "Noor");
  el("recipient-gender-male", "INPUT", "male");
  el("recipient-gender-female", "INPUT", "female");
  el("card1-heading-input", "INPUT", "Happy Birthday Zayd");
  el("card1-message-input", "TEXTAREA", "May your year shine.");
  el("card1-secondary-input", "TEXTAREA", "Warmth");
  el("card1-signature-input", "INPUT", "Noor");
  el("card2-heading-input", "INPUT", "About You");
  el("card2-message-input", "TEXTAREA", "So grateful for you.");
  el("card2-secondary-input", "TEXTAREA", "Always");
  el("card2-signature-input", "INPUT", "Yours");
  el("proposal-question-input", "INPUT", "Be Mine?");
  el("proposal-description-input", "TEXTAREA", "Forever.");
  el("proposal-yes-input", "INPUT", "YES");
  el("proposal-no-input", "INPUT", "NO");
  el("celebration-heading-input", "INPUT", "Celebration!");
  el("celebration-message-input", "TEXTAREA", "Together always.");
  el("card-theme-hex", "INPUT", "#064E3B");
  el("card-theme-picker", "INPUT", "#064e3b");
  el("create-website-btn", "BUTTON", "");
  el("customization-form", "FORM", "");

  const apiLog = [];
  const origWin = globalThis.window;
  const origDoc = globalThis.document;
  const origFetch = globalThis.fetch;
  globalThis.document = {
    body: { style: {} },
    getElementById: (id) => el(id),
    querySelectorAll: () => [],
    createElement: (t) => makeEl(t),
  };
  globalThis.window = {
    location: { pathname: `/customer/${urlToken}/studio`, search: "", origin: "https://wish-rouge-tau.vercel.app", replace() {} },
    innerWidth: 1280,
    addEventListener: () => {},
    open: () => null,
    setTimeout,
  };
  globalThis.fetch = async (url, init = {}) => {
    const rawUrl = String(url);
    apiLog.push(rawUrl);
    const parsed = new URL(rawUrl, "https://wish-rouge-tau.vercel.app");
    const method = (init?.method || "GET").toUpperCase();
    const body = init?.body ? JSON.parse(init.body) : undefined;
    const res = await callHttp(handler, method, parsed.pathname + parsed.search, body, { cookie: cookieHeader });
    return new Response(res.body, { status: res.statusCode, headers: { "content-type": "application/json" } });
  };

  let ctrl = null;
  try {
    const { StudioController } = await import("./studio.js");
    ctrl = new StudioController();
    await new Promise((r) => setTimeout(r, 30));

    // 1. Clicking Generate with neither Male nor Female selected is blocked & displays required error
    const genBtn = el("create-website-btn");
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(apiLog.filter((u) => u.includes("/api/websites/generate")).length, 0);
    assert.match(el("recipient-gender-error").textContent, /select who is receiving this gift/i);
    assert.equal(el("recipient-gender-error").hidden, false);

    // 2. Select Male & generate -> persists recipientGender = "male" in generated website & public API
    el("recipient-gender-male").checked = true;
    el("recipient-gender-female").checked = false;
    el("recipient-gender-male").dispatch("change");
    assert.equal(ctrl.buildTemporaryReviewPacket().draftConfig.recipientGender, "male");

    await new Promise((r) => setTimeout(r, 1250));
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 60));

    assert.equal(ctrl.generatedWebsites.length, 1);
    const maleSlug = ctrl.generatedWebsites[0].publicSlug;
    const pubMale = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${maleSlug}`)).body);
    assert.equal(pubMale.recipientGender, "male");

    // 3. Apply public data to world document -> preserves recipientGender = "male"
    const { applyCustomerToWorldDocument } = await import("./publicSiteLoader.js");
    const mockWorldDoc = {
      title: "",
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      createElement: () => ({ className: "", textContent: "" }),
      documentElement: { style: { setProperty() {} } },
    };
    assert.equal(applyCustomerToWorldDocument(mockWorldDoc, pubMale).recipientGender, "male");

    // 4. Generate Version 2 as Female -> persists "female" & Draft loader restores Male when reloading Version 1
    el("recipient-gender-male").checked = false;
    el("recipient-gender-female").checked = true;
    el("recipient-gender-female").dispatch("change");
    await new Promise((r) => setTimeout(r, 1250));
    genBtn.dispatch("pointerdown");
    genBtn.dispatch("click", { isTrusted: true, detail: 1 });
    await new Promise((r) => setTimeout(r, 60));

    const femaleSlug = ctrl.generatedWebsites[0].publicSlug;
    const pubFemale = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${femaleSlug}`)).body);
    assert.equal(pubFemale.recipientGender, "female");
    assert.equal(applyCustomerToWorldDocument(mockWorldDoc, pubFemale).recipientGender, "female");

    await ctrl.loadWebsiteVersionIntoDraft(maleSlug, 1);
    assert.equal(el("recipient-gender-male").checked, true);
    assert.equal(el("recipient-gender-female").checked, false);

    // 5. Legacy snapshot with NO recipientGender falls back cleanly to "female"
    const legacySlug = "w-legacy-no-gender";
    const legacyId = "web-legacy-no-gender";
    saasRepo.websitesById.set(legacyId, {
      id: legacyId,
      licenseId: licRes.license.id,
      publicSlug: legacySlug,
      generationNumber: 3,
      displayName: "Tara",
      partnerName: "Dev",
      snapshotConfig: {
        schemaVersion: 4,
        personName: "Tara",
        partnerName: "Dev",
        cards: [{ heading: "Hi", message: "Legacy birthday" }, { heading: "You", message: "Forever" }],
      },
      status: "published",
      createdAt: "2026-01-01T00:00:00.000Z",
    });
    saasRepo.linkBySlug.set(legacySlug, { websiteId: legacyId, licenseId: licRes.license.id, publicSlug: legacySlug, isActive: true, viewCount: 0 });
    const pubLegacy = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${legacySlug}`)).body);
    assert.equal(pubLegacy.recipientGender, "female");
    assert.equal(applyCustomerToWorldDocument(mockWorldDoc, pubLegacy).recipientGender, "female");
  } finally {
    ctrl?.reviewChannel?.close?.();
    globalThis.window = origWin;
    globalThis.document = origDoc;
    globalThis.fetch = origFetch;
  }
});

test("Admin customerName transfer, top character-control placement, full entry+world customization transfer, and strict customer draft isolation", async () => {
  const studioHtml = await fs.readFile(path.join(__dirname, "studio.html"), "utf8");
  const genderIdx = studioHtml.indexOf('id="recipient-gender-field"');
  const personInputIdx = studioHtml.indexOf('id="person-name-input"');
  assert.ok(genderIdx > 0 && personInputIdx > genderIdx, "Character control selector must appear clearly near the top of Section 01");

  const { saasService: saas, saasRepo, handler } = createSaasHarness();
  const licA = await saas.adminCreateLicense({ customerName: "Rahul", maxGenerations: 3, baseUrl: "https://wish-rouge-tau.vercel.app" });
  const licB = await saas.adminCreateLicense({ customerName: "Priya", maxGenerations: 3, baseUrl: "https://wish-rouge-tau.vercel.app" });
  const tokA = decodeURIComponent(licA.license.customerPath.split("/").pop());
  const tokB = decodeURIComponent(licB.license.customerPath.split("/").pop());

  const actA = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: licA.license.accessCode, urlToken: tokA });
  const actB = await callHttp(handler, "POST", "/api/license/activate", { licenseCode: licB.license.accessCode, urlToken: tokB });
  const cookieA = cookiePairHeader(actA.headers["set-cookie"] || actA.headers["Set-Cookie"]);
  const cookieB = cookiePairHeader(actB.headers["set-cookie"] || actB.headers["Set-Cookie"]);

  const sharedSessionStore = new Map();
  const origSession = globalThis.sessionStorage;
  globalThis.sessionStorage = {
    getItem: (k) => (sharedSessionStore.has(k) ? sharedSessionStore.get(k) : null),
    setItem: (k, v) => sharedSessionStore.set(k, String(v)),
    removeItem: (k) => sharedSessionStore.delete(k),
  };

  const makeMockNode = (tagName = "div", value = "") => {
    const listeners = new Map();
    const classes = new Set();
    const attrs = new Map();
    const styles = new Map();
    return {
      tagName: tagName.toUpperCase(),
      value,
      textContent: "",
      innerHTML: "",
      hidden: false,
      disabled: false,
      checked: false,
      href: "",
      files: [],
      dataset: {},
      style: {
        setProperty: (k, v) => styles.set(k, v),
        getPropertyValue: (k) => styles.get(k) || "",
        overflow: "",
      },
      classList: {
        add: (...c) => c.forEach((k) => classes.add(k)),
        remove: (...c) => c.forEach((k) => classes.delete(k)),
        toggle: (k, f) => (f ? classes.add(k) : classes.delete(k)),
        contains: (k) => classes.has(k),
      },
      addEventListener: (t, fn) => {
        if (!listeners.has(t)) listeners.set(t, []);
        listeners.get(t).push(fn);
      },
      dispatch(t, evObj = {}) {
        const ev = {
          preventDefaultCalled: false,
          preventDefault() { this.preventDefaultCalled = true; },
          currentTarget: this,
          target: this,
          ...evObj,
        };
        for (const fn of listeners.get(t) || []) fn(ev);
        return ev;
      },
      closest: () => null,
      getAttribute: (k) => attrs.get(k) || null,
      setAttribute: (k, v) => attrs.set(k, String(v)),
      removeAttribute: (k) => attrs.delete(k),
      appendChild: () => {},
      querySelector: () => null,
      focus: () => {},
      select: () => {},
      _styles: styles,
      _classes: classes,
    };
  };

  const runCustomerStudio = async ({ token, cookie, partnerName, gender, hex, heading1, propQ, celebH }) => {
    const map = new Map();
    const get = (id, tag = "div", val = "") => {
      if (!map.has(id)) map.set(id, makeMockNode(tag, val));
      return map.get(id);
    };
    // Simulate default HTML initial value "Someone Special" so Admin Customer Name transfers automatically
    get("person-name-input", "INPUT", "Someone Special");
    get("partner-name-input", "INPUT", partnerName);
    get("recipient-gender-male", "INPUT", "male");
    get("recipient-gender-female", "INPUT", "female");
    get("card1-heading-input", "INPUT", heading1);
    get("card1-message-input", "TEXTAREA", `Heartfelt wishes (${heading1})`);
    get("card1-secondary-input", "TEXTAREA", "Second note");
    get("card1-signature-input", "INPUT", partnerName);
    get("card2-heading-input", "INPUT", "About You");
    get("card2-message-input", "TEXTAREA", "Every memory matters.");
    get("card2-secondary-input", "TEXTAREA", "Always");
    get("card2-signature-input", "INPUT", partnerName);
    get("proposal-question-input", "INPUT", propQ);
    get("proposal-description-input", "TEXTAREA", "Forever desc");
    get("proposal-yes-input", "INPUT", "YES!");
    get("proposal-no-input", "INPUT", "NO");
    get("celebration-heading-input", "INPUT", celebH);
    get("celebration-message-input", "TEXTAREA", "Celebrate forever!");
    get("card-theme-hex", "INPUT", hex);
    get("card-theme-picker", "INPUT", hex.toLowerCase());
    get("create-website-btn", "BUTTON", "");
    get("customization-form", "FORM", "");

    const origW = globalThis.window;
    const origD = globalThis.document;
    const origF = globalThis.fetch;
    globalThis.document = {
      body: makeMockNode("BODY"),
      getElementById: (id) => get(id),
      querySelectorAll: () => [],
      createElement: (t) => makeMockNode(t),
    };
    globalThis.window = {
      location: { pathname: `/customer/${token}/studio`, search: "", origin: "https://wish-rouge-tau.vercel.app", replace() {} },
      innerWidth: 1280,
      addEventListener: () => {},
      open: () => null,
      setTimeout,
    };
    globalThis.fetch = async (url, init = {}) => {
      const u = new URL(String(url), "https://wish-rouge-tau.vercel.app");
      const m = (init?.method || "GET").toUpperCase();
      const b = init?.body ? JSON.parse(init.body) : undefined;
      const r = await callHttp(handler, m, u.pathname + u.search, b, { cookie });
      return new Response(r.body, { status: r.statusCode, headers: { "content-type": "application/json" } });
    };

    const { StudioController } = await import("./studio.js");
    const ctrl = new StudioController();
    try {
      await new Promise((r) => setTimeout(r, 35));
      const transferredPersonName = get("person-name-input").value;
      const countBeforeGenerate = saasRepo.websitesById.size;

      get("card-theme-hex").value = hex;
      get("card-theme-hex").dispatch("input");
      get(gender === "male" ? "recipient-gender-male" : "recipient-gender-female").checked = true;
      get(gender === "male" ? "recipient-gender-male" : "recipient-gender-female").dispatch("change");

      const genBtn = get("create-website-btn");
      genBtn.dispatch("pointerdown");
      genBtn.dispatch("click", { isTrusted: true, detail: 1 });
      await new Promise((r) => setTimeout(r, 70));

      return {
        transferredPersonName,
        countBeforeGenerate,
        slug: ctrl.generatedWebsites[0]?.publicSlug,
      };
    } finally {
      ctrl.reviewChannel?.close?.();
      globalThis.window = origW;
      globalThis.document = origD;
      globalThis.fetch = origF;
    }
  };

  try {
    const resA = await runCustomerStudio({
      token: tokA,
      cookie: cookieA,
      partnerName: "Ananya",
      gender: "male",
      hex: "#7F1D1D",
      heading1: "Happy Birthday Rahul",
      propQ: "Rahul, Stay Forever?",
      celebH: "Rahul Said YES!",
    });
    assert.equal(resA.transferredPersonName, "Rahul", "Admin Customer Name must transfer automatically into Studio");
    assert.equal(resA.countBeforeGenerate, 0, "Nothing saved to DB before Generate click");

    const resB = await runCustomerStudio({
      token: tokB,
      cookie: cookieB,
      partnerName: "Kabir",
      gender: "female",
      hex: "#064E3B",
      heading1: "Happy Birthday Priya",
      propQ: "Priya, Be Mine?",
      celebH: "Priya Said YES!",
    });
    assert.equal(resB.transferredPersonName, "Priya", "Customer B receives Priya, isolated from Rahul");
    assert.equal(resB.countBeforeGenerate, 1, "Only Customer A exists before Customer B clicks Generate");

    // Verify scoped temporary review storage never mixed Customer A and Customer B
    const { fetchTemporaryReviewSite, applyCustomerToEntryDocument, applyCustomerToWorldDocument } = await import("./publicSiteLoader.js");
    const reviewA = await fetchTemporaryReviewSite.call(null, { timeoutMs: 10 });
    assert.equal(reviewA, null); // unscoped global window without ?scope= does not leak Customer A/B scoped drafts!

    const origW2 = globalThis.window;
    globalThis.window = { location: { pathname: "/review", search: `?scope=${tokA}` }, setTimeout, clearTimeout };
    const scopedReviewA = await fetchTemporaryReviewSite({ timeoutMs: 15 });
    globalThis.window = { location: { pathname: "/review", search: `?scope=${tokB}` }, setTimeout, clearTimeout };
    const scopedReviewB = await fetchTemporaryReviewSite({ timeoutMs: 15 });
    globalThis.window = origW2;
    assert.equal(scopedReviewA.personName, "Rahul");
    assert.equal(scopedReviewA.recipientGender, "male");
    assert.equal(scopedReviewB.personName, "Priya");
    assert.equal(scopedReviewB.recipientGender, "female");

    // Verify published API + Entry hydration + World hydration match each customer independently
    const pubA = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${resA.slug}`)).body);
    const pubB = JSON.parse((await callHttp(handler, "GET", `/api/public/sites/${resB.slug}`)).body);

    const buildEntryDoc = () => {
      const root = makeMockNode("HTML");
      const metaTheme = makeMockNode("META");
      const eyebrow = makeMockNode("P");
      return {
        title: "",
        documentElement: root,
        querySelector: (sel) => (sel === 'meta[name="theme-color"]' ? metaTheme : sel === ".stage-header .eyebrow" ? eyebrow : null),
        _metaTheme: metaTheme,
        _eyebrow: eyebrow,
      };
    };
    const buildWorldDoc = () => {
      const root = makeMockNode("HTML");
      const body = makeMockNode("BODY");
      const grid = makeMockNode("DIV");
      const metaTheme = makeMockNode("META");
      const qHeading = makeMockNode("H2");
      const cHeading = makeMockNode("H2");
      const bdayMsg = makeMockNode("P");
      const els = new Map([
        ["proposal-question-heading", qHeading],
        ["celebration-heading", cHeading],
      ]);
      return {
        title: "",
        documentElement: root,
        body,
        getElementById: (id) => els.get(id) || null,
        querySelector: (sel) => (sel === ".letters-grid" ? grid : sel === 'meta[name="theme-color"]' ? metaTheme : sel === ".birthday-message" ? bdayMsg : null),
        querySelectorAll: () => [],
        createElement: (t) => makeMockNode(t),
        _grid: grid,
        _metaTheme: metaTheme,
        _qHeading: qHeading,
        _cHeading: cHeading,
        _bdayMsg: bdayMsg,
      };
    };

    const entryDocA = buildEntryDoc();
    applyCustomerToEntryDocument(entryDocA, pubA);
    assert.match(entryDocA.title, /Rahul/);
    assert.match(entryDocA._eyebrow.textContent, /Rahul/);
    assert.equal(entryDocA._metaTheme.getAttribute("content"), "#7f1d1d");

    const worldDocA = buildWorldDoc();
    const outA = applyCustomerToWorldDocument(worldDocA, pubA);
    assert.equal(outA.recipientGender, "male");
    assert.match(worldDocA.title, /Rahul/);
    assert.equal(worldDocA._bdayMsg.textContent, "Happy Birthday Rahul!");
    assert.equal(worldDocA._qHeading.textContent, "Rahul, Stay Forever?");
    assert.equal(worldDocA._cHeading.textContent, "Rahul Said YES!");
    assert.equal(worldDocA.body._classes.has("has-customer-theme"), true);
    assert.equal(worldDocA.documentElement._styles.get("--ct-primary"), "#7f1d1d");
    assert.equal(worldDocA._grid._styles.get("--ct-primary"), "#7f1d1d");

    const worldDocB = buildWorldDoc();
    const outB = applyCustomerToWorldDocument(worldDocB, pubB);
    assert.equal(outB.recipientGender, "female");
    assert.equal(worldDocB._bdayMsg.textContent, "Happy Birthday Priya!");
    assert.equal(worldDocB.documentElement._styles.get("--ct-primary"), "#064e3b");
  } finally {
    globalThis.sessionStorage = origSession;
  }
});

test("Supabase Storage RLS fix: server service-role upload context, never leaking service key to frontend, multi-format audio/photo/portrait, unauthorized block & single-refund rollback", async () => {
  clearRateLimitsForTest();

  // Valid binary headers for JPG, PNG, MP3, WAV, OGG, M4A
  const b64 = (arr) => Buffer.from(arr).toString("base64");
  const sampleJpg = "data:image/jpeg;base64," + b64([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46, 0, 1, 2, 3]);
  const samplePng = "data:image/png;base64," + b64([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  const sampleMp3 = "data:audio/mpeg;base64," + b64([0x49, 0x44, 0x33, 3, 0, 0, 0, 0, 0, 10, 0x54, 0x49, 0x54, 0x32]);
  const sampleWav = "data:audio/wave;base64," + b64([0x52, 0x49, 0x46, 0x46, 36, 0, 0, 0, 0x57, 0x41, 0x56, 0x45, 0x66, 0x6d, 0x74, 0x20]);
  const sampleOgg = "data:application/ogg;base64," + b64([0x4f, 0x67, 0x67, 0x53, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0]);
  const sampleM4a = "data:audio/m4a;base64," + b64([0, 0, 0, 20, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20, 0, 0, 0, 0]);

  // 1. Verify getPublicAuthConfig() NEVER exposes serviceRoleKey even when apiKey is empty
  const noAnonRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: "",
    serviceRoleKey: "test_mock_service_key_SERVER_ONLY_123456",
  });
  assert.equal(noAnonRepo.getPublicAuthConfig(), null);

  // 2. Simulate hosted Supabase Storage enforcing private bucket RLS unless service_role key OR valid policy is used
  const storageAuthCalls = [];
  const storedObjects = new Map();
  const reservations = new Map();
  const websites = [];
  const mediaMeta = new Map();
  let licenseUsed = 0;
  const maxGen = 3;
  const licenseId = "22222222-2222-4222-8222-222222222222";
  const anonKey = "sb_publishable_public_anon_key_1234567890";
  const serviceKey = "test_mock_service_key_9876543210";

  const makeMockSupabaseFetch = ({ enforceAnonRlsRejection = false } = {}) => async (url, init = {}) => {
    const u = String(url);
    const headers = Object.fromEntries(new Headers(init.headers || {}).entries());
    const authHeader = headers.authorization || "";
    const apiKeyHeader = headers.apikey || "";
    const okJson = (p) => new Response(JSON.stringify(p), { status: 200, headers: { "content-type": "application/json" } });
    const errJson = (status, p) => new Response(JSON.stringify(p), { status, headers: { "content-type": "application/json" } });

    if (u.includes("/storage/v1/object/list/")) {
      return okJson([]);
    }
    if (u.includes("/storage/v1/object/")) {
      const method = (init.method || "GET").toUpperCase();
      const rel = new URL(u).pathname.replace(/^\/storage\/v1\/object\/(customer-media\/)?/, "");
      storageAuthCalls.push({ method, rel, isServiceRole: authHeader === `Bearer ${serviceKey}` && apiKeyHeader === serviceKey });
      if (method === "GET") {
        const obj = storedObjects.get(rel);
        if (!obj) return errJson(404, { message: "Object not found" });
        return new Response(obj.bytes, { status: 200, headers: { "content-type": obj.mimeType } });
      }
      if (enforceAnonRlsRejection && !(authHeader === `Bearer ${serviceKey}` && apiKeyHeader === serviceKey)) {
        return errJson(403, { statusCode: "403", error: "Unauthorized", message: "new row violates row-level security policy" });
      }
      const rawBytes = Buffer.from(typeof init.body === "string" ? init.body : await new Response(init.body).arrayBuffer());
      storedObjects.set(rel, { bytes: rawBytes, mimeType: headers["content-type"] || "application/octet-stream" });
      return okJson({ Key: `customer-media/${rel}` });
    }

    const body = typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (u.includes("saas_validate_session")) {
      return okJson([{
        valid: true,
        license_id: licenseId,
        url_token_prefix: "tok99999",
        code_prefix: "BDAY-****-9999",
        customer_label: "Storage Test Customer",
        activation_status: "active",
        max_generations: maxGen,
        generations_used: licenseUsed,
        device_label: "Chrome Test",
        websites,
      }]);
    }
    if (u.includes("saas_reserve_generation_slot")) {
      if (licenseUsed >= maxGen) {
        return okJson([{ ok: false, error_code: "GENERATION_LIMIT_REACHED", generations_used: licenseUsed, max_generations: maxGen, generations_remaining: 0 }]);
      }
      licenseUsed += 1;
      reservations.set(body.p_website_id, { generationNumber: licenseUsed, status: "reserved" });
      return okJson([{
        ok: true,
        error_code: "RESERVED",
        generation_number: licenseUsed,
        max_generations: maxGen,
        generations_used: licenseUsed,
        generations_remaining: maxGen - licenseUsed,
      }]);
    }
    if (u.includes("saas_abort_generation")) {
      const r = reservations.get(body.p_website_id);
      if (!r || r.status !== "reserved") {
        return okJson([{ rolled_back: false, generations_used: licenseUsed, generations_remaining: maxGen - licenseUsed }]);
      }
      r.status = "rolled_back";
      licenseUsed = Math.max(0, licenseUsed - 1);
      return okJson([{ rolled_back: true, generations_used: licenseUsed, generations_remaining: maxGen - licenseUsed }]);
    }
    if (u.includes("saas_commit_generation")) {
      const r = reservations.get(body.p_website_id);
      r.status = "committed";
      const rec = {
        website_id: body.p_website_id,
        public_slug: body.p_public_slug,
        generation_number: r.generationNumber,
        display_name: body.p_display_name,
        partner_name: body.p_partner_name,
        snapshot_config: body.p_snapshot_config,
        created_at: new Date().toISOString(),
      };
      websites.push({ websiteId: rec.website_id, publicSlug: rec.public_slug, generationNumber: rec.generation_number });
      for (const m of body.p_media_items || []) {
        mediaMeta.set(`${rec.public_slug}/${m.slot_key}`, {
          storage_bucket: m.storage_bucket || "customer-media",
          storage_path: m.storage_path,
          mime_type: m.mime_type,
        });
      }
      return okJson([{
        ok: true,
        error_code: "COMMITTED",
        website_id: rec.website_id,
        public_slug: rec.public_slug,
        generation_number: rec.generation_number,
        max_generations: maxGen,
        generations_used: licenseUsed,
        generations_remaining: maxGen - licenseUsed,
      }]);
    }
    if (u.includes("saas_get_published_site")) {
      const found = websites.find((w) => w.publicSlug === body.p_slug);
      if (!found) return okJson([]);
      return okJson([{
        website_id: found.websiteId,
        public_slug: found.publicSlug,
        generation_number: found.generationNumber,
        display_name: "Meera",
        partner_name: "Karan",
        snapshot_config: {},
        created_at: new Date().toISOString(),
      }]);
    }
    if (u.includes("saas_read_media_meta")) {
      const m = mediaMeta.get(`${body.p_slug}/${body.p_slot_key}`);
      return okJson(m ? [m] : []);
    }
    return okJson({});
  };

  // A) Without serviceRoleKey -> RLS 403 error triggers safe single rollback (no double refund on chunked abort!)
  const anonOnlyRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: anonKey,
    serviceRoleKey: "",
    fetchImpl: makeMockSupabaseFetch({ enforceAnonRlsRejection: true }),
  });
  const anonSvc = new SaasService(anonOnlyRepo, { adminSecret: ADMIN_SECRET });

  // Single-shot upload RLS failure restores 1 credit cleanly
  const singleFail = await anonSvc.generateWebsite({
    sessionToken: "valid-sess",
    payload: {
      personName: "Meera",
      partnerName: "Karan",
      cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
      music: { action: "set", fileName: "song.mp3", mimeType: "audio/mpeg", data: sampleMp3 },
    },
  });
  assert.equal(singleFail.ok, false);
  assert.equal(singleFail.status, 403);
  assert.equal(singleFail.rolledBack, true);
  assert.equal(licenseUsed, 0, "Failed single upload must leave generations_used at 0");
  assert.match(singleFail.errors[0], /SUPABASE_SERVICE_ROLE_KEY/);

  // Chunked phase=begin -> phase=upload (403 RLS) -> follow-up phase=abort must NEVER double-refund!
  licenseUsed = 1; // baseline prior generation
  const beginRes = await anonSvc.beginChunkedGeneration({
    sessionToken: "valid-sess",
    payload: { personName: "Meera", partnerName: "Karan", cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }] },
  });
  assert.equal(beginRes.ok, true);
  assert.equal(licenseUsed, 2);
  const uploadFail = await anonSvc.uploadChunkedMedia({
    sessionToken: "valid-sess",
    websiteId: beginRes.websiteId,
    item: { music: { action: "set", fileName: "track.m4a", mimeType: "audio/m4a", data: sampleM4a } },
  });
  assert.equal(uploadFail.ok, false);
  assert.equal(uploadFail.rolledBack, true);
  assert.equal(licenseUsed, 1, "uploadChunkedMedia must restore slot back to 1");
  const dupAbort = await anonSvc.abortChunkedGeneration({ sessionToken: "valid-sess", websiteId: beginRes.websiteId });
  assert.equal(dupAbort.rolledBack, false);
  assert.equal(licenseUsed, 1, "Follow-up phase=abort must never double-refund already rolled-back reservation");

  // B) Unauthorized upload without valid session is rejected before reserving or touching Storage
  const { handler, saasRepo } = createSaasHarness();
  const unauthGen = await callHttp(handler, "POST", "/api/websites/generate", {
    personName: "Intruders",
    partnerName: "X",
    cards: [{ heading: "H", message: "M" }, { heading: "H2", message: "M2" }],
    music: { action: "set", fileName: "hack.mp3", mimeType: "audio/mpeg", data: sampleMp3 },
  });
  assert.equal(unauthGen.statusCode, 401);

  // C) With server-side serviceRoleKey configured -> service_role uploads MP3, WAV, OGG, M4A, JPG photo & PNG portrait cleanly
  licenseUsed = 0;
  storageAuthCalls.length = 0;
  const serviceRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: anonKey,
    serviceRoleKey: serviceKey,
    fetchImpl: makeMockSupabaseFetch({ enforceAnonRlsRejection: true }),
  });
  assert.equal(serviceRepo.getPublicAuthConfig().supabaseAnonKey, anonKey);
  assert.equal(JSON.stringify(serviceRepo.getPublicAuthConfig()).includes(serviceKey), false);

  const serviceSvc = new SaasService(serviceRepo, { adminSecret: ADMIN_SECRET });
  for (const audioCase of [
    { fileName: "love.mp3", mimeType: "audio/mpeg", data: sampleMp3, expectedMime: "audio/mpeg" },
    { fileName: "love.wav", mimeType: "audio/wave", data: sampleWav, expectedMime: "audio/wav" },
    { fileName: "love.ogg", mimeType: "application/ogg", data: sampleOgg, expectedMime: "audio/ogg" },
    { fileName: "love.m4a", mimeType: "audio/m4a", data: sampleM4a, expectedMime: "audio/mp4" },
  ]) {
    if (licenseUsed >= maxGen) licenseUsed = 0;
    const genOk = await serviceSvc.generateWebsite({
      sessionToken: "valid-sess",
      payload: {
        personName: "Meera",
        partnerName: "Karan",
        cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
        photos: [{ slotIndex: 0, action: "set", fileName: "mem.jpg", mimeType: "image/jpeg", data: sampleJpg }],
        portrait: { action: "set", fileName: "easel.png", mimeType: "image/png", data: samplePng },
        music: { action: "set", fileName: audioCase.fileName, mimeType: audioCase.mimeType, data: audioCase.data },
      },
    });
    assert.equal(genOk.ok, true, `Expected upload success for ${audioCase.fileName}: ${JSON.stringify(genOk.errors)}`);
    assert.match(genOk.snapshot.photos[0].url, /\/api\/media\/.+\/photo-01/);
    assert.match(genOk.snapshot.portrait.url, /\/api\/media\/.+\/portrait-artwork/);
    assert.match(genOk.snapshot.music.url, /\/api\/media\/.+\/background-music/);

    const fetchedPhoto = await serviceSvc.getPublishedMediaAsset(genOk.publicSlug, "photo-01");
    const fetchedPortrait = await serviceSvc.getPublishedMediaAsset(genOk.publicSlug, "portrait-artwork");
    const fetchedAudio = await serviceSvc.getPublishedMediaAsset(genOk.publicSlug, "background-music");
    assert.ok(fetchedPhoto?.bytes?.length > 0);
    assert.equal(fetchedPortrait?.mimeType, "image/png");
    assert.equal(fetchedAudio?.mimeType, audioCase.expectedMime);
  }
  assert.ok(storageAuthCalls.every((c) => c.isServiceRole === true), "All storage calls with serviceRoleKey must use service_role auth");

  // Also confirm supabase-saas-migration.sql defines private customer-media bucket limits & MIME types
  const migSql = await fs.readFile(path.join(__dirname, "supabase-saas-migration.sql"), "utf8");
  assert.match(migSql, /26214400/);
  assert.match(migSql, /audio\/mpeg/);
  assert.match(migSql, /audio\/x-m4a/);
  assert.match(migSql, /VALUES\s*\(\s*'customer-media',\s*'customer-media',\s*false,/);
});

test("Production wiring regression: getSaasService forwards SUPABASE_SERVICE_ROLE_KEY to _makeStorageClient, omits anon fallback in Storage uploads, and studio.js never uploads directly to Supabase", async () => {
  const { getSaasService, resetCachedSaasServiceForTest } = await import("./saasFactory.js");
  resetCachedSaasServiceForTest();

  const fakeAnon = "test_public_anon_key_01234567890123456789";
  const fakeService = "test_private_service_role_key_0123456789";
  const svcWithService = getSaasService({
    env: {
      VERCEL: "1",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_ANON_KEY: fakeAnon,
      SUPABASE_SERVICE_ROLE_KEY: fakeService,
      ADMIN_ACCESS_SECRET: "admin-secret",
    },
  });

  assert.equal(svcWithService.repo.anonKey, fakeAnon);
  assert.equal(svcWithService.repo.serviceRoleKey, fakeService);
  assert.equal(svcWithService.repo.getPublicAuthConfig().supabaseAnonKey, fakeAnon);
  assert.equal(JSON.stringify(svcWithService.repo.getPublicAuthConfig()).includes(fakeService), false);

  const storageClientWithRole = svcWithService.repo._makeStorageClient("b".repeat(64));
  assert.equal(storageClientWithRole.supabaseKey, fakeService);
  assert.equal(storageClientWithRole.headers["x-saas-session-hash"], undefined);

  const svcWithoutService = getSaasService({
    env: {
      VERCEL: "1",
      SUPABASE_URL: "https://example.supabase.co",
      SUPABASE_ANON_KEY: fakeAnon,
      ADMIN_ACCESS_SECRET: "admin-secret",
    },
  });
  assert.equal(svcWithoutService.repo.serviceRoleKey, "");
  const storageClientFallback = svcWithoutService.repo._makeStorageClient("b".repeat(64));
  assert.equal(storageClientFallback.supabaseKey, fakeAnon);
  assert.equal(storageClientFallback.headers["x-saas-session-hash"], "b".repeat(64));

  const studioJs = await fs.readFile(path.join(__dirname, "studio.js"), "utf8");
  assert.doesNotMatch(studioJs, /\.storage\.from\(/, "Frontend studio.js must never call Supabase Storage directly");
  assert.doesNotMatch(studioJs, /SUPABASE_SERVICE_ROLE_KEY/, "Frontend studio.js must never reference service role key");
  assert.match(studioJs, /\/api\/websites\/generate/, "Frontend uploads must route through /api/websites/generate");
});

test("Direct-to-Supabase & TUS resumable upload architecture: >4.5MB files, 15MB audio, interrupted TUS retry, unauthorized/cross-customer block, cleanup/single-refund, and media playback", async () => {
  clearRateLimitsForTest();
  const { uploadFileWithTus, executeDirectUploadGrant, resolveSignedTusLocation } = await import("./directMediaUpload.js");
  const { default: mediaAssetHandler } = await import("./api/media-asset.js");
  const { default: generateWebsiteHandler } = await import("./api/generate-website.js");
  const { getSaasService, resetCachedSaasServiceForTest } = await import("./saasFactory.js");

  // 0. Signed TUS Location normalization preserves /storage/v1/upload/resumable/sign across full, relative, and http proxy Location headers
  assert.equal(
    resolveSignedTusLocation(
      "https://example.supabase.co/storage/v1/upload/resumable/sess-1",
      "https://example.supabase.co/storage/v1/upload/resumable/sign"
    ),
    "https://example.supabase.co/storage/v1/upload/resumable/sign/sess-1"
  );
  assert.equal(
    resolveSignedTusLocation(
      "/upload/resumable/sess-2",
      "https://example.supabase.co/storage/v1/upload/resumable/sign"
    ),
    "https://example.supabase.co/storage/v1/upload/resumable/sign/sess-2"
  );
  assert.equal(
    resolveSignedTusLocation(
      "http://example.supabase.co/storage/v1/upload/resumable/sign/sess-3",
      "https://example.supabase.co/storage/v1/upload/resumable/sign"
    ),
    "https://example.supabase.co/storage/v1/upload/resumable/sign/sess-3"
  );

  // 1. TUS resumable upload handles a 15 MB audio file across 6 MB chunks, keeps POST/HEAD/PATCH on /upload/resumable/sign, recovers via HEAD offset, and supports cancellation
  const fifteenMbAudio = Buffer.alloc(15 * 1024 * 1024, 0xaa);
  // Valid ID3 MP3 header at offset 0
  fifteenMbAudio[0] = 0x49; fifteenMbAudio[1] = 0x44; fifteenMbAudio[2] = 0x33;
  const tusState = { created: false, uploadedBuf: Buffer.alloc(0), patchCount: 0, headCount: 0, simulatedDropOnce: false, urls: [] };
  const progressEvents = [];

  const mockTusFetch = async (url, init = {}) => {
    const m = (init.method || "GET").toUpperCase();
    const u = new URL(String(url));
    tusState.urls.push({ method: m, pathname: u.pathname });
    const h = Object.fromEntries(new Headers(init.headers || {}).entries());
    assert.equal(h["x-signature"], "signed-upload-tok-15mb", "TUS must authenticate strictly via path-scoped x-signature token, never service_role");
    assert.equal(h["authorization"], undefined, "Signed TUS must never send Authorization header");
    assert.equal(h["apikey"], undefined, "TUS direct grant upload must not need service_role apikey");

    if (m === "POST") {
      assert.equal(u.pathname, "/storage/v1/upload/resumable/sign", "TUS POST must hit signed /upload/resumable/sign endpoint");
      tusState.created = true;
      tusState.uploadedBuf = Buffer.alloc(Number(h["upload-length"] || 0));
      return new Response("", {
        status: 201,
        headers: { Location: "https://example.supabase.co/storage/v1/upload/resumable/sess-1", "Upload-Offset": "0" },
      });
    }
    if (m === "HEAD") {
      assert.equal(u.pathname, "/storage/v1/upload/resumable/sign/sess-1", "TUS HEAD recovery must keep /upload/resumable/sign prefix");
      tusState.headCount += 1;
      const committedOffset = Math.min(tusState.uploadedBuf.length, tusState.patchCount * 6 * 1024 * 1024);
      return new Response("", { status: 200, headers: { "Upload-Offset": String(committedOffset) } });
    }
    if (m === "PATCH") {
      assert.equal(u.pathname, "/storage/v1/upload/resumable/sign/sess-1", "TUS PATCH chunk must keep /upload/resumable/sign prefix");
      const off = Number(h["upload-offset"] || 0);
      const chunk = Buffer.isBuffer(init.body)
        ? init.body
        : init.body instanceof Uint8Array
          ? Buffer.from(init.body)
          : Buffer.from(await init.body.arrayBuffer());
      chunk.copy(tusState.uploadedBuf, off);
      // Simulate mid-transfer interruption after first 6 MB chunk succeeds on server
      if (tusState.patchCount === 1 && !tusState.simulatedDropOnce) {
        tusState.simulatedDropOnce = true;
        tusState.patchCount += 1; // Server received chunk before response dropped
        throw new TypeError("Simulated mobile socket reset mid-upload");
      }
      tusState.patchCount += 1;
      const nextOff = off + chunk.length;
      return new Response("", { status: 204, headers: { "Upload-Offset": String(nextOff) } });
    }
    return new Response("Unexpected", { status: 500 });
  };

  const tusRes = await uploadFileWithTus({
    file: new Blob([fifteenMbAudio], { type: "audio/mpeg" }),
    tusEndpoint: "https://example.supabase.co/storage/v1/upload/resumable/sign",
    bucketName: "customer-media",
    objectName: "lic-1/web-1/background-music.mp3",
    contentType: "audio/mpeg",
    token: "signed-upload-tok-15mb",
    authHeaders: { Authorization: "Bearer should-never-be-sent", apikey: "should-never-be-sent" },
    retryDelaysMs: [10, 10],
    fetchImpl: mockTusFetch,
    onProgress: (ev) => progressEvents.push(ev.percent),
  });
  assert.equal(tusRes.ok, true);
  assert.equal(tusRes.location, "https://example.supabase.co/storage/v1/upload/resumable/sign/sess-1");
  assert.equal(tusRes.bytesUploaded, 15 * 1024 * 1024);
  assert.equal(tusState.headCount >= 1, true, "Interrupted TUS PATCH must query server HEAD offset and resume cleanly");
  assert.equal(Buffer.compare(tusState.uploadedBuf, fifteenMbAudio), 0, "Resumed 15 MB audio bytes must arrive intact");
  assert.equal(progressEvents.at(-1), 100);

  // Cancellation aborts immediately without finishing transfer
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(
    () => uploadFileWithTus({
      file: new Blob([fifteenMbAudio], { type: "audio/mpeg" }),
      tusEndpoint: "https://example.supabase.co/storage/v1/upload/resumable/sign",
      bucketName: "customer-media",
      objectName: "lic-1/web-1/background-music.mp3",
      token: "signed-upload-tok-15mb",
      fetchImpl: mockTusFetch,
      signal: ac.signal,
    }),
    (err) => err?.code === "UPLOAD_CANCELLED"
  );

  // 1b. Signed PUT direct upload for <= 4 MB image keeps exact signedUrl query token with zero Authorization/apikey headers
  const putRequests = [];
  const smallPng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]);
  const putResult = await executeDirectUploadGrant({
    file: new Blob([smallPng], { type: "image/png" }),
    grant: {
      uploadMode: "supabase-signed",
      mediaKind: "image",
      prefersTus: false,
      storageBucket: "customer-media",
      storagePath: "lic-1/web-1/photo-01.png",
      signedUrl: "https://example.supabase.co/storage/v1/object/upload/sign/customer-media/lic-1/web-1/photo-01.png?token=put-tok-1",
      tusEndpoint: "https://example.supabase.co/storage/v1/upload/resumable/sign",
      token: "put-tok-1",
      contentType: "image/png",
    },
    useXhr: false,
    fetchImpl: async (url, init = {}) => {
      const u = new URL(String(url));
      const h = Object.fromEntries(new Headers(init.headers || {}).entries());
      putRequests.push({ method: init.method, pathname: u.pathname, token: u.searchParams.get("token"), headers: h });
      return new Response(JSON.stringify({ Key: "customer-media/lic-1/web-1/photo-01.png" }), { status: 200 });
    },
  });
  assert.equal(putResult.ok, true);
  assert.equal(putResult.protocol, "signed-put");
  assert.equal(putRequests.length, 1);
  assert.equal(putRequests[0].method, "PUT");
  assert.equal(putRequests[0].token, "put-tok-1");
  assert.equal(putRequests[0].headers["content-type"], "image/png");
  assert.equal(putRequests[0].headers["x-upsert"], "true");
  assert.equal(putRequests[0].headers["authorization"], undefined);
  assert.equal(putRequests[0].headers["apikey"], undefined);
  assert.equal(putRequests[0].headers["x-signature"], undefined);

  // 2. Large (>4.5 MB) image + 15 MB audio flow through Vercel /api/websites/generate with ZERO media bytes inside JSON body!
  const storedObjects = new Map();
  const reservations = new Map();
  const committedSites = [];
  const mediaMeta = new Map();
  const signedUploadCalls = [];
  let licUsed = 0;
  const licAId = "aaaa1111-1111-4111-8111-111111111111";
  const licBId = "bbbb2222-2222-4222-8222-222222222222";
  const fakeServiceKey = "test_vercel_server_only_service_key_123456";
  const fakeAnonKey = "test_public_anon_key_12345678901234567890";

  const supaFetch = async (url, init = {}) => {
    const u = String(url);
    const m = (init.method || "GET").toUpperCase();
    const okJson = (p) => new Response(JSON.stringify(p), { status: 200, headers: { "content-type": "application/json" } });
    const parsedUrl = new URL(u);

    if (parsedUrl.pathname.startsWith("/storage/v1/object/upload/sign/")) {
      const objPath = parsedUrl.pathname.slice("/storage/v1/object/upload/sign/".length);
      const token = `sig-${signedUploadCalls.length + 1}`;
      signedUploadCalls.push({ objPath, token });
      return okJson({ url: `/storage/v1/object/upload/sign/${objPath}?token=${token}` });
    }
    if (parsedUrl.pathname.startsWith("/storage/v1/object/sign/")) {
      const objPath = parsedUrl.pathname.slice("/storage/v1/object/sign/".length);
      return okJson({ signedURL: `/object/sign/${objPath}?token=read-signed-600s` });
    }
    if (parsedUrl.pathname.startsWith("/storage/v1/object/list/")) {
      const body = JSON.parse(init.body || "{}");
      const folder = `${parsedUrl.pathname.slice("/storage/v1/object/list/customer-media/".length).replace(/\/$/, "")}/${body.prefix || ""}`.replace(/\/$/, "");
      const matches = [];
      for (const key of storedObjects.keys()) {
        if (key.startsWith(`${licAId}/`) && key.includes(body.search || "")) {
          matches.push({ name: path.posix.basename(key), metadata: { size: storedObjects.get(key).byteLength } });
        }
      }
      return okJson(matches);
    }
    if (parsedUrl.pathname.startsWith("/storage/v1/object/")) {
      if (m === "DELETE") {
        const body = JSON.parse(init.body || "{}");
        for (const p of body.prefixes || []) storedObjects.delete(p);
        return okJson([]);
      }
      return okJson({});
    }
    const rpcBody = typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (u.includes("saas_validate_session")) {
      const isCustB = rpcBody.p_session_token_hash === "hashB".padEnd(64, "b");
      return okJson([{
        valid: true,
        license_id: isCustB ? licBId : licAId,
        url_token_prefix: isCustB ? "tokB" : "tokA",
        code_prefix: "BDAY-****",
        customer_label: isCustB ? "Customer B" : "Customer A",
        activation_status: "active",
        max_generations: 5,
        generations_used: licUsed,
        device_label: "Browser",
        websites: committedSites,
      }]);
    }
    if (u.includes("saas_reserve_generation_slot")) {
      licUsed += 1;
      reservations.set(rpcBody.p_website_id, { licenseId: rpcBody.p_license_id, genNum: licUsed, status: "reserved" });
      return okJson([{ ok: true, error_code: "RESERVED", generation_number: licUsed, max_generations: 5, generations_used: licUsed, generations_remaining: 5 - licUsed }]);
    }
    if (u.includes("saas_abort_generation")) {
      const r = reservations.get(rpcBody.p_website_id);
      if (r?.status === "reserved") {
        r.status = "rolled_back";
        licUsed = Math.max(0, licUsed - 1);
        return okJson([{ rolled_back: true, generations_used: licUsed, generations_remaining: 5 - licUsed }]);
      }
      return okJson([{ rolled_back: false, generations_used: licUsed, generations_remaining: 5 - licUsed }]);
    }
    if (u.includes("saas_commit_generation")) {
      const r = reservations.get(rpcBody.p_website_id);
      r.status = "committed";
      committedSites.push({ websiteId: rpcBody.p_website_id, publicSlug: rpcBody.p_public_slug, generationNumber: r.genNum });
      for (const mItem of rpcBody.p_media_items || []) {
        mediaMeta.set(`${rpcBody.p_public_slug}/${mItem.slot_key}`, {
          storage_bucket: mItem.storage_bucket,
          storage_path: mItem.storage_path,
          mime_type: mItem.mime_type,
        });
      }
      return okJson([{
        ok: true, error_code: "COMMITTED", website_id: rpcBody.p_website_id, public_slug: rpcBody.p_public_slug,
        generation_number: r.genNum, max_generations: 5, generations_used: licUsed, generations_remaining: 5 - licUsed,
      }]);
    }
    if (u.includes("saas_read_media_meta")) {
      const mRow = mediaMeta.get(`${rpcBody.p_slug}/${rpcBody.p_slot_key}`);
      return okJson(mRow ? [mRow] : []);
    }
    return okJson({});
  };

  const repo = new SupabaseSaasRepository({
    supabaseUrl: "https://example.supabase.co",
    apiKey: fakeAnonKey,
    serviceRoleKey: fakeServiceKey,
    fetchImpl: supaFetch,
  });
  const svc = new SaasService(repo, { adminSecret: ADMIN_SECRET });

  // Validate begin -> signed direct upload (>5MB photo + 15MB audio) -> commit with tiny metadata-only JSON (< 5KB)
  const beginLarge = await svc.beginChunkedGeneration({
    sessionToken: "valid-token-a",
    payload: {
      personName: "Ananya",
      partnerName: "Karan",
      cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
      mediaManifest: [
        { kind: "slot", slotIndex: 0, fileName: "big-shot.png", mimeType: "image/png", size: 5 * 1024 * 1024 },
        { kind: "music", fileName: "symphony.mp3", mimeType: "audio/mpeg", size: 15 * 1024 * 1024 },
      ],
    },
  });
  assert.equal(beginLarge.ok, true);
  assert.equal(beginLarge.uploadGrants.length, 2);
  assert.equal(beginLarge.uploadGrants[0].prefersTus, true, ">4MB photo should also select TUS");
  assert.equal(beginLarge.uploadGrants[1].prefersTus, true, "15MB audio must select TUS");
  assert.equal(
    beginLarge.uploadGrants[0].tusEndpoint,
    "https://example.supabase.co/storage/v1/upload/resumable/sign",
    "Repository grant must point TUS clients to /storage/v1/upload/resumable/sign"
  );
  assert.equal(
    beginLarge.uploadGrants[1].tusEndpoint,
    "https://example.supabase.co/storage/v1/upload/resumable/sign"
  );

  // Simulate direct uploads directly into storedObjects
  for (const g of beginLarge.uploadGrants) {
    storedObjects.set(g.storagePath.replace(/^customer-media\//, ""), Buffer.alloc(g.byteSize, 1));
  }

  const directUploadsMeta = beginLarge.uploadGrants.map((g) => ({
    kind: g.kind,
    slotIndex: g.slotIndex,
    slotKey: g.slotKey,
    storagePath: g.storagePath,
    fileName: g.fileName,
    mimeType: g.contentType,
    byteSize: g.byteSize,
    title: g.title,
    uploadTicket: g.uploadTicket,
  }));
  const commitPayloadBytes = Buffer.byteLength(JSON.stringify({ websiteId: beginLarge.websiteId, directUploads: directUploadsMeta }), "utf8");
  assert.ok(commitPayloadBytes < 8192, `Vercel commit JSON body must stay tiny (< 8 KB), got ${commitPayloadBytes}`);

  // Reject tampered / cross-customer storage path cleanly and refund credit atomically ONCE
  const badTamper = await svc.commitChunkedGeneration({
    sessionToken: "valid-token-a",
    websiteId: beginLarge.websiteId,
    payload: { personName: "Ananya", partnerName: "Karan", cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }] },
    directUploads: [{ ...directUploadsMeta[0], storagePath: `${licBId}/${beginLarge.websiteId}/photo-01.png` }],
  });
  assert.equal(badTamper.ok, false);
  assert.equal(badTamper.status, 403);
  assert.equal(badTamper.rolledBack, true);
  assert.equal(licUsed, 0, "Tampered path must restore reservation credit cleanly once");

  // Retry cleanly with legitimate reservation + verified direct uploads -> publishes & redirects audio playback on Vercel
  storedObjects.clear();
  const beginValid = await svc.beginChunkedGeneration({
    sessionToken: "valid-token-a",
    payload: {
      personName: "Ananya",
      partnerName: "Karan",
      cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
      mediaManifest: [{ kind: "music", fileName: "symphony.mp3", mimeType: "audio/mpeg", size: 15 * 1024 * 1024 }],
    },
  });
  const musicGrant = beginValid.uploadGrants[0];
  storedObjects.set(musicGrant.storagePath, Buffer.alloc(1024, 2));
  const committedValid = await svc.commitChunkedGeneration({
    sessionToken: "valid-token-a",
    websiteId: beginValid.websiteId,
    payload: { personName: "Ananya", partnerName: "Karan", cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }] },
    directUploads: [{
      kind: musicGrant.kind,
      slotIndex: musicGrant.slotIndex,
      slotKey: musicGrant.slotKey,
      storagePath: musicGrant.storagePath,
      fileName: musicGrant.fileName,
      mimeType: musicGrant.contentType,
      byteSize: musicGrant.byteSize,
      title: musicGrant.title,
      uploadTicket: musicGrant.uploadTicket,
    }],
  });
  assert.equal(committedValid.ok, true);
  assert.equal(licUsed, 1);

  // Verify serverless audio playback endpoint returns 302 Location to short-lived signed Supabase CDN URL (bypassing 4.5MB limit)
  const signedAudioRedirect = await svc.getPublishedMediaRedirectUrl(committedValid.publicSlug, "background-music");
  assert.match(signedAudioRedirect.signedUrl, /token=read-signed-600s/);

  // Reject cross-customer carryMedia reference cleanly and restore credit once
  const beginCarryHack = await svc.beginChunkedGeneration({
    sessionToken: "valid-token-a",
    payload: { personName: "Ananya", partnerName: "Karan", cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }] },
  });
  const carryHack = await svc.commitChunkedGeneration({
    sessionToken: "valid-token-a",
    websiteId: beginCarryHack.websiteId,
    payload: { personName: "Ananya", partnerName: "Karan", cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }] },
    carryMedia: [{ kind: "music", sourceSlug: "other-customer-slug-999", sourceSlotKey: "background-music" }],
  });
  assert.equal(carryHack.ok, false);
  assert.equal(carryHack.status, 403);
  assert.equal(carryHack.rolledBack, true);
  assert.equal(licUsed, 1);

  // Unauthorized unauthenticated /api/websites/generate call rejected (401)
  resetCachedSaasServiceForTest();
  const origEnv = { ...process.env };
  try {
    process.env.VERCEL = "1";
    process.env.SUPABASE_URL = "https://example.supabase.co";
    process.env.SUPABASE_ANON_KEY = fakeAnonKey;
    process.env.SUPABASE_SERVICE_ROLE_KEY = fakeServiceKey;
    const unauthOut = await callHttp(generateWebsiteHandler, "POST", "/api/websites/generate?phase=begin", {
      personName: "Hack",
      partnerName: "X",
      cards: [{ heading: "H", message: "M" }, { heading: "H2", message: "M2" }],
    });
    assert.equal(unauthOut.statusCode, 401);
  } finally {
    process.env = origEnv;
    resetCachedSaasServiceForTest();
  }
});

test("Direct upload resilience: XHR->Fetch->signed-TUS fallback, 45s timeout, cancellation, bounded concurrency <=2, batch sizes (1/5/10/10+audio), and photo #7 atomic rollback without leaking secrets", async () => {
  clearRateLimitsForTest();
  const {
    executeDirectUploadGrant,
    runDirectUploadBatch,
    DEFAULT_UPLOAD_TIMEOUT_MS,
  } = await import("./directMediaUpload.js");
  const { MockSaasRepository } = await import("./saasRepository.js");
  const { SaasService } = await import("./saasService.js");

  assert.equal(DEFAULT_UPLOAD_TIMEOUT_MS, 45_000, "Default direct upload timeout must be 45 seconds");

  const origXhr = globalThis.XMLHttpRequest;
  const jpgBytes = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
  const sampleGrant = {
    uploadMode: "supabase-signed",
    kind: "slot",
    slotIndex: 0,
    slotKey: "photo-01",
    mediaKind: "image",
    prefersTus: false,
    storageBucket: "customer-media",
    storagePath: "lic-secret-uuid/web-secret-uuid/photo-01.jpg",
    signedUrl: "https://example.supabase.co/storage/v1/object/upload/sign/customer-media/lic-secret-uuid/web-secret-uuid/photo-01.jpg?token=SECRET_SIGNED_TOK",
    tusEndpoint: "https://example.supabase.co/storage/v1/upload/resumable/sign",
    token: "SECRET_TUS_SIG_TOK",
    contentType: "image/jpeg",
    fileName: "private-customer-selfie.jpg",
    byteSize: jpgBytes.byteLength,
  };

  try {
    // 1. XHR PUT onerror automatically falls back to buffered Fetch PUT & records xhr.timeout = 45000
    let observedXhrTimeout = 0;
    let xhrCalls = 0;
    let fetchPutCalls = 0;
    globalThis.XMLHttpRequest = class {
      open() {}
      setRequestHeader() {}
      send() {
        xhrCalls += 1;
        observedXhrTimeout = this.timeout;
        queueMicrotask(() => this.onerror?.());
      }
    };

    const progress1 = [];
    const fetchFallbackRes = await executeDirectUploadGrant({
      file: new Blob([jpgBytes], { type: "image/jpeg" }),
      grant: sampleGrant,
      retryDelaysMs: [0, 0],
      onProgress: (ev) => progress1.push(ev.percent),
      fetchImpl: async (url, init = {}) => {
        fetchPutCalls += 1;
        assert.equal(init.method, "PUT");
        assert.match(String(url), /\/storage\/v1\/object\/upload\/sign\//);
        return new Response(JSON.stringify({ Key: "ok" }), { status: 200 });
      },
    });
    assert.equal(xhrCalls, 1);
    assert.equal(observedXhrTimeout, 45_000);
    assert.equal(fetchPutCalls, 1);
    assert.equal(fetchFallbackRes.ok, true);
    assert.equal(fetchFallbackRes.protocol, "signed-put");
    assert.equal(fetchFallbackRes.transport, "fetch");
    assert.equal(progress1.at(-1), 100);

    // 2. XHR PUT fails + Fetch PUT fails -> automatic signed TUS (/storage/v1/upload/resumable/sign) fallback
    const tusFallbackTrace = [];
    const tusFallbackRes = await executeDirectUploadGrant({
      file: new Blob([jpgBytes], { type: "image/jpeg" }),
      grant: sampleGrant,
      retryDelaysMs: [0],
      fetchImpl: async (url, init = {}) => {
        const u = new URL(String(url));
        const h = Object.fromEntries(new Headers(init.headers || {}).entries());
        if (u.pathname.includes("/object/upload/sign/")) {
          throw new TypeError("Simulated ISP/HTTP2 reset on PUT");
        }
        assert.equal(h["x-signature"], "SECRET_TUS_SIG_TOK");
        assert.equal(h["authorization"], undefined, "Fallback TUS must never attach Authorization");
        assert.equal(h["apikey"], undefined, "Fallback TUS must never attach apikey");
        tusFallbackTrace.push({ method: init.method, pathname: u.pathname });
        if (init.method === "POST") {
          assert.equal(u.pathname, "/storage/v1/upload/resumable/sign");
          return new Response("", {
            status: 201,
            headers: { Location: "https://example.supabase.co/storage/v1/upload/resumable/sign/sess-fb", "Upload-Offset": "0" },
          });
        }
        if (init.method === "PATCH") {
          assert.equal(u.pathname, "/storage/v1/upload/resumable/sign/sess-fb");
          return new Response(null, { status: 204, headers: { "Upload-Offset": String(jpgBytes.byteLength) } });
        }
        return new Response("unexpected", { status: 500 });
      },
    });
    assert.equal(tusFallbackRes.ok, true);
    assert.equal(tusFallbackRes.protocol, "tus");
    assert.deepEqual(tusFallbackTrace.map((t) => t.method), ["POST", "PATCH"]);

    // 3. Configurable timeout & AbortSignal cancellation
    await assert.rejects(
      () =>
        executeDirectUploadGrant({
          file: new Blob([jpgBytes], { type: "image/jpeg" }),
          grant: { ...sampleGrant, tusEndpoint: null },
          retryDelaysMs: [0],
          timeoutMs: 50,
          useXhr: false,
          fetchImpl: (_url, init = {}) =>
            new Promise((_resolve, reject) => {
              init.signal?.addEventListener?.("abort", () => reject(new DOMException("Aborted", "AbortError")));
            }),
        }),
      (err) => err?.category === "UPLOAD_TIMEOUT" && err?.statusCode === 408
    );

    const cancelAc = new AbortController();
    cancelAc.abort();
    await assert.rejects(
      () =>
        executeDirectUploadGrant({
          file: new Blob([jpgBytes], { type: "image/jpeg" }),
          grant: sampleGrant,
          signal: cancelAc.signal,
        }),
      (err) => err?.code === "UPLOAD_CANCELLED"
    );
  } finally {
    if (origXhr === undefined) delete globalThis.XMLHttpRequest;
    else globalThis.XMLHttpRequest = origXhr;
  }

  // 4. MockSaasRepository batch tests: 1, 5, 10 photos, and 10 photos + 1 audio track (with bounded concurrency <= 2)
  const repo = new MockSaasRepository();
  const svc = new SaasService(repo, { adminSecret: ADMIN_SECRET });
  const created = await svc.adminCreateLicense({ customerName: "Batch Test", maxGenerations: 10 });
  const urlTok = decodeURIComponent(created.license.customerPath.split("/").pop());
  const act = await svc.activateLicense({ licenseCode: created.license.accessCode, urlToken: urlTok });
  assert.equal(act.ok, true);
  const sessionToken = act.sessionToken;

  const batchCases = [
    { label: "1 photo", photos: 1, audio: false },
    { label: "5 photos", photos: 5, audio: false },
    { label: "10 photos", photos: 10, audio: false },
    { label: "10 photos + audio", photos: 10, audio: true },
  ];

  for (const bc of batchCases) {
    const manifest = [];
    const files = new Map();
    for (let i = 0; i < bc.photos; i += 1) {
      const slotKey = `photo-${String(i + 1).padStart(2, "0")}`;
      const f = new Blob([jpgBytes], { type: "image/jpeg" });
      manifest.push({ kind: "slot", slotIndex: i, fileName: `secret-photo-${i + 1}.jpg`, mimeType: "image/jpeg", size: f.size });
      files.set(slotKey, { file: f, bytes: Buffer.from(jpgBytes) });
    }
    if (bc.audio) {
      const mp3Buf = Buffer.alloc(1024, 0x22);
      mp3Buf[0] = 0x49; mp3Buf[1] = 0x44; mp3Buf[2] = 0x33;
      const af = new Blob([mp3Buf], { type: "audio/mpeg" });
      manifest.push({ kind: "music", fileName: "secret-song.mp3", mimeType: "audio/mpeg", size: af.size });
      files.set("background-music", { file: af, bytes: mp3Buf });
    }

    const begin = await svc.beginChunkedGeneration({
      sessionToken,
      payload: {
        personName: "Asha",
        partnerName: "Vikram",
        recipientGender: "female",
        cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
        mediaManifest: manifest,
      },
    });
    assert.equal(begin.ok, true, `${bc.label}: begin must succeed`);

    let inFlight = 0;
    let peakConcurrency = 0;
    const batchOut = await runDirectUploadBatch({
      grants: begin.uploadGrants,
      maxConcurrency: 8, // Requested higher concurrency, must be clamped to <= 2
      retryDelaysMs: [0],
      useXhr: false,
      getFileForGrant: (g) => files.get(g.slotKey)?.file || null,
      executeGrantImpl: async ({ file, grant }) => {
        inFlight += 1;
        peakConcurrency = Math.max(peakConcurrency, inFlight);
        await new Promise((r) => setTimeout(r, 4));
        try {
          await repo.acceptDirectLocalUpload({
            uploadToken: grant.token,
            licenseId: created.license.id,
            websiteId: begin.websiteId,
            bytes: files.get(grant.slotKey).bytes,
            mimeType: grant.contentType,
          });
          return { ok: true, protocol: grant.prefersTus ? "tus" : "signed-put-xhr", bytesUploaded: file.size };
        } finally {
          inFlight -= 1;
        }
      },
    });
    assert.ok(peakConcurrency <= 2, `${bc.label}: concurrency exceeded max 2 (peak=${peakConcurrency})`);
    assert.equal(batchOut.length, begin.uploadGrants.length);

    const directUploads = batchOut.map(({ grant }) => ({
      kind: grant.kind,
      slotIndex: grant.slotIndex,
      slotKey: grant.slotKey,
      storagePath: grant.storagePath,
      fileName: grant.fileName,
      mimeType: grant.contentType,
      byteSize: files.get(grant.slotKey).bytes.length,
      title: grant.title,
      uploadTicket: grant.uploadTicket,
    }));
    const commit = await svc.commitChunkedGeneration({
      sessionToken,
      websiteId: begin.websiteId,
      payload: {
        personName: "Asha",
        partnerName: "Vikram",
        recipientGender: "female",
        cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
      },
      directUploads,
    });
    assert.equal(commit.ok, true, `${bc.label}: commit must succeed`);
  }

  // 5. Failure on photo #7 out of 10 triggers safe categorized error (zero secrets/filenames/paths) + atomic single credit rollback
  const creditsBeforeFail = (await repo.findLicenseById(created.license.id)).generationsUsed;
  const manifest10 = Array.from({ length: 10 }, (_, i) => ({
    kind: "slot",
    slotIndex: i,
    fileName: `secret-family-shot-${i + 1}.jpg`,
    mimeType: "image/jpeg",
    size: jpgBytes.byteLength,
  }));
  const beginFail7 = await svc.beginChunkedGeneration({
    sessionToken,
    payload: {
      personName: "Asha",
      partnerName: "Vikram",
      recipientGender: "female",
      cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
      mediaManifest: manifest10,
    },
  });
  assert.equal(beginFail7.ok, true);
  assert.equal((await repo.findLicenseById(created.license.id)).generationsUsed, creditsBeforeFail + 1);

  let fail7Err = null;
  try {
    await runDirectUploadBatch({
      grants: beginFail7.uploadGrants,
      maxConcurrency: 2,
      retryDelaysMs: [0],
      useXhr: false,
      getFileForGrant: () => new Blob([jpgBytes], { type: "image/jpeg" }),
      executeGrantImpl: async ({ grant }) => {
        if (grant.slotIndex === 6) {
          throw Object.assign(
            new Error(
              `Upload to customer-media/${created.license.id}/${beginFail7.websiteId}/photo-07.jpg?token=JWT_SECRET_SHOULD_REDACT failed for secret-family-shot-7.jpg`
            ),
            { category: "UPLOAD_NETWORK_FETCH" }
          );
        }
        return { ok: true, protocol: "signed-put-xhr", bytesUploaded: jpgBytes.byteLength };
      },
    });
  } catch (err) {
    fail7Err = err;
  }
  assert.ok(fail7Err, "Photo #7 failure must reject batch");
  assert.match(fail7Err.message, /Photo #7/);
  assert.match(fail7Err.message, /UPLOAD_NETWORK_FETCH/);
  assert.doesNotMatch(fail7Err.message, /secret-family-shot-7\.jpg/, "Error must never expose customer filename");
  assert.doesNotMatch(fail7Err.message, /JWT_SECRET_SHOULD_REDACT/, "Error must never expose signed tokens");
  assert.doesNotMatch(fail7Err.message, new RegExp(created.license.id), "Error must never expose private storage paths");

  const abort1 = await svc.abortChunkedGeneration({ sessionToken, websiteId: beginFail7.websiteId });
  const abort2 = await svc.abortChunkedGeneration({ sessionToken, websiteId: beginFail7.websiteId });
  assert.equal(abort1.rolledBack, true);
  assert.equal(abort2.rolledBack, false, "Duplicate abort must restore credit at most once");
  assert.equal((await repo.findLicenseById(created.license.id)).generationsUsed, creditsBeforeFail);
});

test("Server-side createSignedUploadUrl resilience: pooled fetch first attempt, 8000ms Vercel timeout, ETIMEDOUT retries & originalError unwrap, concurrency<=4 for 1/5/10/10+audio, path redaction, and explicit rollback errors", async () => {
  const { SupabaseSaasRepository } = await import("./saasRepository.js");
  const { SaasService } = await import("./saasService.js");

  const fakeAnonKey = "test_public_anon_key_12345678901234567890";
  const fakeServiceKey = "test_server_only_service_key_1234567890";
  const licId = "e0996fc1-a4db-484b-86a3-ae10294102c2";

  // 1. Attempt 0 uses pooled native fetch() (NOT forced node:https) even when idempotent=false
  const origGlobalFetch = globalThis.fetch;
  const origVercel = process.env.VERCEL;
  const origConsoleError = console.error;
  const capturedLogs = [];
  console.error = (...args) => capturedLogs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));

  try {
    process.env.VERCEL = "1";
    const nativeCalls = [];
    globalThis.fetch = async (url, init = {}) => {
      nativeCalls.push({ url: String(url), hasSignal: Boolean(init.signal) });
      return new Response(JSON.stringify({ ok: true }), { status: 200, headers: { "content-type": "application/json" } });
    };

    const nativeRepo = new SupabaseSaasRepository({
      supabaseUrl: "https://example.supabase.co",
      apiKey: fakeAnonKey,
      serviceRoleKey: fakeServiceKey,
    });
    const nonIdempRes = await nativeRepo._executeFetch("https://example.supabase.co/storage/v1/object/upload/sign/customer-media/a/b/p.jpg", { method: "POST" }, { idempotent: false });
    assert.equal(nonIdempRes.status, 200);
    assert.equal(nativeCalls.length, 1, "Attempt 1 must use pooled native fetch() instead of cold node:https");
    assert.equal(nativeCalls[0].hasSignal, true, "Vercel native fetch attempt must carry 8000ms AbortSignal timeout");
  } finally {
    globalThis.fetch = origGlobalFetch;
    if (origVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = origVercel;
    console.error = origConsoleError;
  }

  // 2. Multi-batch (1, 5, 10 photos & 10 photos + audio) with transient ETIMEDOUT retries, concurrency <= 4,
  //    StorageUnknownError.originalError unwrap, private storage path redaction, and non-swallowed rollback failure
  capturedLogs.length = 0;
  console.error = (...args) => capturedLogs.push(args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))).join(" "));

  try {
    let usedCredits = 0;
    let activeSignCalls = 0;
    let peakSignConcurrency = 0;
    let failSlot06Once = true;
    let failAllSignCalls = false;
    let failAbortRpc = false;
    let reserveCount = 0;
    let abortCalls = 0;
    const signCallCountsBySlot = new Map();

    const supaFetch = async (url, init = {}) => {
      const u = String(url);
      const parsed = new URL(u);
      const okJson = (p) => new Response(JSON.stringify(p), { status: 200, headers: { "content-type": "application/json" } });

      if (parsed.pathname.startsWith("/storage/v1/object/upload/sign/")) {
        const objPath = parsed.pathname.slice("/storage/v1/object/upload/sign/".length);
        const slotName = objPath.split("/").pop();
        signCallCountsBySlot.set(slotName, (signCallCountsBySlot.get(slotName) || 0) + 1);
        activeSignCalls += 1;
        peakSignConcurrency = Math.max(peakSignConcurrency, activeSignCalls);
        await new Promise((r) => setTimeout(r, 12));
        try {
          if (failAllSignCalls) {
            throw new TypeError("fetch failed", {
              cause: Object.assign(new Error("HTTPS request timed out after 8000ms"), { code: "ETIMEDOUT" }),
            });
          }
          if (failSlot06Once && slotName === "photo-06.jpg") {
            failSlot06Once = false;
            throw new TypeError("fetch failed", {
              cause: Object.assign(new Error("HTTPS request timed out after 8000ms"), { code: "ETIMEDOUT" }),
            });
          }
          return okJson({ url: `/storage/v1/object/upload/sign/${objPath}?token=tok-${slotName}` });
        } finally {
          activeSignCalls -= 1;
        }
      }

      if (u.includes("saas_validate_session")) {
        return okJson([{
          valid: true,
          license_id: licId,
          url_token_prefix: "tokA",
          code_prefix: "BDAY-****",
          customer_label: "Customer A",
          activation_status: "active",
          max_generations: 10,
          generations_used: usedCredits,
          device_label: "Mobile",
          websites: [],
        }]);
      }
      if (u.includes("saas_reserve_generation_slot")) {
        reserveCount += 1;
        usedCredits += 1;
        return okJson([{ ok: true, error_code: "RESERVED", generation_number: usedCredits, max_generations: 10, generations_used: usedCredits, generations_remaining: 10 - usedCredits }]);
      }
      if (u.includes("saas_abort_generation")) {
        abortCalls += 1;
        if (failAbortRpc) {
          return new Response(JSON.stringify({ code: "57014", message: "Abort RPC connection drop" }), {
            status: 500,
            headers: { "content-type": "application/json" },
          });
        }
        usedCredits = Math.max(0, usedCredits - 1);
        return okJson([{ rolled_back: true, generations_used: usedCredits, generations_remaining: 10 - usedCredits }]);
      }
      return okJson({});
    };

    const repo = new SupabaseSaasRepository({
      supabaseUrl: "https://example.supabase.co",
      apiKey: fakeAnonKey,
      serviceRoleKey: fakeServiceKey,
      fetchImpl: supaFetch,
    });
    const svc = new SaasService(repo, { adminSecret: ADMIN_SECRET });

    for (const sc of [
      { label: "1 photo", photos: 1, audio: false },
      { label: "5 photos", photos: 5, audio: false },
      { label: "10 photos (with photo-06 ETIMEDOUT retry)", photos: 10, audio: false },
      { label: "10 photos + audio", photos: 10, audio: true },
    ]) {
      const manifest = Array.from({ length: sc.photos }, (_, i) => ({
        kind: "slot",
        slotIndex: i,
        fileName: `pic-${i + 1}.jpg`,
        mimeType: "image/jpeg",
        size: 120_000,
      }));
      if (sc.audio) {
        manifest.push({ kind: "music", fileName: "song.mp3", mimeType: "audio/mpeg", size: 5 * 1024 * 1024 });
      }
      const begin = await svc.beginChunkedGeneration({
        sessionToken: "valid-sess-token",
        payload: {
          personName: "Meera",
          partnerName: "Dev",
          recipientGender: "female",
          cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
          mediaManifest: manifest,
        },
      });
      assert.equal(begin.ok, true, `${sc.label}: transient ETIMEDOUT retry must succeed`);
      assert.equal(begin.uploadGrants.length, manifest.length);
      for (const g of begin.uploadGrants) {
        assert.match(g.tusEndpoint, /\/storage\/v1\/upload\/resumable\/sign$/);
        assert.match(g.signedUrl, /\/storage\/v1\/object\/upload\/sign\/customer-media\//);
        assert.ok(g.token && g.uploadTicket);
      }
    }

    assert.equal(reserveCount, 4, "4 beginChunkedGeneration runs reserve exactly 4 times despite photo-06 retry");
    assert.equal(usedCredits, 4);
    assert.equal(signCallCountsBySlot.get("photo-06.jpg"), 3, "photo-06 retried after transient ETIMEDOUT (1 fail + 1 retry in 10-photo + 1 run in 10+audio)");
    assert.ok(peakSignConcurrency <= 4, `Signed URL concurrency must be <= 4, got ${peakSignConcurrency}`);
    assert.ok(peakSignConcurrency >= 2, `10-photo signing should parallelize cleanly (peak=${peakSignConcurrency})`);

    // Logs emitted during photo-06 retry must NEVER contain raw licenseId UUID paths
    const combinedLogs = capturedLogs.join("\n");
    assert.doesNotMatch(combinedLogs, new RegExp(licId), "Transport/storage logs must redact private licenseId storage paths");
    assert.match(combinedLogs, /ETIMEDOUT/);

    // 3. Exhausted retries unwrap StorageUnknownError.originalError -> ETIMEDOUT + 504 + atomic credit rollback
    failAllSignCalls = true;
    const creditsBeforeTimeout = usedCredits;
    const failedBegin = await svc.beginChunkedGeneration({
      sessionToken: "valid-sess-token",
      payload: {
        personName: "Meera",
        partnerName: "Dev",
        recipientGender: "female",
        cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
        mediaManifest: [{ kind: "slot", slotIndex: 0, fileName: "shot.jpg", mimeType: "image/jpeg", size: 120_000 }],
      },
    });
    assert.equal(failedBegin.ok, false);
    assert.equal(failedBegin.status, 504);
    assert.equal(failedBegin.code, "UPLOAD_AUTH_FAILED");
    assert.equal(failedBegin.rolledBack, true);
    assert.equal(usedCredits, creditsBeforeTimeout, "Credit must be restored atomically when signing fails");
    assert.match(failedBegin.errors[0], /ETIMEDOUT/, "StorageUnknownError.originalError cause must surface cleanly");
    assert.equal(abortCalls, 1);

    // 4. If rollback itself fails, never swallow silently or lie with rolledBack=true
    failAbortRpc = true;
    const failedRollback = await svc.beginChunkedGeneration({
      sessionToken: "valid-sess-token",
      payload: {
        personName: "Meera",
        partnerName: "Dev",
        recipientGender: "female",
        cards: [{ heading: "H1", message: "M1" }, { heading: "H2", message: "M2" }],
        mediaManifest: [{ kind: "slot", slotIndex: 0, fileName: "shot.jpg", mimeType: "image/jpeg", size: 120_000 }],
      },
    });
    assert.equal(failedRollback.ok, false);
    assert.equal(failedRollback.rolledBack, false);
    assert.match(failedRollback.rollbackError || "", /Generation rollback failed/i);
    assert.match(failedRollback.errors[0], /Automatic credit rollback could not be confirmed/i);
    assert.match(capturedLogs.join("\n"), /\[supabase:rollback\]|\[saas:rollback\]/);
  } finally {
    console.error = origConsoleError;
  }
});
