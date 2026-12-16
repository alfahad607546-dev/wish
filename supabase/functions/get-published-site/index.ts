import { corsHeaders, getServiceSupabase, jsonResponse } from "../_shared/crypto.ts";

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "GET") return jsonResponse({ ok: false, error: "Method not allowed." }, 405);

  try {
    const url = new URL(req.url);
    const slug = url.searchParams.get("slug") ?? "";
    if (!slug) return jsonResponse({ ok: false, error: "Missing slug." }, 400);

    const supabase = getServiceSupabase();
    const { data, error } = await supabase.rpc("saas_get_published_site", { p_slug: slug });
    if (error) return jsonResponse({ ok: false, error: error.message }, 500);

    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return jsonResponse({ ok: false, error: "Published website not found." }, 404);

    return jsonResponse({
      ok: true,
      websiteId: row.website_id,
      publicSlug: row.public_slug,
      generationNumber: row.generation_number,
      displayName: row.display_name,
      partnerName: row.partner_name,
      snapshot: row.snapshot_config,
      createdAt: row.created_at,
    });
  } catch (err) {
    return jsonResponse({ ok: false, error: String(err) }, 500);
  }
});
