/**
 * Mobile device detection, Screen Orientation helpers,
 * and reliable viewport sizing for portrait-first 3D Memory Hall gameplay.
 */

const MOBILE_UA_RE = /Android|webOS|iPhone|iPad|iPod|BlackBerry|IEMobile|Opera Mini|Mobile/i;

export function isMobileDevice({
  userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "",
  maxTouchPoints = typeof navigator !== "undefined" ? Number(navigator.maxTouchPoints || 0) : 0,
  innerWidth = typeof window !== "undefined" ? window.innerWidth : 1280,
  innerHeight = typeof window !== "undefined" ? window.innerHeight : 720,
  matchMedia = typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia.bind(window)
    : null,
} = {}) {
  const ua = String(userAgent || "");
  if (MOBILE_UA_RE.test(ua)) {
    return true;
  }
  const hasCoarsePointer = Boolean(matchMedia?.("(pointer: coarse)")?.matches);
  const shortestEdge = Math.min(Math.max(1, Number(innerWidth) || 1), Math.max(1, Number(innerHeight) || 1));
  // Detects iPadOS Safari ("Macintosh" UA) and modern touch tablets/phones cleanly without affecting desktop.
  return (hasCoarsePointer || maxTouchPoints > 0) && shortestEdge <= 950;
}

export function getViewportMetrics(win = typeof window !== "undefined" ? window : null) {
  if (!win) {
    return { width: 1280, height: 720, aspect: 1280 / 720 };
  }
  const width = Math.max(1, Math.round(win.innerWidth || win.visualViewport?.width || 1280));
  const height = Math.max(1, Math.round(win.innerHeight || win.visualViewport?.height || 720));
  return { width, height, aspect: width / height };
}

export function isPortraitOrientation(win = typeof window !== "undefined" ? window : null) {
  const { width, height } = getViewportMetrics(win);
  return height > width;
}

export function canLockOrientation(win = typeof window !== "undefined" ? window : null) {
  return Boolean(win?.screen?.orientation && typeof win.screen.orientation.lock === "function");
}

export async function tryEnterPortraitMode({
  win = typeof window !== "undefined" ? window : null,
  nav = typeof navigator !== "undefined" ? navigator : null,
} = {}) {
  const mobile = isMobileDevice({
    userAgent: nav?.userAgent || "",
    maxTouchPoints: Number(nav?.maxTouchPoints || 0),
    innerWidth: win?.innerWidth || 1280,
    innerHeight: win?.innerHeight || 720,
    matchMedia: typeof win?.matchMedia === "function" ? win.matchMedia.bind(win) : null,
  });
  if (!mobile) {
    return { skipped: true, orientationLocked: false };
  }

  let orientationLocked = false;
  try {
    if (canLockOrientation(win)) {
      try {
        await win.screen.orientation.lock("portrait-primary");
        orientationLocked = true;
      } catch {
        try {
          await win.screen.orientation.lock("portrait");
          orientationLocked = true;
        } catch {
          orientationLocked = false;
        }
      }
    }
  } catch {
    orientationLocked = false;
  }

  return { skipped: false, orientationLocked };
}

export async function tryEnterLandscapeFullscreen({
  rootEl = typeof document !== "undefined" ? document.documentElement : null,
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
  nav = typeof navigator !== "undefined" ? navigator : null,
} = {}) {
  const mobile = isMobileDevice({
    userAgent: nav?.userAgent || "",
    maxTouchPoints: Number(nav?.maxTouchPoints || 0),
    innerWidth: win?.innerWidth || 1280,
    innerHeight: win?.innerHeight || 720,
    matchMedia: typeof win?.matchMedia === "function" ? win.matchMedia.bind(win) : null,
  });
  if (!mobile) {
    return { skipped: true, fullscreenRequested: false, orientationLocked: false };
  }

  let fullscreenRequested = false;
  let orientationLocked = false;

  try {
    const alreadyFs = Boolean(doc?.fullscreenElement || doc?.webkitFullscreenElement);
    if (!alreadyFs && rootEl) {
      if (typeof rootEl.requestFullscreen === "function") {
        fullscreenRequested = true;
        await rootEl.requestFullscreen({ navigationUI: "hide" }).catch(() => {});
      } else if (typeof rootEl.webkitRequestFullscreen === "function") {
        fullscreenRequested = true;
        await Promise.resolve(rootEl.webkitRequestFullscreen()).catch(() => {});
      }
    }
  } catch {
    // Fullscreen can be declined on iOS Safari; rotate overlay fallback handles portrait cleanly.
  }

  try {
    if (canLockOrientation(win)) {
      try {
        await win.screen.orientation.lock("landscape");
        orientationLocked = true;
      } catch {
        try {
          await win.screen.orientation.lock("landscape-primary");
          orientationLocked = true;
        } catch {
          orientationLocked = false;
        }
      }
    }
  } catch {
    orientationLocked = false;
  }

  return { skipped: false, fullscreenRequested, orientationLocked };
}

export async function exitLandscapeFullscreen({
  doc = typeof document !== "undefined" ? document : null,
  win = typeof window !== "undefined" ? window : null,
} = {}) {
  try {
    if (win?.screen?.orientation && typeof win.screen.orientation.unlock === "function") {
      win.screen.orientation.unlock();
    }
  } catch {
    // Ignore unsupported unlock
  }

  try {
    if (doc?.fullscreenElement && typeof doc.exitFullscreen === "function") {
      await doc.exitFullscreen().catch(() => {});
    } else if (doc?.webkitFullscreenElement && typeof doc.webkitExitFullscreen === "function") {
      await Promise.resolve(doc.webkitExitFullscreen()).catch(() => {});
    }
  } catch {
    // Ignore fullscreen exit errors
  }
}

export function computeResponsiveCameraSettings(
  { width = 1280, height = 720, aspect = 1280 / 720 } = {},
  isMobile = false
) {
  const safeAspect = Math.max(0.35, Number(aspect) || width / Math.max(1, height) || 1.77);
  if (safeAspect < 0.95) {
    // Portrait mobile / vertical screens: balance vertical FOV for ~42°–50° horizontal visibility of both gallery walls,
    // keep camera closer & slightly raised toward eye/frame height so wall photos look crisp and upright without fisheye distortion.
    const portraitFov = Math.round(
      Math.min(80, Math.max(64, (2 * Math.atan(0.395 / Math.max(0.42, safeAspect)) * 180) / Math.PI))
    );
    return {
      fov: portraitFov,
      distance: safeAspect < 0.6 ? 4.85 : 5.15,
      pitch: 0.2,
      targetY: 1.42,
      outsideZ: 22.8,
      enteringOffsetZ: 5.0,
    };
  }
  if (isMobile) {
    // Landscape mobile: balance height headroom and full hall perspective on compact ~360-430px screens
    return {
      fov: 58,
      distance: 5.35,
      pitch: 0.23,
      targetY: 1.22,
      outsideZ: 22.6,
      enteringOffsetZ: 5.0,
    };
  }
  return {
    fov: 54,
    distance: 4.9,
    pitch: 0.28,
    targetY: 1.15,
    outsideZ: 22.1,
    enteringOffsetZ: 4.7,
  };
}
