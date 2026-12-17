/**
 * One-time Entry Gate utilities ensuring every public visit or page refresh
 * always begins on the Entry Page (index.html / /site/:slug) and only enters
 * world.html right after completing the 100% heart interaction.
 */

export const ENTRY_GATE_STORAGE_KEY = "love_entry_unlocked_gate";
export const ENTRY_GATE_TTL_MS = 180_000;

export function resolveEntryContext(loc = typeof window !== "undefined" ? window.location : null) {
  const path = String(loc?.pathname || "");
  const search = String(loc?.search || "");
  let slug = null;
  let isReview = false;
  try {
    const params = new URLSearchParams(search);
    if (path === "/review" || path === "/review/world.html" || params.get("review") === "draft") {
      isReview = true;
    }
    const pathMatch = /^\/(website|site)\/([a-zA-Z0-9_-]{3,80})(?:\/|$)/.exec(path);
    if (pathMatch) {
      slug = pathMatch[2];
    } else {
      const qSlug = params.get("site");
      if (qSlug && /^[a-zA-Z0-9_-]{3,80}$/.test(qSlug)) {
        slug = qSlug;
      }
    }
  } catch {
    slug = null;
  }

  const routeMatch = /^\/(website|site)\//.exec(path);
  const entryPrefix = routeMatch ? `/${routeMatch[1]}` : "/site";
  return {
    slug,
    expectedKey: isReview ? "__review__" : slug || "__demo__",
    entryUrl: isReview ? "/review" : slug ? `${entryPrefix}/${encodeURIComponent(slug)}` : "./entry.html",
  };
}

export function clearEntryGateAccess(
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null
) {
  try {
    storage?.removeItem?.(ENTRY_GATE_STORAGE_KEY);
  } catch {
    // Safe fallback when storage is unavailable
  }
}

export function grantEntryGateAccess(
  slug = null,
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null,
  nowMs = Date.now()
) {
  try {
    if (!storage?.setItem) return false;
    storage.setItem(
      ENTRY_GATE_STORAGE_KEY,
      JSON.stringify({
        slug: slug || "__demo__",
        unlocked: true,
        ts: nowMs,
      })
    );
    return true;
  } catch {
    return false;
  }
}

export function consumeEntryGateAccess(
  loc = typeof window !== "undefined" ? window.location : null,
  storage = typeof sessionStorage !== "undefined" ? sessionStorage : null,
  nowMs = Date.now()
) {
  const ctx = resolveEntryContext(loc);
  try {
    const raw = storage?.getItem?.(ENTRY_GATE_STORAGE_KEY);
    storage?.removeItem?.(ENTRY_GATE_STORAGE_KEY);
    if (!raw) {
      return { allowed: false, ...ctx };
    }
    const parsed = JSON.parse(raw);
    const allowed = Boolean(
      parsed &&
        parsed.unlocked === true &&
        parsed.slug === ctx.expectedKey &&
        typeof parsed.ts === "number" &&
        Number.isFinite(parsed.ts) &&
        nowMs - parsed.ts >= 0 &&
        nowMs - parsed.ts <= ENTRY_GATE_TTL_MS
    );
    return { allowed, ...ctx };
  } catch {
    try {
      storage?.removeItem?.(ENTRY_GATE_STORAGE_KEY);
    } catch {
      // ignore
    }
    return { allowed: false, ...ctx };
  }
}
