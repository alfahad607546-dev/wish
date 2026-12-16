import {
  corsHeaders,
  generateLicenseCode,
  getServiceSupabase,
  jsonResponse,
  sha256Hex,
} from "../_shared/crypto.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  const expectedSecret = Deno.env.get("ADMIN_ACCESS_SECRET") ?? "";
  const suppliedSecret = req.headers.get("x-admin-secret") ?? "";
  if (!expectedSecret || suppliedSecret !== expectedSecret) {
    return jsonResponse({ ok: false, error: "Unauthorized admin request." }, 401);
  }

  try {
    const supabase = getServiceSupabase();
    if (req.method === "GET") {
      const { data: licenses, error } = await supabase
        .from("licenses")
        .select("id, code_prefix, customer_label, activation_status, max_generations, generations_used, activated_at, expires_at, revoked_at, created_at")
        .order("created_at", { ascending: false });
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      return jsonResponse({ ok: true, licenses });
    }

    const body = await req.json().catch(() => ({}));
    if (req.method === "POST") {
      const code = generateLicenseCode();
      const codeHash = await sha256Hex(code);
      const maxGen = Math.max(1, Math.min(20, Number(body.maxGenerations || 3)));
      const expiresAt = body.expiresInDays
        ? new Date(Date.now() + Number(body.expiresInDays) * 86400_000).toISOString()
        : null;

      const { data, error } = await supabase
        .from("licenses")
        .insert({
          code_hash: codeHash,
          code_prefix: `BDAY-****-${code.slice(-4)}`,
          customer_label: String(body.customerLabel || "").slice(0, 80),
          max_generations: maxGen,
          expires_at: expiresAt,
        })
        .select("id, code_prefix, customer_label, activation_status, max_generations, generations_used, expires_at, created_at")
        .single();
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      return jsonResponse({ ok: true, license: { ...data, accessCode: code } }, 201);
    }

    if (req.method === "PATCH") {
      const licenseId = String(body.licenseId || "");
      const status = String(body.activationStatus || "revoked");
      if (!licenseId || !["active", "disabled", "revoked"].includes(status)) {
        return jsonResponse({ ok: false, error: "Invalid licenseId or status." }, 400);
      }
      if (status !== "active") {
        await supabase
          .from("customer_sessions")
          .update({ is_active: false, revoked_at: new Date().toISOString() })
          .eq("license_id", licenseId);
      }
      const { data, error } = await supabase
        .from("licenses")
        .update({
          activation_status: status,
          revoked_at: status === "revoked" ? new Date().toISOString() : null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", licenseId)
        .select()
        .single();
      if (error) return jsonResponse({ ok: false, error: error.message }, 500);
      return jsonResponse({ ok: true, license: data });
    }

    return jsonResponse({ ok: false, error: "Method not allowed." }, 405);
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) }, 500);
  }
});
