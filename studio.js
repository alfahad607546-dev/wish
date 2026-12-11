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
  validatePhotoInput,
} from "./mediaValidation.js";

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
    this.activePreviewStage = "letters"; // "letters" | "proposal" | "celebration"
    this.activePreviewCardIdx = 0; // 0 = WISH, 1 = YOU, 2 = OUR WORLD

    // Single shared global Card Theme state governing all 3 cards
    this.cardTheme = { ...DEFAULT_GLOBAL_CARD_THEME };

    this.photoSlots = Array.from({ length: PHOTO_SLOT_COUNT }, (_, idx) => ({
      slotIndex: idx,
      action: null,
      fileName: null,
      mimeType: null,
      data: null,
      existingUrl: null,
      error: "",
    }));
    this.portraitState = { action: null, fileName: null, mimeType: null, data: null, existingUrl: null };
    this.musicState = { action: null, fileName: null, mimeType: null, data: null, existingUrl: null };

    this.cacheDom();
    this.renderPresetButtons();
    this.syncThemeControls();
    this.renderPhotoSlots();
    this.bindEvents();
    this.updateLivePreview();
    this.initModeFromUrl();
  }

  cacheDom() {
    this.modePill = document.getElementById("studio-mode-pill");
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

  async initModeFromUrl() {
    const params = new URLSearchParams(window.location.search || "");
    const token = params.get("token");
    if (!token) return;

    const editMatch = /^\/edit\/([a-zA-Z0-9_-]{3,80})(?:\/|$)/.exec(window.location.pathname || "");
    this.editSlug = editMatch ? editMatch[1] : null;
    this.editToken = token;
    this.modePill.textContent = "Verifying Edit Link…";
    try {
      const slugQuery = this.editSlug ? `&slug=${encodeURIComponent(this.editSlug)}` : "";
      const res = await fetch(`/api/edit?token=${encodeURIComponent(token)}${slugQuery}`, {
        cache: "no-store",
      });
      if (!res.ok) {
        this.workspaceEl.hidden = true;
        this.authErrorEl.hidden = false;
        this.modePill.textContent = "Invalid Token";
        return;
      }
      const { editableData } = await res.json();
      if (editableData?.publicSlug) this.editSlug = editableData.publicSlug;
      this.hydrateEditForm(editableData);
    } catch {
      this.workspaceEl.hidden = true;
      this.authErrorEl.hidden = false;
      this.modePill.textContent = "Offline";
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

      const previewSrc = slot.data || slot.existingUrl;
      card.innerHTML = `
        <div class="slot-head">
          <span class="slot-num">Frame ${String(idx + 1).padStart(2, "0")}</span>
          <span>${meta.side}</span>
        </div>
        <div class="slot-thumb">${
          previewSrc ? `<img src="${previewSrc}" alt="Memory ${idx + 1}" />` : `<span>${meta.zoneTitle}</span>`
        }</div>
        <div class="slot-actions">
          <label class="slot-btn">
            <span>${previewSrc ? "Replace" : "Upload"}</span>
            <input type="file" data-slot-input="${idx}" accept="image/jpeg,image/png,image/webp,.jpg,.jpeg,.png,.webp" hidden />
          </label>
          ${previewSrc ? `<button type="button" class="slot-btn slot-btn--remove" data-slot-remove="${idx}">✕</button>` : ""}
        </div>
        ${slot.error ? `<p class="slot-error">${slot.error}</p>` : ""}
      `;
      this.photoGridEl.appendChild(card);
    });
  }

  renderPortraitPreview() {
    const src = this.portraitState.data || this.portraitState.existingUrl;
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
    const src = this.musicState.data || this.musicState.existingUrl;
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

    const uploadedCount = this.photoSlots.filter((s) => Boolean(s.data || s.existingUrl)).length;
    this.previewPhotoCountEl.textContent = `${uploadedCount} / 10`;
    this.previewPortraitStatusEl.textContent = this.portraitState.data || this.portraitState.existingUrl ? "Custom" : "Default";
    this.previewMusicStatusEl.textContent = this.musicState.data || this.musicState.existingUrl ? "Custom" : "Default";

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

    // 10 Photo Slots upload & remove
    this.photoGridEl.addEventListener("change", async (e) => {
      const idxAttr = e.target?.getAttribute("data-slot-input");
      if (idxAttr == null) return;
      const idx = Number(idxAttr);
      const file = e.target.files?.[0];
      if (!file) return;

      const check = validatePhotoInput({ fileName: file.name, mimeType: file.type, size: file.size });
      if (!check.valid) {
        this.photoSlots[idx].error = check.error;
        this.renderPhotoSlots();
        return;
      }

      const dataUrl = await readFileAsDataUrl(file);
      this.photoSlots[idx] = {
        slotIndex: idx,
        action: "set",
        fileName: check.safeName,
        mimeType: check.mimeType,
        data: dataUrl,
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
      this.photoSlots[idx] = {
        slotIndex: idx,
        action: "remove",
        fileName: null,
        mimeType: null,
        data: null,
        existingUrl: null,
        error: "",
      };
      this.renderPhotoSlots();
      this.updateLivePreview();
    });

    // Portrait upload & remove
    this.portraitInputEl.addEventListener("change", async () => {
      const file = this.portraitInputEl.files?.[0];
      if (!file) return;
      const check = validatePhotoInput({ fileName: file.name, mimeType: file.type, size: file.size });
      if (!check.valid) {
        this.portraitErrorEl.textContent = check.error;
        this.portraitErrorEl.hidden = false;
        return;
      }
      this.portraitErrorEl.hidden = true;
      const dataUrl = await readFileAsDataUrl(file);
      this.portraitState = {
        action: "set",
        fileName: check.safeName,
        mimeType: check.mimeType,
        data: dataUrl,
        existingUrl: null,
      };
      this.renderPortraitPreview();
      this.updateLivePreview();
    });

    this.portraitRemoveBtn.addEventListener("click", () => {
      this.portraitInputEl.value = "";
      this.portraitState = { action: "remove", fileName: null, mimeType: null, data: null, existingUrl: null };
      this.renderPortraitPreview();
      this.updateLivePreview();
    });

    // Music upload & remove
    this.musicInputEl.addEventListener("change", async () => {
      const file = this.musicInputEl.files?.[0];
      if (!file) return;
      const check = validateAudioInput({ fileName: file.name, mimeType: file.type, size: file.size });
      if (!check.valid) {
        this.musicErrorEl.textContent = check.error;
        this.musicErrorEl.hidden = false;
        return;
      }
      this.musicErrorEl.hidden = true;
      const dataUrl = await readFileAsDataUrl(file);
      this.musicState = {
        action: "set",
        fileName: check.safeName,
        mimeType: check.mimeType,
        data: dataUrl,
        existingUrl: null,
      };
      this.renderMusicPreview();
      this.updateLivePreview();
    });

    this.musicRemoveBtn.addEventListener("click", () => {
      this.musicInputEl.value = "";
      this.musicState = { action: "remove", fileName: null, mimeType: null, data: null, existingUrl: null };
      this.renderMusicPreview();
      this.updateLivePreview();
    });

    this.formEl.addEventListener("submit", (e) => this.handleSubmit(e));

    document.getElementById("copy-public-btn")?.addEventListener("click", (e) => {
      this.copyInputValue(this.resultPublicUrlEl, e.currentTarget);
    });
    document.getElementById("copy-edit-btn")?.addEventListener("click", (e) => {
      this.copyInputValue(this.resultEditUrlEl, e.currentTarget);
    });
    document.getElementById("continue-editing-btn")?.addEventListener("click", () => {
      this.successScreenEl.hidden = true;
      this.workspaceEl.hidden = false;
    });
    document.getElementById("create-another-btn")?.addEventListener("click", () => {
      window.location.href = "/";
    });
  }

  syncSavedMediaUrls(publicData) {
    (publicData.photos || []).forEach((p, idx) => {
      if (idx < PHOTO_SLOT_COUNT) {
        this.photoSlots[idx] = {
          ...this.photoSlots[idx],
          action: null,
          data: null,
          existingUrl: p.url || null,
          error: "",
        };
      }
    });
    this.portraitState = {
      ...this.portraitState,
      action: null,
      data: null,
      existingUrl: publicData.portrait?.url || null,
    };
    this.musicState = {
      ...this.musicState,
      action: null,
      data: null,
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

  async handleSubmit(e) {
    e.preventDefault();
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

    const payload = {
      ...textCheck.cleaned,
      photos: this.photoSlots
        .filter((s) => s.action === "set" || s.action === "remove")
        .map((s) => ({
          slotIndex: s.slotIndex,
          action: s.action,
          fileName: s.fileName,
          mimeType: s.mimeType,
          data: s.data,
        })),
      portrait: this.portraitState.action
        ? {
            action: this.portraitState.action,
            fileName: this.portraitState.fileName,
            mimeType: this.portraitState.mimeType,
            data: this.portraitState.data,
          }
        : null,
      music: this.musicState.action
        ? {
            action: this.musicState.action,
            fileName: this.musicState.fileName,
            mimeType: this.musicState.mimeType,
            data: this.musicState.data,
          }
        : null,
      regeneratePublicLink: Boolean(this.regenerateSlugEl?.checked),
    };

    const origLabel = this.submitBtn.textContent;
    this.submitBtn.disabled = true;
    this.submitBtn.textContent = this.editToken ? "Saving Customization…" : "Creating Website…";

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
            errors: ["Uploaded media exceeds server request size limit (~4.5 MB). Upload smaller files cleanly."],
          };
        }
        if (res.status === 404) {
          return {
            ok: false,
            errors: ["Customization API route returned 404. Ensure Vercel deployment includes the api/ folder cleanly."],
          };
        }
        return {
          ok: false,
          errors: [`Server returned an unexpected response (HTTP ${res.status || 500}). Please verify Supabase configuration.`],
        };
      }
      return parsed;
    };

    try {
      const serialized = JSON.stringify(payload);
      const VERCEL_SAFE_CHUNK_BYTES = 2_400_000;
      const hasMediaUpdates =
        payload.photos.length > 0 || Boolean(payload.portrait) || Boolean(payload.music);

      let json;
      if (serialized.length > VERCEL_SAFE_CHUNK_BYTES && hasMediaUpdates) {
        // Keep each request safely below Vercel's 4.5 MB Serverless body cap by creating/updating text first,
        // then uploading media items in small sequential PUT batches.
        const textOnlyPayload = {
          ...payload,
          photos: [],
          portrait: null,
          music: null,
        };
        const slugQuery = this.editSlug ? `&slug=${encodeURIComponent(this.editSlug)}` : "";
        const initEndpoint = this.editToken
          ? `/api/edit?token=${encodeURIComponent(this.editToken)}${slugQuery}`
          : "/api/customers";
        const initRes = await fetch(initEndpoint, {
          method: this.editToken ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(textOnlyPayload),
        });
        json = await readApiJson(initRes);
        if (!initRes.ok || !json.ok) {
          this.formErrorBanner.textContent = (json.errors || ["Could not save customization."]).join(" ");
          this.formErrorBanner.hidden = false;
          return;
        }

        const activeToken = this.editToken || json.secretEditToken;
        const activeSlug = json.publicSlug || this.editSlug;
        const mediaOps = [
          ...payload.photos.map((p) => ({ photos: [p] })),
          ...(payload.portrait ? [{ portrait: payload.portrait }] : []),
          ...(payload.music ? [{ music: payload.music }] : []),
        ];
        for (const op of mediaOps) {
          const mediaRes = await fetch(
            `/api/edit?token=${encodeURIComponent(activeToken)}&slug=${encodeURIComponent(activeSlug)}`,
            {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(op),
            }
          );
          const mediaJson = await readApiJson(mediaRes);
          if (!mediaRes.ok || !mediaJson.ok) {
            this.formErrorBanner.textContent = (
              mediaJson.errors || ["Could not upload one of the selected media files cleanly."]
            ).join(" ");
            this.formErrorBanner.hidden = false;
            return;
          }
          json = {
            ...json,
            publicData: mediaJson.publicData || json.publicData,
            secretEditToken: activeToken,
          };
        }
      } else {
        const slugQuery = this.editSlug ? `&slug=${encodeURIComponent(this.editSlug)}` : "";
        const endpoint = this.editToken
          ? `/api/edit?token=${encodeURIComponent(this.editToken)}${slugQuery}`
          : "/api/customers";
        const res = await fetch(endpoint, {
          method: this.editToken ? "PUT" : "POST",
          headers: { "Content-Type": "application/json" },
          body: serialized,
        });
        json = await readApiJson(res);
        if (!res.ok || !json.ok) {
          this.formErrorBanner.textContent = (json.errors || ["Could not save customization."]).join(" ");
          this.formErrorBanner.hidden = false;
          return;
        }
      }

      const origin = window.location.origin;
      const publicUrl = `${origin}${json.publicUrl}`;
      let secretEditUrl = "";
      this.editSlug = json.publicSlug || this.editSlug;
      if (this.editToken) {
        secretEditUrl = `${origin}${json.secretEditUrl || `/edit/${encodeURIComponent(this.editSlug)}?token=${encodeURIComponent(this.editToken)}`}`;
        this.successHeadingEl.textContent = "Website Updated Successfully";
        window.history.replaceState({}, "", `/edit/${encodeURIComponent(this.editSlug)}?token=${encodeURIComponent(this.editToken)}`);
      } else {
        this.editToken = json.secretEditToken;
        secretEditUrl = `${origin}${json.secretEditUrl}`;
        this.successHeadingEl.textContent = "Website Created Successfully";
        window.history.replaceState({}, "", `/edit/${encodeURIComponent(this.editSlug)}?token=${encodeURIComponent(this.editToken)}`);
        this.secretBannerEl.hidden = false;
        this.editLinkOptionsEl.hidden = false;
        this.modePill.textContent = "Secret Edit Mode";
      }

      this.ownerPublicLinkEl.href = publicUrl;
      this.resultPublicUrlEl.value = publicUrl;
      this.resultEditUrlEl.value = secretEditUrl;
      this.openWebsiteBtn.href = publicUrl;

      if (json.publicData) {
        this.syncSavedMediaUrls(json.publicData);
      }

      this.workspaceEl.hidden = true;
      this.successScreenEl.hidden = false;
    } catch {
      const isLocalFile = window.location.protocol === "file:";
      this.formErrorBanner.textContent = isLocalFile
        ? "Open the site via http://127.0.0.1:4173 (run `npm run dev`) instead of opening the HTML file directly."
        : "Unable to reach the customization server. Check your internet connection or Vercel deployment status and try again.";
      this.formErrorBanner.hidden = false;
    } finally {
      this.submitBtn.disabled = false;
      this.submitBtn.textContent = this.editToken ? "SAVE CHANGES" : origLabel;
    }
  }
}

window.addEventListener("DOMContentLoaded", () => {
  new StudioController();
});
