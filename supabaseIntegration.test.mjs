import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { SupabaseCustomerRepository } from "./supabaseRepository.js";
import { CustomizationService } from "./customizationService.js";
import { createRequestHandler } from "./serve.mjs";
import { getCustomizationService } from "./repositoryFactory.js";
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

function createSimulatedSupabaseFetch({ expectedServiceRoleKey }) {
  const tableRows = [];
  const buckets = new Set();
  const storageObjects = new Map();
  const recordedCalls = [];

  const mockFetch = async (url, init = {}) => {
    const reqUrl = new URL(String(url));
    const method = (init.method || "GET").toUpperCase();
    const headers = init.headers || {};
    recordedCalls.push({ method, pathname: reqUrl.pathname, search: reqUrl.search, headers });

    // Enforce Supabase RLS / Service Role header check
    if (headers.apikey !== expectedServiceRoleKey || headers.Authorization !== `Bearer ${expectedServiceRoleKey}`) {
      return new Response(JSON.stringify({ message: "Invalid API key" }), { status: 401 });
    }

    // Storage Bucket API
    if (reqUrl.pathname.startsWith("/storage/v1/bucket/")) {
      const bucketId = decodeURIComponent(reqUrl.pathname.slice("/storage/v1/bucket/".length));
      if (!buckets.has(bucketId)) return new Response("Not Found", { status: 404 });
      return new Response(JSON.stringify({ id: bucketId, name: bucketId, public: false }), { status: 200 });
    }
    if (reqUrl.pathname === "/storage/v1/bucket" && method === "POST") {
      const parsed = JSON.parse(init.body);
      buckets.add(parsed.id);
      return new Response(JSON.stringify({ name: parsed.id }), { status: 200 });
    }

    // Storage Upload Object
    if (reqUrl.pathname.startsWith("/storage/v1/object/") && method === "POST") {
      const rest = reqUrl.pathname.slice("/storage/v1/object/".length);
      storageObjects.set(rest, {
        bytes: Buffer.from(init.body),
        contentType: headers["Content-Type"] || "application/octet-stream",
      });
      return new Response(JSON.stringify({ Key: rest }), { status: 200 });
    }

    // Storage Read Authenticated Object
    if (reqUrl.pathname.startsWith("/storage/v1/object/authenticated/") && method === "GET") {
      const rest = reqUrl.pathname.slice("/storage/v1/object/authenticated/".length);
      const item = storageObjects.get(rest);
      if (!item) return new Response("Object not found", { status: 404 });
      return new Response(item.bytes, {
        status: 200,
        headers: { "Content-Type": item.contentType },
      });
    }

    // Storage Delete Object
    if (reqUrl.pathname.startsWith("/storage/v1/object/") && method === "DELETE") {
      const bucket = reqUrl.pathname.slice("/storage/v1/object/".length);
      const parsed = JSON.parse(init.body);
      for (const prefix of parsed.prefixes || []) {
        storageObjects.delete(`${bucket}/${prefix}`);
      }
      return new Response("[]", { status: 200 });
    }

    // PostgREST Table: /rest/v1/birthday_sites
    if (reqUrl.pathname === "/rest/v1/birthday_sites") {
      if (method === "POST") {
        const body = JSON.parse(init.body);
        const row = {
          id: crypto.randomUUID(),
          slug: body.slug,
          edit_token_hash: body.edit_token_hash,
          customer_config: body.customer_config,
          created_at: body.created_at,
          updated_at: body.updated_at,
        };
        tableRows.push(row);
        return new Response(JSON.stringify([row]), { status: 201 });
      }

      const eqSlug = reqUrl.searchParams.get("slug")?.replace(/^eq\./, "") || null;
      const eqHash = reqUrl.searchParams.get("edit_token_hash")?.replace(/^eq\./, "") || null;
      const eqId = reqUrl.searchParams.get("id")?.replace(/^eq\./, "") || null;
      const selectParam = reqUrl.searchParams.get("select") || "*";

      const matches = tableRows.filter((r) => {
        if (eqSlug && r.slug !== eqSlug) return false;
        if (eqHash && r.edit_token_hash !== eqHash) return false;
        if (eqId && r.id !== eqId) return false;
        return true;
      });

      if (method === "GET") {
        const projected = matches.map((r) => {
          if (selectParam === "*") return r;
          const cols = selectParam.split(",");
          const out = {};
          for (const c of cols) out[c] = r[c];
          return out;
        });
        return new Response(JSON.stringify(projected), { status: 200 });
      }

      if (method === "PATCH") {
        const patchBody = JSON.parse(init.body);
        const updated = matches.map((r) => {
          if (patchBody.slug) r.slug = patchBody.slug;
          if (patchBody.customer_config) r.customer_config = patchBody.customer_config;
          if (patchBody.updated_at) r.updated_at = patchBody.updated_at;
          return r;
        });
        return new Response(JSON.stringify(updated), { status: 200 });
      }
    }

    return new Response("Unhandled", { status: 404 });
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

test("Supabase repository stores birthday_sites rows & isolated per-slug storage objects cleanly", async () => {
  const SERVICE_KEY = "test-service-role-key-secret-value-12345";
  const { mockFetch, tableRows, storageObjects, recordedCalls } = createSimulatedSupabaseFetch({
    expectedServiceRoleKey: SERVICE_KEY,
  });

  const repo = new SupabaseCustomerRepository({
    supabaseUrl: "https://testqdlanedanlvgaaye.supabase.co",
    serviceRoleKey: SERVICE_KEY,
    bucketName: "birthday-media",
    fetchImpl: mockFetch,
  });
  const service = new CustomizationService(repo);
  const handler = createRequestHandler(service);

  // Create Customer A (Priya)
  const resA = await callHandler(handler, "POST", "/api/customers", {
    personName: "Priya",
    partnerName: "Arjun",
    cards: [
      { heading: "Happy Birthday Priya", message: "Priya wishes here", secondaryMessage: "Always", signature: "Arjun" },
      { heading: "You Are Special", message: "Priya card 2" },
    ],
    cardTheme: { primaryColor: "#4f1323" },
    photos: [{ slotIndex: 0, action: "set", fileName: "priya-01.png", data: TINY_PNG_DATA_URL }],
    portrait: { action: "set", fileName: "priya-portrait.jpg", data: TINY_JPG_DATA_URL },
    music: { action: "set", fileName: "priya-music.mp3", data: TINY_MP3_DATA_URL },
  });

  // Create Customer B (Deepa)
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
  assert.equal(createdB.publicUrl, `/site/${createdB.publicSlug}`);

  // Confirm raw secret token is NOT stored in Supabase table — only its SHA-256 hash
  assert.notEqual(tableRows[0].edit_token_hash, createdA.secretEditToken);
  assert.equal(tableRows[0].edit_token_hash.length, 64);

  // Confirm Supabase Storage objects are strictly isolated under each customer's unique slug
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/photo-01`));
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/portrait-artwork`));
  assert.ok(storageObjects.has(`birthday-media/${createdA.publicSlug}/background-music`));
  assert.ok(storageObjects.has(`birthday-media/${createdB.publicSlug}/photo-01`));

  // Verify public lookup never queries edit_token_hash and loads distinct data per customer
  const pubGetA = await callHandler(handler, "GET", `/api/public/sites/${createdA.publicSlug}`);
  const pubGetB = await callHandler(handler, "GET", `/api/public/sites/${createdB.publicSlug}`);
  assert.equal(pubGetA.statusCode, 200);
  assert.equal(pubGetB.statusCode, 200);

  const pubLookupCall = recordedCalls.find(
    (c) => c.pathname === "/rest/v1/birthday_sites" && c.method === "GET" && c.search.includes(`slug=eq.${createdA.publicSlug}`)
  );
  assert.equal(pubLookupCall.search.includes("edit_token_hash"), false, "Public DB lookup must never select edit_token_hash");

  assert.equal(JSON.parse(pubGetA.body).personName, "Priya");
  assert.equal(JSON.parse(pubGetA.body).cardTheme.primaryColor, "#4f1323");
  assert.equal(JSON.parse(pubGetB.body).personName, "Deepa");
  assert.equal(JSON.parse(pubGetB.body).cardTheme.primaryColor, "#0f2d4f");

  // Media routes serve customer A's audio with 206 byte range & customer A's photo cleanly
  const mediaResA = await callHandler(handler, "GET", createdA.publicData.photos[0].url);
  assert.equal(mediaResA.statusCode, 200);
  assert.equal(mediaResA.headers["Content-Type"], "image/png");

  const audioResA = await callHandler(handler, "GET", createdA.publicData.music.url, null, { range: "bytes=0-3" });
  assert.equal(audioResA.statusCode, 206);

  // Invalid or cross-customer edit tokens are rejected with 401
  const badTokenRes = await callHandler(handler, "GET", `/api/edit?slug=${createdA.publicSlug}&token=not-a-valid-token`);
  assert.equal(badTokenRes.statusCode, 401);

  const crossCustomerRes = await callHandler(
    handler,
    "PUT",
    `/api/edit?slug=${createdB.publicSlug}&token=${createdA.secretEditToken}`,
    { personName: "Hacked" }
  );
  assert.equal(crossCustomerRes.statusCode, 401);

  // Owner edit updates only Customer A while preserving Customer B untouched
  const editResA = await callHandler(
    handler,
    "PUT",
    `/api/edit?slug=${createdA.publicSlug}&token=${createdA.secretEditToken}`,
    {
      personName: "Priya Nair",
      cardTheme: { primaryColor: "#14161c" },
    }
  );
  assert.equal(editResA.statusCode, 200);
  assert.equal(JSON.parse(editResA.body).publicData.personName, "Priya Nair");
  assert.equal(JSON.parse((await callHandler(handler, "GET", `/api/public/sites/${createdB.publicSlug}`)).body).personName, "Deepa");
});

test("Clean /site/{slug}, /site/{slug}/world.html, and /edit/{slug} routes and relative assets serve HTTP 200", async () => {
  const handler = createRequestHandler();
  const routes = [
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

test("Frontend files never contain Supabase service role keys or server repository imports", async () => {
  const frontendFiles = [
    "index.html",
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
    assert.doesNotMatch(content, /supabaseRepository/);
    assert.doesNotMatch(content, /edit_token_hash/);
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
  assert.equal(vercelCfg.outputDirectory, undefined, "outputDirectory must be omitted so Vercel compiles api/ natively");
  assert.equal(vercelCfg.functions, undefined, "obsolete functions glob omitted so Vercel auto-discovers api/*.js without [unused_function]");
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/site/:slug/world.html" && r.destination === "/world.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.source === "/site/:slug" && r.destination === "/entry.html"));
  assert.ok(vercelCfg.rewrites.some((r) => r.destination.includes("/api/public-site?slug=:slug")));
  assert.ok(vercelCfg.rewrites.some((r) => r.destination.includes("/api/media-asset?slug=:slug&assetKey=:assetKey")));
  for (const rule of [...vercelCfg.rewrites, ...vercelCfg.headers]) {
    assert.doesNotMatch(rule.source, /(?:^|\/)\[\^/, `Bare character class invalid in Vercel source: ${rule.source}`);
    assert.doesNotMatch(rule.source, /studio\\\./, `Unnecessary escaped dot in literal route: ${rule.source}`);
    assert.doesNotMatch(rule.source, /\(\?:/, `Nested non-capturing group invalid in path-to-regexp: ${rule.source}`);
  }
});

test("Vercel Serverless handlers execute cleanly with pre-parsed bodies and return 503 when serverless env lacks Supabase config", async () => {
  // 1. Missing Supabase config inside Vercel runtime returns clean 503 error instead of crashing on read-only .mock-db
  assert.throws(
    () => getCustomizationService({ env: { VERCEL: "1" } }),
    (err) => err && err.statusCode === 503 && /SUPABASE_URL/.test(err.publicMessage)
  );

  const origVercel = process.env.VERCEL;
  const origUrl = process.env.SUPABASE_URL;
  const origKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  try {
    process.env.VERCEL = "1";
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    let statusCode = 0;
    let bodyRaw = "";
    await customersHandler(
      { method: "POST", url: "/api/customers", headers: {}, body: { personName: "Test" } },
      {
        writeHead(c) {
          statusCode = c;
        },
        end(d) {
          bodyRaw = String(d || "");
        },
      }
    );
    assert.equal(statusCode, 503);
    const errJson = JSON.parse(bodyRaw);
    assert.equal(errJson.ok, false);
    assert.match(errJson.errors[0], /SUPABASE_URL/);
  } finally {
    if (origVercel === undefined) delete process.env.VERCEL;
    else process.env.VERCEL = origVercel;
    if (origUrl !== undefined) process.env.SUPABASE_URL = origUrl;
    if (origKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = origKey;
  }

  // 2. Direct handler invocation with local mock repo works identically across all 4 api/*.js modules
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

  // Pre-seeded global service works without Vercel env flag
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
  assert.equal(JSON.parse(editRes.body).editableData.personName, "VercelUser");

  const mediaRes = await runApi(mediaAssetHandler, {
    method: "GET",
    url: `/api/media-asset?slug=${created.publicSlug}&assetKey=photo-01`,
    query: { slug: created.publicSlug, assetKey: "photo-01" },
    headers: {},
  });
  assert.equal(mediaRes.statusCode, 200);
  assert.equal(mediaRes.headers["Content-Type"], "image/png");
});
