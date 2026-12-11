import { getCustomizationService, readJsonBody, sendJson } from "../repositoryFactory.js";

export default async function handler(req, res) {
  if ((req.method || "GET").toUpperCase() !== "POST") {
    return sendJson(res, 405, { ok: false, errors: ["Method not allowed."] });
  }
  let body;
  try {
    body = await readJsonBody(req);
  } catch (err) {
    return sendJson(res, err.statusCode || 400, {
      ok: false,
      errors: [err.statusCode === 413 ? "Uploaded files exceed request size limit." : "Invalid JSON payload."],
    });
  }
  try {
    const service = getCustomizationService();
    const result = await service.createCustomerWebsite(body, { baseUrl: "" });
    return sendJson(res, result.status || (result.ok ? 201 : 400), result);
  } catch (err) {
    console.error("Create customer website failed:", err);
    return sendJson(res, err.statusCode || 500, {
      ok: false,
      errors: [err.publicMessage || "Could not save website configuration cleanly."],
    });
  }
}
