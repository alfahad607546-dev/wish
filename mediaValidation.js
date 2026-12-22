/**
 * Validation & sanitization utilities for customer customizations and uploaded media.
 * Safe to import in both browser modules and Node API handlers.
 */

export const PHOTO_SLOT_COUNT = 10;
export const MAX_PHOTO_BYTES = 8 * 1024 * 1024; // 8 MB
export const MAX_VIDEO_BYTES = 20 * 1024 * 1024; // 20 MB
export const MAX_AUDIO_BYTES = 15 * 1024 * 1024; // 15 MB

export const ALLOWED_PHOTO_MIME_EXT = Object.freeze({
  "image/jpeg": ".jpg",
  "image/jpg": ".jpg",
  "image/png": ".png",
  "image/webp": ".webp",
});

export const ALLOWED_VIDEO_MIME_EXT = Object.freeze({
  "video/mp4": ".mp4",
  "video/webm": ".webm",
});

export const ALLOWED_AUDIO_MIME_EXT = Object.freeze({
  "audio/mpeg": ".mp3",
  "audio/mp3": ".mp3",
  "audio/wav": ".wav",
  "audio/x-wav": ".wav",
  "audio/wave": ".wav",
  "audio/ogg": ".ogg",
  "application/ogg": ".ogg",
  "audio/mp4": ".m4a",
  "audio/x-m4a": ".m4a",
  "audio/m4a": ".m4a",
});

const UNSAFE_NAME_RE = /[<>:"/\\|?*\x00-\x1f]|\.\./;

export function sanitizeFilename(rawName, fallbackExt = "") {
  const base = String(rawName || "")
    .replace(/^.*[\\/]/, "")
    .replace(/[^\w.\-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^\.+/, "");
  if (!base || UNSAFE_NAME_RE.test(base)) {
    return `upload-${Date.now()}${fallbackExt}`;
  }
  return base.slice(0, 80);
}

export function isSafeIdentifier(id) {
  return typeof id === "string" && /^[a-zA-Z0-9_-]{3,80}$/.test(id);
}

export function sanitizePublicSlug(rawSlug) {
  return String(rawSlug || "")
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
}

export function normalizeText(value, maxLen = 1200) {
  return String(value ?? "")
    .replace(/\r\n/g, "\n")
    .trim()
    .slice(0, maxLen);
}

export function detectImageSignature(bytes) {
  if (!bytes || bytes.length < 12) return null;
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return "image/jpeg";
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) {
    return "image/png";
  }
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }
  return null;
}

export function detectAudioSignature(bytes) {
  if (!bytes || bytes.length < 12) return null;
  // MP3 ID3 or frame sync
  if (
    (bytes[0] === 0x49 && bytes[1] === 0x44 && bytes[2] === 0x33) ||
    (bytes[0] === 0xff && (bytes[1] & 0xe0) === 0xe0)
  ) {
    return "audio/mpeg";
  }
  // WAV RIFF..WAVE
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x41 &&
    bytes[10] === 0x56 &&
    bytes[11] === 0x45
  ) {
    return "audio/wav";
  }
  // OGG
  if (bytes[0] === 0x4f && bytes[1] === 0x67 && bytes[2] === 0x67 && bytes[3] === 0x53) {
    return "audio/ogg";
  }
  // MP4/M4A ftyp box
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return "audio/mp4";
  }
  return null;
}

export function validatePhotoInput({ fileName = "", mimeType = "", size = 0, bytes = null } = {}) {
  if (UNSAFE_NAME_RE.test(String(fileName))) {
    return { valid: false, error: "Unsafe photo filename rejected." };
  }
  const normalizedMime = String(mimeType || "").toLowerCase().trim();
  const extFromMime = ALLOWED_PHOTO_MIME_EXT[normalizedMime];
  const lowerName = String(fileName || "").toLowerCase();
  const extValid = /\.(jpe?g|png|webp)$/.test(lowerName);

  if (!extFromMime && !extValid) {
    return { valid: false, error: "Unsupported photo format. Use JPG, PNG, or WEBP." };
  }
  const byteSize = bytes ? bytes.length : Number(size || 0);
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    return { valid: false, error: "Photo file is empty." };
  }
  if (byteSize > MAX_PHOTO_BYTES) {
    return { valid: false, error: "Photo exceeds the 8 MB size limit." };
  }
  if (bytes) {
    const detected = detectImageSignature(bytes);
    if (!detected) {
      return { valid: false, error: "Invalid image file header (corrupted or unsupported binary)." };
    }
    return {
      valid: true,
      mimeType: detected,
      ext: ALLOWED_PHOTO_MIME_EXT[detected],
      safeName: sanitizeFilename(fileName, ALLOWED_PHOTO_MIME_EXT[detected]),
      size: byteSize,
    };
  }
  const ext = extFromMime || (lowerName.endsWith(".png") ? ".png" : lowerName.endsWith(".webp") ? ".webp" : ".jpg");
  return {
    valid: true,
    mimeType: extFromMime ? normalizedMime : ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg",
    ext,
    safeName: sanitizeFilename(fileName, ext),
    size: byteSize,
  };
}

export function detectVideoSignature(bytes) {
  if (!bytes || bytes.length < 12) return null;
  // MP4 ISO Base Media ftyp box
  if (bytes[4] === 0x66 && bytes[5] === 0x74 && bytes[6] === 0x79 && bytes[7] === 0x70) {
    return "video/mp4";
  }
  // WebM EBML header (0x1A 0x45 0xDF 0xA3)
  if (bytes[0] === 0x1a && bytes[1] === 0x45 && bytes[2] === 0xdf && bytes[3] === 0xa3) {
    return "video/webm";
  }
  return null;
}

export function validateVideoInput({ fileName = "", mimeType = "", size = 0, bytes = null } = {}) {
  if (UNSAFE_NAME_RE.test(String(fileName))) {
    return { valid: false, error: "Unsafe video filename rejected." };
  }
  const normalizedMime = String(mimeType || "").toLowerCase().trim();
  const extFromMime = ALLOWED_VIDEO_MIME_EXT[normalizedMime];
  const lowerName = String(fileName || "").toLowerCase();
  const extValid = /\.(mp4|webm)$/.test(lowerName);

  if (!extFromMime && !extValid) {
    return { valid: false, error: "Unsupported video format. Use MP4 or WEBM." };
  }
  const byteSize = bytes ? bytes.length : Number(size || 0);
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    return { valid: false, error: "Video file is empty." };
  }
  if (byteSize > MAX_VIDEO_BYTES) {
    return { valid: false, error: "Video exceeds the 20 MB size limit." };
  }
  if (bytes) {
    const detected = detectVideoSignature(bytes);
    if (!detected) {
      return { valid: false, error: "Invalid video file header (corrupted or unsupported binary)." };
    }
    return {
      valid: true,
      mediaKind: "video",
      mimeType: detected,
      ext: ALLOWED_VIDEO_MIME_EXT[detected],
      safeName: sanitizeFilename(fileName, ALLOWED_VIDEO_MIME_EXT[detected]),
      size: byteSize,
    };
  }
  const ext = extFromMime || (lowerName.endsWith(".webm") ? ".webm" : ".mp4");
  return {
    valid: true,
    mediaKind: "video",
    mimeType: extFromMime ? normalizedMime : ext === ".webm" ? "video/webm" : "video/mp4",
    ext,
    safeName: sanitizeFilename(fileName, ext),
    size: byteSize,
  };
}

export function validateHallMediaInput(input = {}) {
  const mime = String(input.mimeType || "").toLowerCase();
  const lowerName = String(input.fileName || "").toLowerCase();
  if (mime.startsWith("video/") || /\.(mp4|webm)$/.test(lowerName)) {
    return validateVideoInput(input);
  }
  const res = validatePhotoInput(input);
  return res.valid ? { ...res, mediaKind: "image" } : res;
}

export function validateAudioInput({ fileName = "", mimeType = "", size = 0, bytes = null } = {}) {
  if (UNSAFE_NAME_RE.test(String(fileName))) {
    return { valid: false, error: "Unsafe audio filename rejected." };
  }
  const normalizedMime = String(mimeType || "").toLowerCase().trim();
  const extFromMime = ALLOWED_AUDIO_MIME_EXT[normalizedMime];
  const lowerName = String(fileName || "").toLowerCase();
  const extValid = /\.(mp3|mpeg|wav|ogg|m4a)$/.test(lowerName);

  if (!extFromMime && !extValid) {
    return { valid: false, error: "Unsupported audio format. Use MP3, WAV, OGG, or M4A." };
  }
  const byteSize = bytes ? bytes.length : Number(size || 0);
  if (!Number.isFinite(byteSize) || byteSize <= 0) {
    return { valid: false, error: "Audio file is empty." };
  }
  if (byteSize > MAX_AUDIO_BYTES) {
    return { valid: false, error: "Audio file exceeds the 15 MB size limit." };
  }
  if (bytes) {
    const detected = detectAudioSignature(bytes);
    if (!detected) {
      return { valid: false, error: "Invalid audio file header (corrupted or unsupported binary)." };
    }
    return {
      valid: true,
      mimeType: detected,
      ext: ALLOWED_AUDIO_MIME_EXT[detected],
      safeName: sanitizeFilename(fileName, ALLOWED_AUDIO_MIME_EXT[detected]),
      size: byteSize,
    };
  }
  const ext = extFromMime || (lowerName.endsWith(".wav") ? ".wav" : lowerName.endsWith(".ogg") ? ".ogg" : lowerName.endsWith(".m4a") ? ".m4a" : ".mp3");
  return {
    valid: true,
    mimeType: extFromMime ? normalizedMime : "audio/mpeg",
    ext,
    safeName: sanitizeFilename(fileName, ext),
    size: byteSize,
  };
}

export const CARD_THEME_PRESETS = Object.freeze([
  { id: "emerald-elegance", name: "Emerald Palace", primaryColor: "#064e3b" },
  { id: "midnight-black", name: "Midnight Black", primaryColor: "#14161c" },
  { id: "royal-burgundy", name: "Royal Burgundy", primaryColor: "#4f1323" },
  { id: "sapphire-night", name: "Ocean Sapphire", primaryColor: "#0f2d4f" },
  { id: "lavender-dream", name: "Royal Lavender", primaryColor: "#412961" },
  { id: "luxury-gold", name: "Champagne Bronze", primaryColor: "#6e501b" },
  { id: "rose-romance", name: "Rose Velvet", primaryColor: "#8b3952" },
  { id: "minimal-ivory", name: "Warm Ivory", primaryColor: "#f4efe3" },
]);

export const DEFAULT_GLOBAL_CARD_THEME = Object.freeze({
  presetId: "emerald-elegance",
  primaryColor: "#064e3b",
});

export function normalizeHexColor(value) {
  if (typeof value !== "string") return null;
  let trimmed = value.trim();
  if (/^[0-9a-fA-F]{3}$|^[0-9a-fA-F]{6}$/.test(trimmed)) {
    trimmed = `#${trimmed}`;
  }
  const shortMatch = /^#([0-9a-fA-F]{3})$/.exec(trimmed);
  if (shortMatch) {
    const [r, g, b] = shortMatch[1].split("");
    return `#${r}${r}${g}${g}${b}${b}`.toLowerCase();
  }
  const fullMatch = /^#([0-9a-fA-F]{6})$/.exec(trimmed);
  return fullMatch ? `#${fullMatch[1].toLowerCase()}` : null;
}

function hexToRgb(hex) {
  const norm = normalizeHexColor(hex) || "#000000";
  return {
    r: parseInt(norm.slice(1, 3), 16),
    g: parseInt(norm.slice(3, 5), 16),
    b: parseInt(norm.slice(5, 7), 16),
  };
}

function rgbToHex({ r, g, b }) {
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0");
  return `#${clamp(r)}${clamp(g)}${clamp(b)}`;
}

function mixHex(hexA, hexB, weightB = 0.5) {
  const a = hexToRgb(hexA);
  const b = hexToRgb(hexB);
  const t = Math.max(0, Math.min(1, weightB));
  return rgbToHex({
    r: a.r + (b.r - a.r) * t,
    g: a.g + (b.g - a.g) * t,
    b: a.b + (b.b - a.b) * t,
  });
}

function relativeLuminance({ r, g, b }) {
  const linear = [r, g, b].map((v) => {
    const s = v / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

export function computeContrastRatio(hexA, hexB) {
  const l1 = relativeLuminance(hexToRgb(hexA));
  const l2 = relativeLuminance(hexToRgb(hexB));
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
}

/**
 * Derives a complete luxury gradient/accent/contrast token set for ALL THREE cards
 * from ONE chosen global base hex color.
 */
export function deriveGlobalCardTheme(primaryColorHex = DEFAULT_GLOBAL_CARD_THEME.primaryColor) {
  const base = normalizeHexColor(primaryColorHex) || DEFAULT_GLOBAL_CARD_THEME.primaryColor;
  const rgb = hexToRgb(base);
  const whiteRatio = computeContrastRatio("#faf9f4", base);
  const darkRatio = computeContrastRatio("#16201c", base);
  const isDarkSurface = whiteRatio >= darkRatio;

  if (isDarkSurface) {
    // Deepen slightly on mid-tone bright colors so white ivory text always achieves crisp readability
    const safeCoverTop = whiteRatio >= 4.5 ? mixHex(base, "#ffffff", 0.08) : mixHex(base, "#000000", 0.14);
    const safeCoverMid = whiteRatio >= 4.5 ? base : mixHex(base, "#000000", 0.22);
    const safeCoverBottom = mixHex(safeCoverMid, "#000000", 0.3);

    const safeBackTop = whiteRatio >= 5.0 ? mixHex(base, "#ffffff", 0.1) : mixHex(base, "#000000", 0.18);
    const safeBackBottom = mixHex(safeBackTop, "#000000", 0.22);
    const accent = mixHex("#d4af37", "#ffffff", 0.22);

    return {
      primaryColor: base,
      isDark: true,
      coverBg: `linear-gradient(162deg, ${safeCoverTop} 0%, ${safeCoverMid} 58%, ${safeCoverBottom} 100%)`,
      coverText: "#faf9f4",
      coverMuted: "rgba(250, 249, 244, 0.74)",
      backBg: `linear-gradient(172deg, ${safeBackTop} 0%, ${safeBackBottom} 100%)`,
      backSurfaceHex: safeBackTop,
      backHeading: "#ffffff",
      backText: "#f4f0e6",
      backSig: "#ecd38c",
      accent,
      accentSoft: "rgba(236, 211, 140, 0.42)",
      btnBg: `linear-gradient(135deg, #f0d788 0%, #c6a66b 100%)`,
      btnText: "#121614",
      shadow: `0 26px 48px -14px rgba(${rgb.r}, ${rgb.g}, ${rgb.b}, 0.36), 0 8px 22px rgba(0, 0, 0, 0.24)`,
      contrastRatio: computeContrastRatio("#f4f0e6", safeBackTop),
    };
  }

  // Light / pastel / ivory surface: soft silky highlight top -> subtle base -> warm charcoal text
  const safeCoverTop = darkRatio >= 4.5 ? mixHex(base, "#ffffff", 0.28) : mixHex(base, "#ffffff", 0.45);
  const safeCoverBottom = mixHex(base, "#000000", 0.08);
  const safeBackTop = mixHex(base, "#ffffff", 0.52);
  const safeBackBottom = darkRatio >= 4.5 ? base : mixHex(base, "#ffffff", 0.32);
  const accent = mixHex(base, "#7d5c24", 0.56);

  return {
    primaryColor: base,
    isDark: false,
    coverBg: `linear-gradient(162deg, ${safeCoverTop} 0%, ${safeBackBottom} 58%, ${safeCoverBottom} 100%)`,
    coverText: "#16211c",
    coverMuted: "rgba(22, 33, 28, 0.7)",
    backBg: `linear-gradient(172deg, ${safeBackTop} 0%, ${safeBackBottom} 100%)`,
    backSurfaceHex: safeBackBottom,
    backHeading: "#12211b",
    backText: "#1c2823",
    backSig: "#765722",
    accent,
    accentSoft: "rgba(154, 120, 56, 0.4)",
    btnBg: `linear-gradient(135deg, #1b2822 0%, #0d1612 100%)`,
    btnText: "#faf9f4",
    shadow: `0 22px 44px -14px rgba(36, 28, 16, 0.22), 0 6px 18px rgba(154, 120, 56, 0.16)`,
    contrastRatio: computeContrastRatio("#1c2823", safeBackBottom),
  };
}

export const DEFAULT_PROPOSAL_CONFIG = Object.freeze({
  questionHeading: "Will You Be Mine Forever?",
  description: "Every moment with you is a beautiful memory. Shall we create a lifetime of happiness together?",
  yesButtonText: "YES, FOREVER ❤️",
  noButtonText: "NO",
  celebrationHeading: "You Said YES!",
  celebrationMessage: "Our forever begins today. Here's to a lifetime of love and happiness!",
});

export function normalizeProposalConfig(raw = {}) {
  const pick = (val, fallback, maxLen) => {
    const cleaned = normalizeText(val, maxLen);
    return cleaned || fallback;
  };
  return {
    questionHeading: pick(raw?.questionHeading, DEFAULT_PROPOSAL_CONFIG.questionHeading, 90),
    description: pick(raw?.description, DEFAULT_PROPOSAL_CONFIG.description, 320),
    yesButtonText: pick(raw?.yesButtonText, DEFAULT_PROPOSAL_CONFIG.yesButtonText, 36),
    noButtonText: pick(raw?.noButtonText, DEFAULT_PROPOSAL_CONFIG.noButtonText, 36),
    celebrationHeading: pick(raw?.celebrationHeading, DEFAULT_PROPOSAL_CONFIG.celebrationHeading, 90),
    celebrationMessage: pick(raw?.celebrationMessage, DEFAULT_PROPOSAL_CONFIG.celebrationMessage, 600),
  };
}

export function sanitizeGlobalCardTheme(raw = {}) {
  const primaryCandidate =
    raw?.primaryColor != null ? normalizeHexColor(raw.primaryColor) : DEFAULT_GLOBAL_CARD_THEME.primaryColor;
  if (!primaryCandidate) {
    return {
      errors: ["Card Theme must be a valid 3- or 6-digit HEX color (for example, #064E3B)."],
      cardTheme: { ...DEFAULT_GLOBAL_CARD_THEME },
    };
  }
  const matchingPreset = CARD_THEME_PRESETS.find((p) => p.primaryColor === primaryCandidate);
  return {
    errors: [],
    cardTheme: {
      presetId: matchingPreset ? matchingPreset.id : "custom",
      primaryColor: primaryCandidate,
    },
  };
}

export const VALID_RECIPIENT_GENDERS = Object.freeze(["male", "female"]);

/**
 * Normalizes a gift recipient gender selection to "male" or "female".
 * Returns `fallback` when empty/missing, or `null` for an unrecognized non-empty value.
 */
export function normalizeRecipientGender(raw, fallback = null) {
  if (raw == null) return fallback;
  const cleaned = String(raw).trim().toLowerCase();
  if (!cleaned) return fallback;
  if (cleaned === "male" || cleaned === "female") return cleaned;
  return null;
}

export function validateCustomizationFields(input = {}) {
  const errors = [];
  const personName = normalizeText(input.personalDetails?.personName ?? input.personName, 40);
  const partnerName = normalizeText(input.personalDetails?.partnerName ?? input.partnerName, 40);
  const rawRecipientGender = input.personalDetails?.recipientGender ?? input.recipientGender;
  const hasExplicitGender = rawRecipientGender != null && String(rawRecipientGender).trim() !== "";
  const recipientGender = hasExplicitGender ? normalizeRecipientGender(rawRecipientGender) : "female";

  if (!personName || personName.length < 1) {
    errors.push("Recipient's name is required.");
  }
  if (!partnerName || partnerName.length < 1) {
    errors.push("Partner's name is required.");
  }
  if (hasExplicitGender && !recipientGender) {
    errors.push("Recipient gender must be Male or Female.");
  }

  const card1In = input.letters?.card01 ?? input.cards?.[0] ?? {};
  const card2In = input.letters?.card02 ?? input.cards?.[1] ?? {};

  const card1Heading = normalizeText(card1In.heading ?? input.card1Heading, 80);
  const card1Message = normalizeText(card1In.message ?? input.card1Message, 1200);
  const card1Secondary = normalizeText(card1In.secondaryMessage ?? input.card1SecondaryMessage, 500);
  const card1Signature = normalizeText(card1In.signature ?? input.card1Signature, 80);

  const card2Heading = normalizeText(card2In.heading ?? input.card2Heading, 80);
  const card2Message = normalizeText(card2In.message ?? input.card2Message, 1200);
  const card2Secondary = normalizeText(card2In.secondaryMessage ?? input.card2SecondaryMessage, 500);
  const card2Signature = normalizeText(card2In.signature ?? input.card2Signature, 80);

  if (!card1Heading) errors.push("Card 01 heading is required.");
  if (!card1Message) errors.push("Card 01 message is required.");
  if (!card2Heading) errors.push("Card 02 heading is required.");
  if (!card2Message) errors.push("Card 02 message is required.");

  const themeCheck = sanitizeGlobalCardTheme(input.cardTheme);
  errors.push(...themeCheck.errors);
  const proposal = normalizeProposalConfig(input.proposal);

  const resolvedGender = recipientGender || "female";

  return {
    valid: errors.length === 0,
    errors,
    cleaned: {
      schemaVersion: 4,
      personName,
      partnerName,
      recipientGender: resolvedGender,
      personalDetails: {
        personName,
        partnerName,
        recipientGender: resolvedGender,
      },
      cards: [
        {
          id: "wish",
          heading: card1Heading,
          message: card1Message,
          secondaryMessage: card1Secondary,
          signature: card1Signature,
        },
        {
          id: "you",
          heading: card2Heading,
          message: card2Message,
          secondaryMessage: card2Secondary,
          signature: card2Signature,
        },
      ],
      cardTheme: themeCheck.cardTheme,
      proposal,
    },
  };
}
