import { getCustomizationService, sendBinaryWithRange } from "../repositoryFactory.js";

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

    const service = getCustomizationService();
    const media = await service.getCustomerMediaAsset(slug, assetKey);
    if (!media) {
      res.writeHead(404);
      res.end("Not Found");
      return;
    }
    const isAudio = String(media.mimeType || "").startsWith("audio/");
    return sendBinaryWithRange(req, res, media.bytes, media.mimeType || "application/octet-stream", isAudio);
  } catch (err) {
    console.error("Media asset delivery failed:", err);
    res.writeHead(500);
    res.end("Media Error");
  }
}
