/**
 * Multi-Customer Birthday Website Customization Service
 * Coordinates validation, cryptographically random editing tokens, isolated
 * per-customer media storage, and strictly separated public vs owner views.
 */
import { MEMORY_ZONES } from "./worldConfig.js";
import {
  DEFAULT_GLOBAL_CARD_THEME,
  DEFAULT_PROPOSAL_CONFIG,
  PHOTO_SLOT_COUNT,
  normalizeProposalConfig,
  sanitizePublicSlug,
  validateAudioInput,
  validateCustomizationFields,
  validatePhotoInput,
} from "./mediaValidation.js";
import {
  generateSecureSecretToken,
  generateUniqueSlugSuffix,
  generateWebsiteId,
  hashSecretToken,
} from "./customerRepository.js";

const DEFAULT_SLOT_TEMPLATE = MEMORY_ZONES.flatMap((zone) =>
  zone.photos.map((photo, localIdx) => ({
    slotIndex: -1,
    frameId: photo.id,
    zoneId: zone.id,
    zoneTitle: zone.title,
    side: photo.side,
    z: photo.z,
    localIdx,
  }))
).map((slot, index) => ({ ...slot, slotIndex: index }));

export function decodeBase64Payload(dataUrlOrB64, explicitMime = "") {
  if (!dataUrlOrB64) return { bytes: null, mimeType: explicitMime };
  if (Buffer.isBuffer(dataUrlOrB64) || dataUrlOrB64 instanceof Uint8Array) {
    return { bytes: Buffer.from(dataUrlOrB64), mimeType: explicitMime };
  }
  const str = String(dataUrlOrB64);
  const match = /^data:([^;]+);base64,(.+)$/i.exec(str);
  if (match) {
    return {
      mimeType: explicitMime || match[1].toLowerCase(),
      bytes: Buffer.from(match[2], "base64"),
    };
  }
  return {
    mimeType: explicitMime,
    bytes: Buffer.from(str, "base64"),
  };
}

function buildMediaUrl(slug, assetKey, versionTag) {
  return `/api/media/${encodeURIComponent(slug)}/${encodeURIComponent(assetKey)}?v=${encodeURIComponent(versionTag)}`;
}

function buildEmptySlots() {
  return DEFAULT_SLOT_TEMPLATE.map((tpl) => ({
    slotIndex: tpl.slotIndex,
    frameId: tpl.frameId,
    zoneId: tpl.zoneId,
    zoneTitle: tpl.zoneTitle,
    title: `Memory ${String(tpl.slotIndex + 1).padStart(2, "0")}`,
    assetKey: null,
    url: null,
    fileName: null,
    mimeType: null,
    size: 0,
    uploadedAt: null,
  }));
}

export function buildPublicProjection(record, baseUrl = "") {
  const origin = baseUrl ? baseUrl.replace(/\/$/, "") : "";
  const publicPath = `/site/${encodeURIComponent(record.publicSlug)}`;
  const worldPath = `/site/${encodeURIComponent(record.publicSlug)}/world.html`;
  const normalizedCards = (record.cards || []).map((c) => ({
    id: c.id,
    heading: c.heading,
    message: c.message,
    secondaryMessage: c.secondaryMessage || "",
    signature: c.signature || "",
  }));
  const cardTheme = {
    ...DEFAULT_GLOBAL_CARD_THEME,
    ...(record.cardTheme || {}),
  };
  const proposal = normalizeProposalConfig(record.proposal || DEFAULT_PROPOSAL_CONFIG);

  return {
    schemaVersion: record.schemaVersion || 4,
    websiteId: record.websiteId,
    publicSlug: record.publicSlug,
    publicUrl: `${origin}${publicPath}`,
    worldUrl: `${origin}${worldPath}`,
    personName: record.personName,
    partnerName: record.partnerName,
    personalDetails: {
      personName: record.personName,
      partnerName: record.partnerName,
    },
    cards: normalizedCards,
    letters: {
      card01: normalizedCards[0] || null,
      card02: normalizedCards[1] || null,
    },
    cardTheme,
    proposal,
    photos: record.photos.map((p) => ({
      slotIndex: p.slotIndex,
      frameId: p.frameId,
      zoneId: p.zoneId,
      zoneTitle: p.zoneTitle,
      title: p.title,
      url: p.url,
      mimeType: p.mimeType,
      size: p.size,
    })),
    portrait: record.portrait?.url
      ? {
          url: record.portrait.url,
          mimeType: record.portrait.mimeType,
          size: record.portrait.size,
        }
      : null,
    music: record.music?.url
      ? {
          url: record.music.url,
          mimeType: record.music.mimeType,
          size: record.music.size,
        }
      : null,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt,
  };
}

export function buildEditableProjection(record, baseUrl = "") {
  const pub = buildPublicProjection(record, baseUrl);
  return {
    ...pub,
    isDevMockStorage: true,
    photos: record.photos.map((p) => ({ ...p })),
    portrait: record.portrait ? { ...record.portrait } : null,
    music: record.music ? { ...record.music } : null,
  };
}

export class CustomizationService {
  constructor(repository) {
    this.repo = repository;
  }

  async _applyMediaUpdates(record, payload, targetSlug = record.publicSlug) {
    const errors = [];
    const ownerSlug = targetSlug || record.publicSlug;
    const photos = record.photos.map((p) => ({ ...p }));
    let portrait = record.portrait ? { ...record.portrait } : null;
    let music = record.music ? { ...record.music } : null;

    // 1. Handle 10 Memory Hall photo slots (array of { slotIndex, action: 'set'|'remove', fileName, mimeType, data/bytes, title })
    const incomingPhotos = Array.isArray(payload.photos) ? payload.photos : [];
    for (const item of incomingPhotos) {
      if (!item || typeof item !== "object") continue;
      const slotIndex = Number(item.slotIndex);
      if (!Number.isInteger(slotIndex) || slotIndex < 0 || slotIndex >= PHOTO_SLOT_COUNT) {
        errors.push(`Invalid photo slot index: ${item.slotIndex}`);
        continue;
      }

      if (item.action === "remove" || item.remove === true) {
        const prevKey = photos[slotIndex].assetKey;
        if (prevKey) {
          await this.repo.deleteCustomerMedia(ownerSlug, prevKey);
        }
        photos[slotIndex] = {
          ...photos[slotIndex],
          assetKey: null,
          url: null,
          fileName: null,
          mimeType: null,
          size: 0,
          uploadedAt: null,
        };
        continue;
      }

      const rawBytes = item.bytes ?? item.data;
      if (rawBytes) {
        const decoded = decodeBase64Payload(rawBytes, item.mimeType);
        const check = validatePhotoInput({
          fileName: item.fileName || `photo-${slotIndex + 1}.jpg`,
          mimeType: decoded.mimeType,
          bytes: decoded.bytes,
        });
        if (!check.valid) {
          errors.push(`Photo Slot ${slotIndex + 1}: ${check.error}`);
          continue;
        }
        const assetKey = `photo-${String(slotIndex + 1).padStart(2, "0")}`;
        const version = Date.now().toString(36);
        await this.repo.saveCustomerMedia({
          slug: ownerSlug,
          websiteId: record.websiteId,
          assetKey,
          bytes: decoded.bytes,
          mimeType: check.mimeType,
          fileName: check.safeName,
        });
        photos[slotIndex] = {
          ...photos[slotIndex],
          title: (item.title || photos[slotIndex].title || `Memory ${String(slotIndex + 1).padStart(2, "0")}`).slice(0, 48),
          assetKey,
          url: buildMediaUrl(ownerSlug, assetKey, version),
          fileName: check.safeName,
          mimeType: check.mimeType,
          size: check.size,
          uploadedAt: new Date().toISOString(),
        };
      }
    }

    // 2. Handle portrait artwork slot
    if (payload.portrait) {
      if (payload.portrait.action === "remove" || payload.portrait.remove === true) {
        if (portrait?.assetKey) {
          await this.repo.deleteCustomerMedia(ownerSlug, portrait.assetKey);
        }
        portrait = null;
      } else if (payload.portrait.bytes ?? payload.portrait.data) {
        const decoded = decodeBase64Payload(payload.portrait.bytes ?? payload.portrait.data, payload.portrait.mimeType);
        const check = validatePhotoInput({
          fileName: payload.portrait.fileName || "portrait.jpg",
          mimeType: decoded.mimeType,
          bytes: decoded.bytes,
        });
        if (!check.valid) {
          errors.push(`Personal Portrait: ${check.error}`);
        } else {
          const assetKey = "portrait-artwork";
          const version = Date.now().toString(36);
          await this.repo.saveCustomerMedia({
            slug: ownerSlug,
            websiteId: record.websiteId,
            assetKey,
            bytes: decoded.bytes,
            mimeType: check.mimeType,
            fileName: check.safeName,
          });
          portrait = {
            assetKey,
            url: buildMediaUrl(ownerSlug, assetKey, version),
            fileName: check.safeName,
            mimeType: check.mimeType,
            size: check.size,
            uploadedAt: new Date().toISOString(),
          };
        }
      }
    }

    // 3. Handle background music slot
    if (payload.music) {
      if (payload.music.action === "remove" || payload.music.remove === true) {
        if (music?.assetKey) {
          await this.repo.deleteCustomerMedia(ownerSlug, music.assetKey);
        }
        music = null;
      } else if (payload.music.bytes ?? payload.music.data) {
        const decoded = decodeBase64Payload(payload.music.bytes ?? payload.music.data, payload.music.mimeType);
        const check = validateAudioInput({
          fileName: payload.music.fileName || "bgm.mp3",
          mimeType: decoded.mimeType,
          bytes: decoded.bytes,
        });
        if (!check.valid) {
          errors.push(`Background Music: ${check.error}`);
        } else {
          const assetKey = "background-music";
          const version = Date.now().toString(36);
          await this.repo.saveCustomerMedia({
            slug: ownerSlug,
            websiteId: record.websiteId,
            assetKey,
            bytes: decoded.bytes,
            mimeType: check.mimeType,
            fileName: check.safeName,
          });
          music = {
            assetKey,
            url: buildMediaUrl(ownerSlug, assetKey, version),
            fileName: check.safeName,
            mimeType: check.mimeType,
            size: check.size,
            uploadedAt: new Date().toISOString(),
          };
        }
      }
    }

    return { errors, photos, portrait, music };
  }

  async _makeUniqueSlug(personName) {
    const base = sanitizePublicSlug(personName) || "birthday";
    for (let i = 0; i < 6; i += 1) {
      const candidate = `${base}-${generateUniqueSlugSuffix()}`;
      const existing = await this.repo.findRecordByPublicSlugOrId(candidate);
      if (!existing) return candidate;
    }
    return `${base}-${Date.now().toString(36)}`;
  }

  async createCustomerWebsite(payload = {}, { baseUrl = "" } = {}) {
    const textCheck = validateCustomizationFields(payload);
    if (!textCheck.valid) {
      return { ok: false, status: 400, errors: textCheck.errors };
    }

    const websiteId = generateWebsiteId();
    const publicSlug = await this._makeUniqueSlug(textCheck.cleaned.personName);
    const rawSecretToken = generateSecureSecretToken();
    const editTokenHash = hashSecretToken(rawSecretToken);
    const now = new Date().toISOString();

    const draftRecord = {
      schemaVersion: 4,
      websiteId,
      publicSlug,
      editTokenHash,
      personName: textCheck.cleaned.personName,
      partnerName: textCheck.cleaned.partnerName,
      personalDetails: textCheck.cleaned.personalDetails,
      cards: textCheck.cleaned.cards,
      cardTheme: textCheck.cleaned.cardTheme,
      proposal: textCheck.cleaned.proposal,
      photos: buildEmptySlots(),
      portrait: null,
      music: null,
      createdAt: now,
      updatedAt: now,
    };

    const mediaResult = await this._applyMediaUpdates(draftRecord, payload);
    if (mediaResult.errors.length > 0) {
      return { ok: false, status: 400, errors: mediaResult.errors };
    }

    draftRecord.photos = mediaResult.photos;
    draftRecord.portrait = mediaResult.portrait;
    draftRecord.music = mediaResult.music;

    const saved = await this.repo.createCustomerRecord(draftRecord);
    const publicData = buildPublicProjection(saved, baseUrl);
    const origin = baseUrl ? baseUrl.replace(/\/$/, "") : "";

    return {
      ok: true,
      status: 201,
      websiteId: saved.websiteId,
      publicSlug: saved.publicSlug,
      publicUrl: publicData.publicUrl,
      worldUrl: publicData.worldUrl,
      secretEditToken: rawSecretToken,
      secretEditUrl: `${origin}/edit/${encodeURIComponent(saved.publicSlug)}?token=${encodeURIComponent(rawSecretToken)}`,
      publicData,
    };
  }

  async getPublicWebsite(slugOrId, { baseUrl = "" } = {}) {
    const rec = await this.repo.findRecordByPublicSlugOrId(slugOrId);
    if (!rec) return null;
    return buildPublicProjection(rec, baseUrl);
  }

  async getEditableWebsite(rawSecretToken, { expectedSlug = null, baseUrl = "" } = {}) {
    const rec = await this.repo.findRecordBySecretToken(rawSecretToken, expectedSlug);
    if (!rec) return null;
    return buildEditableProjection(rec, baseUrl);
  }

  async updateCustomerWebsite(rawSecretToken, patch = {}, { expectedSlug = null, baseUrl = "" } = {}) {
    const rec = await this.repo.findRecordBySecretToken(rawSecretToken, expectedSlug);
    if (!rec) {
      return { ok: false, status: 401, errors: ["Invalid or unauthorized secret edit token."] };
    }

    const existingTheme = rec.cardTheme || DEFAULT_GLOBAL_CARD_THEME;
    const existingProposal = rec.proposal || DEFAULT_PROPOSAL_CONFIG;
    const mergedTextInput = {
      personName: patch.personalDetails?.personName ?? patch.personName ?? rec.personName,
      partnerName: patch.personalDetails?.partnerName ?? patch.partnerName ?? rec.partnerName,
      cards: patch.cards ?? rec.cards,
      letters: patch.letters,
      cardTheme: patch.cardTheme ? { ...existingTheme, ...patch.cardTheme } : existingTheme,
      proposal: patch.proposal ? { ...existingProposal, ...patch.proposal } : existingProposal,
    };
    const textCheck = validateCustomizationFields(mergedTextInput);
    if (!textCheck.valid) {
      return { ok: false, status: 400, errors: textCheck.errors };
    }

    const nextSlug = patch.regeneratePublicLink
      ? await this._makeUniqueSlug(textCheck.cleaned.personName)
      : rec.publicSlug;

    const mediaResult = await this._applyMediaUpdates(rec, patch, nextSlug);
    if (mediaResult.errors.length > 0) {
      return { ok: false, status: 400, errors: mediaResult.errors };
    }

    // If slug changed cleanly, migrate any retained media objects to the new slug folder
    if (nextSlug !== rec.publicSlug) {
      const version = Date.now().toString(36);
      for (let i = 0; i < mediaResult.photos.length; i += 1) {
        const p = mediaResult.photos[i];
        if (p.assetKey && rec.photos[i]?.assetKey && p.url === rec.photos[i]?.url) {
          const oldMedia = await this.repo.readCustomerMedia(rec.publicSlug, p.assetKey);
          if (oldMedia?.bytes) {
            await this.repo.saveCustomerMedia({
              slug: nextSlug,
              websiteId: rec.websiteId,
              assetKey: p.assetKey,
              bytes: oldMedia.bytes,
              mimeType: p.mimeType || oldMedia.mimeType,
              fileName: p.fileName || p.assetKey,
            });
            await this.repo.deleteCustomerMedia(rec.publicSlug, p.assetKey);
            p.url = buildMediaUrl(nextSlug, p.assetKey, version);
          }
        }
      }
      if (mediaResult.portrait?.assetKey && mediaResult.portrait.url === rec.portrait?.url) {
        const oldPortrait = await this.repo.readCustomerMedia(rec.publicSlug, mediaResult.portrait.assetKey);
        if (oldPortrait?.bytes) {
          await this.repo.saveCustomerMedia({
            slug: nextSlug,
            websiteId: rec.websiteId,
            assetKey: mediaResult.portrait.assetKey,
            bytes: oldPortrait.bytes,
            mimeType: mediaResult.portrait.mimeType || oldPortrait.mimeType,
            fileName: mediaResult.portrait.fileName || "portrait",
          });
          await this.repo.deleteCustomerMedia(rec.publicSlug, mediaResult.portrait.assetKey);
          mediaResult.portrait.url = buildMediaUrl(nextSlug, mediaResult.portrait.assetKey, version);
        }
      }
      if (mediaResult.music?.assetKey && mediaResult.music.url === rec.music?.url) {
        const oldMusic = await this.repo.readCustomerMedia(rec.publicSlug, mediaResult.music.assetKey);
        if (oldMusic?.bytes) {
          await this.repo.saveCustomerMedia({
            slug: nextSlug,
            websiteId: rec.websiteId,
            assetKey: mediaResult.music.assetKey,
            bytes: oldMusic.bytes,
            mimeType: mediaResult.music.mimeType || oldMusic.mimeType,
            fileName: mediaResult.music.fileName || "music",
          });
          await this.repo.deleteCustomerMedia(rec.publicSlug, mediaResult.music.assetKey);
          mediaResult.music.url = buildMediaUrl(nextSlug, mediaResult.music.assetKey, version);
        }
      }
    }

    const updated = await this.repo.updateCustomerRecord(rec.id ?? rec.websiteId, (prev) => ({
      ...prev,
      schemaVersion: 4,
      publicSlug: nextSlug,
      personName: textCheck.cleaned.personName,
      partnerName: textCheck.cleaned.partnerName,
      personalDetails: textCheck.cleaned.personalDetails,
      cards: textCheck.cleaned.cards,
      cardTheme: textCheck.cleaned.cardTheme,
      proposal: textCheck.cleaned.proposal,
      photos: mediaResult.photos,
      portrait: mediaResult.portrait,
      music: mediaResult.music,
    }));

    const editable = buildEditableProjection(updated, baseUrl);
    return {
      ok: true,
      status: 200,
      websiteId: updated.websiteId,
      publicSlug: updated.publicSlug,
      publicUrl: editable.publicUrl,
      worldUrl: editable.worldUrl,
      secretEditUrl: `${baseUrl ? baseUrl.replace(/\/$/, "") : ""}/edit/${encodeURIComponent(
        updated.publicSlug
      )}?token=${encodeURIComponent(rawSecretToken)}`,
      publicData: buildPublicProjection(updated, baseUrl),
      editableData: editable,
    };
  }

  async getCustomerMediaAsset(slugOrId, assetKey) {
    const rec = await this.repo.findRecordByPublicSlugOrId(slugOrId);
    if (!rec) return null;
    // Verify the requested asset belongs strictly to this customer's active slots
    const belongsToPhotos = rec.photos.some((p) => p.assetKey === assetKey);
    const belongsToPortrait = rec.portrait?.assetKey === assetKey;
    const belongsToMusic = rec.music?.assetKey === assetKey;
    if (!belongsToPhotos && !belongsToPortrait && !belongsToMusic) {
      return null;
    }
    return (
      (await this.repo.readCustomerMedia(rec.publicSlug, assetKey)) ||
      (await this.repo.readCustomerMedia(rec.websiteId, assetKey))
    );
  }
}
