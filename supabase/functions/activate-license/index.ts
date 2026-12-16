import {
  corsHeaders,
  generateRandomHex,
  getServiceSupabase,
  jsonResponse,
  sha256Hex,
} from "../_shared/crypto.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return jsonResponse({ ok: false, error: "Method not allowed." }, 405);

  try {
    const supabase = getServiceSupabase();
    const body = await req.json().catch(() => ({}));
    const rawCode = String(body.licenseCode || "").trim().toUpperCase();
    if (!rawCode) return jsonResponse({ ok: false, error: "License access code is required." }, 400);

    const codeHash = await sha256Hex(rawCode);
    const { data: license, error } = await supabase
      .from("licenses")
      .select("*")
      .eq("code_hash", codeHash)
      .maybeSingle();

    if (error || !license) {
      return jsonResponse({ ok: false, error: "Invalid license access code." }, 401);
    }
    if (license.activation_status === "disabled" || license.activation_status === "revoked") {
      return jsonResponse({ ok: false, error: `License is ${license.activation_status}.` }, 403);
    }
    if (license.expires_at && new Date(license.expires_at).getTime() <= Date.now()) {
      return jsonResponse({ ok: false, error: "License has expired." }, 403);
    }

    const sessionToken = generateRandomHex(32);
    const recoveryCode = `SRK-${generateRandomHex(6).toUpperCase()}`;
    const sessionHash = await sha256Hex(sessionToken);
    const recoveryHash = await sha256Hex(recoveryCode);

    const { error: sessErr } = await supabase.from("customer_sessions").insert({
      license_id: license.id,
      session_token_hash: sessionHash,
      recovery_code_hash: recoveryHash,
      device_label: String(body.deviceLabel || "Authorized Browser").slice(0, 80),
    });
    if (sessErr) return jsonResponse({ ok: false, error: sessErr.message }, 500);

    if (license.activation_status === "issued") {
      await supabase
        .from("licenses")
        .update({
          activation_status: "active",
          activated_at: new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("id", license.id);
    }

    return jsonResponse({
      ok: true,
      sessionToken,
      recoveryCode,
      license: {
        id: license.id,
        codePrefix: license.code_prefix,
        maxGenerations: license.max_generations,
        generationsUsed: license.generations_used,
        generationsRemaining: Math.max(0, license.max_generations - license.generations_used),
      },
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) }, 500);
  }
});
