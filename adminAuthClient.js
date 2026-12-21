let cachedConfig = null;
let cachedSupabaseClient = null;
let activeAuthSubscription = null;

export async function getAdminPublicConfig() {
  if (cachedConfig) return cachedConfig;
  const res = await fetch("/api/admin/licenses?action=config", {
    credentials: "same-origin",
    cache: "no-store",
  });
  const json = await res.json().catch(() => null);
  if (!res.ok) {
    return {
      ok: false,
      authMode: "error",
      supabaseUrl: null,
      supabaseAnonKey: null,
      error: (Array.isArray(json?.errors) ? json.errors.join(" ") : json?.error) || "Server configuration error.",
      code: json?.code || "SERVER_ERROR",
    };
  }
  cachedConfig = json || { authMode: "passcode", supabaseUrl: null, supabaseAnonKey: null };
  return cachedConfig;
}

export async function getSupabaseAdminClient() {
  const cfg = await getAdminPublicConfig();
  if (cfg.authMode !== "supabase" || !cfg.supabaseUrl || !cfg.supabaseAnonKey) {
    return { client: null, authMode: cfg.authMode || "passcode", configError: cfg.error || null, configCode: cfg.code || null };
  }
  if (!cachedSupabaseClient && typeof window !== "undefined" && typeof window.supabase?.createClient === "function") {
    cachedSupabaseClient = window.supabase.createClient(cfg.supabaseUrl, cfg.supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: false,
        storage: typeof window !== "undefined" ? window.localStorage : undefined,
        storageKey: "olw-supabase-admin-auth",
      },
    });
  }
  return { client: cachedSupabaseClient, authMode: "supabase" };
}

export async function waitForSupabaseSession(client, { expectedToken = null, timeoutMs = 2000 } = {}) {
  if (!client) return null;
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const { data, error } = await client.auth.getSession();
    const session = data?.session || null;
    if (error) return null;
    if (session?.access_token && (!expectedToken || session.access_token === expectedToken)) {
      return session;
    }
    if (!expectedToken) {
      return session;
    }
    await new Promise((r) => setTimeout(r, 40));
  }
  const { data } = await client.auth.getSession();
  return data?.session || null;
}

export async function subscribeAdminAuthState(onChange) {
  const { client } = await getSupabaseAdminClient();
  if (!client || typeof onChange !== "function") return () => {};
  if (activeAuthSubscription) {
    try {
      activeAuthSubscription.unsubscribe();
    } catch {}
    activeAuthSubscription = null;
  }
  const { data } = client.auth.onAuthStateChange((event, session) => {
    onChange(event, session, client);
  });
  activeAuthSubscription = data?.subscription || null;
  return () => {
    if (activeAuthSubscription) {
      try {
        activeAuthSubscription.unsubscribe();
      } catch {}
      activeAuthSubscription = null;
    }
  };
}

export async function getAdminAuthHeaders() {
  try {
    const { client } = await getSupabaseAdminClient();
    if (!client) return {};
    let session = await waitForSupabaseSession(client, { timeoutMs: 500 });
    const expMs = session?.expires_at ? Number(session.expires_at) * 1000 : 0;
    if (session && expMs && expMs - Date.now() < 30_000 && typeof client.auth?.refreshSession === "function") {
      const refreshed = await client.auth.refreshSession().catch(() => null);
      if (refreshed?.data?.session?.access_token) {
        session = refreshed.data.session;
      }
    }
    const token = session?.access_token;
    return token ? { Authorization: `Bearer ${token}` } : {};
  } catch {
    return {};
  }
}

export async function verifyAdminServerSession() {
  const { client, authMode, configError, configCode } = await getSupabaseAdminClient();
  if (configError) {
    return {
      ok: false,
      status: 503,
      client: null,
      authMode,
      authenticated: false,
      code: configCode || "SUPABASE_CONFIG_MISSING",
      error: configError,
      user: null,
      licenses: [],
      dbWarning: null,
    };
  }
  const headers = await getAdminAuthHeaders();
  const res = await fetch("/api/admin/licenses", {
    credentials: "same-origin",
    cache: "no-store",
    headers,
  });
  let json = null;
  try {
    json = await res.json();
  } catch {
    json = null;
  }
  return {
    ok: res.ok,
    status: res.status,
    client,
    authMode,
    authenticated: Boolean(res.ok && json?.authenticated),
    code: json?.code || null,
    error: json?.error || (Array.isArray(json?.errors) ? json.errors.join(" ") : null),
    user: json?.user || null,
    licenses: Array.isArray(json?.licenses) ? json.licenses : [],
    dbWarning: json?.dbWarning || null,
  };
}

export async function signOutSupabaseAdmin() {
  if (activeAuthSubscription) {
    try {
      activeAuthSubscription.unsubscribe();
    } catch {}
    activeAuthSubscription = null;
  }
  try {
    const { client } = await getSupabaseAdminClient();
    if (client) {
      await client.auth.signOut();
    }
  } catch {
    // Ignore client sign-out error during cleanup
  }
}

export async function logoutAdminSession() {
  await signOutSupabaseAdmin();
  await fetch("/api/admin/licenses?action=logout", {
    method: "POST",
    credentials: "same-origin",
    cache: "no-store",
  }).catch(() => {});
}
