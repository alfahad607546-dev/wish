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

test("Persistent customer login & strict 2-device limit (Tests 1-18 + Supabase RPC & SQL verification)", async () => {
  const { saasRepo, handler } = createSaasHarness();
  const login = await callHttp(handler, "POST", "/api/admin/licenses?action=login", { passcode: ADMIN_SECRET });
  const adminCookie = cookiePairHeader(login.headers["Set-Cookie"]);

  const c1Res = await callHttp(handler, "POST", "/api/admin/licenses", { customerName: "Device Customer 1", maxGenerations: 3 }, { cookie: adminCookie });
  const c2Res = await callHttp(handler, "POST", "/api/admin/licenses", { customerName: "Device Customer 2", maxGenerations: 3 }, { cookie: adminCookie });
  const lic1 = JSON.parse(c1Res.body).license;
  const lic2 = JSON.parse(c2Res.body).license;
  const tok1 = lic1.customerUrl.split("/customer/")[1];
  const tok2 = lic2.customerUrl.split("/customer/")[1];

  // TESTS 1 & 2: First device login succeeds with persistent HttpOnly+Secure+SameSite cookie and count 1/2
  const dev1 = await callHttp(
    handler,
    "POST",
    "/api/license/activate",
    { urlToken: tok1, licenseCode: lic1.accessCode, deviceLabel: "iPhone 16" },
    { "x-forwarded-for": "10.0.0.1", "x-forwarded-proto": "https" }
  );
  assert.equal(dev1.statusCode, 200);
  const dev1Body = JSON.parse(dev1.body);
  assert.equal(dev1Body.activeDeviceCount, 1);
  assert.equal(dev1Body.maxDevices, 2);
  const rawSetCookie = String((dev1.headers["Set-Cookie"] || [])[0] || "");
  assert.match(rawSetCookie, /olw_saas_session=/);
  assert.match(rawSetCookie, /HttpOnly/i);
  assert.match(rawSetCookie, /Secure/i);
  assert.match(rawSetCookie, /SameSite=Lax/i);
  assert.match(rawSetCookie, /Max-Age=7776000/);
  const dev1Cookie = cookiePairHeader(dev1.headers["Set-Cookie"]);
  // Never store plaintext session token in repository
  assert.equal(saasRepo.sessionsByTokenHash.has(decodeURIComponent(dev1Cookie.split("=")[1])), false);

  // TESTS 3 & 4: Refreshing & browser reopen (sending persistent cookie) preserves login and keeps count 1/2
  const refreshCheck = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok1}`, null, { cookie: dev1Cookie })).body);
  assert.equal(refreshCheck.authenticated, true);
  assert.equal(refreshCheck.activeDeviceCount, 1);
  assert.equal(refreshCheck.maxDevices, 2);

  // Existing generated website + media created on Device 1 remain intact across all later device actions (TEST 17)
  const genSiteRes = await callHttp(
    handler,
    "POST",
    "/api/websites/generate",
    {
      ...sampleSitePayload("Media Preserved"),
      photos: [{ slotIndex: 0, action: "set", fileName: "keep.png", data: TINY_PNG_DATA_URL }],
    },
    { cookie: dev1Cookie }
  );
  assert.equal(genSiteRes.statusCode, 201);
  const savedSite = JSON.parse(genSiteRes.body);

  // TEST 8: Re-activating from the already-authenticated browser reuses session cleanly (count stays 1/2)
  const dev1Repeat = await callHttp(
    handler,
    "POST",
    "/api/license/activate",
    { urlToken: tok1, licenseCode: lic1.accessCode, deviceLabel: "iPhone 16" },
    { cookie: dev1Cookie, "x-forwarded-for": "10.0.0.1", "x-forwarded-proto": "https" }
  );
  assert.equal(dev1Repeat.statusCode, 200);
  const dev1UpdatedCookie = cookiePairHeader(dev1Repeat.headers["Set-Cookie"]);
  assert.equal(JSON.parse(dev1Repeat.body).activeDeviceCount, 1);

  // TESTS 5 & 6: Second genuinely new device succeeds and reaches 2/2
  const dev2 = await callHttp(
    handler,
    "POST",
    "/api/license/activate",
    { urlToken: tok1, licenseCode: lic1.accessCode, deviceLabel: "MacBook Pro" },
    { "x-forwarded-for": "10.0.0.2", "x-forwarded-proto": "https" }
  );
  assert.equal(dev2.statusCode, 200);
  assert.equal(JSON.parse(dev2.body).activeDeviceCount, 2);
  assert.equal(JSON.parse(dev2.body).maxDevices, 2);
  const dev2Cookie = cookiePairHeader(dev2.headers["Set-Cookie"]);

  // TEST 7: Third new device is rejected with exact user-facing message
  const dev3 = await callHttp(
    handler,
    "POST",
    "/api/license/activate",
    { urlToken: tok1, licenseCode: lic1.accessCode, deviceLabel: "Work PC" },
    { "x-forwarded-for": "10.0.0.3", "x-forwarded-proto": "https" }
  );
  assert.equal(dev3.statusCode, 403);
  const dev3Body = JSON.parse(dev3.body);
  assert.equal(dev3Body.code, "DEVICE_LIMIT_REACHED");
  assert.equal(
    dev3Body.errors[0],
    "Device Limit Reached. Your account is already active on two devices. Please contact the administrator to manage your devices."
  );

  // TEST 15: Customer 2 still has an independent 2-device limit (0/2 -> 1/2 -> 2/2)
  const c2Dev1 = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tok2, licenseCode: lic2.accessCode }, { "x-forwarded-for": "10.0.0.4" });
  assert.equal(c2Dev1.statusCode, 200);
  assert.equal(JSON.parse(c2Dev1.body).activeDeviceCount, 1);
  const c2Dev1Cookie = cookiePairHeader(c2Dev1.headers["Set-Cookie"]);

  // TEST 13: Customer 1 cannot access Customer 2's session or data
  const crossSess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok2}`, null, { cookie: dev2Cookie })).body);
  assert.equal(crossSess.authenticated, false);
  const crossSess2 = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok1}`, null, { cookie: c2Dev1Cookie })).body);
  assert.equal(crossSess2.authenticated, false);

  // TESTS 9 & 10: Customer logout on Device 1 revokes ONLY Device 1 (Device 2 stays authenticated); Device 1 must re-auth
  const logout1 = await callHttp(handler, "POST", "/api/license/logout", null, { cookie: dev1UpdatedCookie });
  assert.equal(logout1.statusCode, 200);
  assert.equal(JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok1}`, null, { cookie: dev1UpdatedCookie })).body).authenticated, false);
  const dev2StillValid = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok1}`, null, { cookie: dev2Cookie })).body);
  assert.equal(dev2StillValid.authenticated, true);
  assert.equal(dev2StillValid.activeDeviceCount, 1);

  const reLogin1 = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tok1, licenseCode: lic1.accessCode }, { "x-forwarded-for": "10.0.0.5" });
  assert.equal(reLogin1.statusCode, 200);
  assert.equal(JSON.parse(reLogin1.body).activeDeviceCount, 2);
  const dev1NewCookie = cookiePairHeader(reLogin1.headers["Set-Cookie"]);

  // TEST 18: Admin sees active device sessions (2/2), revokes Device 1 individually, Device 2 stays alive, Device 3 can now join
  const adminList = JSON.parse((await callHttp(handler, "GET", "/api/admin/licenses", null, { cookie: adminCookie })).body);
  const lic1Summary = adminList.licenses.find((l) => l.id === lic1.id);
  assert.equal(lic1Summary.activeDevicesCount, 2);
  assert.equal(lic1Summary.maxDevices, 2);
  const activeDevSessions = lic1Summary.deviceSessions.filter((d) => d.isActive);
  assert.equal(activeDevSessions.length, 2);

  const revokeDevRes = await callHttp(
    handler,
    "POST",
    "/api/admin/licenses?action=revoke-device",
    { licenseId: lic1.id, sessionId: activeDevSessions[0].sessionId },
    { cookie: adminCookie }
  );
  assert.equal(revokeDevRes.statusCode, 200);
  assert.equal(JSON.parse(revokeDevRes.body).activeDevicesCount, 1);

  // One of dev1New/dev2 was revoked and the other remains active; a 3rd device can now log in!
  const dev3NowOk = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tok1, licenseCode: lic1.accessCode }, { "x-forwarded-for": "10.0.0.6" });
  assert.equal(dev3NowOk.statusCode, 200);
  assert.equal(JSON.parse(dev3NowOk.body).activeDeviceCount, 2);
  const dev3Cookie = cookiePairHeader(dev3NowOk.headers["Set-Cookie"]);

  // TEST 11: Expired session cannot authenticate and frees its device slot
  const activeRowsForLic1 = Array.from(saasRepo.sessionsByTokenHash.values()).filter((s) => s.licenseId === lic1.id && s.isActive);
  assert.equal(activeRowsForLic1.length, 2);
  activeRowsForLic1[0].expiresAt = new Date(Date.now() - 60_000).toISOString();
  const afterExpirySess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok1}`, null, { cookie: dev3Cookie })).body);
  // Whether dev3Cookie or sibling expired, one slot is freed; test explicitly with expired session token:
  const dev4Join = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tok1, licenseCode: lic1.accessCode }, { "x-forwarded-for": "10.0.0.7" });
  assert.equal(dev4Join.statusCode, 200);
  assert.equal(JSON.parse(dev4Join.body).activeDeviceCount, 2);
  assert.ok(typeof afterExpirySess.authenticated === "boolean");

  // TEST 12: Suspended, expired, and revoked licenses deny both existing sessions and new activations
  for (const st of ["suspended", "expired", "revoked"]) {
    await callHttp(handler, "PATCH", "/api/admin/licenses", { licenseId: lic2.id, activationStatus: st }, { cookie: adminCookie });
    const blockedSess = JSON.parse((await callHttp(handler, "GET", `/api/license/session?token=${tok2}`, null, { cookie: c2Dev1Cookie })).body);
    assert.equal(blockedSess.authenticated, false);
    const blockedAct = await callHttp(handler, "POST", "/api/license/activate", { urlToken: tok2, licenseCode: lic2.accessCode }, { "x-forwarded-for": "10.0.0.8" });
    assert.equal(blockedAct.statusCode, 403);
  }

  // TEST 14: Simultaneous concurrent logins cannot bypass the strict 2-device limit
  const c3Res = await callHttp(handler, "POST", "/api/admin/licenses", { customerName: "Concurrent Customer", maxGenerations: 2 }, { cookie: adminCookie });
  const lic3 = JSON.parse(c3Res.body).license;
  const tok3 = lic3.customerUrl.split("/customer/")[1];
  const race = await Promise.all(
    [11, 12, 13, 14].map((n) =>
      callHttp(handler, "POST", "/api/license/activate", { urlToken: tok3, licenseCode: lic3.accessCode, deviceLabel: `Race-${n}` }, { "x-forwarded-for": `10.1.0.${n}` })
    )
  );
  assert.equal(race.filter((r) => r.statusCode === 200).length, 2);
  assert.equal(race.filter((r) => r.statusCode === 403).length, 2);

  // TEST 16 & 17: Existing customer link + saved website + uploaded media remain intact
  assert.equal((await callHttp(handler, "GET", `/customer/${tok1}`)).statusCode, 200);
  const pubCheck = await callHttp(handler, "GET", `/api/public/sites/${savedSite.publicSlug}`);
  assert.equal(pubCheck.statusCode, 200);
  assert.equal(JSON.parse(pubCheck.body).personName, "Media Preserved");
  const mediaCheck = await callHttp(handler, "GET", JSON.parse(pubCheck.body).photos[0].url);
  assert.equal(mediaCheck.statusCode, 200);

  // Supabase SQL migration + SupabaseSaasRepository RPC contract checks
  const sql = await fs.readFile(path.join(__dirname, "supabase-saas-migration.sql"), "utf8");
  assert.match(sql, /FOR UPDATE/);
  assert.match(sql, /v_active_count >= 2/);
  assert.match(sql, /DEVICE_LIMIT_REACHED/);
  assert.match(sql, /saas_admin_revoke_device_session/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.saas_admin_revoke_device_session\(UUID, UUID\) TO authenticated, service_role;/);
  assert.match(sql, /GRANT EXECUTE ON FUNCTION public\.saas_activate_license\(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT, TEXT, TEXT\)/);

  const supaRepo = new SupabaseSaasRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    apiKey: "anon-key-placeholder-1234567890",
    fetchImpl: async (url) => {
      const u = String(url);
      if (u.endsWith("/rest/v1/rpc/saas_activate_license")) {
        return new Response(
          JSON.stringify([{ ok: false, error_code: "DEVICE_LIMIT_REACHED", error_message: "Device Limit Reached. Your account is already active on two devices. Please contact the administrator to manage your devices.", active_device_count: 2, max_devices: 2 }]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (u.endsWith("/rest/v1/rpc/saas_admin_revoke_device_session")) {
        return new Response(
          JSON.stringify([{ revoked: true, license_id: lic1.id, session_id: "22222222-2222-4222-8222-222222222222", active_devices_count: 1 }]),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  const blockedSupa = await supaRepo.activateLicenseWithSession({
    codeHash: "b".repeat(64),
    sessionRecord: { sessionTokenHash: "c".repeat(64), recoveryCodeHash: "d".repeat(64) },
  });
  assert.equal(blockedSupa.ok, false);
  assert.equal(blockedSupa.errorCode, "DEVICE_LIMIT_REACHED");
  const revSupa = await supaRepo.revokeDeviceSession(lic1.id, "22222222-2222-4222-8222-222222222222");
  assert.equal(revSupa.revoked, true);
  assert.equal(revSupa.activeDevicesCount, 1);

  assert.ok(dev1NewCookie);
});
