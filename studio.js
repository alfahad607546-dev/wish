import { MEMORY_ZONES } from "./worldConfig.js";
import {
  CARD_THEME_PRESETS,
  DEFAULT_GLOBAL_CARD_THEME,
  DEFAULT_PROPOSAL_CONFIG,
  PHOTO_SLOT_COUNT,
  deriveGlobalCardTheme,
  normalizeHexColor,
  normalizeProposalConfig,
  validateAudioInput,
  validateCustomizationFields,
  validateHallMediaInput,
  validatePhotoInput,
} from "./mediaValidation.js";
import { TEMP_REVIEW_CHANNEL, TEMP_REVIEW_TEXT_KEY } from "./publicSiteLoader.js";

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

function getThemePresetName(primaryColor) {
  const norm = normalizeHexColor(primaryColor);
  const found = CARD_THEME_PRESETS.find((p) => p.primaryColor === norm);
  return found ? found.name : "Custom Theme";
}

class StudioController {
  constructor() {
    this.editToken = null;
    this.editSlug = null;
    this.requestedUrlToken = null;
    this.requestedLicenseId = null;
    this.isGenerating = false;
    this.lastSubmitAttemptAt = 0;
    this.activeLicense = null;
    this.generatedWebsites = [];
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
    this.resultCreditsText = document.getElementById("result-credits-text");
    this.resultEditBox = document.getElementById("result-edit-box");

    // Personal Details & Two Letters
    this.personNameInput = document.getElementById("person-name-input");
    this.partnerNameInput = document.getElementById("partner-name-input");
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
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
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
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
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
      const targetUrl = "/review";
      if (this.reviewPopup && !this.reviewPopup.closed) {
        this.broadcastLiveReviewDraft();
        this.reviewPopup.focus();
      } else {
        this.reviewPopup = window.open(targetUrl, "olw-live-review");
      }
    };
    document.getElementById("open-live-review-btn")?.addEventListener("click", openReview);
    document.getElementById("open-live-review-top-btn")?.addEventListener("click", openReview);
  }

  applyAuthenticatedLicenseSession(session) {
    this.activeLicense = session.license || null;
    this.generatedWebsites = Array.isArray(session.websites) ? session.websites : [];
    if (this.licenseGateEl) this.licenseGateEl.hidden = true;
    this.authErrorEl.hidden = true;
    this.workspaceEl.hidden = false;
    this.creditsBarEl.hidden = false;
    this.logoutBtn.hidden = false;
    this.modePill.textContent = "Studio Unlocked";

    if (session.recoveryCode && this.recoveryKeyValEl && this.recoveryBannerEl) {
      this.recoveryKeyValEl.textContent = session.recoveryCode;
      this.recoveryBannerEl.hidden = false;
    }

    this.renderLicenseStatusUi();
    this.syncTemporaryDraftStorage();
  }

  renderLicenseStatusUi() {
    if (!this.activeLicense) return;
    const used = Number(this.activeLicense.generationsUsed || 0);
    const max = Number(this.activeLicense.maxGenerations || 3);
    const rem = Math.max(0, max - used);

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
          this.submitCreditsNote.textContent = `You have used all ${max} website generations on this license. Live Review stays unlimited.`;
        }
      } else {
        this.submitBtn.disabled = false;
        this.submitBtn.textContent = `GENERATE WEBSITE (${rem} Remaining)`;
        if (this.submitCreditsNote) {
          this.submitCreditsNote.textContent = `Live Review uses 0 credits. Generating creates a permanent snapshot and consumes 1 credit (${rem} left).`;
        }
      }
    }

    if (this.generatedSitesCard && this.generatedSitesList) {
      if (!this.generatedWebsites.length) {
        this.generatedSitesCard.hidden = true;
      } else {
        this.generatedSitesCard.hidden = false;
        this.generatedSitesList.innerHTML = "";
        for (const site of this.generatedWebsites) {
          const chip = document.createElement("div");
          chip.className = "generated-site-chip";
          const link = document.createElement("a");
          link.href = site.publicUrl;
          link.target = "_blank";
          link.rel = "noopener";
          link.textContent = `Gen #${site.generationNumber}: ${site.displayName || "Birthday"} (${site.publicSlug}) ↗`;
          chip.appendChild(link);
          this.generatedSitesList.appendChild(chip);
        }
      }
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

    const draftConfig = {
      personName,
      partnerName,
      personalDetails: { personName, partnerName },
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
      sessionStorage?.setItem?.(TEMP_REVIEW_TEXT_KEY, JSON.stringify(draftConfig));
    } catch {
      // Ignore optional ephemeral storage failure
    }
  }

  broadcastLiveReviewDraft() {
    this.syncTemporaryDraftStorage();
    const packet = this.buildTemporaryReviewPacket();
    try {
      this.reviewChannel?.postMessage?.({ type: "TEMP_DRAFT_PAYLOAD", packet });
    } catch {
      // Ignore closed channel
    }
    try {
      if (this.reviewPopup && !this.reviewPopup.closed) {
        this.reviewPopup.postMessage({ type: "TEMP_DRAFT_PAYLOAD", packet }, window.location.origin);
      }
    } catch {
      // Ignore cross-origin / closed popup
    }
  }

  bindReviewBridge() {
    const reply = (targetWin = null) => {
      const packet = this.buildTemporaryReviewPacket();
      try {
        this.reviewChannel?.postMessage?.({ type: "TEMP_DRAFT_PAYLOAD", packet });
      } catch {}
      if (targetWin && typeof targetWin.postMessage === "function") {
        try {
          targetWin.postMessage({ type: "TEMP_DRAFT_PAYLOAD", packet }, window.location.origin);
        } catch {}
      }
    };

    this.reviewChannel?.addEventListener("message", (ev) => {
      if (ev.data?.type === "REQUEST_TEMP_DRAFT") reply();
    });

    window.addEventListener("message", (ev) => {
      if (ev.origin !== window.location.origin) return;
      if (ev.data?.type === "REQUEST_TEMP_DRAFT") reply(ev.source);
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

  hydrateEditForm(data) {
    this.modePill.textContent = "Secret Edit Mode";
    document.getElementById("studio-title").textContent = "Update Your Birthday Website";
    this.submitBtn.textContent = "SAVE CHANGES";
    this.secretBannerEl.hidden = false;
    this.editLinkOptionsEl.hidden = false;
    this.ownerPublicLinkEl.href = data.publicUrl;

    this.personNameInput.value = data.personName || "";
    this.partnerNameInput.value = data.partnerName || "";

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
    }

    (data.photos || []).forEach((p, idx) => {
      if (idx < PHOTO_SLOT_COUNT) {
        this.photoSlots[idx] = {
          slotIndex: idx,
          action: null,
          fileName: p.fileName || null,
          mimeType: p.mimeType || null,
          data: null,
          existingUrl: p.url || null,
          error: "",
        };
      }
    });

    if (data.portrait?.url) {
      this.portraitState = {
        action: null,
        fileName: data.portrait.fileName || "portrait.jpg",
        mimeType: data.portrait.mimeType || "image/jpeg",
        data: null,
        existingUrl: data.portrait.url,
      };
    }

    if (data.music?.url) {
      this.musicState = {
        action: null,
        fileName: data.music.fileName || "custom-music.mp3",
        mimeType: data.music.mimeType || "audio/mpeg",
        data: null,
        existingUrl: data.music.url,
      };
    }

    this.renderPresetButtons();
    this.syncThemeControls();
    this.renderPhotoSlots();
    this.renderPortraitPreview();
    this.renderMusicPreview();
    this.updateLivePreview();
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

    // Block all implicit form submissions (e.g. pressing Enter in any text input)
    this.formEl.addEventListener("submit", (e) => {
      e.preventDefault();
      e.stopPropagation();
    });
    this.formEl.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && e.target?.tagName === "INPUT") {
        e.preventDefault();
        if (e.target === this.themeHexInputEl) {
          this.themeHexInputEl.blur();
        }
      }
    });
    this.submitBtn?.addEventListener("click", (e) => this.handleSubmit(e, { explicitButtonClick: true }));

    document.getElementById("copy-public-btn")?.addEventListener("click", (e) => {
      this.copyInputValue(this.resultPublicUrlEl, e.currentTarget);
    });
    document.getElementById("copy-edit-btn")?.addEventListener("click", (e) => {
      this.copyInputValue(this.resultEditUrlEl, e.currentTarget);
    });
    document.getElementById("continue-editing-btn")?.addEventListener("click", () => {
      this.successScreenEl.hidden = true;
      this.workspaceEl.hidden = false;
      this.renderLicenseStatusUi();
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
        encodedPhotos.push({
          slotIndex: s.slotIndex,
          action: "set",
          fileName: s.fileName,
          mimeType: s.mimeType,
          data: await readFileAsDataUrl(s.file),
        });
      } else if (s.action === "remove") {
        encodedPhotos.push({ slotIndex: s.slotIndex, action: "remove" });
      }
    }
    const portraitPayload =
      this.portraitState.action === "set" && this.portraitState.file
        ? {
            action: "set",
            fileName: this.portraitState.fileName,
            mimeType: this.portraitState.mimeType,
            data: await readFileAsDataUrl(this.portraitState.file),
          }
        : this.portraitState.action === "remove"
          ? { action: "remove" }
          : null;
    const musicPayload =
      this.musicState.action === "set" && this.musicState.file
        ? {
            action: "set",
            fileName: this.musicState.fileName,
            mimeType: this.musicState.mimeType,
            data: await readFileAsDataUrl(this.musicState.file),
          }
        : this.musicState.action === "remove"
          ? { action: "remove" }
          : null;

    return {
      ...textCleaned,
      photos: encodedPhotos,
      portrait: portraitPayload,
      music: musicPayload,
      regeneratePublicLink: Boolean(this.regenerateSlugEl?.checked),
    };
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
      this.formErrorBanner.textContent = "Please enter a valid Card Theme HEX color before saving.";
      this.formErrorBanner.hidden = false;
      return;
    }

    const textInput = {
      personalDetails: {
        personName: this.personNameInput.value,
        partnerName: this.partnerNameInput.value,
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
      this.formErrorBanner.textContent = textCheck.errors.join(" ");
      this.formErrorBanner.hidden = false;
      return;
    }

    const isSecretEditMode = Boolean(this.editToken);
    if (!isSecretEditMode && (!this.activeLicense || Number(this.activeLicense.generationsRemaining ?? 0) <= 0)) {
      const max = Number(this.activeLicense?.maxGenerations || 3);
      this.formErrorBanner.textContent = `Generation limit of ${max} websites reached for this license.`;
      this.formErrorBanner.hidden = false;
      return;
    }

    this.isGenerating = true;
    this.submitBtn.disabled = true;
    this.submitBtn.textContent = isSecretEditMode ? "Saving Changes…" : "Uploading & Generating Website…";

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
      const payload = await this.encodePayloadMedia(textCheck.cleaned);

      if (isSecretEditMode) {
        const res = await fetch(`/api/edit?token=${encodeURIComponent(this.editToken)}&slug=${encodeURIComponent(this.editSlug || "")}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        const json = await readApiJson(res);
        if (!res.ok || !json.ok) {
          this.formErrorBanner.textContent = (json.errors || ["Could not update website."]).join(" ");
          this.formErrorBanner.hidden = false;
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

      // SaaS Permanent Snapshot Generation (single atomic request OR chunked begin -> upload -> commit/abort)
      const genTokenQuery = this.requestedUrlToken ? `token=${encodeURIComponent(this.requestedUrlToken)}` : "";
      const requestPayload = this.requestedUrlToken
        ? { ...payload, expectedUrlToken: this.requestedUrlToken }
        : payload;
      const serialized = JSON.stringify(requestPayload);
      const VERCEL_SAFE_CHUNK_BYTES = 2_400_000;
      const hasMedia = payload.photos.length > 0 || Boolean(payload.portrait) || Boolean(payload.music);

      let resultJson = null;
      if (serialized.length <= VERCEL_SAFE_CHUNK_BYTES || !hasMedia) {
        const res = await fetch(`/api/websites/generate${genTokenQuery ? `?${genTokenQuery}` : ""}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: serialized,
        });
        resultJson = await readApiJson(res);
        if (!res.ok || !resultJson.ok) {
          this.formErrorBanner.textContent = (resultJson.errors || ["Generation failed cleanly."]).join(" ");
          this.formErrorBanner.hidden = false;
          return;
        }
      } else {
        const beginRes = await fetch(`/api/websites/generate?phase=begin${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
          method: "POST",
          credentials: "same-origin",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ ...textCheck.cleaned, expectedUrlToken: this.requestedUrlToken || null }),
        });
        const beginJson = await readApiJson(beginRes);
        if (!beginRes.ok || !beginJson.ok) {
          this.formErrorBanner.textContent = (beginJson.errors || ["Could not reserve generation credit."]).join(" ");
          this.formErrorBanner.hidden = false;
          return;
        }

        const websiteId = beginJson.websiteId;
        const ops = [
          ...payload.photos.filter((p) => p.action === "set").map((p) => ({ photos: [p] })),
          ...(payload.portrait?.action === "set" ? [{ portrait: payload.portrait }] : []),
          ...(payload.music?.action === "set" ? [{ music: payload.music }] : []),
        ];
        const uploadedMedia = [];
        try {
          for (const op of ops) {
            const upRes = await fetch(`/api/websites/generate?phase=upload${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
              method: "POST",
              credentials: "same-origin",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({ websiteId, item: op, expectedUrlToken: this.requestedUrlToken || null }),
            });
            const upJson = await readApiJson(upRes);
            if (!upRes.ok || !upJson.ok) {
              throw new Error((upJson.errors || ["Media upload failed."]).join(" "));
            }
            uploadedMedia.push(upJson.uploaded);
          }

          const commitRes = await fetch(`/api/websites/generate?phase=commit${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              websiteId,
              payload: textCheck.cleaned,
              uploadedMedia,
              expectedUrlToken: this.requestedUrlToken || null,
            }),
          });
          resultJson = await readApiJson(commitRes);
          if (!commitRes.ok || !resultJson.ok) {
            throw new Error((resultJson.errors || ["Failed to finalize website."]).join(" "));
          }
        } catch (chunkErr) {
          await fetch(`/api/websites/generate?phase=abort${genTokenQuery ? `&${genTokenQuery}` : ""}`, {
            method: "POST",
            credentials: "same-origin",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ websiteId, expectedUrlToken: this.requestedUrlToken || null }),
          }).catch(() => {});
          this.formErrorBanner.textContent = `${chunkErr.message} Generation credit was safely restored.`;
          this.formErrorBanner.hidden = false;
          return;
        }
      }

      if (this.activeLicense) {
        this.activeLicense.generationsUsed = resultJson.generationsUsed;
        this.activeLicense.generationsRemaining = resultJson.generationsRemaining;
        this.activeLicense.activationStatus = "active";
      }
      if (Array.isArray(resultJson.websites)) {
        this.generatedWebsites = resultJson.websites;
      }

      const origin = window.location.origin;
      const publicUrl = `${origin}${resultJson.publicUrl}`;
      this.resultPublicUrlEl.value = publicUrl;
      this.openWebsiteBtn.href = publicUrl;
      if (this.resultEditBox) this.resultEditBox.hidden = true;
      this.successHeadingEl.textContent = `Website #${resultJson.generationNumber} Generated Successfully`;
      if (this.resultCreditsText) {
        this.resultCreditsText.textContent = `Published independent snapshot ${resultJson.generationNumber} of ${resultJson.maxGenerations}. ${resultJson.generationsRemaining} generation credits remaining on your license.`;
      }

      this.renderLicenseStatusUi();
      this.workspaceEl.hidden = true;
      this.successScreenEl.hidden = false;
    } catch {
      this.formErrorBanner.textContent = "Unable to connect to the generation server. Try again.";
      this.formErrorBanner.hidden = false;
    } finally {
      this.isGenerating = false;
      this.submitBtn.disabled = false;
      this.renderLicenseStatusUi();
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new StudioController();
});
