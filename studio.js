import { MEMORY_ZONES } from "./worldConfig.js";
import {
  CARD_THEME_PRESETS,
  DEFAULT_GLOBAL_CARD_THEME,
  DEFAULT_PROPOSAL_CONFIG,
  PHOTO_SLOT_COUNT,
  deriveGlobalCardTheme,
  normalizeHexColor,
  normalizeProposalConfig,
  normalizeRecipientGender,
  validateAudioInput,
  validateCustomizationFields,
  validateHallMediaInput,
  validatePhotoInput,
} from "./mediaValidation.js";
import {
  TEMP_REVIEW_CHANNEL,
  TEMP_REVIEW_TEXT_KEY,
  getReviewScopeFromLocation,
  getScopedReviewStorageKey,
} from "./publicSiteLoader.js";
import { executeDirectUploadGrant } from "./directMediaUpload.js";

function parsePublicMediaUrlRef(rawUrl) {
  const s = String(rawUrl || "").trim();
  const m = /^\/api\/media\/([^/?#]+)\/([^/?#]+)/.exec(s);
  if (m) {
    return { sourceSlug: decodeURIComponent(m[1]), sourceSlotKey: decodeURIComponent(m[2]) };
  }
  return null;
}

const SLOT_METADATA = MEMORY_ZONES.flatMap((zone) =>
  zone.photos.map((photo) => ({
    zoneTitle: zone.title,
    side: photo.side === "left" ? "Left Wall" : "Right Wall",
  }))
);

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error("Could not read selected file."));
    reader.readAsDataURL(file);
  });
}

async function readImageAsUploadDataUrl(file) {
  const rawType = String(file?.type || "").toLowerCase();
  const rawSize = Number(file?.size || 0);
  // Preserve original resolution, lossless PNG format, and full bytes whenever safe under JSON body limits
  if (
    rawSize <= 3_100_000 ||
    !rawType.startsWith("image/") ||
    typeof Image === "undefined" ||
    typeof document === "undefined" ||
    typeof URL?.createObjectURL !== "function"
  ) {
    const dataUrl = await readFileAsDataUrl(file);
    return { dataUrl, mimeType: file?.type || "image/jpeg", fileName: file?.name || "photo.jpg" };
  }

  let objectUrl = null;
  try {
    objectUrl = URL.createObjectURL(file);
    const img = await new Promise((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Image decode failed"));
      el.src = objectUrl;
    });

    const srcW = Math.max(1, img.naturalWidth || img.width || 1);
    const srcH = Math.max(1, img.naturalHeight || img.height || 1);
    const maxEdge = 2560;
    const scale = Math.min(1, maxEdge / Math.max(srcW, srcH));
    const dstW = Math.max(1, Math.round(srcW * scale));
    const dstH = Math.max(1, Math.round(srcH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = dstW;
    canvas.height = dstH;
    const ctx = canvas.getContext?.("2d");
    if (!ctx) {
      const dataUrl = await readFileAsDataUrl(file);
      return { dataUrl, mimeType: file?.type || "image/jpeg", fileName: file?.name || "photo.jpg" };
    }
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, dstW, dstH);

    // Preserve WebP/PNG crispness where possible; only fall back to high-quality JPEG if payload remains too large
    const targetMime = rawType === "image/png" ? "image/png" : rawType;
    let outUrl = canvas.toDataURL(targetMime, 0.92);
    let finalMime = targetMime;
    if (outUrl.length > 3_400_000) {
      finalMime = rawType === "image/webp" ? "image/webp" : "image/jpeg";
      outUrl = canvas.toDataURL(finalMime, 0.9);
    }
    if (outUrl.length > 3_400_000) {
      finalMime = "image/jpeg";
      outUrl = canvas.toDataURL(finalMime, 0.84);
    }
    const baseName = String(file?.name || "photo").replace(/\.[^.]+$/, "");
    const ext = finalMime === "image/png" ? ".png" : finalMime === "image/webp" ? ".webp" : ".jpg";
    return { dataUrl: outUrl, mimeType: finalMime, fileName: `${baseName}${ext}` };
  } catch {
    const dataUrl = await readFileAsDataUrl(file);
    return { dataUrl, mimeType: file?.type || "image/jpeg", fileName: file?.name || "photo.jpg" };
  } finally {
    if (objectUrl) URL.revokeObjectURL?.(objectUrl);
  }
}

function getThemePresetName(primaryColor) {
  const norm = normalizeHexColor(primaryColor);
  const found = CARD_THEME_PRESETS.find((p) => p.primaryColor === norm);
  return found ? found.name : "Custom Theme";
}

function sortWebsitesNewestFirst(list = []) {
  if (!Array.isArray(list)) return [];
  const seenIds = new Set();
  const seenSlugs = new Set();
  const deduped = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const idKey = item.websiteId ? String(item.websiteId) : "";
    const slugKey = item.publicSlug ? String(item.publicSlug) : "";
    if ((idKey && seenIds.has(idKey)) || (slugKey && seenSlugs.has(slugKey))) continue;
    if (idKey) seenIds.add(idKey);
    if (slugKey) seenSlugs.add(slugKey);
    deduped.push(item);
  }
  return deduped.sort((a, b) => {
    const verA = Number(a.versionNumber || a.generationNumber || 0);
    const verB = Number(b.versionNumber || b.generationNumber || 0);
    if (verB !== verA) return verB - verA;
    const tA = a.createdAt ? Date.parse(a.createdAt) || 0 : 0;
    const tB = b.createdAt ? Date.parse(b.createdAt) || 0 : 0;
    return tB - tA;
  });
}

function formatHistoryTimestamp(rawIso) {
  if (!rawIso) return "Recently published";
  const date = new Date(rawIso);
  if (Number.isNaN(date.getTime())) return String(rawIso);
  try {
    return new Intl.DateTimeFormat(undefined, {
      dateStyle: "medium",
      timeStyle: "short",
    }).format(date);
  } catch {
    return date.toISOString();
  }
}

async function fetchUrlAsDataUrl(url, fallbackMime = "") {
  if (!url || typeof fetch !== "function") return null;
  try {
    const res = await fetch(url, { credentials: "same-origin" });
    if (!res.ok || typeof res.blob !== "function") return null;
    const blob = await res.blob();
    if (!blob || blob.size <= 0) return null;
    const dataUrl = await readFileAsDataUrl(blob);
    return {
      dataUrl,
      mimeType: blob.type || fallbackMime || "",
    };
  } catch {
    return null;
  }
}

class StudioController {
  constructor() {
    this.editToken = null;
    this.editSlug = null;
    this.requestedUrlToken = null;
    this.requestedLicenseId = null;
    this.isGenerating = false;
    this.lastSubmitAttemptAt = 0;
    this.lastBlockedKeyAt = 0;
    this.lastPointerArmAt = 0;
    this.activeLicense = null;
    this.generatedWebsites = [];
    this.isLoadingHistory = false;
    this.historyError = "";
    this.loadedVersionNumber = null;
    this.activePreviewStage = "letters"; // "letters" | "proposal" | "celebration"
    this.activePreviewCardIdx = 0; // 0 = WISH, 1 = YOU, 2 = OUR WORLD

    // Single shared global Card Theme state governing all 3 cards
    this.cardTheme = { ...DEFAULT_GLOBAL_CARD_THEME };

    this.photoSlots = Array.from({ length: PHOTO_SLOT_COUNT }, (_, idx) => ({
      slotIndex: idx,
      action: null,
      mediaKind: "image",
      fileName: null,
      mimeType: null,
      file: null,
      objectUrl: null,
      existingUrl: null,
      error: "",
    }));
    this.portraitState = { action: null, fileName: null, mimeType: null, file: null, objectUrl: null, existingUrl: null };
    this.musicState = { action: null, fileName: null, mimeType: null, file: null, objectUrl: null, existingUrl: null };

    this.reviewChannel =
      typeof BroadcastChannel !== "undefined" ? new BroadcastChannel(TEMP_REVIEW_CHANNEL) : null;
    this.reviewPopup = null;

    this.cacheDom();
    this.renderPresetButtons();
    this.syncThemeControls();
    this.renderPhotoSlots();
    this.bindEvents();
    this.bindLicenseEvents();
    this.bindReviewBridge();
    this.updateLivePreview();
    this.initModeFromUrl();
  }

  cacheDom() {
    this.modePill = document.getElementById("studio-mode-pill");
    this.logoutBtn = document.getElementById("studio-logout-btn");
    this.licenseGateEl = document.getElementById("license-gate-panel");
    this.gateTabActivate = document.getElementById("gate-tab-activate");
    this.gateTabRecover = document.getElementById("gate-tab-recover");
    this.activateForm = document.getElementById("license-activate-form");
    this.licenseCodeInput = document.getElementById("license-code-input");
    this.activateBtn = document.getElementById("license-activate-btn");
    this.recoverForm = document.getElementById("license-recover-form");
    this.recoverLicenseInput = document.getElementById("recover-license-input");
    this.recoverKeyInput = document.getElementById("recover-key-input");
    this.recoverBtn = document.getElementById("license-recover-btn");
    this.licenseGateError = document.getElementById("license-gate-error");

    this.recoveryBannerEl = document.getElementById("recovery-key-banner");
    this.recoveryKeyValEl = document.getElementById("recovery-key-value");
    this.creditsBarEl = document.getElementById("saas-credits-bar");
    this.licenseBadgeEl = document.getElementById("saas-license-badge");
    this.licensePrefixEl = document.getElementById("saas-license-prefix");
    this.creditsPillEl = document.getElementById("saas-credits-pill");
    this.generatedSitesCard = document.getElementById("generated-websites-card");
    this.generatedSitesList = document.getElementById("generated-websites-list");
    this.generatedSitesLoadingEl = document.getElementById("generated-websites-loading");
    this.generatedSitesErrorEl = document.getElementById("generated-websites-error");
    this.generatedSitesEmptyEl = document.getElementById("generated-websites-empty");
    this.refreshWebsitesBtn = document.getElementById("refresh-websites-btn");
    this.draftVersionBannerEl = document.getElementById("draft-version-banner");
    this.inlineGenNoticeEl = document.getElementById("inline-generation-notice");
    this.inlineGenTextEl = document.getElementById("inline-generation-text");
    this.inlineOpenWebsiteLink = document.getElementById("inline-open-website-link");
    this.submitCreditsNote = document.getElementById("submit-credits-note");

    this.authErrorEl = document.getElementById("edit-auth-error");
    this.secretBannerEl = document.getElementById("secret-owner-banner");
    this.ownerPublicLinkEl = document.getElementById("owner-current-public-link");
    this.workspaceEl = document.getElementById("studio-workspace");
    this.successScreenEl = document.getElementById("success-screen");
    this.formEl = document.getElementById("customization-form");
    this.submitBtn = document.getElementById("create-website-btn");
    this.formErrorBanner = document.getElementById("form-error-banner");
    this.editLinkOptionsEl = document.getElementById("edit-link-options");
    this.regenerateSlugEl = document.getElementById("regenerate-slug-checkbox");
    this.uploadProgressPanelEl = document.getElementById("upload-progress-panel");
    this.uploadProgressLabelEl = document.getElementById("upload-progress-label");
    this.uploadProgressPctEl = document.getElementById("upload-progress-pct");
    this.uploadProgressFillEl = document.getElementById("upload-progress-fill");
    this.cancelUploadBtn = document.getElementById("cancel-upload-btn");
    this.activeUploadAbortController = null;
    this.resultCreditsText = document.getElementById("result-credits-text");
    this.resultEditBox = document.getElementById("result-edit-box");

    // Personal Details & Two Letters
    this.personNameInput = document.getElementById("person-name-input");
    this.partnerNameInput = document.getElementById("partner-name-input");
    this.recipientGenderMaleInput = document.getElementById("recipient-gender-male");
    this.recipientGenderFemaleInput = document.getElementById("recipient-gender-female");
    this.recipientGenderErrorEl = document.getElementById("recipient-gender-error");
    this.recipientGenderValue = "";
    this.card1HeadingInput = document.getElementById("card1-heading-input");
    this.card1MsgInput = document.getElementById("card1-message-input");
    this.card1SecondaryInput = document.getElementById("card1-secondary-input");
    this.card1SignatureInput = document.getElementById("card1-signature-input");

    this.card2HeadingInput = document.getElementById("card2-heading-input");
    this.card2MsgInput = document.getElementById("card2-message-input");
    this.card2SecondaryInput = document.getElementById("card2-secondary-input");
    this.card2SignatureInput = document.getElementById("card2-signature-input");

    // Stage 03 Proposal & YES Celebration inputs
    this.proposalQuestionInput = document.getElementById("proposal-question-input");
    this.proposalDescInput = document.getElementById("proposal-description-input");
    this.proposalYesInput = document.getElementById("proposal-yes-input");
    this.proposalNoInput = document.getElementById("proposal-no-input");
    this.celebrationHeadingInput = document.getElementById("celebration-heading-input");
    this.celebrationMsgInput = document.getElementById("celebration-message-input");

    // Single Global Card Theme controls
    this.presetsGridEl = document.getElementById("card-presets-grid");
    this.themePickerEl = document.getElementById("card-theme-picker");
    this.themeHexInputEl = document.getElementById("card-theme-hex");
    this.themeSwatchRingEl = document.getElementById("theme-swatch-ring");
    this.themeErrorEl = document.getElementById("card-theme-error");
    this.contrastBadgeEl = document.getElementById("contrast-badge");
    this.contrastDetailEl = document.getElementById("contrast-detail");

    // Media slots
    this.photoGridEl = document.getElementById("photo-slots-grid");
    this.portraitBoxEl = document.getElementById("portrait-preview-box");
    this.portraitStatusEl = document.getElementById("portrait-status-text");
    this.portraitInputEl = document.getElementById("portrait-file-input");
    this.portraitRemoveBtn = document.getElementById("portrait-remove-btn");
    this.portraitErrorEl = document.getElementById("portrait-error");

    this.musicNameEl = document.getElementById("music-file-name");
    this.musicPlayerEl = document.getElementById("music-preview-player");
    this.musicInputEl = document.getElementById("music-file-input");
    this.musicRemoveBtn = document.getElementById("music-remove-btn");
    this.musicErrorEl = document.getElementById("music-error");

    // Live preview refs
    this.previewNameEl = document.getElementById("preview-person-name");
    this.previewGreetingEl = document.getElementById("preview-greeting");
    this.previewBylineEl = document.getElementById("preview-byline");
    this.previewLetterCardEl = document.getElementById("preview-letter-card");
    this.previewCardNumEl = document.getElementById("preview-card-num");
    this.previewFrontTitleEl = document.getElementById("preview-card-front-title");
    this.previewCardHeadingEl = document.getElementById("preview-card-heading");
    this.previewCardBodyEl = document.getElementById("preview-card-body");
    this.previewCardSecondaryEl = document.getElementById("preview-card-secondary");
    this.previewWorldCtaEl = document.getElementById("preview-world-cta");
    this.previewCardSigEl = document.getElementById("preview-card-sig");

    this.previewLettersStageEl = document.getElementById("preview-letters-stage");
    this.previewProposalStageEl = document.getElementById("preview-proposal-stage");
    this.previewCelebrationStageEl = document.getElementById("preview-celebration-stage");
    this.previewProposalHeadingEl = document.getElementById("preview-proposal-heading");
    this.previewProposalDescEl = document.getElementById("preview-proposal-desc");
    this.previewProposalYesEl = document.getElementById("preview-proposal-yes");
    this.previewProposalNoEl = document.getElementById("preview-proposal-no");
    this.previewCelebrationHeadingEl = document.getElementById("preview-celebration-heading");
    this.previewCelebrationMsgEl = document.getElementById("preview-celebration-message");

    this.summaryThemeDotEl = document.getElementById("summary-theme-dot");
    this.summaryThemeNameEl = document.getElementById("summary-theme-name");
    this.summaryThemeHexEl = document.getElementById("summary-theme-hex");

    this.previewPhotoCountEl = document.getElementById("preview-photo-count");
    this.previewPortraitStatusEl = document.getElementById("preview-portrait-status");
    this.previewMusicStatusEl = document.getElementById("preview-music-status");

    // Success refs
    this.successHeadingEl = document.getElementById("success-heading");
    this.resultPublicUrlEl = document.getElementById("result-public-url");
    this.resultEditUrlEl = document.getElementById("result-edit-url");
    this.openWebsiteBtn = document.getElementById("open-website-btn");
  }

  bindLicenseEvents() {
    const switchGate = (mode) => {
      const isAct = mode === "activate";
      this.gateTabActivate?.classList.toggle("is-active", isAct);
      this.gateTabRecover?.classList.toggle("is-active", !isAct);
      if (this.activateForm) this.activateForm.hidden = !isAct;
      if (this.recoverForm) this.recoverForm.hidden = isAct;
      if (this.licenseGateError) this.licenseGateError.hidden = true;
    };
    this.gateTabActivate?.addEventListener("click", () => switchGate("activate"));
    this.gateTabRecover?.addEventListener("click", () => switchGate("recover"));

    this.activateForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this.licenseGateError.hidden = true;
      this.activateBtn.disabled = true;
      try {
        const res = await fetch("/api/license/activate", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            urlToken: this.requestedUrlToken || null,
            licenseCode: this.licenseCodeInput.value.trim(),
            licenseId: this.requestedLicenseId || null,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          this.licenseGateError.textContent = (json.errors || ["Invalid license code."]).join(" ");
          this.licenseGateError.hidden = false;
          return;
        }
        this.applyAuthenticatedLicenseSession(json);
      } catch {
        this.licenseGateError.textContent = "Unable to verify license right now.";
        this.licenseGateError.hidden = false;
      } finally {
        this.activateBtn.disabled = false;
      }
    });

    this.recoverForm?.addEventListener("submit", async (e) => {
      e.preventDefault();
      this.licenseGateError.hidden = true;
      this.recoverBtn.disabled = true;
      try {
        const res = await fetch("/api/license/recover", {
          method: "POST",
          credentials: "same-origin",
          cache: "no-store",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            urlToken: this.requestedUrlToken || null,
            licenseCode: this.recoverLicenseInput.value.trim(),
            recoveryCode: this.recoverKeyInput.value.trim(),
            licenseId: this.requestedLicenseId || null,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          this.licenseGateError.textContent = (json.errors || ["Recovery failed."]).join(" ");
          this.licenseGateError.hidden = false;
          return;
        }
        this.applyAuthenticatedLicenseSession(json);
      } catch {
        this.licenseGateError.textContent = "Unable to recover session.";
        this.licenseGateError.hidden = false;
      } finally {
        this.recoverBtn.disabled = false;
      }
    });

    this.logoutBtn?.addEventListener("click", async () => {
      await fetch("/api/license/logout", { method: "POST", credentials: "same-origin" }).catch(() => {});
      this.activeLicense = null;
      this.generatedWebsites = [];
      this.revokeAllDraftObjectUrls();
      sessionStorage?.removeItem?.(TEMP_REVIEW_TEXT_KEY);
      const target = this.requestedUrlToken
        ? `/customer/${encodeURIComponent(this.requestedUrlToken)}`
        : this.requestedLicenseId
          ? `/customer?license=${encodeURIComponent(this.requestedLicenseId)}`
          : "/";
      window.location.replace(target);
    });

    document.getElementById("copy-recovery-key-btn")?.addEventListener("click", async (e) => {
      await navigator.clipboard?.writeText(this.recoveryKeyValEl?.textContent || "").catch(() => {});
      e.currentTarget.textContent = "Copied ✓";
      setTimeout(() => {
        e.currentTarget.textContent = "Copy Key";
      }, 1500);
    });
    document.getElementById("dismiss-recovery-btn")?.addEventListener("click", () => {
      this.recoveryBannerEl.hidden = true;
    });

    const openReview = () => {
      this.syncTemporaryDraftStorage();
      const scope = this.getReviewScopeId();
      const targetUrl = scope ? `/review?scope=${encodeURIComponent(scope)}` : "/review";
      if (this.reviewPopup && !this.reviewPopup.closed) {
        this.broadcastLiveReviewDraft();
        this.reviewPopup.focus();
      } else {
        this.reviewPopup = window.open(targetUrl, scope ? `olw-live-review-${scope.slice(0, 12)}` : "olw-live-review");
      }
    };
    document.getElementById("open-live-review-btn")?.addEventListener("click", openReview);
    document.getElementById("open-live-review-top-btn")?.addEventListener("click", openReview);
    this.refreshWebsitesBtn?.addEventListener("click", () => {
      this.refreshGeneratedWebsitesHistory();
    });
  }

  getReviewScopeId() {
    const locScope = getReviewScopeFromLocation(typeof window !== "undefined" ? window.location : null);
    return String(this.requestedUrlToken || this.requestedLicenseId || this.activeLicense?.id || locScope || "")
      .trim()
      .replace(/[^a-zA-Z0-9_-]/g, "");
  }

  applyAuthenticatedLicenseSession(session) {
    this.activeLicense = session.license || null;
    this.generatedWebsites = sortWebsitesNewestFirst(session.websites || []);
    this.historyError = "";
    if (this.licenseGateEl) this.licenseGateEl.hidden = true;
    this.authErrorEl.hidden = true;
    this.workspaceEl.hidden = false;
    this.creditsBarEl.hidden = false;
    this.logoutBtn.hidden = false;
    this.modePill.textContent = "Studio Unlocked";

    // Transfer Admin-issued Customer Name into Studio Birthday Person's Name if still untouched default
    const adminCustomerName = String(this.activeLicense?.customerName || this.activeLicense?.customerLabel || "").trim();
    const currentPersonVal = String(this.personNameInput?.value || "").trim();
    if (
      adminCustomerName &&
      adminCustomerName.toLowerCase() !== "customer" &&
      this.personNameInput &&
      (!currentPersonVal || currentPersonVal === "Someone Special")
    ) {
      this.personNameInput.value = adminCustomerName.slice(0, 40);
    }

    if (session.recoveryCode && this.recoveryKeyValEl && this.recoveryBannerEl) {
      this.recoveryKeyValEl.textContent = session.recoveryCode;
      this.recoveryBannerEl.hidden = false;
    }

    this.renderLicenseStatusUi();
    this.updateLivePreview();
    this.syncTemporaryDraftStorage();
  }

  renderLicenseStatusUi() {
    if (!this.activeLicense) return;
    const used = Number(this.activeLicense.generationsUsed || 0);
    const max = Number(this.activeLicense.maxGenerations || 3);
    const rem = Math.max(0, max - used);
    this.activeLicense.generationsRemaining = rem;

    if (this.licensePrefixEl) this.licensePrefixEl.textContent = this.activeLicense.codePrefix || "BDAY-****";
    if (this.licenseBadgeEl) {
      const st = String(this.activeLicense.activationStatus || "active");
      this.licenseBadgeEl.textContent = st.toUpperCase();
      this.licenseBadgeEl.className = `status-badge status-badge--${st}`;
    }
    if (this.creditsPillEl) {
      this.creditsPillEl.textContent = `${rem} of ${max} Credits Remaining (${used} Used)`;
    }

    if (!this.editToken) {
      if (rem <= 0) {
        this.submitBtn.disabled = true;
        this.submitBtn.textContent = `GENERATION LIMIT REACHED (0 / ${max} LEFT)`;
        if (this.submitCreditsNote) {
          this.submitCreditsNote.textContent = `You have used all ${max} website generations on this license. You can continue editing drafts and using Live Review unlimitedly (0 credits left to publish new versions).`;
        }
      } else {
        this.submitBtn.disabled = false;
        this.submitBtn.textContent = `GENERATE WEBSITE (${rem} Remaining)`;
        if (this.submitCreditsNote) {
          this.submitCreditsNote.textContent = `Live Review uses 0 credits. Clicking Generate permanently uploads media and creates a new website snapshot (uses 1 credit · ${rem} left).`;
        }
      }
      this.renderGeneratedWebsitesHistory();
    }
  }

  renderGeneratedWebsitesHistory() {
    if (!this.generatedSitesCard || !this.generatedSitesList || this.editToken) return;
    this.generatedSitesCard.hidden = false;

    if (this.generatedSitesLoadingEl) {
      this.generatedSitesLoadingEl.hidden = !this.isLoadingHistory;
    }
    if (this.generatedSitesErrorEl) {
      this.generatedSitesErrorEl.textContent = this.historyError || "";
      this.generatedSitesErrorEl.hidden = !this.historyError;
    }

    const list = sortWebsitesNewestFirst(this.generatedWebsites);
    if (this.generatedSitesEmptyEl) {
      this.generatedSitesEmptyEl.hidden = this.isLoadingHistory || list.length > 0;
    }

    this.generatedSitesList.innerHTML = "";
    const origin = window.location?.origin || "";

    for (const site of list) {
      const versionNum = Number(site.versionNumber || site.generationNumber || 1);
      const displayName = String(site.displayName || "").trim();
      const partnerName = String(site.partnerName || "").trim();
      const websiteName =
        String(site.websiteName || "").trim() ||
        (displayName && partnerName ? `${displayName} & ${partnerName}` : displayName || `Birthday Website v${versionNum}`);
      const statusText = String(site.status || (site.isActive === false ? "inactive" : "published")).toUpperCase();
      const relUrl = site.publicUrl || (site.publicSlug ? `/website/${site.publicSlug}` : "#");
      const fullUrl = relUrl.startsWith("http") ? relUrl : `${origin}${relUrl}`;

      const card = document.createElement("article");
      card.className = "website-history-card";
      card.dataset.websiteId = String(site.websiteId || "");
      card.dataset.versionNumber = String(versionNum);
      card.dataset.publicSlug = String(site.publicSlug || "");

      const topRow = document.createElement("div");
      topRow.className = "website-history-card__top";

      const versionBadge = document.createElement("span");
      versionBadge.className = "history-version-badge";
      versionBadge.textContent = `Version ${versionNum}`;

      const statusBadge = document.createElement("span");
      statusBadge.className = `history-status-badge${site.isActive === false ? " history-status-badge--inactive" : ""}`;
      statusBadge.textContent = statusText;

      topRow.appendChild(versionBadge);
      topRow.appendChild(statusBadge);

      const titleEl = document.createElement("h3");
      titleEl.className = "website-history-card__title";
      titleEl.textContent = websiteName;

      const dateEl = document.createElement("p");
      dateEl.className = "website-history-card__date";
      dateEl.textContent = `Generated: ${formatHistoryTimestamp(site.createdAt)}`;

      const urlRow = document.createElement("div");
      urlRow.className = "website-history-card__urlrow";

      const urlInput = document.createElement("input");
      urlInput.type = "text";
      urlInput.readOnly = true;
      urlInput.value = fullUrl;
      urlInput.setAttribute?.("aria-label", `Public URL for Version ${versionNum}`);

      const copyBtn = document.createElement("button");
      copyBtn.type = "button";
      copyBtn.className = "btn-outline-gold website-history-card__copy";
      copyBtn.textContent = "Copy";
      copyBtn.addEventListener("click", () => this.copyInputValue(urlInput, copyBtn));

      urlRow.appendChild(urlInput);
      urlRow.appendChild(copyBtn);

      const actionsRow = document.createElement("div");
      actionsRow.className = "website-history-card__actions";

      const openBtn = document.createElement("a");
      openBtn.className = "btn-gold";
      openBtn.href = relUrl;
      openBtn.target = "_blank";
      openBtn.rel = "noopener";
      openBtn.textContent = "OPEN WEBSITE ↗";

      const editVersionBtn = document.createElement("button");
      editVersionBtn.type = "button";
      editVersionBtn.className = "btn-outline-gold";
      editVersionBtn.textContent = "EDIT / CREATE NEXT VERSION";
      editVersionBtn.dataset.loadVersionSlug = String(site.publicSlug || "");
      editVersionBtn.addEventListener("click", () => {
        if (site.publicSlug) {
          this.loadWebsiteVersionIntoDraft(site.publicSlug, versionNum);
        }
      });

      actionsRow.appendChild(openBtn);
      actionsRow.appendChild(editVersionBtn);

      card.appendChild(topRow);
      card.appendChild(titleEl);
      card.appendChild(dateEl);
      card.appendChild(urlRow);
      card.appendChild(actionsRow);
      this.generatedSitesList.appendChild(card);
    }
  }

  async refreshGeneratedWebsitesHistory({ silentLoading = false, preserveEntries = [] } = {}) {
    if (this.editToken || !this.activeLicense) return;
    if (!silentLoading) {
      this.isLoadingHistory = true;
      this.historyError = "";
      this.renderGeneratedWebsitesHistory();
    }
    try {
      const q = [];
      if (this.requestedUrlToken) q.push(`token=${encodeURIComponent(this.requestedUrlToken)}`);
      if (this.requestedLicenseId) q.push(`license=${encodeURIComponent(this.requestedLicenseId)}`);
      const res = await fetch(`/api/license/websites${q.length ? `?${q.join("&")}` : ""}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.ok) {
        if (!silentLoading) {
          this.historyError = (json?.errors || ["Could not load your generated websites."]).join(" ");
        }
        return;
      }
      if (json.license) {
        this.activeLicense = { ...this.activeLicense, ...json.license };
      }
      if (Array.isArray(json.websites)) {
        const merged = [...json.websites, ...(Array.isArray(preserveEntries) ? preserveEntries : [])];
        this.generatedWebsites = sortWebsitesNewestFirst(merged);
      }
      this.historyError = "";
    } catch {
      if (!silentLoading) {
        this.historyError = "Unable to connect right now to refresh website history.";
      }
    } finally {
      this.isLoadingHistory = false;
      this.renderLicenseStatusUi();
    }
  }

  async loadWebsiteVersionIntoDraft(publicSlug, versionNumber = null) {
    if (!publicSlug) return;
    this.formErrorBanner.hidden = true;
    try {
      const res = await fetch(`/api/public/sites/${encodeURIComponent(publicSlug)}`, { cache: "no-store" });
      const json = await res.json().catch(() => null);
      const siteData = json?.website || json?.publicData || json?.site || json;
      if (!res.ok || !siteData || (!siteData.personName && !siteData.cards)) {
        this.formErrorBanner.textContent = "Could not load that website version into the Studio editor.";
        this.formErrorBanner.hidden = false;
        return;
      }
      const loadedVer = Number(versionNumber || siteData.generationNumber || 1);
      this.loadedVersionNumber = loadedVer;
      this._hydrateDraftFromConfig(siteData);
      this.workspaceEl.hidden = false;
      if (this.draftVersionBannerEl) {
        const rem = Math.max(0, Number(this.activeLicense?.generationsRemaining ?? 0));
        this.draftVersionBannerEl.textContent =
          rem > 0
            ? `Editing draft from Version ${loadedVer} — customize anything below and click GENERATE WEBSITE when ready (${rem} credits remaining).`
            : `Viewing/editing draft from Version ${loadedVer} (0 generation credits left — you can still inspect & Live Review).`;
        this.draftVersionBannerEl.hidden = false;
      }
      this.workspaceEl.scrollIntoView?.({ behavior: "smooth", block: "start" });
      this.personNameInput?.focus?.();
    } catch {
      this.formErrorBanner.textContent = "Unable to load that version right now. Check your connection and try again.";
      this.formErrorBanner.hidden = false;
    }
  }

  revokeAllDraftObjectUrls() {
    for (const s of this.photoSlots) {
      if (s.objectUrl) {
        URL.revokeObjectURL?.(s.objectUrl);
        s.objectUrl = null;
      }
    }
    if (this.portraitState.objectUrl) {
      URL.revokeObjectURL?.(this.portraitState.objectUrl);
      this.portraitState.objectUrl = null;
    }
    if (this.musicState.objectUrl) {
      URL.revokeObjectURL?.(this.musicState.objectUrl);
      this.musicState.objectUrl = null;
    }
  }

  hasRecipientGenderControl() {
    return (
      String(this.recipientGenderMaleInput?.tagName || "").toUpperCase() === "INPUT" ||
      String(this.recipientGenderFemaleInput?.tagName || "").toUpperCase() === "INPUT"
    );
  }

  getSelectedRecipientGender() {
    if (this.recipientGenderMaleInput?.checked) return "male";
    if (this.recipientGenderFemaleInput?.checked) return "female";
    if (!this.hasRecipientGenderControl()) {
      const normalized = normalizeRecipientGender(this.recipientGenderValue);
      return normalized || "female";
    }
    return "";
  }

  setSelectedRecipientGender(gender, { fallbackIfMissing = false } = {}) {
    const normalized = normalizeRecipientGender(gender, fallbackIfMissing ? "female" : null);
    this.recipientGenderValue = normalized || "";
    if (this.recipientGenderMaleInput) {
      this.recipientGenderMaleInput.checked = normalized === "male";
    }
    if (this.recipientGenderFemaleInput) {
      this.recipientGenderFemaleInput.checked = normalized === "female";
    }
    this.syncRecipientGenderCards();
  }

  syncRecipientGenderCards() {
    const selected = this.getSelectedRecipientGender();
    document.querySelectorAll("[data-gender-card]").forEach((card) => {
      const val = card.getAttribute("data-gender-card");
      card.classList.toggle("is-selected", Boolean(selected && val === selected));
    });
    if (this.recipientGenderErrorEl && selected) {
      this.recipientGenderErrorEl.hidden = true;
    }
  }

  buildTemporaryReviewPacket() {
    const proposal = normalizeProposalConfig({
      questionHeading: this.proposalQuestionInput?.value,
      description: this.proposalDescInput?.value,
      yesButtonText: this.proposalYesInput?.value,
      noButtonText: this.proposalNoInput?.value,
      celebrationHeading: this.celebrationHeadingInput?.value,
      celebrationMessage: this.celebrationMsgInput?.value,
    });
    const c1 = {
      id: "wish",
      heading: this.card1HeadingInput?.value || "Wish",
      message: this.card1MsgInput?.value || "",
      secondaryMessage: this.card1SecondaryInput?.value || "",
      signature: this.card1SignatureInput?.value || "",
    };
    const c2 = {
      id: "you",
      heading: this.card2HeadingInput?.value || "You",
      message: this.card2MsgInput?.value || "",
      secondaryMessage: this.card2SecondaryInput?.value || "",
      signature: this.card2SignatureInput?.value || "",
    };
    const personName = this.personNameInput?.value.trim() || "Someone Special";
    const partnerName = this.partnerNameInput?.value.trim() || "With Love";
    const recipientGender = this.getSelectedRecipientGender() || "female";

    const draftConfig = {
      personName,
      partnerName,
      recipientGender,
      personalDetails: { personName, partnerName, recipientGender },
      cards: [c1, c2],
      letters: { card01: c1, card02: c2 },
      cardTheme: { ...this.cardTheme },
      proposal,
      photos: this.photoSlots.map((s) => ({
        slotIndex: s.slotIndex,
        slotNumber: s.slotIndex + 1,
        mediaType: s.mediaKind || "image",
        mimeType: s.mimeType || null,
        url: s.existingUrl || null,
      })),
      portrait: this.portraitState.existingUrl ? { url: this.portraitState.existingUrl } : null,
      music: this.musicState.existingUrl ? { url: this.musicState.existingUrl } : null,
    };

    return {
      draftConfig,
      photoBlobs: this.photoSlots.map((s) => s.file || null),
      portraitBlob: this.portraitState.file || null,
      musicBlob: this.musicState.file || null,
    };
  }

  syncTemporaryDraftStorage() {
    try {
      const { draftConfig } = this.buildTemporaryReviewPacket();
      const storageKey = getScopedReviewStorageKey(this.getReviewScopeId());
      sessionStorage?.setItem?.(storageKey, JSON.stringify(draftConfig));
    } catch {
      // Ignore optional ephemeral storage failure
    }
  }

  broadcastLiveReviewDraft() {
    this.syncTemporaryDraftStorage();
    const packet = this.buildTemporaryReviewPacket();
    const scopeId = this.getReviewScopeId() || null;
    try {
      this.reviewChannel?.postMessage?.({ type: "TEMP_DRAFT_PAYLOAD", scopeId, packet });
    } catch {
      // Ignore closed channel
    }
    try {
      if (this.reviewPopup && !this.reviewPopup.closed) {
        this.reviewPopup.postMessage({ type: "TEMP_DRAFT_PAYLOAD", scopeId, packet }, window.location.origin);
      }
    } catch {
      // Ignore cross-origin / closed popup
    }
  }

  bindReviewBridge() {
    const reply = (targetWin = null) => {
      const packet = this.buildTemporaryReviewPacket();
      const scopeId = this.getReviewScopeId() || null;
      try {
        this.reviewChannel?.postMessage?.({ type: "TEMP_DRAFT_PAYLOAD", scopeId, packet });
      } catch {}
      if (targetWin && typeof targetWin.postMessage === "function") {
        try {
          targetWin.postMessage({ type: "TEMP_DRAFT_PAYLOAD", scopeId, packet }, window.location.origin);
        } catch {}
      }
    };

    this.reviewChannel?.addEventListener("message", (ev) => {
      const myScope = this.getReviewScopeId();
      if (ev.data?.type === "REQUEST_TEMP_DRAFT" && (!ev.data?.scopeId || !myScope || ev.data.scopeId === myScope)) {
        reply();
      }
    });

    window.addEventListener("message", (ev) => {
      if (ev.origin !== window.location.origin) return;
      const myScope = this.getReviewScopeId();
      if (ev.data?.type === "REQUEST_TEMP_DRAFT" && (!ev.data?.scopeId || !myScope || ev.data.scopeId === myScope)) {
        reply(ev.source);
      }
    });

    window.addEventListener("pagehide", () => this.revokeAllDraftObjectUrls());
  }

  async initModeFromUrl() {
    const params = new URLSearchParams(window.location.search || "");
    const editMatch = /^\/edit\/([a-zA-Z0-9_-]{3,120})(?:\/|$)/.exec(window.location.pathname || "");
    const customerStudioMatch = /^\/customer\/([a-zA-Z0-9_-]{8,120})\/studio\/?$/.exec(window.location.pathname || "");
    let token = (params.get("token") || "").trim();
    let slug = (params.get("slug") || "").trim() || null;

    if (editMatch) {
      if (!token && editMatch[1].length >= 32) {
        token = editMatch[1];
      } else if (!slug) {
        slug = editMatch[1];
      }
    }

    if (token || editMatch) {
      if (!token) {
        this.workspaceEl.hidden = true;
        if (this.licenseGateEl) this.licenseGateEl.hidden = true;
        this.authErrorEl.hidden = false;
        this.modePill.textContent = "Access Denied";
        return;
      }
      this.editToken = token;
      this.editSlug = slug;
      this.modePill.textContent = "Verifying Edit Link…";
      try {
        const q = [`token=${encodeURIComponent(token)}`];
        if (slug) q.push(`slug=${encodeURIComponent(slug)}`);
        const res = await fetch(`/api/edit?${q.join("&")}`, { cache: "no-store" });
        if (!res.ok) {
          this.workspaceEl.hidden = true;
          if (this.licenseGateEl) this.licenseGateEl.hidden = true;
          this.authErrorEl.hidden = false;
          this.modePill.textContent = "Access Denied";
          return;
        }
        const { editableData } = await res.json();
        if (editableData?.publicSlug) this.editSlug = editableData.publicSlug;
        if (this.licenseGateEl) this.licenseGateEl.hidden = true;
        this.workspaceEl.hidden = false;
        this.authErrorEl.hidden = true;
        this.hydrateEditForm(editableData);
        return;
      } catch {
        this.workspaceEl.hidden = true;
        this.authErrorEl.hidden = false;
        this.modePill.textContent = "Server Offline";
        return;
      }
    }

    // Strict Protected Customer Studio (/customer/:uniqueToken/studio)
    this.requestedUrlToken = customerStudioMatch?.[1] || null;
    this.requestedLicenseId = (params.get("license") || "").trim() || null;
    this.modePill.textContent = "Checking Session…";

    const redirectToVerify = () => {
      this.workspaceEl.hidden = true;
      this.creditsBarEl.hidden = true;
      if (this.requestedUrlToken) {
        window.location.replace(`/customer/${encodeURIComponent(this.requestedUrlToken)}`);
      } else if (this.requestedLicenseId) {
        window.location.replace(`/customer?license=${encodeURIComponent(this.requestedLicenseId)}`);
      } else {
        window.location.replace("/");
      }
    };

    try {
      const sessQuery = this.requestedUrlToken
        ? `?token=${encodeURIComponent(this.requestedUrlToken)}`
        : this.requestedLicenseId
          ? `?license=${encodeURIComponent(this.requestedLicenseId)}`
          : "";
      const res = await fetch(`/api/license/session${sessQuery}`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      const json = await res.json();
      if (json?.authenticated && json?.license) {
        let pendingRecovery = null;
        try {
          pendingRecovery = sessionStorage.getItem("olw_pending_recovery_key");
          if (pendingRecovery) sessionStorage.removeItem("olw_pending_recovery_key");
        } catch {}
        this.applyAuthenticatedLicenseSession({
          ...json,
          recoveryCode: json.recoveryCode || pendingRecovery,
        });
      } else {
        redirectToVerify();
      }
    } catch {
      this.workspaceEl.hidden = true;
      this.authErrorEl.hidden = false;
      this.modePill.textContent = "Verification Required";
      const actLink = document.getElementById("auth-error-action-link");
      if (actLink && this.requestedUrlToken) {
        actLink.href = `/customer/${encodeURIComponent(this.requestedUrlToken)}`;
      }
    }
  }

  _hydrateDraftFromConfig(data) {
    this.revokeAllDraftObjectUrls();

    this.personNameInput.value = data.personName || "";
    this.partnerNameInput.value = data.partnerName || "";
    const hasSavedOrExistingConfig = Boolean(data?.websiteId || data?.publicSlug || data?.personName);
    this.setSelectedRecipientGender(
      data?.recipientGender ?? data?.personalDetails?.recipientGender,
      { fallbackIfMissing: hasSavedOrExistingConfig }
    );

    const c1 = data.letters?.card01 || data.cards?.[0];
    if (c1) {
      this.card1HeadingInput.value = c1.heading || "";
      this.card1MsgInput.value = c1.message || "";
      this.card1SecondaryInput.value = c1.secondaryMessage || "";
      this.card1SignatureInput.value = c1.signature || "";
    }
    const c2 = data.letters?.card02 || data.cards?.[1];
    if (c2) {
      this.card2HeadingInput.value = c2.heading || "";
      this.card2MsgInput.value = c2.message || "";
      this.card2SecondaryInput.value = c2.secondaryMessage || "";
      this.card2SignatureInput.value = c2.signature || "";
    }

    const proposal = normalizeProposalConfig(data.proposal || {});
    this.proposalQuestionInput.value = proposal.questionHeading;
    this.proposalDescInput.value = proposal.description;
    this.proposalYesInput.value = proposal.yesButtonText;
    this.proposalNoInput.value = proposal.noButtonText;
    this.celebrationHeadingInput.value = proposal.celebrationHeading;
    this.celebrationMsgInput.value = proposal.celebrationMessage;

    if (data.cardTheme?.primaryColor) {
      this.cardTheme = {
        presetId: data.cardTheme.presetId || "custom",
        primaryColor: normalizeHexColor(data.cardTheme.primaryColor) || DEFAULT_GLOBAL_CARD_THEME.primaryColor,
      };
    } else {
      this.cardTheme = { ...DEFAULT_GLOBAL_CARD_THEME };
    }

    this.photoSlots = Array.from({ length: PHOTO_SLOT_COUNT }, (_, idx) => {
      const p = Array.isArray(data.photos) ? data.photos[idx] : null;
      return {
        slotIndex: idx,
        action: null,
        mediaKind: p?.mediaType || "image",
        fileName: p?.fileName || null,
        mimeType: p?.mimeType || null,
        file: null,
        objectUrl: null,
        existingUrl: p?.url || null,
        error: "",
      };
    });

    this.portraitState = data.portrait?.url
      ? {
          action: null,
          fileName: data.portrait.fileName || "portrait.jpg",
          mimeType: data.portrait.mimeType || "image/jpeg",
          file: null,
          objectUrl: null,
          existingUrl: data.portrait.url,
        }
      : { action: null, fileName: null, mimeType: null, file: null, objectUrl: null, existingUrl: null };

    this.musicState = data.music?.url
      ? {
          action: null,
          fileName: data.music.fileName || "custom-music.mp3",
          mimeType: data.music.mimeType || "audio/mpeg",
          file: null,
          objectUrl: null,
          existingUrl: data.music.url,
        }
      : { action: null, fileName: null, mimeType: null, file: null, objectUrl: null, existingUrl: null };

    this.renderPresetButtons();
    this.syncThemeControls();
    this.renderPhotoSlots();
    this.renderPortraitPreview();
    this.renderMusicPreview();
    this.updateLivePreview();
    this.syncTemporaryDraftStorage();
  }

  hydrateEditForm(data) {
    this.modePill.textContent = "Secret Edit Mode";
    document.getElementById("studio-title").textContent = "Update Your Birthday Website";
    this.submitBtn.textContent = "SAVE CHANGES";
    this.secretBannerEl.hidden = false;
    this.editLinkOptionsEl.hidden = false;
    this.ownerPublicLinkEl.href = data.publicUrl;
    this._hydrateDraftFromConfig(data);
  }

  applyThemeColorHex(rawHex, { updateHexInput = true } = {}) {
    const normalized = normalizeHexColor(rawHex);
    if (!normalized) {
      this.themeErrorEl.textContent = "Enter a valid 3- or 6-digit HEX code (for example, #064E3B).";
      this.themeErrorEl.hidden = false;
      return false;
    }
    this.themeErrorEl.hidden = true;
    const preset = CARD_THEME_PRESETS.find((p) => p.primaryColor === normalized);
    this.cardTheme = {
      presetId: preset ? preset.id : "custom",
      primaryColor: normalized,
    };
    this.renderPresetButtons();
    this.syncThemeControls({ updateHexInput });
    this.updateLivePreview();
    return true;
  }

  renderPresetButtons() {
    const activeHex = this.cardTheme.primaryColor;
    this.presetsGridEl.innerHTML = "";
    for (const preset of CARD_THEME_PRESETS) {
      const derived = deriveGlobalCardTheme(preset.primaryColor);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `preset-tile${activeHex === preset.primaryColor ? " is-selected" : ""}`;
      btn.dataset.presetId = preset.id;
      btn.innerHTML = `
        <span class="preset-swatches" aria-hidden="true">
          <span class="preset-swatch-dot" style="background:${preset.primaryColor}"></span>
          <span class="preset-swatch-dot" style="background:${derived.accent}"></span>
        </span>
        <strong class="preset-name">${preset.name}</strong>
        <span class="preset-sub">${preset.primaryColor.toUpperCase()}</span>
      `;
      this.presetsGridEl.appendChild(btn);
    }
  }

  syncThemeControls({ updateHexInput = true } = {}) {
    const derived = deriveGlobalCardTheme(this.cardTheme.primaryColor);
    this.themePickerEl.value = derived.primaryColor;
    this.themeSwatchRingEl.style.backgroundColor = derived.primaryColor;
    if (updateHexInput) {
      this.themeHexInputEl.value = derived.primaryColor.toUpperCase();
    }
    this.contrastBadgeEl.textContent = `Balanced Contrast · ${derived.contrastRatio}:1`;
    this.contrastDetailEl.textContent = `All three cards use ${derived.isDark ? "ivory pearl" : "deep charcoal"} typography against your ${getThemePresetName(derived.primaryColor)} palette.`;
  }

  renderPhotoSlots() {
    this.photoGridEl.innerHTML = "";
    this.photoSlots.forEach((slot, idx) => {
      const meta = SLOT_METADATA[idx] || { zoneTitle: "Memory Hall", side: "Wall" };
      const card = document.createElement("div");
      card.className = "slot-card";
      card.dataset.slotIndex = String(idx);

      const previewSrc = slot.objectUrl || slot.existingUrl;
      const thumbMarkup = previewSrc
        ? slot.mediaKind === "video"
          ? `<video src="${previewSrc}" muted playsinline loop autoplay style="width:100%;height:100%;object-fit:cover;"></video>`
          : `<img src="${previewSrc}" alt="Memory ${idx + 1}" />`
        : `<span>${meta.zoneTitle}</span>`;
      card.innerHTML = `
        <div class="slot-head">
          <span class="slot-num">Frame ${String(idx + 1).padStart(2, "0")}</span>
          <span>${meta.side}</span>
        </div>
        <div class="slot-thumb">${thumbMarkup}</div>
        <div class="slot-actions">
          <label class="slot-btn">
            <span>${previewSrc ? "Replace" : "Upload"}</span>
            <input type="file" data-slot-input="${idx}" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,.jpg,.jpeg,.png,.webp,.mp4,.webm" hidden />
          </label>
          ${previewSrc ? `<button type="button" class="slot-btn slot-btn--remove" data-slot-remove="${idx}">✕</button>` : ""}
        </div>
        ${slot.error ? `<p class="slot-error">${slot.error}</p>` : ""}
      `;
      this.photoGridEl.appendChild(card);
    });
  }

  renderPortraitPreview() {
    const src = this.portraitState.objectUrl || this.portraitState.existingUrl;
    if (src) {
      this.portraitBoxEl.innerHTML = `<img src="${src}" alt="Custom Portrait Preview" />`;
      this.portraitStatusEl.textContent = `Custom portrait selected (${this.portraitState.fileName || "uploaded"})`;
      this.portraitRemoveBtn.hidden = false;
    } else {
      this.portraitBoxEl.innerHTML = `<span class="empty-media-label">Default Artwork Active</span>`;
      this.portraitStatusEl.textContent = "Using original gallery portrait (JPG/PNG/WEBP, max 8 MB)";
      this.portraitRemoveBtn.hidden = true;
    }
  }

  renderMusicPreview() {
    const src = this.musicState.objectUrl || this.musicState.existingUrl;
    if (src) {
      this.musicNameEl.textContent = this.musicState.fileName || "Custom Background Track";
      this.musicPlayerEl.src = src;
      this.musicPlayerEl.hidden = false;
      this.musicRemoveBtn.hidden = false;
    } else {
      this.musicNameEl.textContent = "Default Romantic Soundtrack";
      this.musicPlayerEl.hidden = true;
      this.musicPlayerEl.removeAttribute("src");
      this.musicRemoveBtn.hidden = true;
    }
  }

  setPreviewStage(stage) {
    this.activePreviewStage = stage;
    document.querySelectorAll("[data-preview-stage]").forEach((btn) => {
      btn.classList.toggle("is-active", btn.getAttribute("data-preview-stage") === stage);
    });
    if (this.previewLettersStageEl) this.previewLettersStageEl.hidden = stage !== "letters";
    if (this.previewProposalStageEl) this.previewProposalStageEl.hidden = stage !== "proposal";
    if (this.previewCelebrationStageEl) this.previewCelebrationStageEl.hidden = stage !== "celebration";
  }

  updateLivePreview() {
    const person = this.personNameInput.value.trim() || "SOMEONE SPECIAL";
    const partner = this.partnerNameInput.value.trim() || "With Love";

    this.previewNameEl.textContent = person.toUpperCase();
    this.previewGreetingEl.textContent = `Happy Birthday ${person}!`;
    this.previewBylineEl.textContent = `Prepared with love by ${partner}`;

    const idx = this.activePreviewCardIdx;
    if (idx === 0) {
      this.previewCardNumEl.textContent = "LETTER I";
      this.previewFrontTitleEl.textContent = "WISH";
      this.previewCardHeadingEl.textContent = this.card1HeadingInput.value.trim() || "Card 01";
      this.previewCardBodyEl.textContent = this.card1MsgInput.value.trim();
      const extra = this.card1SecondaryInput.value.trim();
      this.previewCardSecondaryEl.textContent = extra;
      this.previewCardSecondaryEl.hidden = !extra;
      this.previewWorldCtaEl.hidden = true;
      this.previewCardSigEl.hidden = false;
      this.previewCardSigEl.textContent =
        this.card1SignatureInput.value.trim() || `With love, ${partner}`;
    } else if (idx === 1) {
      this.previewCardNumEl.textContent = "LETTER II";
      this.previewFrontTitleEl.textContent = "YOU";
      this.previewCardHeadingEl.textContent = this.card2HeadingInput.value.trim() || "Card 02";
      this.previewCardBodyEl.textContent = this.card2MsgInput.value.trim();
      const extra = this.card2SecondaryInput.value.trim();
      this.previewCardSecondaryEl.textContent = extra;
      this.previewCardSecondaryEl.hidden = !extra;
      this.previewWorldCtaEl.hidden = true;
      this.previewCardSigEl.hidden = false;
      this.previewCardSigEl.textContent =
        this.card2SignatureInput.value.trim() || `Forever yours, ${partner}`;
    } else {
      this.previewCardNumEl.textContent = "LETTER III";
      this.previewFrontTitleEl.textContent = "OUR WORLD";
      this.previewCardHeadingEl.textContent = "CHAMBER OF MEMORIES";
      this.previewCardBodyEl.textContent = "Ready to enter our little world?";
      this.previewCardSecondaryEl.hidden = true;
      this.previewWorldCtaEl.hidden = false;
      this.previewCardSigEl.hidden = true;
    }

    // Apply single derived global Card Theme CSS custom properties to ALL 3 preview cards
    const derived = deriveGlobalCardTheme(this.cardTheme.primaryColor);
    const cardHost = this.previewLetterCardEl;
    cardHost.style.setProperty("--ct-cover-bg", derived.coverBg);
    cardHost.style.setProperty("--ct-cover-text", derived.coverText);
    cardHost.style.setProperty("--ct-cover-muted", derived.coverMuted);
    cardHost.style.setProperty("--ct-back-bg", derived.backBg);
    cardHost.style.setProperty("--ct-back-heading", derived.backHeading);
    cardHost.style.setProperty("--ct-back-text", derived.backText);
    cardHost.style.setProperty("--ct-back-sig", derived.backSig);
    cardHost.style.setProperty("--ct-accent", derived.accent);
    cardHost.style.setProperty("--ct-accent-soft", derived.accentSoft);
    cardHost.style.setProperty("--ct-btn-bg", derived.btnBg);
    cardHost.style.setProperty("--ct-btn-text", derived.btnText);
    cardHost.style.setProperty("--ct-shadow", derived.shadow);

    this.summaryThemeDotEl.style.backgroundColor = derived.primaryColor;
    this.summaryThemeDotEl.style.borderColor = derived.accent;
    this.summaryThemeNameEl.textContent = getThemePresetName(derived.primaryColor);
    this.summaryThemeHexEl.textContent = derived.primaryColor.toUpperCase();

    const uploadedCount = this.photoSlots.filter((s) => Boolean(s.objectUrl || s.file || s.existingUrl)).length;
    this.previewPhotoCountEl.textContent = `${uploadedCount} / 10`;
    this.previewPortraitStatusEl.textContent = this.portraitState.objectUrl || this.portraitState.file || this.portraitState.existingUrl ? "Custom" : "Default";
    this.previewMusicStatusEl.textContent = this.musicState.objectUrl || this.musicState.file || this.musicState.existingUrl ? "Custom" : "Default";
    this.broadcastLiveReviewDraft();

    const proposalPreview = normalizeProposalConfig({
      questionHeading: this.proposalQuestionInput?.value,
      description: this.proposalDescInput?.value,
      yesButtonText: this.proposalYesInput?.value,
      noButtonText: this.proposalNoInput?.value,
      celebrationHeading: this.celebrationHeadingInput?.value,
      celebrationMessage: this.celebrationMsgInput?.value,
    });
    if (this.previewProposalHeadingEl) {
      this.previewProposalHeadingEl.textContent = proposalPreview.questionHeading;
    }
    if (this.previewProposalDescEl) {
      this.previewProposalDescEl.textContent = proposalPreview.description;
    }
    if (this.previewProposalYesEl) {
      this.previewProposalYesEl.textContent = proposalPreview.yesButtonText;
    }
    if (this.previewProposalNoEl) {
      this.previewProposalNoEl.textContent = proposalPreview.noButtonText;
    }
    if (this.previewCelebrationHeadingEl) {
      this.previewCelebrationHeadingEl.textContent = proposalPreview.celebrationHeading;
    }
    if (this.previewCelebrationMsgEl) {
      this.previewCelebrationMsgEl.textContent = proposalPreview.celebrationMessage;
    }
  }

  bindEvents() {
    [
      this.personNameInput,
      this.partnerNameInput,
      this.card1HeadingInput,
      this.card1MsgInput,
      this.card1SecondaryInput,
      this.card1SignatureInput,
      this.card2HeadingInput,
      this.card2MsgInput,
      this.card2SecondaryInput,
      this.card2SignatureInput,
      this.proposalQuestionInput,
      this.proposalDescInput,
      this.proposalYesInput,
      this.proposalNoInput,
      this.celebrationHeadingInput,
      this.celebrationMsgInput,
    ].forEach((el) => {
      el?.addEventListener("input", () => this.updateLivePreview());
    });

    [this.recipientGenderMaleInput, this.recipientGenderFemaleInput].forEach((el) => {
      el?.addEventListener("change", () => {
        this.recipientGenderValue = this.getSelectedRecipientGender();
        this.syncRecipientGenderCards();
        this.updateLivePreview();
        this.broadcastLiveReviewDraft();
      });
    });

    [
      this.proposalQuestionInput,
      this.proposalDescInput,
      this.proposalYesInput,
      this.proposalNoInput,
    ].forEach((el) => {
      el?.addEventListener("focus", () => this.setPreviewStage("proposal"));
    });

    [this.celebrationHeadingInput, this.celebrationMsgInput].forEach((el) => {
      el?.addEventListener("focus", () => this.setPreviewStage("celebration"));
    });

    document.querySelectorAll("[data-preview-stage]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.setPreviewStage(btn.getAttribute("data-preview-stage") || "letters");
      });
    });

    // Letter text tabs
    document.querySelectorAll("[data-text-card-tab]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-text-card-tab]").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        const idx = Number(btn.getAttribute("data-text-card-tab"));
        document.getElementById("letter-editor-0").hidden = idx !== 0;
        document.getElementById("letter-editor-1").hidden = idx !== 1;
      });
    });

    // Single Global Preset Click
    this.presetsGridEl.addEventListener("click", (e) => {
      const tile = e.target.closest("[data-preset-id]");
      if (!tile) return;
      const presetId = tile.getAttribute("data-preset-id");
      const preset = CARD_THEME_PRESETS.find((p) => p.id === presetId);
      if (!preset) return;
      this.applyThemeColorHex(preset.primaryColor);
    });

    // Single Color Picker input
    this.themePickerEl.addEventListener("input", () => {
      this.applyThemeColorHex(this.themePickerEl.value);
    });

    // Synchronized HEX code input
    this.themeHexInputEl.addEventListener("input", () => {
      const val = this.themeHexInputEl.value;
      const normalized = normalizeHexColor(val);
      if (normalized) {
        this.applyThemeColorHex(normalized, { updateHexInput: false });
      }
    });

    this.themeHexInputEl.addEventListener("blur", () => {
      if (!this.applyThemeColorHex(this.themeHexInputEl.value)) {
        this.themeHexInputEl.value = this.cardTheme.primaryColor.toUpperCase();
        this.themeErrorEl.hidden = true;
      }
    });

    document.getElementById("reset-card-theme-btn")?.addEventListener("click", () => {
      this.applyThemeColorHex(DEFAULT_GLOBAL_CARD_THEME.primaryColor);
    });

    // Live preview switcher for Card 01 / Card 02 / Card 03
    document.querySelectorAll("[data-preview-card]").forEach((btn) => {
      btn.addEventListener("click", () => {
        document.querySelectorAll("[data-preview-card]").forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        this.activePreviewCardIdx = Number(btn.getAttribute("data-preview-card"));
        this.previewLetterCardEl.classList.add("is-flipped");
        this.updateLivePreview();
      });
    });

    document.getElementById("preview-flip-toggle")?.addEventListener("click", () => {
      this.previewLetterCardEl.classList.toggle("is-flipped");
    });

    // 10 Photo / Video Slots (kept strictly in browser object URLs until Generate Website is clicked)
    this.photoGridEl.addEventListener("change", (e) => {
      const idxAttr = e.target?.getAttribute("data-slot-input");
      if (idxAttr == null) return;
      const idx = Number(idxAttr);
      const file = e.target.files?.[0];
      if (!file) return;

      const check = validateHallMediaInput({ fileName: file.name, mimeType: file.type, size: file.size });
      if (!check.valid) {
        this.photoSlots[idx].error = check.error;
        this.renderPhotoSlots();
        return;
      }

      if (this.photoSlots[idx].objectUrl) {
        URL.revokeObjectURL?.(this.photoSlots[idx].objectUrl);
      }
      const objectUrl = URL.createObjectURL(file);
      this.photoSlots[idx] = {
        slotIndex: idx,
        action: "set",
        mediaKind: check.mediaKind || "image",
        fileName: check.safeName,
        mimeType: check.mimeType,
        file,
        objectUrl,
        existingUrl: null,
        error: "",
      };
      this.renderPhotoSlots();
      this.updateLivePreview();
    });

    this.photoGridEl.addEventListener("click", (e) => {
      const idxAttr = e.target?.getAttribute("data-slot-remove");
      if (idxAttr == null) return;
      const idx = Number(idxAttr);
      if (this.photoSlots[idx]?.objectUrl) {
        URL.revokeObjectURL?.(this.photoSlots[idx].objectUrl);
      }
      this.photoSlots[idx] = {
        slotIndex: idx,
        action: "remove",
        mediaKind: "image",
        fileName: null,
        mimeType: null,
        file: null,
        objectUrl: null,
        existingUrl: null,
        error: "",
      };
      this.renderPhotoSlots();
      this.updateLivePreview();
    });

    // Portrait upload & remove (temporary object URL until Generate)
    this.portraitInputEl.addEventListener("change", () => {
      const file = this.portraitInputEl.files?.[0];
      if (!file) return;
      const check = validatePhotoInput({ fileName: file.name, mimeType: file.type, size: file.size });
      if (!check.valid) {
        this.portraitErrorEl.textContent = check.error;
        this.portraitErrorEl.hidden = false;
        return;
      }
      this.portraitErrorEl.hidden = true;
      if (this.portraitState.objectUrl) {
        URL.revokeObjectURL?.(this.portraitState.objectUrl);
      }
      this.portraitState = {
        action: "set",
        fileName: check.safeName,
        mimeType: check.mimeType,
        file,
        objectUrl: URL.createObjectURL(file),
        existingUrl: null,
      };
      this.renderPortraitPreview();
      this.updateLivePreview();
    });

    this.portraitRemoveBtn.addEventListener("click", () => {
      this.portraitInputEl.value = "";
      if (this.portraitState.objectUrl) {
        URL.revokeObjectURL?.(this.portraitState.objectUrl);
      }
      this.portraitState = { action: "remove", fileName: null, mimeType: null, file: null, objectUrl: null, existingUrl: null };
      this.renderPortraitPreview();
      this.updateLivePreview();
    });

    // Music upload & remove (temporary object URL until Generate)
    this.musicInputEl.addEventListener("change", () => {
      const file = this.musicInputEl.files?.[0];
      if (!file) return;
      const check = validateAudioInput({ fileName: file.name, mimeType: file.type, size: file.size });
      if (!check.valid) {
        this.musicErrorEl.textContent = check.error;
        this.musicErrorEl.hidden = false;
        return;
      }
      this.musicErrorEl.hidden = true;
      if (this.musicState.objectUrl) {
        URL.revokeObjectURL?.(this.musicState.objectUrl);
      }
      this.musicState = {
        action: "set",
        fileName: check.safeName,
        mimeType: check.mimeType,
        file,
        objectUrl: URL.createObjectURL(file),
        existingUrl: null,
      };
      this.renderMusicPreview();
      this.updateLivePreview();
    });

    this.musicRemoveBtn.addEventListener("click", () => {
      this.musicInputEl.value = "";
      if (this.musicState.objectUrl) {
        URL.revokeObjectURL?.(this.musicState.objectUrl);
      }
      this.musicState = { action: "remove", fileName: null, mimeType: null, file: null, objectUrl: null, existingUrl: null };
      this.renderMusicPreview();
      this.updateLivePreview();
    });

    // Block all implicit form submissions (e.g. Enter/Go/Done on desktop or mobile keyboards)
    this.formEl.addEventListener("submit", (e) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation?.();
    });
    this.formEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target?.tagName !== "TEXTAREA") {
        e.preventDefault();
        if (e.target === this.themeHexInputEl) {
          this.themeHexInputEl.blur();
        }
      }
    });
    const armPhysicalTap = () => {
      if (!this.submitBtn?.disabled) {
        this.lastPointerArmAt = Date.now();
      }
    };
    this.submitBtn?.addEventListener("pointerdown", armPhysicalTap);
    this.submitBtn?.addEventListener("pointerup", armPhysicalTap);
    this.submitBtn?.addEventListener("touchstart", armPhysicalTap, { passive: true });
    this.submitBtn?.addEventListener("touchend", armPhysicalTap, { passive: true });
    this.submitBtn?.addEventListener("keydown", (e) => {
      if (e.key === "Enter" || e.key === " " || e.key === "Spacebar" || e.code === "Space") {
        e.preventDefault();
        e.stopPropagation();
        this.lastBlockedKeyAt = Date.now();
        this.lastPointerArmAt = 0;
      }
    });
    this.submitBtn?.addEventListener("click", (e) => {
      if (!e || e.isTrusted !== true) {
        e?.preventDefault?.();
        return;
      }
      const now = Date.now();
      if (now - this.lastBlockedKeyAt < 500) {
        e.preventDefault();
        return;
      }
      if (Number(e.detail || 0) === 0 && now - this.lastPointerArmAt > 3500) {
        e.preventDefault();
        return;
      }
      this.handleSubmit(e, { explicitButtonClick: true });
    });

    this.cancelUploadBtn?.addEventListener("click", () => {
      this.activeUploadAbortController?.abort?.();
    });
    document.getElementById("copy-public-btn")?.addEventListener("click", (e) => {
      this.copyInputValue(this.resultPublicUrlEl, e.currentTarget);
    });
    document.getElementById("copy-edit-btn")?.addEventListener("click", (e) => {
      this.copyInputValue(this.resultEditUrlEl, e.currentTarget);
    });
    document.getElementById("view-history-btn")?.addEventListener("click", () => {
      this.generatedSitesCard.hidden = false;
      this.generatedSitesCard.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
    document.getElementById("continue-editing-btn")?.addEventListener("click", () => {
      this.workspaceEl.hidden = false;
      this.renderLicenseStatusUi();
      this.workspaceEl.scrollIntoView?.({ behavior: "smooth", block: "start" });
      this.personNameInput?.focus?.();
    });
    document.getElementById("create-another-btn")?.addEventListener("click", () => {
      this.successScreenEl.hidden = true;
      this.workspaceEl.hidden = false;
      this.renderLicenseStatusUi();
    });

    this.bindResponsiveUi();
  }

  bindResponsiveUi() {
    const previewCol = document.getElementById("preview-column");
    const backdropEl = document.getElementById("preview-drawer-backdrop");
    const openFab = document.getElementById("mobile-preview-fab");
    const closeBtn = document.getElementById("mobile-preview-close");

    const setDrawerOpen = (open) => {
      if (!previewCol || !backdropEl) return;
      previewCol.classList.toggle("is-drawer-open", Boolean(open));
      backdropEl.hidden = !open;
      document.body.style.overflow = open ? "hidden" : "";
    };

    openFab?.addEventListener("click", () => setDrawerOpen(true));
    closeBtn?.addEventListener("click", () => setDrawerOpen(false));
    backdropEl?.addEventListener("click", () => setDrawerOpen(false));
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && previewCol?.classList.contains("is-drawer-open")) {
        setDrawerOpen(false);
      }
    });
    window.addEventListener("resize", () => {
      if (window.innerWidth > 1024 && previewCol?.classList.contains("is-drawer-open")) {
        setDrawerOpen(false);
      }
    });
    this.closeMobilePreviewDrawer = () => setDrawerOpen(false);

    const stepChips = Array.from(document.querySelectorAll(".studio-step-nav .step-chip"));
    stepChips.forEach((chip) => {
      chip.addEventListener("click", () => {
        stepChips.forEach((c) => c.classList.remove("is-active"));
        chip.classList.add("is-active");
      });
    });
  }

  syncSavedMediaUrls(publicData) {
    (publicData.photos || []).forEach((p, idx) => {
      if (idx < PHOTO_SLOT_COUNT) {
        this.photoSlots[idx] = {
          ...this.photoSlots[idx],
          action: null,
          file: null,
          mediaKind: p.mediaType || this.photoSlots[idx].mediaKind || "image",
          existingUrl: p.url || null,
          error: "",
        };
      }
    });
    this.portraitState = {
      ...this.portraitState,
      action: null,
      file: null,
      existingUrl: publicData.portrait?.url || null,
    };
    this.musicState = {
      ...this.musicState,
      action: null,
      file: null,
      existingUrl: publicData.music?.url || null,
    };
    this.renderPhotoSlots();
    this.renderPortraitPreview();
    this.renderMusicPreview();
    this.updateLivePreview();
  }

  async copyInputValue(inputEl, btnEl) {
    if (!inputEl) return;
    try {
      await navigator.clipboard?.writeText(inputEl.value);
    } catch {
      inputEl.select();
    }
    const prev = btnEl.textContent;
    btnEl.textContent = "Copied ✓";
    window.setTimeout(() => {
      btnEl.textContent = prev;
    }, 1600);
  }

  async encodePayloadMedia(textCleaned) {
    const encodedPhotos = [];
    for (const s of this.photoSlots) {
      if (s.action === "set" && s.file) {
        const isImg = (s.mediaKind || "image") === "image";
        const uploaded = isImg
          ? await readImageAsUploadDataUrl(s.file)
          : { dataUrl: await readFileAsDataUrl(s.file), mimeType: s.mimeType, fileName: s.fileName };
        encodedPhotos.push({
          slotIndex: s.slotIndex,
          action: "set",
          fileName: uploaded.fileName || s.fileName,
          mimeType: uploaded.mimeType || s.mimeType,
          data: uploaded.dataUrl,
        });
      } else if (s.action === "remove") {
        encodedPhotos.push({ slotIndex: s.slotIndex, action: "remove" });
      } else if (!this.editToken && s.existingUrl) {
        const carried = await fetchUrlAsDataUrl(s.existingUrl, s.mimeType || "");
        if (carried?.dataUrl) {
          encodedPhotos.push({
            slotIndex: s.slotIndex,
            action: "set",
            fileName: s.fileName || `slot-${s.slotIndex + 1}`,
            mimeType: s.mimeType || carried.mimeType,
            data: carried.dataUrl,
          });
        }
      }
    }
    let portraitPayload = null;
    if (this.portraitState.action === "set" && this.portraitState.file) {
      const uploadedPortrait = await readImageAsUploadDataUrl(this.portraitState.file);
      portraitPayload = {
        action: "set",
        fileName: uploadedPortrait.fileName || this.portraitState.fileName,
        mimeType: uploadedPortrait.mimeType || this.portraitState.mimeType,
        data: uploadedPortrait.dataUrl,
      };
    } else if (this.portraitState.action === "remove") {
      portraitPayload = { action: "remove" };
    } else if (!this.editToken && this.portraitState.existingUrl) {
      const carried = await fetchUrlAsDataUrl(this.portraitState.existingUrl, this.portraitState.mimeType || "image/jpeg");
      if (carried?.dataUrl) {
        portraitPayload = {
          action: "set",
          fileName: this.portraitState.fileName || "portrait.jpg",
          mimeType: this.portraitState.mimeType || carried.mimeType,
          data: carried.dataUrl,
        };
      }
    }

    let musicPayload = null;
    if (this.musicState.action === "set" && this.musicState.file) {
      musicPayload = {
        action: "set",
        fileName: this.musicState.fileName,
        mimeType: this.musicState.mimeType,
        data: await readFileAsDataUrl(this.musicState.file),
      };
    } else if (this.musicState.action === "remove") {
      musicPayload = { action: "remove" };
    } else if (!this.editToken && this.musicState.existingUrl) {
      const carried = await fetchUrlAsDataUrl(this.musicState.existingUrl, this.musicState.mimeType || "audio/mpeg");
      if (carried?.dataUrl) {
        musicPayload = {
          action: "set",
          fileName: this.musicState.fileName || "custom-music.mp3",
          mimeType: this.musicState.mimeType || carried.mimeType,
          data: carried.dataUrl,
        };
      }
    }

    return {
      ...textCleaned,
      photos: encodedPhotos,
      portrait: portraitPayload,
      music: musicPayload,
      regeneratePublicLink: Boolean(this.regenerateSlugEl?.checked),
    };
  }

  showFormError(message) {
    if (!this.formErrorBanner) return;
    this.formErrorBanner.textContent = message;
    this.formErrorBanner.hidden = false;
    this.formErrorBanner.scrollIntoView?.({ behavior: "smooth", block: "center" });
  }

  async handleSubmit(e, { explicitButtonClick = false } = {}) {
    e?.preventDefault?.();
    if (explicitButtonClick !== true) return;
    if (this.isGenerating) return;
    const now = Date.now();
    if (now - this.lastSubmitAttemptAt < 1200) return;
    this.lastSubmitAttemptAt = now;
    this.closeMobilePreviewDrawer?.();
    this.formErrorBanner.hidden = true;

    if (!this.applyThemeColorHex(this.themeHexInputEl.value)) {
      this.showFormError("Please enter a valid Card Theme HEX color before saving.");
      return;
    }

    const selectedGender = this.getSelectedRecipientGender();
    if (!selectedGender) {
      const msg = "Please select who is receiving this gift (Male or Female).";
      if (this.recipientGenderErrorEl) {
        this.recipientGenderErrorEl.textContent = msg;
        this.recipientGenderErrorEl.hidden = false;
      }
      this.showFormError(msg);
      this.recipientGenderMaleInput?.focus?.();
      return;
    }
    if (this.recipientGenderErrorEl) {
      this.recipientGenderErrorEl.hidden = true;
    }

    const textInput = {
      recipientGender: selectedGender,
      personalDetails: {
        personName: this.personNameInput.value,
        partnerName: this.partnerNameInput.value,
        recipientGender: selectedGender,
      },
      cards: [
        {
          heading: this.card1HeadingInput.value,
          message: this.card1MsgInput.value,
          secondaryMessage: this.card1SecondaryInput.value,
          signature: this.card1SignatureInput.value,
        },
        {
          heading: this.card2HeadingInput.value,
          message: this.card2MsgInput.value,
          secondaryMessage: this.card2SecondaryInput.value,
          signature: this.card2SignatureInput.value,
        },
      ],
      cardTheme: { ...this.cardTheme },
      proposal: {
        questionHeading: this.proposalQuestionInput.value,
        description: this.proposalDescInput.value,
        yesButtonText: this.proposalYesInput.value,
        noButtonText: this.proposalNoInput.value,
        celebrationHeading: this.celebrationHeadingInput.value,
        celebrationMessage: this.celebrationMsgInput.value,
      },
    };

    const textCheck = validateCustomizationFields(textInput);
    if (!textCheck.valid) {
      this.showFormError(textCheck.errors.join(" "));
      return;
    }

    const slotErr = this.photoSlots.find((s) => s.error);
    if (slotErr) {
      this.showFormError(`Frame ${slotErr.slotIndex + 1}: ${slotErr.error}`);
      return;
    }

    const isSecretEditMode = Boolean(this.editToken);
    if (!isSecretEditMode && (!this.activeLicense || Number(this.activeLicense.generationsRemaining ?? 0) <= 0)) {
      const max = Number(this.activeLicense?.maxGenerations || 3);
      this.showFormError(`Generation limit of ${max} websites reached for this license.`);
      return;
    }

    this.isGenerating = true;
    this.submitBtn.disabled = true;
    this.submitBtn.textContent = isSecretEditMode ? "Saving Changes…" : "Preparing Upload & Generating…";
    const setUploadProgress = (visible, label = "", pct = 0) => {
      if (!this.uploadProgressPanelEl) return;
      this.uploadProgressPanelEl.hidden = !visible;
      if (this.uploadProgressLabelEl && label) this.uploadProgressLabelEl.textContent = label;
      const safePct = Math.max(0, Math.min(100, Math.round(Number(pct || 0))));
      if (this.uploadProgressPctEl) this.uploadProgressPctEl.textContent = `${safePct}%`;
      if (this.uploadProgressFillEl) this.uploadProgressFillEl.style.width = `${safePct}%`;
    };
    setUploadProgress(false);

    const readApiJson = async (res) => {
      const rawText = await res.text();
      let parsed = null;
      try {
        parsed = rawText ? JSON.parse(rawText) : null;
      } catch {
        parsed = null;
      }
      if (!parsed || typeof parsed !== "object") {
        if (res.status === 413) {
          return {
            ok: false,
            errors: ["Uploaded media exceeds server request size limit. Try smaller files cleanly."],
          };
        }
        return {
          ok: false,
          errors: [`Server returned HTTP ${res.status || 500}. Verify server configuration and try again.`],
        };
      }
      return parsed;
    };

    try {
      if (isSecretEditMode) {
        const payload = await this.encodePayloadMedia(textCheck.cleaned);
        const res = await fetch(`/api/edit?token=${encodeURIComponent(this.editToken)}&slug=${encodeURIComponent(this.editSlug || "")}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = await readApiJson(res);
        if (!res.ok || !json.ok) {
          this.showFormError((json.errors || ["Could not update website."]).join(" "));
          return;
        }
        const origin = window.location.origin;
        this.resultPublicUrlEl.value = `${origin}${json.publicUrl}`;
        this.openWebsiteBtn.href = `${origin}${json.publicUrl}`;
        if (this.resultEditBox) {
          this.resultEditBox.hidden = false;
          this.resultEditUrlEl.value = `${origin}${json.secretEditUrl}`;
        }
        this.successHeadingEl.textContent = "Website Updated Successfully";
        this.workspaceEl.hidden = true;
        this.successScreenEl.hidden = false;
        return;
      }

      // Direct Browser-to-Supabase Storage SaaS Generation:
      // Zero media bytes cross Vercel Functions (avoids 4.5 MB limit & preserves atomic single-refund credits).
      const genTokenQuery = this.requestedUrlToken ? `token=${encodeURIComponent(this.requestedUrlToken)}` : "";
      const mediaManifest = [];
      const fileBySlotKey = new Map();
      const carryMedia = [];

      for (const s of this.photoSlots) {
        const slotKey = `photo-${String(s.slotIndex + 1).padStart(2, "0")}`;
        if (s.action === "set" && s.file) {
          const uploadEntry = {
            kind: "slot",
            slotIndex: s.slotIndex,
            fileName: s.fileName || s.file.name || `${slotKey}.jpg`,
            mimeType: s.mimeType || s.file.type || "image/jpeg",
            size: Number(s.file.size || 0),
            title: `Memory ${String(s.slotIndex + 1).padStart(2, "0")}`,
          };
          mediaManifest.push(uploadEntry);
          fileBySlotKey.set(slotKey, { file: s.file, meta: uploadEntry });
        } else if (s.action !== "remove" && s.existingUrl) {
          const ref = parsePublicMediaUrlRef(s.existingUrl);
          if (ref) {
            carryMedia.push({
              kind: "slot",
              slotIndex: s.slotIndex,
              sourceSlug: ref.sourceSlug,
              sourceSlotKey: ref.sourceSlotKey,
              fileName: s.fileName || `${slotKey}.jpg`,
              title: `Memory ${String(s.slotIndex + 1).padStart(2, "0")}`,
            });
          }
        }
      }

      if (this.portraitState.action === "set" && this.portraitState.file) {
        const portraitEntry = {
          kind: "portrait",
          fileName: this.portraitState.fileName || this.portraitState.file.name || "portrait.jpg",
          mimeType: this.portraitState.mimeType || this.portraitState.file.type || "image/jpeg",
          size: Number(this.portraitState.file.size || 0),
        };
        mediaManifest.push(portraitEntry);
        fileBySlotKey.set("portrait-artwork", { file: this.portraitState.file, meta: portraitEntry });
      } else if (this.portraitState.action !== "remove" && this.portraitState.existingUrl) {
        const ref = parsePublicMediaUrlRef(this.portraitState.existingUrl);
        if (ref) {
          carryMedia.push({
            kind: "portrait",
            sourceSlug: ref.sourceSlug,
            sourceSlotKey: ref.sourceSlotKey,
            fileName: this.portraitState.fileName || "portrait.jpg",
          });
        }
      }

      if (this.musicState.action === "set" && this.musicState.file) {
        const musicEntry = {
          kind: "music",
          fileName: this.musicState.fileName || this.musicState.file.name || "music.mp3",
          mimeType: this.musicState.mimeType || this.musicState.file.type || "audio/mpeg",
          size: Number(this.musicState.file.size || 0),
        };
        mediaManifest.push(musicEntry);
        fileBySlotKey.set("background-music", { file: this.musicState.file, meta: musicEntry });
      } else if (this.musicState.action !== "remove" && this.musicState.existingUrl) {
        const ref = parsePublicMediaUrlRef(this.musicState.existingUrl);
        if (ref) {
          carryMedia.push({
            kind: "music",
            sourceSlug: ref.sourceSlug,
            sourceSlotKey: ref.sourceSlotKey,
            fileName: this.musicState.fileName || "custom-music.mp3",
          });
        }
      }

      const beginRes = await fetch(`/api/websites/generate?phase=begin${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...textCheck.cleaned,
          mediaManifest,
          expectedUrlToken: this.requestedUrlToken || null,
        }),
      });
      const beginJson = await readApiJson(beginRes);
      if (!beginRes.ok || !beginJson.ok) {
        this.showFormError((beginJson.errors || ["Could not reserve generation credit."]).join(" "));
        return;
      }

      const websiteId = beginJson.websiteId;
      const grants = Array.isArray(beginJson.uploadGrants) ? beginJson.uploadGrants : [];
      const totalBytes = grants.reduce((acc, g) => acc + Math.max(1, Number(g.byteSize || 0)), 0);
      let completedBytes = 0;

      this.activeUploadAbortController = typeof AbortController !== "undefined" ? new AbortController() : null;
      const directUploads = [];
      let resultJson = null;

      try {
        if (grants.length > 0) {
          setUploadProgress(true, `Uploading 0 of ${grants.length} media files…`, 0);
        }

        for (let idx = 0; idx < grants.length; idx += 1) {
          const grant = grants[idx];
          const local = fileBySlotKey.get(grant.slotKey);
          if (!local?.file) {
            throw new Error(`Selected file missing for ${grant.slotKey}.`);
          }
          const fileBytes = Math.max(1, Number(local.file.size || grant.byteSize || 1));
          const modeLabel = grant.prefersTus ? "Resumable Upload" : "Direct Upload";
          this.submitBtn.textContent = `Uploading ${idx + 1}/${grants.length}…`;

          await executeDirectUploadGrant({
            file: local.file,
            grant,
            signal: this.activeUploadAbortController?.signal || null,
            onProgress: ({ loaded }) => {
              const overall = totalBytes > 0 ? ((completedBytes + loaded) / totalBytes) * 100 : 100;
              setUploadProgress(
                true,
                `${modeLabel}: ${grant.fileName || grant.slotKey} (${idx + 1}/${grants.length})`,
                overall
              );
            },
          });

          completedBytes += fileBytes;
          directUploads.push({
            kind: grant.kind,
            slotIndex: grant.slotIndex,
            slotKey: grant.slotKey,
            storagePath: grant.storagePath,
            fileName: grant.fileName,
            mimeType: grant.contentType || local.meta?.mimeType,
            byteSize: Number(local.file.size || grant.byteSize || 1),
            title: grant.title,
            uploadTicket: grant.uploadTicket,
          });
        }

        this.submitBtn.textContent = "Finalizing Website…";
        if (grants.length > 0) {
          setUploadProgress(true, "Finalizing website snapshot…", 100);
        }

        const commitRes = await fetch(`/api/websites/generate?phase=commit${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            websiteId,
            payload: textCheck.cleaned,
            directUploads,
            carryMedia,
            expectedUrlToken: this.requestedUrlToken || null,
          }),
        });
        resultJson = await readApiJson(commitRes);
        if (!commitRes.ok || !resultJson.ok) {
          throw new Error((resultJson.errors || ["Failed to finalize website."]).join(" "));
        }
      } catch (uploadErr) {
        await fetch(`/api/websites/generate?phase=abort${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ websiteId, expectedUrlToken: this.requestedUrlToken || null }),
        }).catch(() => {});
        const msgPrefix = uploadErr?.code === "UPLOAD_CANCELLED" ? "Upload cancelled." : uploadErr?.message || "Media upload failed.";
        this.showFormError(`${msgPrefix} Generation credit was safely restored.`);
        return;
      } finally {
        this.activeUploadAbortController = null;
        setUploadProgress(false);
      }

      if (this.activeLicense) {
        const usedVal = Number(resultJson.generationsUsed ?? (Number(this.activeLicense.generationsUsed || 0) + 1));
        const maxVal = Number(resultJson.maxGenerations ?? this.activeLicense.maxGenerations ?? 3);
        const remVal =
          resultJson.generationsRemaining !== undefined
            ? Math.max(0, Number(resultJson.generationsRemaining))
            : Math.max(0, maxVal - usedVal);
        this.activeLicense.maxGenerations = maxVal;
        this.activeLicense.generationsUsed = usedVal;
        this.activeLicense.generationsRemaining = remVal;
        this.activeLicense.activationStatus = "active";
      }
      const createdEntry = resultJson.publicUrl
        ? {
            websiteId: resultJson.websiteId || null,
            generationNumber: Number(resultJson.generationNumber || 1),
            versionNumber: Number(resultJson.generationNumber || 1),
            displayName: textCheck.cleaned.personName,
            partnerName: textCheck.cleaned.partnerName,
            websiteName: `${textCheck.cleaned.personName} & ${textCheck.cleaned.partnerName}`,
            status: "published",
            isActive: true,
            publicSlug: resultJson.publicSlug || null,
            publicUrl: resultJson.publicUrl,
            worldUrl: resultJson.worldUrl || `${resultJson.publicUrl}/world.html`,
            createdAt: new Date().toISOString(),
          }
        : null;

      this.generatedWebsites = sortWebsitesNewestFirst([
        ...(Array.isArray(resultJson.websites) ? resultJson.websites : []),
        ...(createdEntry ? [createdEntry] : []),
        ...this.generatedWebsites,
      ]);

      const origin = window.location.origin;
      const publicUrl = `${origin}${resultJson.publicUrl}`;
      this.resultPublicUrlEl.value = publicUrl;
      this.openWebsiteBtn.href = publicUrl;
      if (this.resultEditBox) this.resultEditBox.hidden = true;
      const genNum = Number(resultJson.generationNumber || 1);
      const maxGen = Number(resultJson.maxGenerations || this.activeLicense?.maxGenerations || 3);
      const remGen = Math.max(0, Number(resultJson.generationsRemaining ?? (maxGen - genNum)));
      this.successHeadingEl.textContent = `Website Version ${genNum} Generated Successfully`;
      if (this.resultCreditsText) {
        this.resultCreditsText.textContent =
          remGen > 0
            ? `Published independent snapshot ${genNum} of ${maxGen}. ${remGen} generation credits remaining — keep editing below to create your next version.`
            : `Published final snapshot ${genNum} of ${maxGen}. 0 generation credits remain, and your editor remains open below for Live Review and draft edits.`;
      }
      if (this.inlineGenNoticeEl && this.inlineGenTextEl && this.inlineOpenWebsiteLink) {
        this.inlineGenTextEl.textContent = `✓ Version ${genNum} published & added to MY GENERATED WEBSITES below (${remGen} credits remaining).`;
        this.inlineOpenWebsiteLink.href = resultJson.publicUrl;
        this.inlineGenNoticeEl.hidden = false;
      }
      if (this.draftVersionBannerEl) {
        this.draftVersionBannerEl.hidden = true;
      }

      // Keep Studio editor & MY GENERATED WEBSITES visible, await history refresh, and scroll cleanly to history below editor
      this.workspaceEl.hidden = false;
      this.successScreenEl.hidden = false;
      this.generatedSitesCard.hidden = false;
      this.renderLicenseStatusUi();
      await this.refreshGeneratedWebsitesHistory({
        silentLoading: true,
        preserveEntries: createdEntry ? [createdEntry] : [],
      });
      this.generatedSitesCard.scrollIntoView?.({ behavior: "smooth", block: "nearest" });
    } catch {
      this.showFormError("Unable to connect to the generation server. Try again.");
    } finally {
      this.isGenerating = false;
      this.submitBtn.disabled = false;
      if (this.editToken) {
        this.submitBtn.textContent = "SAVE CHANGES";
      } else {
        this.renderLicenseStatusUi();
      }
    }
  }
}

export { StudioController };

if (typeof window !== "undefined") {
  window.addEventListener("DOMContentLoaded", () => {
    if (!window.__olwStudioController) {
      window.__olwStudioController = new StudioController();
    }
  });
}
