import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MockCustomerRepository } from "./customerRepository.js";
import { CustomizationService } from "./customizationService.js";
import { createRequestHandler } from "./serve.mjs";
import {
  CARD_THEME_PRESETS,
  DEFAULT_PROPOSAL_CONFIG,
  deriveGlobalCardTheme,
  normalizeProposalConfig,
  validateAudioInput,
  validatePhotoInput,
} from "./mediaValidation.js";
import {
  applyCustomerToWorldDocument,
  applyGlobalCardTheme,
  extractPublicSiteSlug,
} from "./publicSiteLoader.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// Minimal valid binary headers for photo & MP3 upload verification
const TINY_PNG_DATA_URL =
  "data:image/png;base64," +
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52]).toString("base64");
const TINY_JPG_DATA_URL =
  "data:image/jpeg;base64," +
  Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0xff, 0xd9]).toString("base64");
const TINY_MP3_DATA_URL =
  "data:audio/mpeg;base64," +
  Buffer.from([0x49, 0x44, 0x33, 0x03, 0x00, 0x00, 0x00, 0x00, 0x00, 0x10, 0x54, 0x41, 0x47, 0x31, 0x32, 0x33]).toString("base64");

async function callHandler(handler, method, url, body = null, headers = {}) {
  let statusCode = 0;
  let resHeaders = {};
  let resBody = null;
  await handler(
    { method, url, headers: { host: "127.0.0.1:4173", ...headers }, body },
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

function createTestEnv() {
  const repo = new MockCustomerRepository({ persistenceDir: null });
  const service = new CustomizationService(repo);
  const handler = createRequestHandler(service);
  return { repo, service, handler };
}

test("Customer A and Customer B get completely isolated records, unique URLs, and cryptographic secret tokens", async () => {
  const { handler } = createTestEnv();

  const resA = await callHandler(handler, "POST", "/api/customers", {
    personName: "Ananya",
    partnerName: "Karthik",
    cards: [
      { heading: "Happy Birthday Ananya!", message: "First birthday message for Ananya." },
      { heading: "To My Star", message: "Second card message from Karthik." },
    ],
    photos: [
      { slotIndex: 0, action: "set", fileName: "ananya-01.png", data: TINY_PNG_DATA_URL },
      { slotIndex: 4, action: "set", fileName: "ananya-05.jpg", data: TINY_JPG_DATA_URL },
    ],
    portrait: { action: "set", fileName: "ananya-portrait.png", data: TINY_PNG_DATA_URL },
    music: { action: "set", fileName: "ananya-song.mp3", data: TINY_MP3_DATA_URL },
  });

  const resB = await callHandler(handler, "POST", "/api/customers", {
    personName: "Meera",
    partnerName: "Vikram",
    cards: [
      { heading: "Happy Birthday Meera!", message: "Meera card one only." },
      { heading: "All For You", message: "Meera card two from Vikram." },
    ],
    photos: [{ slotIndex: 0, action: "set", fileName: "meera-01.jpg", data: TINY_JPG_DATA_URL }],
  });

  assert.equal(resA.statusCode, 201);
  assert.equal(resB.statusCode, 201);

  const createdA = JSON.parse(resA.body);
  const createdB = JSON.parse(resB.body);

  assert.notEqual(createdA.websiteId, createdB.websiteId);
  assert.notEqual(createdA.publicSlug, createdB.publicSlug);
  assert.notEqual(createdA.publicUrl, createdB.publicUrl);
  assert.notEqual(createdA.secretEditUrl, createdB.secretEditUrl);
  assert.notEqual(createdA.secretEditToken, createdB.secretEditToken);
  assert.ok(createdA.secretEditToken.length >= 24);
  assert.equal(/^\d+$/.test(createdA.secretEditToken), false, "Secret token must never be sequential digits");

  // Public endpoints NEVER expose edit tokens or password hashes
  const pubResA = await callHandler(handler, "GET", `/api/public/sites/${createdA.publicSlug}`);
  const pubResB = await callHandler(handler, "GET", `/api/public/sites/${createdB.publicSlug}`);
  assert.equal(pubResA.statusCode, 200);
  assert.equal(pubResB.statusCode, 200);

  const rawTextA = pubResA.body.toString();
  assert.equal(rawTextA.includes(createdA.secretEditToken), false);
  assert.equal(rawTextA.includes("editTokenHash"), false);

  const pubA = JSON.parse(pubResA.body);
  const pubB = JSON.parse(pubResB.body);
  assert.equal(pubA.personName, "Ananya");
  assert.equal(pubB.personName, "Meera");
  assert.equal(pubA.cards[0].message, "First birthday message for Ananya.");
  assert.equal(pubB.cards[0].message, "Meera card one only.");
  assert.ok(pubA.photos[0].url.includes(createdA.publicSlug));
  assert.ok(pubB.photos[0].url.includes(createdB.publicSlug));
  assert.equal(createdA.publicUrl, `/site/${createdA.publicSlug}`);
  assert.match(createdA.secretEditUrl, new RegExp(`^/edit/${createdA.publicSlug}\\?token=`));
  assert.notEqual(pubA.photos[0].url, pubB.photos[0].url);
});

test("Secret edit token restricts access to owner only and isolates updates between customers", async () => {
  const { handler } = createTestEnv();

  const a = JSON.parse(
    (
      await callHandler(handler, "POST", "/api/customers", {
        personName: "Asha",
        partnerName: "Dev",
        cards: [
          { heading: "H1", message: "M1" },
          { heading: "H2", message: "M2" },
        ],
        photos: [{ slotIndex: 0, action: "set", fileName: "asha.png", data: TINY_PNG_DATA_URL }],
      })
    ).body
  );
  const b = JSON.parse(
    (
      await callHandler(handler, "POST", "/api/customers", {
        personName: "Nisha",
        partnerName: "Arjun",
        cards: [
          { heading: "NH1", message: "NM1" },
          { heading: "NH2", message: "NM2" },
        ],
      })
    ).body
  );

  // Invalid/guessed token cannot access edit state
  const badAuth = await callHandler(handler, "GET", "/api/edit?token=wrong-or-guessed-token");
  assert.equal(badAuth.statusCode, 401);

  // Customer A's secret token loads ONLY Customer A, never Customer B
  const editGetA = await callHandler(handler, "GET", `/api/edit?token=${a.secretEditToken}`);
  assert.equal(editGetA.statusCode, 200);
  const editDataA = JSON.parse(editGetA.body).editableData;
  assert.equal(editDataA.websiteId, a.websiteId);
  assert.equal(editDataA.personName, "Asha");

  // Updating Customer A leaves Customer B untouched
  const updateA = await callHandler(handler, "PUT", `/api/edit?token=${a.secretEditToken}`, {
    personName: "Asha Rani",
    cards: [
      { heading: "Updated H1", message: "Updated M1" },
      { heading: "Updated H2", message: "Updated M2" },
    ],
    photos: [
      { slotIndex: 0, action: "remove" },
      { slotIndex: 2, action: "set", fileName: "asha-3.jpg", data: TINY_JPG_DATA_URL },
    ],
    regeneratePublicLink: true,
  });
  assert.equal(updateA.statusCode, 200);
  const updBodyA = JSON.parse(updateA.body);
  assert.notEqual(updBodyA.publicSlug, a.publicSlug);

  // Old slug no longer resolves after regeneration
  const oldSlugRes = await callHandler(handler, "GET", `/api/public/sites/${a.publicSlug}`);
  assert.equal(oldSlugRes.statusCode, 404);

  // Customer B remains 100% isolated & intact
  const pubB = JSON.parse((await callHandler(handler, "GET", `/api/public/sites/${b.publicSlug}`)).body);
  assert.equal(pubB.personName, "Nisha");
  assert.equal(pubB.cards[0].message, "NM1");
  assert.equal(pubB.photos[2].url, null);
});

test("Uploaded customer photos and audio are served strictly per websiteId with 206 audio support and traversal protection", async () => {
  const { handler } = createTestEnv();

  const created = JSON.parse(
    (
      await callHandler(handler, "POST", "/api/customers", {
        personName: "Diya",
        partnerName: "Rohan",
        cards: [
          { heading: "C1", message: "Msg1" },
          { heading: "C2", message: "Msg2" },
        ],
        photos: [{ slotIndex: 9, action: "set", fileName: "frame10.png", data: TINY_PNG_DATA_URL }],
        music: { action: "set", fileName: "track.mp3", data: TINY_MP3_DATA_URL },
      })
    ).body
  );

  // Frame 10 photo resolves cleanly for this customer
  const photoRes = await callHandler(handler, "GET", created.publicData.photos[9].url);
  assert.equal(photoRes.statusCode, 200);
  assert.equal(photoRes.headers["Content-Type"], "image/png");

  // Audio supports byte-range requests
  const audioRangeRes = await callHandler(handler, "GET", created.publicData.music.url, null, {
    range: "bytes=0-3",
  });
  assert.equal(audioRangeRes.statusCode, 206);
  assert.equal(audioRangeRes.headers["Content-Type"], "audio/mpeg");
  assert.equal(audioRangeRes.body.length, 4);

  // Traversal and cross-site media access fail cleanly
  const badPhoto = validatePhotoInput({ fileName: "../../etc/passwd.png", mimeType: "image/png", size: 100 });
  assert.equal(badPhoto.valid, false);
  const badAudio = validateAudioInput({ fileName: "virus.exe", mimeType: "application/x-msdownload", size: 100 });
  assert.equal(badAudio.valid, false);
  const traversalRes = await callHandler(handler, "GET", "/api/media/..%2F..%2Fsecret/photo-01");
  assert.equal(traversalRes.statusCode, 404);
});

test("Public hydrator applies customer names, cards, photos, and music without exposing editing controls", () => {
  assert.equal(extractPublicSiteSlug({ search: "?site=ananya-1234", pathname: "/world.html" }), "ananya-1234");
  assert.equal(extractPublicSiteSlug({ search: "", pathname: "/site/meera-9999/world.html" }), "meera-9999");
  assert.equal(extractPublicSiteSlug({ search: "", pathname: "/world.html" }), null);

  // Minimal mock DOM for world hydration check
  const createdNodes = [];
  const makeNode = (tagName = "div") => {
    const node = {
      tagName,
      className: "",
      dataset: {},
      textContent: "",
      attributes: {},
      children: [],
      set innerHTML(val) {
        if (val === "") this.children = [];
      },
      setAttribute(k, v) {
        this.attributes[k] = String(v);
      },
      appendChild(child) {
        this.children.push(child);
        createdNodes.push(child);
      },
      querySelector(sel) {
        if (sel === ".letter-inside-heading") return this._headingEl;
        if (sel === ".letter-signature") return this._sigEl;
        return null;
      },
    };
    return node;
  };

  const headingEl = makeNode("h1");
  const msgEl = makeNode("p");
  const celebEl = makeNode("h3");
  const promiseEl = makeNode("p");
  const wishBody = makeNode("div");
  const youBody = makeNode("div");
  const wishCard = makeNode("article");
  wishCard._headingEl = makeNode("h3");
  wishCard._sigEl = makeNode("span");
  const youCard = makeNode("article");
  youCard._headingEl = makeNode("h3");
  youCard._sigEl = makeNode("span");
  const backLink = makeNode("a");

  const mockDoc = {
    createElement: (tag) => makeNode(tag),
    getElementById(id) {
      if (id === "birthday-name") return headingEl;
      if (id === "wish-message-body") return wishBody;
      if (id === "you-message-body") return youBody;
      if (id === "celebration-heading") return celebEl;
      return null;
    },
    querySelector(sel) {
      if (sel === ".birthday-message") return msgEl;
      if (sel === '[data-letter-card="wish"]') return wishCard;
      if (sel === '[data-letter-card="you"]') return youCard;
      if (sel === ".final-promise-title") return promiseEl;
      return null;
    },
    querySelectorAll() {
      return [backLink];
    },
  };

  const result = applyCustomerToWorldDocument(mockDoc, {
    publicSlug: "ananya-88aa",
    personName: "Ananya",
    partnerName: "Karthik",
    cards: [
      { id: "wish", heading: "Birthday Wish For Ananya", message: "Line one\n\nLine two" },
      { id: "you", heading: "Why You Shine", message: "Always smiling" },
    ],
    photos: Array.from({ length: 10 }, (_, idx) => ({
      slotIndex: idx,
      title: `Photo ${idx + 1}`,
      url: idx === 0 ? "/api/media/site_1/photo-01?v=1" : null,
    })),
    portrait: { url: "/api/media/site_1/portrait-artwork?v=1" },
    music: { url: "/api/media/site_1/background-music?v=1" },
  });

  assert.equal(headingEl.attributes["aria-label"], "ANANYA");
  assert.equal(msgEl.textContent, "Happy Birthday Ananya!");
  assert.equal(celebEl.textContent, "HAPPY BIRTHDAY ANANYA");
  assert.equal(promiseEl.textContent, "A Little Promise From Karthik...");
  assert.equal(wishCard._headingEl.textContent, "Birthday Wish For Ananya");
  assert.equal(wishBody.children.length, 2);
  assert.equal(youBody.children[0].textContent, "Always smiling");
  assert.equal(backLink.attributes.href, "/site/ananya-88aa");
  assert.equal(result.portraitUrl, "/api/media/site_1/portrait-artwork?v=1");
  assert.equal(result.customTrackUrl, "/api/media/site_1/background-music?v=1");
  assert.equal(result.customZones[0].photos[0].src, "/api/media/site_1/photo-01?v=1");
});

test("SaaS Customization Studio HTML and original pages stay cleanly separated", async () => {
  const studioHtml = await fs.readFile(path.join(__dirname, "studio.html"), "utf8");
  const entryHtml = await fs.readFile(path.join(__dirname, "entry.html"), "utf8");
  const worldHtml = await fs.readFile(path.join(__dirname, "world.html"), "utf8");

  assert.match(studioHtml, /id="create-website-btn"/);
  assert.match(studioHtml, /GENERATE WEBSITE/);
  assert.match(studioHtml, /Website Generated Successfully/);
  assert.match(studioHtml, /Public Customer Website Link/);
  assert.match(studioHtml, /Secret Edit Link/);
  assert.match(studioHtml, /Open Public Website/);

  // Original birthday website remains clean without SaaS builder controls
  assert.doesNotMatch(entryHtml, /studio\.js/);
  assert.doesNotMatch(worldHtml, /secret-owner-banner/);
  assert.match(studioHtml, /id="card-theme-picker"/);
  assert.match(studioHtml, /id="card-theme-hex"/);
  assert.match(studioHtml, />Card Theme</);
  assert.doesNotMatch(studioHtml, /Card 01 Colors/);
  assert.doesNotMatch(studioHtml, /Card 02 Colors/);
});

test("Global Card Theme presets and derivation produce readable contrast across dark and light colors", () => {
  assert.equal(CARD_THEME_PRESETS.length, 8);
  for (const preset of CARD_THEME_PRESETS) {
    const tokens = deriveGlobalCardTheme(preset.primaryColor);
    assert.ok(tokens.contrastRatio >= 4.5, `Preset ${preset.name} contrast ${tokens.contrastRatio} should be >= 4.5`);
    assert.match(tokens.coverBg, /^linear-gradient\(/);
    assert.match(tokens.backBg, /^linear-gradient\(/);
  }

  for (const sampleHex of ["#000000", "#ffffff", "#ff66aa", "#88cc44", "#0f2d4f"]) {
    const tokens = deriveGlobalCardTheme(sampleHex);
    assert.ok(tokens.contrastRatio >= 4.5, `Derived contrast for ${sampleHex} was ${tokens.contrastRatio}`);
  }
});

test("Single global Card Theme saves per customer cleanly and applies across all 3 cards", async () => {
  const { handler } = createTestEnv();

  const badThemeRes = await callHandler(handler, "POST", "/api/customers", {
    personName: "Asha",
    partnerName: "Dev",
    cards: [
      { heading: "H1", message: "M1" },
      { heading: "H2", message: "M2" },
    ],
    cardTheme: { primaryColor: "javascript:alert(1)" },
  });
  assert.equal(badThemeRes.statusCode, 400);

  const resA = await callHandler(handler, "POST", "/api/customers", {
    personName: "Kavya",
    partnerName: "Arun",
    cards: [
      { heading: "Wish Heading", message: "Main wish", secondaryMessage: "Always together", signature: "Yours, Arun" },
      { heading: "You Heading", message: "Second wish", secondaryMessage: "Keep smiling", signature: "With love" },
    ],
    cardTheme: { primaryColor: "#4f1323" },
  });
  const resB = await callHandler(handler, "POST", "/api/customers", {
    personName: "Riya",
    partnerName: "Sam",
    cards: [
      { heading: "Riya H1", message: "Riya M1" },
      { heading: "Riya H2", message: "Riya M2" },
    ],
    cardTheme: { primaryColor: "#0f2d4f" },
  });

  assert.equal(resA.statusCode, 201);
  assert.equal(resB.statusCode, 201);
  const createdA = JSON.parse(resA.body);
  const createdB = JSON.parse(resB.body);

  assert.equal(createdA.publicData.cardTheme.primaryColor, "#4f1323");
  assert.equal(createdA.publicData.cardTheme.presetId, "royal-burgundy");
  assert.equal(createdB.publicData.cardTheme.primaryColor, "#0f2d4f");
  assert.equal(createdB.publicData.cardTheme.presetId, "sapphire-night");

  // Updating Customer A custom hex keeps Customer B unchanged
  const updA = await callHandler(handler, "PUT", `/api/edit?token=${createdA.secretEditToken}`, {
    cardTheme: { primaryColor: "#2e1a47" },
  });
  assert.equal(updA.statusCode, 200);
  const afterUpdA = JSON.parse(updA.body).publicData;
  assert.equal(afterUpdA.cardTheme.primaryColor, "#2e1a47");
  assert.equal(afterUpdA.cardTheme.presetId, "custom");
  assert.equal(afterUpdA.letters.card01.secondaryMessage, "Always together");
  assert.equal(afterUpdA.letters.card01.signature, "Yours, Arun");

  const pubB = JSON.parse((await callHandler(handler, "GET", `/api/public/sites/${createdB.publicSlug}`)).body);
  assert.equal(pubB.cardTheme.primaryColor, "#0f2d4f");

  // Verify applyGlobalCardTheme injects CSS variables onto .letters-grid for all 3 cards
  const vars = {};
  const classes = new Set();
  const mockGrid = {
    classList: {
      add: (c) => classes.add(c),
    },
    style: {
      setProperty: (k, v) => {
        vars[k] = v;
      },
    },
  };
  const tokens = applyGlobalCardTheme({ querySelector: (s) => (s === ".letters-grid" ? mockGrid : null) }, afterUpdA.cardTheme);
  assert.equal(classes.has("has-custom-card-theme"), true);
  assert.equal(vars["--ct-cover-bg"], tokens.coverBg);
  assert.equal(vars["--ct-back-bg"], tokens.backBg);
  assert.equal(vars["--ct-btn-bg"], tokens.btnBg);
});

test("Stage 03 Final Proposal customization saves per customer, falls back cleanly when empty, and hydrates world.html", async () => {
  // 1. Studio markup exposes "03 – Final Proposal Message" & all 6 customizable fields + preview tabs
  const studioHtml = await fs.readFile(path.join(__dirname, "studio.html"), "utf8");
  assert.match(studioHtml, /03 – Final Proposal Message/);
  for (const id of [
    "proposal-question-input",
    "proposal-description-input",
    "proposal-yes-input",
    "proposal-no-input",
    "celebration-heading-input",
    "celebration-message-input",
    "preview-proposal-box",
    "preview-celebration-box",
  ]) {
    assert.ok(studioHtml.includes(`id="${id}"`), `Missing Studio element #${id}`);
  }

  // 2. Empty/blank values fall back cleanly to DEFAULT_PROPOSAL_CONFIG with zero hardcoded personal names
  const fallbackProposal = normalizeProposalConfig({
    questionHeading: "   ",
    description: "",
    yesButtonText: "",
    noButtonText: "",
    celebrationHeading: null,
    celebrationMessage: undefined,
  });
  assert.deepEqual(fallbackProposal, DEFAULT_PROPOSAL_CONFIG);

  // 3. Two customers save completely distinct Stage 03 proposal messages and update cleanly via secret edit link
  const { handler } = createTestEnv();

  const resA = await callHandler(handler, "POST", "/api/customers", {
    personName: "Elena",
    partnerName: "Julian",
    cards: [
      { heading: "Happy Birthday!", message: "Wish message for Elena." },
      { heading: "All About You", message: "Every day feels bright." },
    ],
    proposal: {
      questionHeading: "Will You Marry Me Under The Stars?",
      description: "From our first coffee to every quiet Sunday, you are home.",
      yesButtonText: "YES, A THOUSAND TIMES",
      noButtonText: "MAYBE LATER",
      celebrationHeading: "She Said Yes!",
      celebrationMessage: "First paragraph of forever.\n\nSecond promise line.",
    },
  });

  const resB = await callHandler(handler, "POST", "/api/customers", {
    personName: "Sofia",
    partnerName: "Lucas",
    cards: [
      { heading: "Happy Birthday!", message: "Warm wishes for Sofia." },
      { heading: "Forever You", message: "Grateful for your laugh." },
    ],
    proposal: {
      questionHeading: "Be My Forever Valentine?",
      description: "",
      yesButtonText: "OF COURSE YES",
      noButtonText: "TRY AGAIN",
      celebrationHeading: "",
      celebrationMessage: "Together through every season!",
    },
  });

  assert.equal(resA.statusCode, 201);
  assert.equal(resB.statusCode, 201);
  const createdA = JSON.parse(resA.body);
  const createdB = JSON.parse(resB.body);

  assert.equal(createdA.publicData.proposal.questionHeading, "Will You Marry Me Under The Stars?");
  assert.equal(createdA.publicData.proposal.yesButtonText, "YES, A THOUSAND TIMES");
  assert.equal(createdB.publicData.proposal.questionHeading, "Be My Forever Valentine?");
  assert.equal(createdB.publicData.proposal.description, DEFAULT_PROPOSAL_CONFIG.description);
  assert.equal(createdB.publicData.proposal.celebrationHeading, DEFAULT_PROPOSAL_CONFIG.celebrationHeading);

  // Update Customer A via secret edit link without clobbering Customer B
  const updRes = await callHandler(handler, "PUT", `/api/edit?token=${createdA.secretEditToken}`, {
    proposal: {
      questionHeading: "Will You Dance Forever With Me?",
      yesButtonText: "ALWAYS YES ❤️",
    },
  });
  assert.equal(updRes.statusCode, 200);
  const updatedA = JSON.parse(updRes.body).publicData;
  assert.equal(updatedA.proposal.questionHeading, "Will You Dance Forever With Me?");
  assert.equal(updatedA.proposal.yesButtonText, "ALWAYS YES ❤️");
  assert.equal(
    updatedA.proposal.description,
    "From our first coffee to every quiet Sunday, you are home."
  );

  // Verify public world hydration sets all 6 DOM targets cleanly
  const makeNode = (tagName = "div") => ({
    tagName,
    className: "",
    dataset: {},
    style: {},
    hidden: false,
    textContent: "",
    attributes: {},
    children: [],
    set innerHTML(v) {
      if (v === "") this.children = [];
    },
    setAttribute(k, v) {
      this.attributes[k] = String(v);
    },
    appendChild(child) {
      this.children.push(child);
    },
    querySelector() {
      return null;
    },
  });

  const nodes = {
    "birthday-name": makeNode("h1"),
    "wish-message-body": makeNode("div"),
    "you-message-body": makeNode("div"),
    "proposal-question-heading": makeNode("h2"),
    "proposal-description": makeNode("p"),
    "proposal-yes-btn": makeNode("button"),
    "proposal-no-btn": makeNode("button"),
    "celebration-heading": makeNode("h3"),
    "final-birthday-message": makeNode("div"),
  };
  nodes["proposal-description"].hidden = true;

  const doc = {
    createElement: (tag) => makeNode(tag),
    getElementById: (id) => nodes[id] || null,
    querySelector: () => null,
    querySelectorAll: () => [],
  };

  applyCustomerToWorldDocument(doc, updatedA);
  assert.equal(nodes["proposal-question-heading"].textContent, "Will You Dance Forever With Me?");
  assert.equal(
    nodes["proposal-description"].textContent,
    "From our first coffee to every quiet Sunday, you are home."
  );
  assert.equal(nodes["proposal-description"].hidden, false);
  assert.equal(nodes["proposal-yes-btn"].textContent, "ALWAYS YES ❤️");
  assert.equal(nodes["proposal-no-btn"].textContent, "MAYBE LATER");
  assert.equal(nodes["celebration-heading"].textContent, "She Said Yes!");
  assert.equal(nodes["final-birthday-message"].children.length, 3);
  assert.equal(nodes["final-birthday-message"].children[0].textContent, "A Little Promise From Julian...");
  assert.equal(nodes["final-birthday-message"].children[1].textContent, "First paragraph of forever.");
  assert.equal(nodes["final-birthday-message"].children[2].textContent, "Second promise line.");
});

test("Strict Admin-First root '/', protected '/admin', isolated '/customer/:token', '/studio', and '/website/:slug' Entry Page flow", async () => {
  const { handler } = createTestEnv();

  // 1. Root '/' MUST display ONLY Admin Login (no customer license gate, no customization studio, no birthday experience)
  const rootRes = await callHandler(handler, "GET", "/");
  assert.equal(rootRes.statusCode, 200);
  const rootHtml = Buffer.from(rootRes.body).toString("utf8");
  assert.match(rootHtml, /id="admin-login-form"/);
  assert.match(rootHtml, /id="admin-email-input"/);
  assert.match(rootHtml, /id="admin-password-input"/);
  assert.doesNotMatch(rootHtml, /id="license-gate-panel"/);
  assert.doesNotMatch(rootHtml, /id="studio-workspace"/);
  assert.doesNotMatch(rootHtml, /id="create-website-btn"/);
  assert.doesNotMatch(rootHtml, /id="heart-button"/);

  // '/admin' serves protected Admin Dashboard (workspace hidden until server auth, zero customer portal link)
  const adminRes = await callHandler(handler, "GET", "/admin");
  assert.equal(adminRes.statusCode, 200);
  const adminHtml = Buffer.from(adminRes.body).toString("utf8");
  assert.match(adminHtml, /License &amp; Generation Studio/);
  assert.doesNotMatch(adminHtml, /Customer Portal/);

  // '/customer/:token' serves ONLY Customer Code Verification (zero studio editor DOM)
  const custVerifyRes = await callHandler(handler, "GET", "/customer/sampleToken12345");
  assert.equal(custVerifyRes.statusCode, 200);
  const custVerifyHtml = Buffer.from(custVerifyRes.body).toString("utf8");
  assert.match(custVerifyHtml, /id="license-gate-panel"/);
  assert.match(custVerifyHtml, /customerVerify\.js/);
  assert.doesNotMatch(custVerifyHtml, /id="studio-workspace"/);
  assert.doesNotMatch(custVerifyHtml, /id="create-website-btn"/);

  // '/customer/:token/studio', '/studio', and '/edit/:slug' serve Protected Studio HTML
  for (const studioRoute of ["/customer/sampleToken12345/studio", "/studio", "/studio.html", "/edit/sample-1234"]) {
    const res = await callHandler(handler, "GET", studioRoute);
    assert.equal(res.statusCode, 200, `Expected 200 on ${studioRoute}`);
    const html = Buffer.from(res.body).toString("utf8");
    assert.match(html, /Our Little World Personalization/);
    assert.match(html, /id="studio-workspace"/);
    assert.match(html, /id="create-website-btn"/);
    assert.doesNotMatch(html, /id="heart-button"/);
  }

  // 2. Customer website '/website/{slug}' and legacy '/site/{slug}' serve Entry Page with glossy red heart & zero studio controls
  for (const pubRoute of ["/website/maya-1234", "/site/maya-1234"]) {
    const entryRes = await callHandler(handler, "GET", pubRoute);
    assert.equal(entryRes.statusCode, 200);
    const entryHtml = Buffer.from(entryRes.body).toString("utf8");
    assert.match(entryHtml, /id="heart-button"/);
    assert.match(entryHtml, /alt="3D glossy red heart"/);
    assert.doesNotMatch(entryHtml, /id="create-website-btn"/);
  }

  // 3. Create customer with all 10 photos, custom theme, portrait, music & custom YES/NO labels
  const all10Photos = Array.from({ length: 10 }, (_, idx) => ({
    slotIndex: idx,
    action: "set",
    fileName: `slot-${idx + 1}.png`,
    data: TINY_PNG_DATA_URL,
  }));

  const createRes = await callHandler(handler, "POST", "/api/customers", {
    personName: "Neha",
    partnerName: "Kiran",
    cards: [
      { heading: "Dear Neha", message: "Card 1 customized body." },
      { heading: "Always You", message: "Card 2 customized body." },
    ],
    cardTheme: { primaryColor: "#4f1323" },
    proposal: {
      questionHeading: "Marry Me Today?",
      description: "Every season is brighter with you.",
      yesButtonText: "YES INFINITY",
      noButtonText: "NOPE",
      celebrationHeading: "Forever Begins!",
      celebrationMessage: "Celebrating us tonight and always!",
    },
    photos: all10Photos,
    portrait: { action: "set", fileName: "neha-portrait.jpg", data: TINY_JPG_DATA_URL },
    music: { action: "set", fileName: "neha-song.mp3", data: TINY_MP3_DATA_URL },
  });

  assert.equal(createRes.statusCode, 201);
  const created = JSON.parse(createRes.body);
  assert.equal(created.publicData.photos.length, 10);
  for (let i = 0; i < 10; i += 1) {
    assert.ok(created.publicData.photos[i].url, `Missing uploaded photo URL for slot ${i + 1}`);
    const imgRes = await callHandler(handler, "GET", created.publicData.photos[i].url);
    assert.equal(imgRes.statusCode, 200);
    assert.equal(imgRes.headers["Content-Type"], "image/png");
  }

  // Verify portrait & music load cleanly
  const portraitRes = await callHandler(handler, "GET", created.publicData.portrait.url);
  assert.equal(portraitRes.statusCode, 200);
  assert.equal(portraitRes.headers["Content-Type"], "image/jpeg");

  const musicRes = await callHandler(handler, "GET", created.publicData.music.url, null, { range: "bytes=0-3" });
  assert.equal(musicRes.statusCode, 206);

  // 4. Refresh simulation: public GET + authorized secret edit GET preserve all saved customer data cleanly
  const refreshedPub = JSON.parse(
    (await callHandler(handler, "GET", `/api/public/sites/${created.publicSlug}`)).body
  );
  assert.equal(refreshedPub.personName, "Neha");
  assert.equal(refreshedPub.proposal.yesButtonText, "YES INFINITY");
  assert.equal(refreshedPub.proposal.noButtonText, "NOPE");
  assert.equal(refreshedPub.photos.filter((p) => Boolean(p.url)).length, 10);
  assert.equal(refreshedPub.editTokenHash, undefined);
  assert.equal(refreshedPub.secretEditToken, undefined);

  const refreshedEdit = JSON.parse(
    (
      await callHandler(
        handler,
        "GET",
        `/api/edit?slug=${encodeURIComponent(created.publicSlug)}&token=${encodeURIComponent(created.secretEditToken)}`
      )
    ).body
  );
  assert.equal(refreshedEdit.ok, true);
  assert.equal(refreshedEdit.editableData.proposal.celebrationHeading, "Forever Begins!");
});
