import { corsHeaders, getServiceSupabase, jsonResponse, sha256Hex } from "../_shared/crypto.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  try {
    const token = req.headers.get("x-session-token") ?? "";
    if (!token) return jsonResponse({ ok: false, valid: false, error: "Missing session token." }, 401);

    const supabase = getServiceSupabase();
    const tokenHash = await sha256Hex(token);
    const { data: session } = await supabase
      .from("customer_sessions")
      .select("id, license_id, is_active, expires_at, device_label")
      .eq("session_token_hash", tokenHash)
      .maybeSingle();

    if (!session || !session.is_active || new Date(session.expires_at).getTime() <= Date.now()) {
      return jsonResponse({ ok: false, valid: false, error: "Session expired or revoked." }, 401);
    }

    const { data: license } = await supabase.from("licenses").select("*").eq("id", session.license_id).maybeSingle();
    if (!license || license.activation_status === "disabled" || license.activation_status === "revoked") {
      return jsonResponse({ ok: false, valid: false, error: "License inactive or revoked." }, 403);
    }
    if (license.expires_at && new Date(license.expires_at).getTime() <= Date.now()) {
      return jsonResponse({ ok: false, valid: false, error: "License expired." }, 403);
    }

    await supabase.from("customer_sessions").update({ last_seen_at: new Date().toISOString() }).eq("id", session.id);

    return jsonResponse({
      ok: true,
      valid: true,
      license: {
        id: license.id,
        codePrefix: license.code_prefix,
        maxGenerations: license.max_generations,
        generationsUsed: license.generations_used,
        generationsRemaining: Math.max(0, license.max_generations - license.generations_used),
        activationStatus: license.activation_status,
      },
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) }, 500);
  }
});
