import { getCustomizationService, readJsonBody, sendJson } from "../repositoryFactory.js";

export default async function handler(req, res) {
  const method = (req.method || "GET").toUpperCase();
  const url = new URL(req.url || "/", "http://localhost");
  const rawToken = url.searchParams.get("token") || req.query?.token || req.headers?.["x-edit-token"] || "";
  const expectedSlug = url.searchParams.get("slug") || req.query?.slug || null;

  try {
    const service = getCustomizationService();
    if (method === "GET") {
      const editable = await service.getEditableWebsite(rawToken, { expectedSlug, baseUrl: "" });
      if (!editable) {
        return sendJson(res, 401, { ok: false, errors: ["Invalid or missing secret edit token."] });
      }
      return sendJson(res, 200, { ok: true, editableData: editable });
    }

    if (method === "PUT" || method === "PATCH" || method === "POST") {
      let body;
      try {
        body = await readJsonBody(req);
      } catch (err) {
        return sendJson(res, err.statusCode || 400, {
          ok: false,
          errors: [err.statusCode === 413 ? "Uploaded files exceed request size limit." : "Invalid JSON payload."],
        });
      }
      const tokenToUse = rawToken || body.token || "";
      const slugToUse = expectedSlug || body.expectedSlug || null;
      const result = await service.updateCustomerWebsite(tokenToUse, body, {
        expectedSlug: slugToUse,
        baseUrl: "",
      });
      return sendJson(res, result.status || (result.ok ? 200 : 400), result);
    }

    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  } catch (err) {
    console.error("Secret edit request failed:", err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || "Failed to process edit request."],
    });
  }
}
