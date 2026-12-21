/**
 * Public Customer Website Hydration Helper
 * When opened without `?site=<slug>` or `/site/<slug>`, returns `null` so the
 * original birthday experience runs 100% untouched.
 * When opened with a public customer slug, loads ONLY that customer's public data
 * (no secret edit links or tokens) and injects it into the existing UI & 3D scene.
 */
import { MEMORY_ZONES } from "./worldConfig.js";
import { deriveGlobalCardTheme, normalizeProposalConfig, normalizeRecipientGender } from "./mediaValidation.js";

const FLOWER_SLOTS = ["white", "pink", "yellow", "pink-cream", "white-gold"];

export const TEMP_REVIEW_CHANNEL = "olw-temp-review";
export const TEMP_REVIEW_TEXT_KEY = "olw_temp_review_draft_v1";
const activeReviewObjectUrls = new Set();

export function getScopedReviewStorageKey(scopeId = "") {
  const clean = String(scopeId || "").trim().replace(/[^a-zA-Z0-9_-]/g, "");
  return clean ? `${TEMP_REVIEW_TEXT_KEY}:${clean.slice(0, 64)}` : TEMP_REVIEW_TEXT_KEY;
}

export function getReviewScopeFromLocation(loc = typeof window !== "undefined" ? window.location : null) {
  if (!loc) return "";
  try {
    const qScope = new URLSearchParams(loc.search || "").get("scope");
    if (qScope) {
      return String(qScope).trim().replace(/[^a-zA-Z0-9_-]/g, "");
    }
    const custMatch = /^\/customer\/([a-zA-Z0-9_-]{8,120})(?:\/|$)/.exec(loc.pathname || "");
    if (custMatch) {
      return String(custMatch[1]).trim().replace(/[^a-zA-Z0-9_-]/g, "");
    }
    return "";
  } catch {
    return "";
  }
}

export function isReviewMode(loc = typeof window !== "undefined" ? window.location : null) {
  if (!loc) return false;
  const p = String(loc.pathname || "");
  if (p === "/review" || p === "/review/world.html") return true;
  try {
    return new URLSearchParams(loc.search || "").get("review") === "draft";
  } catch {
    return false;
  }
}

export function cleanupReviewObjectUrls() {
  if (typeof URL === "undefined" || typeof URL.revokeObjectURL !== "function") {
    activeReviewObjectUrls.clear();
    return;
  }
  for (const url of activeReviewObjectUrls) {
    try {
      URL.revokeObjectURL(url);
    } catch {
      // Ignore already-revoked object URLs
    }
  }
  activeReviewObjectUrls.clear();
}

export function buildReviewCustomizationFromDraft(packet = {}) {
  cleanupReviewObjectUrls();
  const base = packet?.draftConfig ? structuredClone(packet.draftConfig) : {};
  const createBlobUrl = (blob) => {
    if (!blob || typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return null;
    const url = URL.createObjectURL(blob);
    activeReviewObjectUrls.add(url);
    return url;
  };

  const photoBlobs = Array.isArray(packet?.photoBlobs) ? packet.photoBlobs : [];
  if (Array.isArray(base.photos)) {
    base.photos = base.photos.map((slot, idx) => {
      const blob = photoBlobs[idx] || null;
      if (blob) {
        return {
          ...slot,
          url: createBlobUrl(blob),
          mediaType: slot.mediaType || (String(blob.type || "").startsWith("video/") ? "video" : "image"),
          mimeType: blob.type || slot.mimeType || null,
        };
      }
      return slot;
    });
  }

  if (packet?.portraitBlob) {
    base.portrait = {
      ...(base.portrait || {}),
      url: createBlobUrl(packet.portraitBlob),
      mimeType: packet.portraitBlob.type || base.portrait?.mimeType || "image/jpeg",
    };
  }
  if (packet?.musicBlob) {
    base.music = {
      ...(base.music || {}),
      url: createBlobUrl(packet.musicBlob),
      mimeType: packet.musicBlob.type || base.music?.mimeType || "audio/mpeg",
    };
  }

  return {
    ...base,
    isReviewDraft: true,
    publicSlug: "review",
  };
}

export async function fetchTemporaryReviewSite({ timeoutMs = 450 } = {}) {
  const expectedScope = getReviewScopeFromLocation();
  // 1. Live in-memory channel from open Customer Studio tab (includes File/Blob media via URL.createObjectURL)
  const fromBridge = await new Promise((resolve) => {
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };

    const schedule = typeof window !== "undefined" && typeof window.setTimeout === "function" ? window.setTimeout : setTimeout;
    const cancel = typeof window !== "undefined" && typeof window.clearTimeout === "function" ? window.clearTimeout : clearTimeout;
    let ch = null;
    const timer = schedule(() => {
      try {
        ch?.close();
      } catch {}
      finish(null);
    }, timeoutMs);

    try {
      if (typeof BroadcastChannel !== "undefined") {
        ch = new BroadcastChannel(TEMP_REVIEW_CHANNEL);
        ch.addEventListener("message", (ev) => {
          if (
            ev.data?.type === "TEMP_DRAFT_PAYLOAD" &&
            ev.data.packet &&
            (!expectedScope || !ev.data.scopeId || ev.data.scopeId === expectedScope)
          ) {
            cancel(timer);
            try {
              ch.close();
            } catch {}
            finish(buildReviewCustomizationFromDraft(ev.data.packet));
          }
        });
        ch.postMessage({ type: "REQUEST_TEMP_DRAFT", scopeId: expectedScope || null });
      }
    } catch {
      // Fall back to opener/sessionStorage text if BroadcastChannel unavailable
    }

    try {
      if (typeof window !== "undefined" && window.opener && !window.opener.closed) {
        window.addEventListener("message", function onOpenerReply(ev) {
          if (ev.origin !== window.location.origin) return;
          if (
            ev.data?.type === "TEMP_DRAFT_PAYLOAD" &&
            ev.data.packet &&
            (!expectedScope || !ev.data.scopeId || ev.data.scopeId === expectedScope)
          ) {
            window.removeEventListener("message", onOpenerReply);
            cancel(timer);
            try {
              ch?.close();
            } catch {}
            finish(buildReviewCustomizationFromDraft(ev.data.packet));
          }
        });
        window.opener.postMessage({ type: "REQUEST_TEMP_DRAFT", scopeId: expectedScope || null }, window.location.origin);
      }
    } catch {
      // Ignore cross-window access restrictions
    }
  });

  if (fromBridge) return fromBridge;

  // 2. Same-browser ephemeral sessionStorage fallback for text customization scoped per customer session
  try {
    const scopedKey = expectedScope ? getScopedReviewStorageKey(expectedScope) : TEMP_REVIEW_TEXT_KEY;
    const raw = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(scopedKey) : null;
    if (raw) {
      return buildReviewCustomizationFromDraft({ draftConfig: JSON.parse(raw) });
    }
  } catch {
    // Ignore storage parse failure
  }
  return null;
}

export function subscribeTemporaryReviewUpdates(onUpdate) {
  if (typeof BroadcastChannel === "undefined" || typeof onUpdate !== "function") return () => {};
  const expectedScope = getReviewScopeFromLocation();
  const ch = new BroadcastChannel(TEMP_REVIEW_CHANNEL);
  const handler = (ev) => {
    if (
      ev.data?.type === "TEMP_DRAFT_PAYLOAD" &&
      ev.data.packet &&
      (!expectedScope || !ev.data.scopeId || ev.data.scopeId === expectedScope)
    ) {
      onUpdate(buildReviewCustomizationFromDraft(ev.data.packet));
    }
  };
  ch.addEventListener("message", handler);
  return () => {
    ch.removeEventListener("message", handler);
    try {
      ch.close();
    } catch {}
  };
}

export function extractPublicSiteSlug(loc = typeof window !== "undefined" ? window.location : null) {
  if (!loc) return null;
  try {
    const params = new URLSearchParams(loc.search || "");
    const qSlug = params.get("site");
    if (qSlug && /^[a-zA-Z0-9_-]{3,80}$/.test(qSlug)) {
      return qSlug;
    }
    const pathMatch = /^\/(?:website|site)\/([a-zA-Z0-9_-]{3,80})(?:\/|$)/.exec(loc.pathname || "");
    if (pathMatch) {
      return pathMatch[1];
    }
  } catch {
    return null;
  }
  return null;
}

export async function fetchPublicCustomerSite(slug) {
  if (!slug) return null;
  try {
    const signal =
      typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
        ? AbortSignal.timeout(8000)
        : undefined;
    const res = await fetch(`/api/public/sites/${encodeURIComponent(slug)}`, {
      cache: "no-store",
      ...(signal ? { signal } : {}),
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data || typeof data !== "object" || Array.isArray(data)) return null;
    return data;
  } catch {
    return null;
  }
}

export function renderCustomizedHeadingLetters(headingEl, personName, doc = null) {
  const targetDoc = doc || headingEl?.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!headingEl || !personName || !targetDoc) return;
  const chars = Array.from(String(personName).trim().toUpperCase());
  headingEl.setAttribute("aria-label", chars.join(""));
  headingEl.innerHTML = "";

  const n = chars.length;
  const flowerIndices = new Set();
  if (n > 0) {
    const desired = Math.min(FLOWER_SLOTS.length, n);
    for (let i = 0; i < desired; i += 1) {
      const idx = Math.min(n - 1, Math.round((i * Math.max(1, n - 1)) / Math.max(1, desired - 1)));
      if (chars[idx] !== " ") {
        flowerIndices.add(idx);
      }
    }
  }

  let slotPtr = 0;
  chars.forEach((ch, idx) => {
    const wrap = targetDoc.createElement("span");
    wrap.className = "kayal-letter-wrap";
    wrap.dataset.letterIdx = String(idx);

    const letterSpan = targetDoc.createElement("span");
    letterSpan.className = "kayal-letter";
    letterSpan.textContent = ch === " " ? "\u00A0" : ch;
    wrap.appendChild(letterSpan);

    if (flowerIndices.has(idx) && ch !== " ") {
      const slot = FLOWER_SLOTS[slotPtr % FLOWER_SLOTS.length];
      slotPtr += 1;
      const anchor = targetDoc.createElement("span");
      anchor.className = `kayal-flower-anchor kayal-flower-anchor--${slot}`;
      anchor.dataset.flowerSlot = slot;
      anchor.setAttribute("aria-hidden", "true");
      wrap.appendChild(anchor);
    }

    headingEl.appendChild(wrap);
  });
}

function setCardMessageParagraphs(containerEl, messageText, doc = null, secondaryMessage = "") {
  const targetDoc = doc || containerEl?.ownerDocument || (typeof document !== "undefined" ? document : null);
  if (!containerEl || typeof messageText !== "string" || !targetDoc) return;
  const blocks = messageText
    .split(/\n{1,}/)
    .map((line) => line.trim())
    .filter(Boolean);
  containerEl.innerHTML = "";
  for (const line of blocks) {
    const p = targetDoc.createElement("p");
    p.textContent = line;
    containerEl.appendChild(p);
  }
  const extra = String(secondaryMessage || "").trim();
  if (extra) {
    const pExtra = targetDoc.createElement("p");
    if (pExtra.style) pExtra.style.fontStyle = "italic";
    pExtra.textContent = extra;
    containerEl.appendChild(pExtra);
  }
}

export function applyGlobalCardTheme(doc, cardTheme) {
  if (!doc || !cardTheme?.primaryColor) return null;
  const tokens = deriveGlobalCardTheme(cardTheme.primaryColor);
  const grid = typeof doc.querySelector === "function" ? doc.querySelector(".letters-grid") : null;
  const targets = [doc.documentElement, grid].filter((el) => Boolean(el?.style?.setProperty));

  if (targets.length === 0) return null;
  doc.body?.classList?.add?.("has-customer-theme");
  grid?.classList?.add?.("has-custom-card-theme");

  for (const el of targets) {
    el.style.setProperty("--ct-primary", tokens.primaryColor);
    el.style.setProperty("--ct-cover-bg", tokens.coverBg);
    el.style.setProperty("--ct-cover-text", tokens.coverText);
    el.style.setProperty("--ct-cover-muted", tokens.coverMuted);
    el.style.setProperty("--ct-back-bg", tokens.backBg);
    el.style.setProperty("--ct-back-heading", tokens.backHeading);
    el.style.setProperty("--ct-back-text", tokens.backText);
    el.style.setProperty("--ct-back-sig", tokens.backSig);
    el.style.setProperty("--ct-accent", tokens.accent);
    el.style.setProperty("--ct-accent-soft", tokens.accentSoft);
    el.style.setProperty("--ct-btn-bg", tokens.btnBg);
    el.style.setProperty("--ct-btn-text", tokens.btnText);
    el.style.setProperty("--ct-shadow", tokens.shadow);
  }
  return tokens;
}

export function applyCustomerToEntryDocument(doc, publicData) {
  if (!doc || !publicData) return {};
  const personName = String(publicData.personName || "").trim();
  if (personName) {
    doc.title = `Happy Birthday ${personName} — A Little Love Is Waiting`;
    const eyebrow = typeof doc.querySelector === "function" ? doc.querySelector(".stage-header .eyebrow") : null;
    if (eyebrow) {
      eyebrow.textContent = `A Private Birthday Experience For ${personName}`;
    }
  }
  if (publicData.cardTheme?.primaryColor) {
    const tokens = deriveGlobalCardTheme(publicData.cardTheme.primaryColor);
    const metaTheme = typeof doc.querySelector === "function" ? doc.querySelector('meta[name="theme-color"]') : null;
    metaTheme?.setAttribute?.("content", tokens.primaryColor);
    if (doc.documentElement?.style?.setProperty) {
      doc.documentElement.style.setProperty("--ct-primary", tokens.primaryColor);
      doc.documentElement.style.setProperty("--ct-accent", tokens.accent);
      doc.documentElement.style.setProperty("--ct-btn-bg", tokens.btnBg);
      doc.documentElement.style.setProperty("--ct-btn-text", tokens.btnText);
    }
  }
  return {
    personName,
    recipientGender: normalizeRecipientGender(
      publicData?.recipientGender ?? publicData?.personalDetails?.recipientGender,
      "female"
    ),
  };
}

export function buildCustomizedZones(publicData) {
  const customPhotos = Array.isArray(publicData?.photos) ? publicData.photos : [];
  const slotMap = new Map();
  customPhotos.forEach((item, idx) => {
    if (!item || typeof item !== "object") return;
    const explicitIdx = Number(item.slotIndex);
    const key = Number.isInteger(explicitIdx) && explicitIdx >= 0 ? explicitIdx : idx;
    slotMap.set(key, item);
  });

  let flatIdx = 0;
  return MEMORY_ZONES.map((zone) => ({
    ...zone,
    photos: zone.photos.map((photo) => {
      const currentIdx = flatIdx;
      flatIdx += 1;
      const slot = slotMap.get(currentIdx) || null;
      const uploadedUrl = slot?.url ? String(slot.url).trim() : null;
      const isVideo =
        Boolean(uploadedUrl) &&
        (slot?.mediaType === "video" ||
          String(slot?.mimeType || "").toLowerCase().startsWith("video/"));
      return {
        ...photo,
        title: slot?.title || photo.title,
        mediaType: isVideo ? "video" : "image",
        src: uploadedUrl,
        futurePath: uploadedUrl,
      };
    }),
  }));
}

export function applyCustomerToWorldDocument(doc, publicData) {
  if (!doc || !publicData) return {};

  const personUpper = String(publicData.personName || "").trim().toUpperCase();
  const personName = String(publicData.personName || "").trim();
  const partnerName = String(publicData.partnerName || "").trim();

  // 1. Butterfly birthday showcase heading, greeting & page metadata
  if (personName) {
    doc.title = `Happy Birthday ${personName} — Our Little World`;
  }
  const headingEl = doc.getElementById("birthday-name");
  if (headingEl && personUpper) {
    renderCustomizedHeadingLetters(headingEl, personUpper, doc);
  }
  const msgEl = doc.querySelector(".birthday-message");
  if (msgEl && personName) {
    msgEl.textContent = `Happy Birthday ${personName}!`;
  }

  // 2. Customize the two read-only birthday letter cards + single global Card Theme across all 3 cards
  const card1 = publicData.letters?.card01 || publicData.cards?.[0];
  const wishCard = doc.querySelector('[data-letter-card="wish"]');
  if (card1 && wishCard) {
    const wishHeading = wishCard.querySelector(".letter-inside-heading");
    const wishBody = doc.getElementById("wish-message-body");
    if (wishHeading && card1.heading) wishHeading.textContent = card1.heading;
    if (wishBody && card1.message) {
      setCardMessageParagraphs(wishBody, card1.message, doc, card1.secondaryMessage);
    }
    const sig = wishCard.querySelector(".letter-signature");
    if (sig && (card1.signature || partnerName)) {
      sig.textContent = card1.signature || `With love, ${partnerName}`;
    }
  }

  const card2 = publicData.letters?.card02 || publicData.cards?.[1];
  const youCard = doc.querySelector('[data-letter-card="you"]');
  if (card2 && youCard) {
    const youHeading = youCard.querySelector(".letter-inside-heading");
    const youBody = doc.getElementById("you-message-body");
    if (youHeading && card2.heading) youHeading.textContent = card2.heading;
    if (youBody && card2.message) {
      setCardMessageParagraphs(youBody, card2.message, doc, card2.secondaryMessage);
    }
    const sig = youCard.querySelector(".letter-signature");
    if (sig && (card2.signature || partnerName)) {
      sig.textContent = card2.signature || `Forever yours, ${partnerName}`;
    }
  }

  if (publicData.cardTheme) {
    const appliedTokens = applyGlobalCardTheme(doc, publicData.cardTheme);
    if (appliedTokens?.primaryColor) {
      const metaTheme = typeof doc.querySelector === "function" ? doc.querySelector('meta[name="theme-color"]') : null;
      metaTheme?.setAttribute?.("content", appliedTokens.primaryColor);
    }
  }

  // 3. Preserve Stage 01 & Replay links scoped cleanly to review mode or this customer's public URL
  const isWebsitePrefix =
    publicData.publicUrl?.startsWith("/website/") ||
    (typeof window !== "undefined" && String(window.location?.pathname || "").startsWith("/website/"));
  const publicSiteHref = publicData.isReviewDraft
    ? "/review"
    : publicData.publicUrl || `${isWebsitePrefix ? "/website" : "/site"}/${encodeURIComponent(publicData.publicSlug)}`;
  doc.querySelectorAll('a[href="./entry.html"], a[href="./index.html"]').forEach((link) => {
    link.setAttribute("href", publicSiteHref);
  });

  // 4. Stage 03 Proposal Popup & YES Celebration Message
  if (publicData.proposal && typeof publicData.proposal === "object") {
    const proposal = normalizeProposalConfig(publicData.proposal);
    const questionEl = doc.getElementById("proposal-question-heading");
    const descEl = doc.getElementById("proposal-description");
    const yesBtnEl = doc.getElementById("proposal-yes-btn");
    const noBtnEl = doc.getElementById("proposal-no-btn");
    const celebHeadlineEl = doc.getElementById("celebration-heading");
    const finalMessageWrap = doc.getElementById("final-birthday-message");

    if (questionEl) questionEl.textContent = proposal.questionHeading;
    if (descEl) {
      descEl.textContent = proposal.description;
      descEl.hidden = false;
    }
    if (yesBtnEl) yesBtnEl.textContent = proposal.yesButtonText;
    if (noBtnEl) noBtnEl.textContent = proposal.noButtonText;
    if (celebHeadlineEl) celebHeadlineEl.textContent = proposal.celebrationHeading;

    if (finalMessageWrap) {
      finalMessageWrap.innerHTML = "";
      if (partnerName) {
        const titleEl = doc.createElement("p");
        titleEl.className = "final-promise-title";
        titleEl.textContent = `A Little Promise From ${partnerName}...`;
        finalMessageWrap.appendChild(titleEl);
      }
      const chunks = proposal.celebrationMessage
        .split(/\n{2,}/)
        .map((c) => c.trim())
        .filter(Boolean);
      chunks.forEach((chunk, idx) => {
        const p = doc.createElement("p");
        p.className =
          idx === chunks.length - 1
            ? "final-promise-line final-promise-closing"
            : "final-promise-line";
        p.textContent = chunk;
        finalMessageWrap.appendChild(p);
      });
    }
  } else {
    const celebHeadlineEl = doc.getElementById("celebration-heading");
    if (celebHeadlineEl && personUpper) {
      celebHeadlineEl.textContent = `HAPPY BIRTHDAY ${personUpper}`;
    }
    if (partnerName) {
      const promiseTitle = doc.querySelector(".final-promise-title");
      if (promiseTitle) {
        promiseTitle.textContent = `A Little Promise From ${partnerName}...`;
      }
    }
  }

  return {
    customZones: buildCustomizedZones(publicData),
    portraitUrl: publicData.portrait?.url || null,
    customTrackUrl: publicData.music?.url || null,
    recipientGender: normalizeRecipientGender(
      publicData?.recipientGender ?? publicData?.personalDetails?.recipientGender,
      "female"
    ),
  };
}
