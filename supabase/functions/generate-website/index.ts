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

  const supabase = getServiceSupabase();
  let reservedWebsiteId = "";
  let reservedLicenseId = "";

  try {
    const token = req.headers.get("x-session-token") ?? "";
    if (!token) return jsonResponse({ ok: false, error: "Session token required." }, 401);

    const tokenHash = await sha256Hex(token);
    const { data: sess } = await supabase
      .from("customer_sessions")
      .select("id, license_id, is_active, expires_at")
      .eq("session_token_hash", tokenHash)
      .maybeSingle();
    if (!sess || !sess.is_active || new Date(sess.expires_at).getTime() <= Date.now()) {
      return jsonResponse({ ok: false, error: "Session invalid or expired." }, 401);
    }

    const body = await req.json().catch(() => ({}));
    const websiteId = crypto.randomUUID();
    reservedWebsiteId = websiteId;
    reservedLicenseId = sess.license_id;

    // 1. Atomic reservation inside FOR UPDATE lock (prevents exceeding 3 generations concurrently)
    const { data: reserveRows, error: reserveErr } = await supabase.rpc("saas_reserve_generation_slot", {
      p_license_id: sess.license_id,
      p_website_id: websiteId,
    });
    if (reserveErr) return jsonResponse({ ok: false, error: reserveErr.message }, 500);
    const reservation = Array.isArray(reserveRows) ? reserveRows[0] : reserveRows;
    if (!reservation?.ok) {
      return jsonResponse({ ok: false, code: reservation?.error_code, error: reservation?.error_message }, 403);
    }

    const publicSlug = `w-${generateRandomHex(8)}`;
    const { data: commitRows, error: commitErr } = await supabase.rpc("saas_commit_generation", {
      p_website_id: websiteId,
      p_license_id: sess.license_id,
      p_display_name: String(body.personName || "Someone Special"),
      p_partner_name: String(body.partnerName || ""),
      p_snapshot_config: body.snapshotConfig || {},
      p_public_slug: publicSlug,
      p_media_items: body.mediaItems || [],
    });

    const commitRes = Array.isArray(commitRows) ? commitRows[0] : commitRows;
    if (commitErr || !commitRes?.ok) {
      await supabase.rpc("saas_abort_generation", { p_website_id: websiteId, p_license_id: sess.license_id });
      return jsonResponse({ ok: false, error: commitErr?.message || commitRes?.error_message }, 500);
    }

    return jsonResponse({
      ok: true,
      websiteId,
      publicSlug,
      publicUrl: `/site/${publicSlug}`,
      generationNumber: commitRes.generation_number,
      generationsUsed: commitRes.generations_used,
      generationsRemaining: commitRes.generations_remaining,
    }, 201);
  } catch (err) {
    if (reservedWebsiteId && reservedLicenseId) {
      await supabase.rpc("saas_abort_generation", {
        p_website_id: reservedWebsiteId,
        p_license_id: reservedLicenseId,
      });
    }
    return jsonResponse({ ok: false, error: String(err) }, 500);
  }
});
