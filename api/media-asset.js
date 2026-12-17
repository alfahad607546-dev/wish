import { getCustomizationService, sendBinaryWithRange } from "../repositoryFactory.js";
import { getSaasService } from "../saasFactory.js";

export default async function handler(req, res) {
  if ((req.method || "GET").toUpperCase() !== "GET") {
    res.writeHead(405);
    res.end("Method Not Allowed");
    return;
  }
  try {
    const url = new URL(req.url || "/", "http://localhost");
    const parts = decodeURIComponent(url.pathname).split("/").filter(Boolean);
    const slug = url.searchParams.get("slug") || req.query?.slug || parts[2] || "";
    const assetKey = url.searchParams.get("assetKey") || req.query?.assetKey || parts[3] || "";

    const saasService = getSaasService();
    const saasMedia = await saasService.getPublishedMediaAsset(slug, assetKey);
    if (saasMedia) {
      const mime = String(saasMedia.mimeType || "application/octet-stream");
      const supportsRange = mime.startsWith("audio/") || mime.startsWith("video/");
      return sendBinaryWithRange(req, res, saasMedia.bytes, mime, supportsRange);
    }

    const service = getCustomizationService();
    const media = await service.getCustomerMediaAsset(slug, assetKey);
    if (!media) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const mime = String(media.mimeType || "application/octet-stream");
    const supportsRange = mime.startsWith("audio/") || mime.startsWith("video/");
    return sendBinaryWithRange(req, res, media.bytes, mime, supportsRange);
  } catch (err) {
    console.error("Media asset delivery failed:", err);
    res.writeHead(err?.statusCode || 500);
    res.end(err?.publicMessage || "Media Error");
  }
}
