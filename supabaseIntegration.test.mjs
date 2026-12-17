import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SupabaseCustomerRepository, buildStorageObjectPath, isSupabaseConfigured } from "./supabaseRepository.js";
import { CustomizationService } from "./customizationService.js";
import { createRequestHandler } from "./serve.mjs";
import { clearRateLimitsForTest, getCustomizationService, resetCachedServiceForTest } from "./repositoryFactory.js";
import customersHandler from "./api/customers.js";
import editHandler from "./api/edit.js";
import publicSiteHandler from "./api/public-site.js";
import mediaAssetHandler from "./api/media-asset.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const TINY_PNG_DATA_URL =
  "data:image/png;base64," +
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString("base64");
const TINY_JPG_DATA_URL =
  "data:image/jpeg;base64," +
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString("base64");
const TINY_MP3_DATA_URL =
  "data:audio/mpeg;base64," +
  Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x54, 0x41, 0x47, 0x31, 0x32, 0x33]).toString("base64");

function createSimulatedRlsSupabaseFetch({ expectedAnonKey }) {
  const tableRows = [];
  const storageObjects = new Map();
  const recordedCalls = [];

  const getHeader = (hdrs, target) => {
    if (!hdrs) return "";
    if (typeof hdrs.get === "function") return hdrs.get(target) || "";
    const lower = target.toLowerCase();
    for (const [k, v] of Object.entries(hdrs)) {
      if (k.toLowerCase() === lower) return String(v || "");
    }
    return "";
  };

  const mockFetch = async (url, init = {}) => {
    const reqUrl = new URL(String(url));
    const method = (init.method || "GET").toUpperCase();
    const apiKey = getHeader(init.headers, "apikey");
    const authHeader = getHeader(init.headers, "authorization");
    const tokenHashHeader = getHeader(init.headers, "x-edit-token-hash");
    recordedCalls.push({ method, pathname: reqUrl.pathname, search: reqUrl.search, tokenHashHeader });

    if (apiKey !== expectedAnonKey || !authHeader.startsWith("Bearer ")) {
      return new Response(JSON.stringify({ message: "Invalid API key" }), { status: 401 });
    }

    // RLS blocks direct unauthenticated table reads/writes on birthday_sites
    if (reqUrl.pathname === "/rest/v1/birthday_sites") {
      return new Response(JSON.stringify({ message: "new row violates row-level security policy" }), { status: 403 });
    }

    // SECURITY DEFINER RPC functions
    if (reqUrl.pathname === "/rest/v1/rpc/create_birthday_site" && method === "POST") {
      const { p_slug, p_edit_token_hash, p_customer_config } = JSON.parse(init.body);
      if (tableRows.some((r) => r.slug === p_slug)) {
        return new Response(JSON.stringify({ message: "duplicate key value violates unique constraint" }), { status: 409 });
      }
      const row = {
        id: crypto.randomUUID(),
        slug: p_slug,
        edit_token_hash: p_edit_token_hash,
        customer_config: p_customer_config,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      };
      tableRows.push(row);
      const { edit_token_hash: _drop, ...safeRow } = row;
      return new Response(JSON.stringify([safeRow]), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (reqUrl.pathname === "/rest/v1/rpc/get_public_birthday_site" && method === "POST") {
      const { p_slug } = JSON.parse(init.body);
      const row = tableRows.find((r) => r.slug === p_slug);
      if (!row) return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      const { edit_token_hash: _drop, ...safeRow } = row;
      return new Response(JSON.stringify([safeRow]), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (reqUrl.pathname === "/rest/v1/rpc/verify_birthday_site_edit" && method === "POST") {
      const { p_token_hash, p_slug } = JSON.parse(init.body);
      const row = tableRows.find((r) => r.edit_token_hash === p_token_hash && (!p_slug || r.slug === p_slug));
      if (!row) return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      const { edit_token_hash: _drop, ...safeRow } = row;
      return new Response(JSON.stringify([safeRow]), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    if (reqUrl.pathname === "/rest/v1/rpc/update_birthday_site" && method === "POST") {
      const { p_id, p_token_hash, p_new_slug, p_customer_config } = JSON.parse(init.body);
      const row = tableRows.find((r) => r.id === p_id && r.edit_token_hash === p_token_hash);
      if (!row) return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      row.slug = p_new_slug;
      row.customer_config = p_customer_config;
      row.updated_at = new Date().toISOString();
      const { edit_token_hash: _drop, ...safeRow } = row;
      return new Response(JSON.stringify([safeRow]), { status: 200, headers: { "Content-Type": "application/json" } });
    }

    // Storage RLS simulation for `birthday-media`
    if (reqUrl.pathname.startsWith("/storage/v1/object/")) {
      const rest = reqUrl.pathname.slice("/storage/v1/object/".length);
      if (method === "DELETE" && rest === "birthday-media") {
        const parsed = JSON.parse(init.body);
        const prefixes = parsed.prefixes || [];
        for (const p of prefixes) {
          const slugSeg = String(p).split("/")[0];
          const owner = tableRows.find((r) => r.slug === slugSeg && r.edit_token_hash === tokenHashHeader);
          if (!owner) {
            return new Response(JSON.stringify({ message: "new row violates storage row-level security policy" }), {
              status: 403,
            });
          }
          storageObjects.delete(`birthday-media/${p}`);
        }
        return new Response(JSON.stringify([]), { status: 200, headers: { "Content-Type": "application/json" } });
      }

      if (method === "POST" || method === "PUT") {
        const parts = rest.split("/");
        const slugSeg = parts[1];
        const category = parts[2];
        const owner = tableRows.find((r) => r.slug === slugSeg && r.edit_token_hash === tokenHashHeader);
        if (!owner || !["photos", "portrait", "audio", "media"].includes(category)) {
          return new Response(JSON.stringify({ message: "new row violates storage row-level security policy" }), {
            status: 403,
          });
        }
        let bodyBytes;
        if (init.body && typeof init.body.arrayBuffer === "function") {
          bodyBytes = Buffer.from(await init.body.arrayBuffer());
        } else if (init.body && typeof init.body.getReader === "function") {
          bodyBytes = Buffer.from(await new Response(init.body).arrayBuffer());
        } else {
          bodyBytes = Buffer.from(init.body || "");
        }
        storageObjects.set(rest, {
          bytes: bodyBytes,
          contentType: getHeader(init.headers, "content-type") || "application/octet-stream",
        });
        return new Response(JSON.stringify({ Key: rest, Id: rest }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }

      if (method === "GET") {
        const cleanRest = rest.replace(/^authenticated\//, "");
        const parts = cleanRest.split("/");
        const slugSeg = parts[1];
        const ownerExists = tableRows.some((r) => r.slug === slugSeg);
        const item = ownerExists ? storageObjects.get(cleanRest) : null;
        if (!item) return new Response(JSON.stringify({ message: "Object not found" }), { status: 404 });
        return new Response(item.bytes, {
          status: 200,
          headers: { "Content-Type": item.contentType },
        });
      }
    }

    return new Response("Unhandled: " + method + " " + reqUrl.pathname, { status: 404 });
  };

  return { mockFetch, tableRows, storageObjects, recordedCalls };
}

async function callHandler(handler, method, url, body = null, headers = {}) {
  let statusCode = 0;
  let resHeaders = {};
  let resBody = null;
  await handler(
    { method, url, headers: { host: "kayalsujan143.vercel.app", ...headers }, body },
    {
      writeHead(code, hdrs = {}) {
        statusCode = code;
        resHeaders = hdrs;
      },
      end(data) {
        resBody = data;
      },
    }
  );
  return { statusCode, headers: resHeaders, body: resBody };
}

test("Supabase works with ONLY SUPABASE_URL + SUPABASE_ANON_KEY, @supabase/supabase-js, and strict RLS storage isolation", async () => {
  const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test-anon-key-only-payload-123456";
  assert.equal(isSupabaseConfigured({ SUPABASE_URL: "https://testqdlanedanlvgaaye.supabase.co", SUPABASE_ANON_KEY: ANON_KEY }), true);
  assert.equal(isSupabaseConfigured({ SUPABASE_URL: "https://testqdlanedanlvgaaye.supabase.co" }), false);

  const { mockFetch, tableRows, storageObjects } = createSimulatedRlsSupabaseFetch({
    expectedAnonKey: ANON_KEY,
  });

  const repo = new SupabaseCustomerRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    anonKey: ANON_KEY,
    bucketName: "birthday-media",
    fetchImpl: mockFetch,
  });
  const service = new CustomizationService(repo);
  const handler = createRequestHandler(service);

  const all10 = Array.from({ length: 10 }, (_, idx) => ({
    slotIndex: idx,
    action: "set",
    fileName: `photo-${idx + 1}.png`,
    data: TINY_PNG_DATA_URL,
  }));

  // Create Customer A with all 10 photos, portrait, music, theme, proposal
  const resA = await callHandler(handler, "POST", "/api/customers", {
    personName: "Priya",
    partnerName: "Arjun",
    cards: [
      { heading: "Happy Birthday Priya", message: "Priya wishes here", secondaryMessage: "Always", signature: "Arjun" },
      { heading: "You Are Special", message: "Priya card 2" },
    ],
    cardTheme: { primaryColor: "#4f1323" },
    photos: all10,
    portrait: { action: "set", fileName: "priya-portrait.jpg", data: TINY_JPG_DATA_URL },
    music: { action: "set", fileName: "priya-music.mp3", data: TINY_MP3_DATA_URL },
  });

  // Create Customer B
  const resB = await callHandler(handler, "POST", "/api/customers", {
    personName: "Deepa",
    partnerName: "Karthik",
    cards: [
      { heading: "Happy Birthday Deepa", message: "Deepa card 1" },
      { heading: "Dear Deepa", message: "Deepa card 2" },
    ],
    cardTheme: { primaryColor: "#0f2d4f" },
    photos: [{ slotIndex: 0, action: "set", fileName: "deepa-01.jpg", data: TINY_JPG_DATA_URL }],
  });

  assert.equal(resA.statusCode, 201);
  assert.equal(resB.statusCode, 201);

  const createdA = JSON.parse(resA.body);
  const createdB = JSON.parse(resB.body);

  assert.equal(tableRows.length, 2);
  assert.equal(createdA.publicUrl, `/site/${createdA.publicSlug}`);
  assert.equal(createdA.secretEditUrl, `/edit/${createdA.publicSlug}?token=${createdA.secretEditToken}`);
  assert.notEqual(createdA.publicSlug, createdB.publicSlug);

  // Raw token never stored in DB — only 64-char SHA-256 hash
  assert.notEqual(tableRows[0].edit_token_hash, createdA.secretEditToken);
  assert.equal(tableRows[0].edit_token_hash.length, 64);

  // Confirm Supabase Storage objects use structured per-customer paths `{slug}/photos/`, `{slug}/portrait/`, `{slug}/audio/`
  assert.equal(buildStorageObjectPath(createdA.publicSlug, "photo-01"), `${createdA.publicSlug}/photos/photo-01`);
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/photos/photo-01`));
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/photos/photo-10`));
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/portrait/portrait-artwork`));
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/audio/background-music`));
  assert.ok(storageObjects.has(`birthday-media/${createdB.publicSlug}/photos/photo-01`));

  // Cross-customer Storage RLS test: Customer B's hash CANNOT overwrite Customer A's Storage folder!
  await assert.rejects(
    () =>
      repo.saveCustomerMedia({
        slug: createdA.publicSlug,
        assetKey: "photo-01",
        bytes: Buffer.from([1, 2, 3]),
        mimeType: "image/png",
        fileName: "hijack.png",
        editTokenHash: tableRows[1].edit_token_hash,
      }),
    /row-level security/
  );

  // Public lookup loads Customer A & B cleanly with zero edit_token_hash
  const pubGetA = await callHandler(handler, "GET", `/api/public/sites/${createdA.publicSlug}`);
  const pubGetB = await callHandler(handler, "GET", `/api/public/sites/${createdB.publicSlug}`);
  assert.equal(pubGetA.statusCode, 200);
  assert.equal(pubGetB.statusCode, 200);
  assert.equal(JSON.parse(pubGetA.body).personName, "Priya");
  assert.equal(JSON.parse(pubGetB.body).personName, "Deepa");
  assert.equal(JSON.parse(pubGetA.body).editTokenHash, undefined);

  // Media routes serve Customer A's photo (200) & audio (206 byte range)
  const mediaResA = await callHandler(handler, "GET", createdA.publicData.photos[0].url);
  assert.equal(mediaResA.statusCode, 200);
  assert.equal(mediaResA.headers["Content-Type"], "image/png");

  const audioResA = await callHandler(handler, "GET", createdA.publicData.music.url, null, { range: "bytes=0-3" });
  assert.equal(audioResA.statusCode, 206);

  // Invalid / cross-customer edit tokens rejected
  const badTokenRes = await callHandler(handler, "GET", `/api/edit?slug=${createdA.publicSlug}&token=not-a-valid-token`);
  assert.equal(badTokenRes.statusCode, 401);

  const crossCustomerRes = await callHandler(
    handler,
    "PUT",
    `/api/edit?slug=${createdB.publicSlug}&token=${createdA.secretEditToken}`,
    { personName: "Hacked" }
  );
  assert.equal(crossCustomerRes.statusCode, 401);

  // Owner edit updates text & removes photo-02 from Storage cleanly while leaving Customer B intact
  const editResA = await callHandler(
    handler,
    "PUT",
    `/api/edit?slug=${createdA.publicSlug}&token=${createdA.secretEditToken}`,
    {
      personName: "Priya Nair",
      cardTheme: { primaryColor: "#14161c" },
      photos: [{ slotIndex: 1, action: "remove" }],
    }
  );
  assert.equal(editResA.statusCode, 200);
  assert.equal(JSON.parse(editResA.body).publicData.personName, "Priya Nair");
  assert.equal(storageObjects.has(`birthday-media/${createdA.publicSlug}/photos/photo-02`), false);
  assert.equal(JSON.parse((await callHandler(handler, "GET", `/api/public/sites/${createdB.publicSlug}`)).body).personName, "Deepa");
});

test("Clean /website/{slug}, /customer/{token}/studio, /site/{slug}, and /edit/{slug} routes and relative assets serve HTTP 200", async () => {
  const handler = createRequestHandler();
  const routes = [
    "/website/kayal-1234",
    "/website/styles.css",
    "/website/emerald-heart.png",
    "/website/main.js",
    "/website/kayal-1234/world.html",
    "/website/kayal-1234/world.css",
    "/website/kayal-1234/worldMain.js",
    "/website/kayal-1234/three.module.js",
    "/customer/token12345678",
    "/customer/token12345678/studio",
    "/customer/studio.css",
    "/customer/studio.js",
    "/site/kayal-1234",
    "/site/styles.css",
    "/site/emerald-heart.png",
    "/site/main.js",
    "/site/kayal-1234/world.html",
    "/site/kayal-1234/world.css",
    "/site/kayal-1234/worldMain.js",
    "/site/kayal-1234/three.module.js",
    "/edit/kayal-1234",
    "/edit/studio.css",
    "/edit/studio.js",
  ];
  for (const route of routes) {
    const res = await callHandler(handler, "GET", route);
    assert.equal(res.statusCode, 200, `Expected HTTP 200 for rewritten route ${route}`);
  }
});

test("Zero service role keys or database internals appear in frontend files or backend code", async () => {
  const frontendFiles = [
    "index.html",
    "admin.html",
    "adminAuthClient.js",
    "adminLogin.js",
    "admin.js",
    "customer.html",
    "customerVerify.js",
    "studio.html",
    "entry.html",
    "world.html",
    "main.js",
    "worldMain.js",
    "studio.js",
    "publicSiteLoader.js",
  ];
  for (const file of frontendFiles) {
    const content = await fs.readFile(path.join(__dirname, file), "utf8");
    assert.doesNotMatch(content, /SUPABASE_SERVICE_ROLE_KEY/);
    assert.doesNotMatch(content, /SUPABASE_ANON_KEY/);
    assert.doesNotMatch(content, /supabaseRepository/);
    assert.doesNotMatch(content, /edit_token_hash/);
  }
  const backendFiles = [
    "supabaseRepository.js",
    "repositoryFactory.js",
    ".env.example",
    "api/customers.js",
    "api/edit.js",
    "api/public-site.js",
    "api/media-asset.js",
  ];
  for (const file of backendFiles) {
    const content = await fs.readFile(path.join(__dirname, file), "utf8");
    assert.doesNotMatch(content, /SUPABASE_SERVICE_ROLE_KEY/, `${file} must not require SUPABASE_SERVICE_ROLE_KEY`);
  }
});

test("Flat api/ folder contains no nested subfolders and exposes clean Vercel rewrites", async () => {
  const apiEntries = await fs.readdir(path.join(__dirname, "api"), { withFileTypes: true });
  const nestedDirs = apiEntries.filter((e) => e.isDirectory()).map((e) => e.name);
  const apiFiles = apiEntries.filter((e) => e.isFile() && e.name.endsWith(".js")).map((e) => e.name);
  assert.deepEqual(nestedDirs, []);
  assert.ok(apiFiles.includes("customers.js"));
  assert.ok(apiFiles.includes("edit.js"));
  assert.ok(apiFiles.includes("public-site.js"));
  assert.ok(apiFiles.includes("media-asset.js"));

  const vercelRaw = await fs.readFile(path.join(__dirname, "vercel.json"), "utf8");
  const vercelCfg = JSON.parse(vercelRaw);
  assert.equal(vercelCfg.outputDirectory, undefined);
  assert.equal(vercelCfg.functions, undefined);
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/website/:slug/world.html" && r.destination === "/world.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/website/:slug" && r.destination === "/entry.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/customer/:token/studio" && r.destination === "/studio.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/customer/:token" && r.destination === "/customer.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/site/:slug/world.html" && r.destination === "/world.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/site/:slug" && r.destination === "/entry.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.destination.includes("/api/public-site?slug=:slug")));
  assert.ok(vercelCfg.rewrites.some((r) => r.destination.includes("/api/media-asset?slug=:slug&assetKey=:assetKey")));
  for (const rule of [...vercelCfg.rewrites, ...vercelCfg.headers]) {
    assert.doesNotMatch(rule.source, /(?:^|\/)\[\^/);
    assert.doesNotMatch(rule.source, /studio\\\./);
    assert.doesNotMatch(rule.source, /\(\?:/);
  }
});

test("Vercel Serverless handlers return 503 without env, throttle brute-force edit tokens, and support direct execution", async () => {
  clearRateLimitsForTest();
  assert.throws(
    () => getCustomizationService({ env: { VERCEL: "1" } }),
    (err) => err && err.statusCode === 503 && /SUPABASE_ANON_KEY/.test(err.publicMessage)
  );

  const runApi = async (fn, req) => {
    let statusCode = 0;
    let headers = {};
    let body = null;
    await fn(req, {
      writeHead(c, h = {}) {
        statusCode = c;
        headers = h;
      },
      end(d) {
        body = d;
      },
    });
    return { statusCode, headers, body };
  };

  // Missing Supabase env in serverless runtime -> HTTP 503
  const origVercel = process.env.VERCEL;
  const origUrl = process.env.SUPABASE_URL;
  const origAnon = process.env.SUPABASE_ANON_KEY;
  try {
    process.env.VERCEL = "1";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_ANON_KEY;
    const missingEnvRes = await runApi(customersHandler, {
      method: "POST",
      url: "/api/customers",
      headers: {},
      body: { personName: "Test" },
    });
    assert.equal(missingEnvRes.statusCode, 503);
    assert.match(JSON.parse(missingEnvRes.body).errors[0], /SUPABASE_ANON_KEY/);
  } finally {
    if (origVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = origVercel;
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    if (origAnon !== undefined) process.env.SUPABASE_ANON_KEY = origAnon;
  }

  // Force deterministic local Mock repository for serverless unit handler checks
  const prevUrl = process.env.SUPABASE_URL;
  const prevAnon = process.env.SUPABASE_ANON_KEY;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_ANON_KEY;
  resetCachedServiceForTest();
  try {
    // Brute-force invalid edit token attempts hit HTTP 429 rate limit
    clearRateLimitsForTest();
    for (let i = 0; i < 15; i += 1) {
      const r = await runApi(editHandler, {
        method: "GET",
        url: "/api/edit?token=wrong-token-guess",
        headers: { "x-forwarded-for": "198.51.100.42" },
      });
      assert.equal(r.statusCode, 401);
    }
    const throttled = await runApi(editHandler, {
      method: "GET",
      url: "/api/edit?token=wrong-token-guess",
      headers: { "x-forwarded-for": "198.51.100.42" },
    });
    assert.equal(throttled.statusCode, 429);
    clearRateLimitsForTest();

    // Direct handler lifecycle via secret edit token without login
    const createRes = await runApi(customersHandler, {
      method: "POST",
      url: "/api/customers",
      headers: {},
      body: {
        personName: "VercelUser",
        partnerName: "Creator",
        cards: [
          { heading: "Wish Heading", message: "Happy Birthday!" },
          { heading: "You Heading", message: "You shine!" },
        ],
        photos: [{ slotIndex: 0, action: "set", fileName: "v.png", data: TINY_PNG_DATA_URL }],
      },
    });
    assert.equal(createRes.statusCode, 201);
    const created = JSON.parse(createRes.body);

    const pubRes = await runApi(publicSiteHandler, {
      method: "GET",
      url: `/api/public-site?slug=${created.publicSlug}`,
      query: { slug: created.publicSlug },
      headers: {},
    });
    assert.equal(pubRes.statusCode, 200);
    assert.equal(JSON.parse(pubRes.body).personName, "VercelUser");

    const editRes = await runApi(editHandler, {
      method: "GET",
      url: `/api/edit?token=${created.secretEditToken}&slug=${created.publicSlug}`,
      query: { token: created.secretEditToken, slug: created.publicSlug },
      headers: {},
    });
    assert.equal(editRes.statusCode, 200);

    const mediaRes = await runApi(mediaAssetHandler, {
      method: "GET",
      url: `/api/media-asset?slug=${created.publicSlug}&assetKey=photo-01`,
      query: { slug: created.publicSlug, assetKey: "photo-01" },
      headers: {},
    });
    assert.equal(mediaRes.statusCode, 200);
  } finally {
    if (prevUrl === undefined) delete process.env.SUPABASE_URL;
    else process.env.SUPABASE_URL = prevUrl;
    if (prevAnon === undefined) delete process.env.SUPABASE_ANON_KEY;
    else process.env.SUPABASE_ANON_KEY = prevAnon;
    resetCachedServiceForTest();
  }
});

test("Database RPC failures and Storage RLS failures propagate real diagnostic errors cleanly without fake success", async () => {
  const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test-anon-key-only-payload-123456";
  const missingSqlFetch = async (url) => {
    const u = new URL(String(url));
    if (u.pathname.startsWith("/rest/v1/rpc/")) {
      return new Response(
        JSON.stringify({ code: "PGRST202", message: "Could not find the function public.get_public_birthday_site in the schema cache" }),
        { status: 404, headers: { "Content-Type": "application/json" } }
      );
    }
    return new Response(JSON.stringify({ message: "Not found" }), { status: 404 });
  };

  const repo = new SupabaseCustomerRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    anonKey: ANON_KEY,
    fetchImpl: missingSqlFetch,
  });

  await assert.rejects(
    () => repo.findRecordByPublicSlugOrId("test-slug"),
    (err) => err && /Run supabase-setup\.sql/.test(err.publicMessage)
  );
  await assert.rejects(
    () => repo.createCustomerRecord({ publicSlug: "a-1", editTokenHash: "b".repeat(64), personName: "A" }),
    (err) => err && /Supabase insert failed/.test(err.publicMessage) && /Run supabase-setup\.sql/.test(err.publicMessage)
  );
});

test("Secret edit token single-SHA256 hash, slug rejection, boolean-RPC mismatch detection, and full edit reload cycle", async () => {
  const ANON_KEY = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.test-anon-key-only-payload-123456";
  const { mockFetch, tableRows } = createSimulatedRlsSupabaseFetch({ expectedAnonKey: ANON_KEY });
  const repo = new SupabaseCustomerRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    anonKey: ANON_KEY,
    fetchImpl: mockFetch,
  });
  const service = new CustomizationService(repo);
  const handler = createRequestHandler(service);

  // 1. Create fresh customer website
  const createRes = await callHandler(handler, "POST", "/api/customers", {
    personName: "Ananya",
    partnerName: "Karthik",
    cards: [
      { heading: "Day One", message: "Happy Birthday!" },
      { heading: "Always", message: "Shine bright." },
    ],
  });
  assert.equal(createRes.statusCode, 201);
  const created = JSON.parse(createRes.body);
  assert.equal(created.ok, true);
  assert.match(created.secretEditUrl, new RegExp(`^/edit/${created.publicSlug}\\?token=${created.secretEditToken}$`));

  // 2. Database stores ONLY single SHA-256 hash of raw token (never raw token, never double-hashed)
  assert.equal(tableRows.length, 1);
  const expectedHash = crypto.createHash("sha256").update(created.secretEditToken, "utf8").digest("hex");
  assert.equal(tableRows[0].edit_token_hash, expectedHash);
  assert.notEqual(tableRows[0].edit_token_hash, created.secretEditToken);
  assert.equal(JSON.stringify(tableRows[0].customer_config).includes(created.secretEditToken), false);

  // 3. Extract token from secret edit URL & verify GET /api/edit loads record
  const parsedEditUrl = new URL(`http://127.0.0.1:4173${created.secretEditUrl}`);
  const extractedToken = parsedEditUrl.searchParams.get("token");
  const extractedSlug = parsedEditUrl.pathname.split("/").filter(Boolean)[1];
  assert.equal(extractedToken, created.secretEditToken);
  assert.equal(extractedSlug, created.publicSlug);

  const editGet = await callHandler(
    handler,
    "GET",
    `/api/edit?token=${encodeURIComponent(extractedToken)}&slug=${encodeURIComponent(extractedSlug)}`
  );
  assert.equal(editGet.statusCode, 200);
  assert.equal(JSON.parse(editGet.body).editableData.personName, "Ananya");

  // 4. Reject passing slug as token or wrong token
  const slugAsToken = await callHandler(
    handler,
    "PUT",
    `/api/edit?token=${encodeURIComponent(created.publicSlug)}&slug=${encodeURIComponent(created.publicSlug)}`,
    { personName: "BypassAttempt" }
  );
  assert.equal(slugAsToken.statusCode, 401);

  const wrongToken = await callHandler(
    handler,
    "PUT",
    `/api/edit?token=wrongtokenvalue_1234567890123456&slug=${encodeURIComponent(created.publicSlug)}`,
    { personName: "WrongAttempt" }
  );
  assert.equal(wrongToken.statusCode, 401);

  // 5. Save changes using real token & verify persistence after reload
  const saveRes = await callHandler(
    handler,
    "PUT",
    `/api/edit?token=${encodeURIComponent(extractedToken)}&slug=${encodeURIComponent(extractedSlug)}`,
    { personName: "Ananya Updated" }
  );
  assert.equal(saveRes.statusCode, 200);
  assert.equal(JSON.parse(saveRes.body).publicData.personName, "Ananya Updated");

  const reloadedPublic = await callHandler(handler, "GET", `/api/public/sites/${created.publicSlug}`);
  assert.equal(reloadedPublic.statusCode, 200);
  assert.equal(JSON.parse(reloadedPublic.body).personName, "Ananya Updated");

  // 6. Boolean-returning verify_birthday_site_edit mismatch surfaces diagnostic error rather than masking as invalid token
  const boolRepo = new SupabaseCustomerRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    anonKey: ANON_KEY,
    fetchImpl: async () => new Response(JSON.stringify(false), { status: 200, headers: { "Content-Type": "application/json" } }),
  });
  await assert.rejects(
    () => boolRepo.findRecordBySecretToken(extractedToken, extractedSlug),
    (err) => err && err.code === "SCHEMA_MISMATCH" && /boolean instead of the customer row/.test(err.publicMessage)
  );
});
