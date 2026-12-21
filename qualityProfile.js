/**
 * Adaptive device capability & mobile performance profile.
 * Automatically scales pixel ratio, shadows, dynamic lights, textures, LOD, and particles.
 */

export const QUALITY_PRESETS = Object.freeze({
  low: {
    tier: "low",
    maxPixelRatio: 1.0,
    antialias: false,
    shadowsEnabled: false,
    shadowMapSize: 512,
    useToneMapping: true,
    marbleTexSize: 256,
    plaqueTexWidth: 256,
    maxZoneLights: 2,
    particleScale: 0.45,
    ambientPetalCount: 28,
    lodDistance: 24,
    maxConcurrentPhotoLoads: 1,
    maxAnisotropy: 4,
  },
  medium: {
    tier: "medium",
    maxPixelRatio: 1.5,
    antialias: true,
    shadowsEnabled: true,
    shadowMapSize: 512,
    useToneMapping: true,
    marbleTexSize: 512,
    plaqueTexWidth: 384,
    maxZoneLights: 4,
    particleScale: 0.7,
    ambientPetalCount: 44,
    lodDistance: 32,
    maxConcurrentPhotoLoads: 2,
    maxAnisotropy: 8,
  },
  high: {
    tier: "high",
    maxPixelRatio: 1.75,
    antialias: true,
    shadowsEnabled: true,
    shadowMapSize: 1024,
    useToneMapping: true,
    marbleTexSize: 512,
    plaqueTexWidth: 512,
    maxZoneLights: 5,
    particleScale: 1.0,
    ambientPetalCount: 72,
    lodDistance: 48,
    maxConcurrentPhotoLoads: 3,
    maxAnisotropy: 8,
  },
});

export function detectQualityProfile(env = {}) {
  const ua = String(
    env.userAgent ?? (typeof navigator !== "undefined" ? navigator.userAgent : "")
  ).toLowerCase();
  const isMobile = /android|iphone|ipad|ipod|mobile/.test(ua) || (env.viewportWidth ?? 1280) < 768;

  const cores = Number(
    env.hardwareConcurrency ?? (typeof navigator !== "undefined" ? navigator.hardwareConcurrency : 4)
  );
  const memory = Number(
    env.deviceMemory ?? (typeof navigator !== "undefined" ? navigator.deviceMemory : 4)
  );

  if (isMobile) {
    if ((Number.isFinite(memory) && memory <= 2) || (Number.isFinite(cores) && cores <= 2)) {
      return { ...QUALITY_PRESETS.low };
    }
    return { ...QUALITY_PRESETS.medium };
  }

  if ((Number.isFinite(memory) && memory <= 2) || (Number.isFinite(cores) && cores <= 2)) {
    return { ...QUALITY_PRESETS.medium };
  }
  return { ...QUALITY_PRESETS.high };
}

export function stepDownQualityTier(currentTier) {
  if (currentTier === "high") return { ...QUALITY_PRESETS.medium };
  return { ...QUALITY_PRESETS.low };
}
