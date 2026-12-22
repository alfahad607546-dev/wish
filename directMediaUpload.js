/**
 * Direct Browser-to-Supabase Storage Media Uploader
 * - Uses scoped signed upload URLs (`PUT`) for standard images/videos (<= 4 MB)
 * - Uses TUS 1.0.0 resumable uploads (`POST` + chunked `PATCH` + `HEAD` offset recovery)
 *   for background audio (MP3, WAV, OGG, M4A) and large files (> 4 MB)
 * - Never handles or stores privileged server credentials in the browser
 */

export const DEFAULT_TUS_CHUNK_BYTES = 6 * 1024 * 1024; // Supabase-recommended 6 MB chunk size
export const TUS_THRESHOLD_BYTES = 4 * 1024 * 1024;
export const DEFAULT_RETRY_DELAYS_MS = Object.freeze([0, 800, 2000, 4500]);

function toBase64Utf8(str) {
  const bytes = new TextEncoder().encode(String(str ?? ""));
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let bin = "";
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function encodeTusMetadata(entries = {}) {
  return Object.entries(entries)
    .filter(([, v]) => v !== undefined && v !== null && String(v) !== "")
    .map(([k, v]) => `${k} ${toBase64Utf8(String(v))}`)
    .join(",");
}

function resolveFileSize(file) {
  if (!file) return 0;
  if (typeof file.size === "number") return file.size;
  if (typeof file.byteLength === "number") return file.byteLength;
  return 0;
}

function sliceFile(file, start, end) {
  if (typeof file.slice === "function") {
    return file.slice(start, end);
  }
  if (file instanceof Uint8Array) {
    return file.subarray(start, end);
  }
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(file)) {
    return file.subarray(start, end);
  }
  throw new Error("Selected file object cannot be sliced for upload.");
}

function createAbortError() {
  const err = new Error("Upload cancelled by user.");
  err.name = "AbortError";
  err.code = "UPLOAD_CANCELLED";
  return err;
}

async function waitWithAbort(ms, signal) {
  if (signal?.aborted) throw createAbortError();
  if (!ms || ms <= 0) return;
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener?.("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(createAbortError());
    };
    signal?.addEventListener?.("abort", onAbort, { once: true });
  });
}

function sanitizeUploadErrorMessage(rawText, fallbackMsg) {
  const cleaned = String(rawText || "")
    .replace(/([?&]token=)[^&\s"']+/gi, "$1[REDACTED]")
    .trim();
  if (!cleaned) return fallbackMsg;
  try {
    const parsed = JSON.parse(cleaned);
    if (parsed && typeof parsed === "object") {
      const parts = [parsed.statusCode || parsed.code, parsed.error, parsed.message].filter(Boolean);
      if (parts.length > 0) return parts.join(" - ");
    }
  } catch {
    // plain text response
  }
  return cleaned;
}

export function resolveSignedTusLocation(locationHeader, tusEndpoint) {
  const rawLoc = String(locationHeader || "").trim();
  if (!rawLoc) {
    throw new Error("TUS server did not return upload Location header.");
  }
  const endpointUrl = new URL(String(tusEndpoint));
  const resolved = /^https?:\/\//i.test(rawLoc) ? new URL(rawLoc) : new URL(rawLoc, endpointUrl);

  // Preserve HTTPS / endpoint protocol if an upstream reverse proxy emitted http:// for the same host
  if (resolved.hostname === endpointUrl.hostname && resolved.protocol !== endpointUrl.protocol) {
    resolved.protocol = endpointUrl.protocol;
  }

  const normalizedEndpointPath = endpointUrl.pathname.replace(/\/+$/, "");
  if (normalizedEndpointPath.endsWith("/upload/resumable/sign")) {
    const mountPrefix = normalizedEndpointPath.slice(0, normalizedEndpointPath.indexOf("/upload/resumable/sign"));
    if (mountPrefix && (resolved.pathname.startsWith("/upload/resumable/") || resolved.pathname === "/upload/resumable")) {
      resolved.pathname = `${mountPrefix}${resolved.pathname}`;
    }
    const unsignedBase = `${mountPrefix}/upload/resumable/`;
    const signedBase = `${mountPrefix}/upload/resumable/sign/`;
    if (resolved.pathname.startsWith(unsignedBase) && !resolved.pathname.startsWith(signedBase)) {
      resolved.pathname = `${signedBase}${resolved.pathname.slice(unsignedBase.length)}`;
    }
  }

  return resolved.toString();
}

function buildTusAuthHeaders({ token = "", authHeaders = {} } = {}) {
  const headers = { ...authHeaders };
  if (token) {
    delete headers.Authorization;
    delete headers.authorization;
    delete headers.apikey;
    if (!headers["x-signature"]) {
      headers["x-signature"] = token;
    }
  }
  return headers;
}

/**
 * Uploads any File/Blob/Buffer using TUS 1.0.0 resumable protocol against Supabase `/storage/v1/upload/resumable/sign`
 * (authorized strictly with the short-lived path-scoped `x-signature` token from `createSignedUploadUrl`).
 */
export async function uploadFileWithTus({
  file,
  tusEndpoint,
  bucketName,
  objectName,
  contentType,
  token = "",
  authHeaders = {},
  chunkSize = DEFAULT_TUS_CHUNK_BYTES,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  fetchImpl = globalThis.fetch,
  signal = null,
  onProgress = null,
} = {}) {
  if (!file) throw new Error("Missing file for TUS upload.");
  if (!tusEndpoint) throw new Error("Missing TUS resumable endpoint.");
  if (signal?.aborted) throw createAbortError();

  const totalBytes = resolveFileSize(file);
  if (totalBytes <= 0) throw new Error("Selected upload file is empty.");

  const safeChunk = Math.max(256 * 1024, Number(chunkSize) || DEFAULT_TUS_CHUNK_BYTES);
  const baseHeaders = buildTusAuthHeaders({ token, authHeaders });
  const metadataHeader = encodeTusMetadata({
    bucketName,
    objectName,
    contentType: contentType || file.type || "application/octet-stream",
    cacheControl: "3600",
  });

  onProgress?.({ loaded: 0, total: totalBytes, percent: 0, protocol: "tus" });

  let uploadLocation = "";
  let offset = 0;

  // Step 1: Create resumable upload session (retried cleanly on transient failures)
  let createErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (signal?.aborted) throw createAbortError();
    if (attempt > 0) {
      await waitWithAbort(retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)], signal);
    }
    try {
      const createRes = await fetchImpl(tusEndpoint, {
        method: "POST",
        headers: {
          ...baseHeaders,
          "Tus-Resumable": "1.0.0",
          "Upload-Length": String(totalBytes),
          "Upload-Metadata": metadataHeader,
          "x-upsert": "true",
        },
        signal,
      });
      if (!createRes.ok) {
        const errBody = await createRes.text().catch(() => "");
        const httpErr = new Error(
          sanitizeUploadErrorMessage(errBody, `TUS upload session failed (HTTP ${createRes.status}).`)
        );
        httpErr.statusCode = createRes.status;
        if (createRes.status >= 400 && createRes.status < 500 && createRes.status !== 409 && createRes.status !== 423) {
          throw httpErr;
        }
        createErr = httpErr;
        continue;
      }
      const loc = createRes.headers?.get?.("location") || createRes.headers?.get?.("Location") || "";
      uploadLocation = resolveSignedTusLocation(loc, tusEndpoint);
      const initOffset = Number(createRes.headers?.get?.("upload-offset") || createRes.headers?.get?.("Upload-Offset") || 0);
      offset = Number.isFinite(initOffset) && initOffset >= 0 ? initOffset : 0;
      createErr = null;
      break;
    } catch (err) {
      if (err?.name === "AbortError" || err?.code === "UPLOAD_CANCELLED") throw err;
      if (err?.statusCode >= 400 && err?.statusCode < 500 && err?.statusCode !== 409 && err?.statusCode !== 423) {
        throw err;
      }
      createErr = err;
    }
  }
  if (createErr) throw createErr;

  // Step 2: Stream sequential TUS chunks with HEAD offset recovery on interruption
  while (offset < totalBytes) {
    if (signal?.aborted) throw createAbortError();
    const end = Math.min(totalBytes, offset + safeChunk);
    const chunkBlob = sliceFile(file, offset, end);

    let chunkUploaded = false;
    let lastChunkErr = null;

    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
      if (signal?.aborted) throw createAbortError();
      if (attempt > 0) {
        await waitWithAbort(retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)], signal);
        // Probe current server byte offset via HEAD before retrying interrupted PATCH
        try {
          const headRes = await fetchImpl(uploadLocation, {
            method: "HEAD",
            headers: {
              ...baseHeaders,
              "Tus-Resumable": "1.0.0",
            },
            signal,
          });
          if (headRes.ok) {
            const srvOffset = Number(headRes.headers?.get?.("upload-offset") ?? headRes.headers?.get?.("Upload-Offset") ?? offset);
            if (Number.isFinite(srvOffset) && srvOffset > offset) {
              offset = Math.min(totalBytes, srvOffset);
              onProgress?.({
                loaded: offset,
                total: totalBytes,
                percent: Math.min(100, Math.round((offset / totalBytes) * 100)),
                protocol: "tus",
              });
              if (offset >= end) {
                chunkUploaded = true;
                break;
              }
            }
          }
        } catch {
          // Proceed with retrying current offset if HEAD also dropped momentarily
        }
      }

      const activeEnd = Math.min(totalBytes, offset + safeChunk);
      const retrySlice = sliceFile(file, offset, activeEnd);
      try {
        const patchRes = await fetchImpl(uploadLocation, {
          method: "PATCH",
          headers: {
            ...baseHeaders,
            "Tus-Resumable": "1.0.0",
            "Upload-Offset": String(offset),
            "Content-Type": "application/offset+octet-stream",
          },
          body: retrySlice,
          signal,
        });
        if (!patchRes.ok) {
          const errText = await patchRes.text().catch(() => "");
          const patchErr = new Error(
            sanitizeUploadErrorMessage(errText, `TUS chunk upload failed (HTTP ${patchRes.status}).`)
          );
          patchErr.statusCode = patchRes.status;
          if (patchRes.status >= 400 && patchRes.status < 500 && patchRes.status !== 409 && patchRes.status !== 423) {
            throw patchErr;
          }
          lastChunkErr = patchErr;
          continue;
        }
        const nextOffset = Number(
          patchRes.headers?.get?.("upload-offset") ??
            patchRes.headers?.get?.("Upload-Offset") ??
            activeEnd
        );
        offset = Number.isFinite(nextOffset) && nextOffset > offset ? Math.min(totalBytes, nextOffset) : activeEnd;
        onProgress?.({
          loaded: offset,
          total: totalBytes,
          percent: Math.min(100, Math.round((offset / totalBytes) * 100)),
          protocol: "tus",
        });
        chunkUploaded = true;
        break;
      } catch (err) {
        if (err?.name === "AbortError" || err?.code === "UPLOAD_CANCELLED") throw err;
        if (err?.statusCode >= 400 && err?.statusCode < 500 && err?.statusCode !== 409 && err?.statusCode !== 423) {
          throw err;
        }
        lastChunkErr = err;
      }
    }

    if (!chunkUploaded) {
      throw lastChunkErr || new Error("Resumable upload interrupted after maximum retry attempts.");
    }
  }

  return {
    ok: true,
    protocol: "tus",
    bytesUploaded: totalBytes,
    location: uploadLocation,
  };
}

function uploadViaXhrPut({ url, file, contentType, headers = {}, signal = null, onProgress = null }) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => signal?.removeEventListener?.("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      xhr.abort();
      reject(createAbortError());
    };
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });

    xhr.open("PUT", url, true);
    xhr.setRequestHeader("Content-Type", contentType || file.type || "application/octet-stream");
    xhr.setRequestHeader("x-upsert", "true");
    for (const [k, v] of Object.entries(headers || {})) {
      if (v !== undefined && v !== null) xhr.setRequestHeader(k, String(v));
    }

    if (xhr.upload) {
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && ev.total > 0) {
          onProgress?.({
            loaded: ev.loaded,
            total: ev.total,
            percent: Math.min(100, Math.round((ev.loaded / ev.total) * 100)),
            protocol: "signed-put",
          });
        }
      };
    }

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();
      if (xhr.status >= 200 && xhr.status < 300) {
        const total = resolveFileSize(file);
        onProgress?.({ loaded: total, total, percent: 100, protocol: "signed-put" });
        resolve({ ok: true, status: xhr.status });
      } else {
        const err = new Error(
          sanitizeUploadErrorMessage(xhr.responseText, `Direct upload failed (HTTP ${xhr.status}).`)
        );
        err.statusCode = xhr.status;
        reject(err);
      }
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Network error during direct upload."));
    };
    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error("Direct upload timed out."));
    };

    xhr.send(file);
  });
}

/**
 * Uploads any File/Blob directly to a scoped signed URL (with XHR progress when in browser,
 * fetch fallback in Node/service workers, and retry handling).
 */
export async function uploadFileToSignedUrl({
  file,
  signedUrl,
  contentType,
  authHeaders = {},
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  fetchImpl = globalThis.fetch,
  useXhr = typeof XMLHttpRequest !== "undefined",
  signal = null,
  onProgress = null,
} = {}) {
  if (!file) throw new Error("Missing file for direct upload.");
  if (!signedUrl) throw new Error("Missing signed upload URL.");
  const totalBytes = resolveFileSize(file);
  onProgress?.({ loaded: 0, total: totalBytes, percent: 0, protocol: "signed-put" });

  let lastErr = null;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (signal?.aborted) throw createAbortError();
    if (attempt > 0) {
      await waitWithAbort(retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)], signal);
    }
    try {
      if (useXhr) {
        await uploadViaXhrPut({
          url: signedUrl,
          file,
          contentType,
          headers: authHeaders,
          signal,
          onProgress,
        });
      } else {
        const res = await fetchImpl(signedUrl, {
          method: "PUT",
          headers: {
            "Content-Type": contentType || file.type || "application/octet-stream",
            "x-upsert": "true",
            ...authHeaders,
          },
          body: file,
          signal,
        });
        if (!res.ok) {
          const msg = await res.text().catch(() => "");
          const httpErr = new Error(sanitizeUploadErrorMessage(msg, `Direct upload failed (HTTP ${res.status}).`));
          httpErr.statusCode = res.status;
          throw httpErr;
        }
        onProgress?.({ loaded: totalBytes, total: totalBytes, percent: 100, protocol: "signed-put" });
      }
      return { ok: true, protocol: "signed-put", bytesUploaded: totalBytes };
    } catch (err) {
      if (err?.name === "AbortError" || err?.code === "UPLOAD_CANCELLED") throw err;
      if (err?.statusCode >= 400 && err?.statusCode < 500 && err?.statusCode !== 408 && err?.statusCode !== 429) {
        throw err;
      }
      lastErr = err;
    }
  }
  throw lastErr || new Error("Direct upload failed.");
}

/**
 * Selects TUS resumable upload (audio tracks or files > 4 MB when `tusEndpoint` + `token` are available)
 * or direct Signed PUT upload (`signedUrl`).
 */
export async function executeDirectUploadGrant({
  file,
  grant,
  fetchImpl = globalThis.fetch,
  useXhr = typeof XMLHttpRequest !== "undefined",
  signal = null,
  onProgress = null,
} = {}) {
  if (!grant || typeof grant !== "object") {
    throw new Error("Missing server upload authorization grant.");
  }
  const size = resolveFileSize(file);
  const useTus =
    Boolean(grant.tusEndpoint && grant.token) &&
    (grant.prefersTus === true || grant.mediaKind === "audio" || size > TUS_THRESHOLD_BYTES);

  if (useTus) {
    return uploadFileWithTus({
      file,
      tusEndpoint: grant.tusEndpoint,
      bucketName: grant.storageBucket,
      objectName: grant.storagePath,
      contentType: grant.contentType || file.type,
      token: grant.token,
      fetchImpl,
      signal,
      onProgress,
    });
  }

  return uploadFileToSignedUrl({
    file,
    signedUrl: grant.signedUrl,
    contentType: grant.contentType || file.type,
    fetchImpl,
    useXhr,
    signal,
    onProgress,
  });
}
