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
export const DEFAULT_UPLOAD_TIMEOUT_MS = 45_000;
export const DEFAULT_BATCH_CONCURRENCY = 2;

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

function sanitizeUploadErrorMessage(rawText, fallbackMsg, redactTerms = []) {
  let cleaned = String(rawText || "");
  for (const term of redactTerms || []) {
    const t = String(term || "").trim();
    if (t && t.length >= 3) {
      cleaned = cleaned.split(t).join("[REDACTED_FILE]");
    }
  }
  cleaned = cleaned
    .replace(/([?&](?:token|uploadToken|signature)=)[^&\s"']+/gi, "$1[REDACTED]")
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9._-]+/g, "[REDACTED_JWT]")
    .replace(/customer-media\/[^\s"')]+/gi, "[REDACTED_PATH]")
    .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\/[^\s"')]+/gi, "[REDACTED_PATH]")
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
  return cleaned.slice(0, 220);
}

export function createUploadError(message, { category = "UPLOAD_ERROR", statusCode = null, protocol = null, redactTerms = [] } = {}) {
  const safeMsg = sanitizeUploadErrorMessage(message, "Media upload failed.", redactTerms);
  const err = new Error(safeMsg);
  err.category = category;
  if (statusCode !== null && statusCode !== undefined) err.statusCode = Number(statusCode);
  if (protocol) err.protocol = protocol;
  return err;
}

export function describeGrantSlotSafely(grant = {}, idx = 0) {
  if (grant?.kind === "portrait" || grant?.slotKey === "portrait-artwork") {
    return "Portrait photo";
  }
  if (grant?.kind === "music" || grant?.slotKey === "background-music" || grant?.mediaKind === "audio") {
    return "Audio track";
  }
  const num = Number.isInteger(grant?.slotIndex) ? Number(grant.slotIndex) + 1 : idx + 1;
  return grant?.mediaKind === "video" ? `Video #${num}` : `Photo #${num}`;
}

async function fetchWithTimeout(fetchImpl, url, init = {}, { signal = null, timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS, protocol = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const safeTimeout = Math.max(500, Number(timeoutMs) || DEFAULT_UPLOAD_TIMEOUT_MS);
  if (typeof AbortController === "undefined") {
    return await fetchImpl(url, { ...init, signal });
  }
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = () => controller.abort();
  signal?.addEventListener?.("abort", onParentAbort, { once: true });
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, safeTimeout);

  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } catch (err) {
    if (signal?.aborted) throw createAbortError();
    if (timedOut) {
      throw createUploadError(`Upload request timed out after ${Math.round(safeTimeout / 1000)}s.`, {
        category: "UPLOAD_TIMEOUT",
        statusCode: 408,
        protocol,
      });
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.("abort", onParentAbort);
  }
}

async function materializeSmallBlob(file, contentType) {
  const size = resolveFileSize(file);
  if (!file || size <= 0 || size > TUS_THRESHOLD_BYTES) return file;
  if (typeof Buffer !== "undefined" && Buffer.isBuffer(file)) return file;
  if (typeof file.arrayBuffer !== "function") return file;
  try {
    const ab = await file.arrayBuffer();
    if (typeof Blob !== "undefined") {
      return new Blob([ab], { type: contentType || file.type || "application/octet-stream" });
    }
    return new Uint8Array(ab);
  } catch {
    throw createUploadError("Selected file could not be read from device storage. Please re-select the photo.", {
      category: "UPLOAD_FILE_READ_FAILED",
      protocol: "signed-put",
    });
  }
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
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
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
      const createRes = await fetchWithTimeout(
        fetchImpl,
        tusEndpoint,
        {
          method: "POST",
          headers: {
            ...baseHeaders,
            "Tus-Resumable": "1.0.0",
            "Upload-Length": String(totalBytes),
            "Upload-Metadata": metadataHeader,
            "x-upsert": "true",
          },
        },
        { signal, timeoutMs, protocol: "tus" }
      );
      if (!createRes.ok) {
        const errBody = await createRes.text().catch(() => "");
        const httpErr = createUploadError(
          sanitizeUploadErrorMessage(errBody, `TUS upload session failed (HTTP ${createRes.status}).`),
          {
            category: createRes.status >= 500 ? "UPLOAD_HTTP_5XX" : "UPLOAD_HTTP_4XX",
            statusCode: createRes.status,
            protocol: "tus",
          }
        );
        if (createRes.status >= 400 && createRes.status < 500 && createRes.status !== 409 && createRes.status !== 423 && createRes.status !== 408 && createRes.status !== 429) {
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
          const headRes = await fetchWithTimeout(
            fetchImpl,
            uploadLocation,
            {
              method: "HEAD",
              headers: {
                ...baseHeaders,
                "Tus-Resumable": "1.0.0",
              },
            },
            { signal, timeoutMs, protocol: "tus" }
          );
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
        const patchRes = await fetchWithTimeout(
          fetchImpl,
          uploadLocation,
          {
            method: "PATCH",
            headers: {
              ...baseHeaders,
              "Tus-Resumable": "1.0.0",
              "Upload-Offset": String(offset),
              "Content-Type": "application/offset+octet-stream",
            },
            body: retrySlice,
          },
          { signal, timeoutMs, protocol: "tus" }
        );
        if (!patchRes.ok) {
          const errText = await patchRes.text().catch(() => "");
          const patchErr = createUploadError(
            sanitizeUploadErrorMessage(errText, `TUS chunk upload failed (HTTP ${patchRes.status}).`),
            {
              category: patchRes.status >= 500 ? "UPLOAD_HTTP_5XX" : "UPLOAD_HTTP_4XX",
              statusCode: patchRes.status,
              protocol: "tus",
            }
          );
          if (patchRes.status >= 400 && patchRes.status < 500 && patchRes.status !== 409 && patchRes.status !== 423 && patchRes.status !== 408 && patchRes.status !== 429) {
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

function uploadViaXhrPut({
  url,
  file,
  contentType,
  headers = {},
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
  signal = null,
  onProgress = null,
}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;
    const cleanup = () => signal?.removeEventListener?.("abort", onAbort);
    const onAbort = () => {
      if (settled) return;
      settled = true;
      xhr.abort?.();
      reject(createAbortError());
    };
    if (signal?.aborted) {
      reject(createAbortError());
      return;
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });

    xhr.open("PUT", url, true);
    xhr.timeout = Math.max(500, Number(timeoutMs) || DEFAULT_UPLOAD_TIMEOUT_MS);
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
        reject(
          createUploadError(
            sanitizeUploadErrorMessage(xhr.responseText, `Direct upload failed (HTTP ${xhr.status}).`),
            {
              category: xhr.status >= 500 ? "UPLOAD_HTTP_5XX" : "UPLOAD_HTTP_4XX",
              statusCode: xhr.status,
              protocol: "signed-put",
            }
          )
        );
      }
    };
    xhr.onerror = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        createUploadError("Network or TLS connection interrupted during XHR direct upload.", {
          category: "UPLOAD_NETWORK_XHR",
          protocol: "signed-put",
        })
      );
    };
    xhr.ontimeout = () => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(
        createUploadError("Direct upload timed out.", {
          category: "UPLOAD_TIMEOUT",
          statusCode: 408,
          protocol: "signed-put",
        })
      );
    };

    xhr.send(file);
  });
}

function isDeterministicClientHttpError(err) {
  const s = Number(err?.statusCode);
  return Number.isFinite(s) && s >= 400 && s < 500 && s !== 408 && s !== 429;
}

/**
 * Uploads any File/Blob directly to a scoped signed URL:
 * tries XHR PUT (with progress + 45s timeout), falls back to buffered Fetch PUT if XHR
 * encounters a network/TLS/CORS/handle interruption, and retries bounded transient errors.
 */
export async function uploadFileToSignedUrl({
  file,
  signedUrl,
  contentType,
  authHeaders = {},
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  useXhr = typeof XMLHttpRequest !== "undefined",
  fallbackToFetch = true,
  signal = null,
  onProgress = null,
} = {}) {
  if (!file) throw createUploadError("Missing file for direct upload.", { category: "UPLOAD_FILE_READ_FAILED" });
  if (!signedUrl) throw createUploadError("Missing signed upload URL.", { category: "UPLOAD_HTTP_4XX" });
  const totalBytes = resolveFileSize(file);
  const resolvedContentType = contentType || file.type || "application/octet-stream";
  onProgress?.({ loaded: 0, total: totalBytes, percent: 0, protocol: "signed-put" });

  let lastErr = null;
  let forceFetchTransport = !useXhr;
  let activePayload = file;

  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt += 1) {
    if (signal?.aborted) throw createAbortError();
    if (attempt > 0) {
      await waitWithAbort(retryDelaysMs[Math.min(attempt - 1, retryDelaysMs.length - 1)], signal);
    }

    const usingFetchThisAttempt = forceFetchTransport || typeof XMLHttpRequest === "undefined";
    try {
      if (!usingFetchThisAttempt) {
        await uploadViaXhrPut({
          url: signedUrl,
          file: activePayload,
          contentType: resolvedContentType,
          headers: authHeaders,
          timeoutMs,
          signal,
          onProgress,
        });
        return { ok: true, protocol: "signed-put", transport: "xhr", bytesUploaded: totalBytes };
      }

      if (typeof fetchImpl !== "function") {
        throw createUploadError("Fetch transport is unavailable for direct upload fallback.", {
          category: "UPLOAD_NETWORK_FETCH",
          protocol: "signed-put-fetch",
        });
      }

      const res = await fetchWithTimeout(
        fetchImpl,
        signedUrl,
        {
          method: "PUT",
          headers: {
            "Content-Type": resolvedContentType,
            "x-upsert": "true",
            ...authHeaders,
          },
          body: activePayload,
        },
        { signal, timeoutMs, protocol: "signed-put-fetch" }
      );
      if (!res.ok) {
        const msg = await res.text().catch(() => "");
        throw createUploadError(
          sanitizeUploadErrorMessage(msg, `Direct upload failed (HTTP ${res.status}).`),
          {
            category: res.status >= 500 ? "UPLOAD_HTTP_5XX" : "UPLOAD_HTTP_4XX",
            statusCode: res.status,
            protocol: "signed-put-fetch",
          }
        );
      }
      onProgress?.({ loaded: totalBytes, total: totalBytes, percent: 100, protocol: "signed-put" });
      return { ok: true, protocol: "signed-put", transport: "fetch", bytesUploaded: totalBytes };
    } catch (err) {
      if (err?.name === "AbortError" || err?.code === "UPLOAD_CANCELLED") throw err;
      if (err?.category === "UPLOAD_FILE_READ_FAILED" || isDeterministicClientHttpError(err)) {
        throw err;
      }
      lastErr =
        err?.category
          ? err
          : createUploadError(err?.message || "Network connection failed during Fetch direct upload.", {
              category: usingFetchThisAttempt ? "UPLOAD_NETWORK_FETCH" : "UPLOAD_NETWORK_XHR",
              statusCode: err?.statusCode || null,
              protocol: usingFetchThisAttempt ? "signed-put-fetch" : "signed-put-xhr",
            });

      // After first XHR failure, buffer small files cleanly and switch to Fetch PUT
      if (!usingFetchThisAttempt && fallbackToFetch && typeof fetchImpl === "function") {
        activePayload = await materializeSmallBlob(file, resolvedContentType);
        forceFetchTransport = true;
      }
    }
  }
  throw lastErr || createUploadError("Direct upload failed.", { category: "UPLOAD_NETWORK_FETCH" });
}

/**
 * Selects TUS resumable upload (audio tracks or files > 4 MB when `tusEndpoint` + `token` are available)
 * or direct Signed PUT upload (XHR PUT -> Fetch PUT -> automatic signed TUS fallback on transport failure).
 */
export async function executeDirectUploadGrant({
  file,
  grant,
  fetchImpl = globalThis.fetch,
  useXhr = typeof XMLHttpRequest !== "undefined",
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
  signal = null,
  onProgress = null,
} = {}) {
  if (!grant || typeof grant !== "object") {
    throw createUploadError("Missing server upload authorization grant.", { category: "UPLOAD_HTTP_4XX" });
  }
  const size = resolveFileSize(file);
  const canUseTus = Boolean(grant.tusEndpoint && grant.token);
  const preferTus =
    canUseTus &&
    (grant.prefersTus === true || grant.mediaKind === "audio" || size > TUS_THRESHOLD_BYTES);

  if (preferTus) {
    return uploadFileWithTus({
      file,
      tusEndpoint: grant.tusEndpoint,
      bucketName: grant.storageBucket,
      objectName: grant.storagePath,
      contentType: grant.contentType || file.type,
      token: grant.token,
      retryDelaysMs,
      timeoutMs,
      fetchImpl,
      signal,
      onProgress,
    });
  }

  try {
    return await uploadFileToSignedUrl({
      file,
      signedUrl: grant.signedUrl,
      contentType: grant.contentType || file.type,
      retryDelaysMs,
      timeoutMs,
      fetchImpl,
      useXhr,
      signal,
      onProgress,
    });
  } catch (putErr) {
    if (
      putErr?.name === "AbortError" ||
      putErr?.code === "UPLOAD_CANCELLED" ||
      putErr?.category === "UPLOAD_FILE_READ_FAILED" ||
      isDeterministicClientHttpError(putErr) ||
      !canUseTus
    ) {
      throw putErr;
    }

    // Final transport fallback: switch to signed chunked TUS (/storage/v1/upload/resumable/sign)
    const tusPayload = await materializeSmallBlob(file, grant.contentType || file.type);
    return uploadFileWithTus({
      file: tusPayload,
      tusEndpoint: grant.tusEndpoint,
      bucketName: grant.storageBucket,
      objectName: grant.storagePath,
      contentType: grant.contentType || file.type,
      token: grant.token,
      retryDelaysMs,
      timeoutMs,
      fetchImpl,
      signal,
      onProgress,
    });
  }
}

/**
 * Executes a batch of granted direct uploads with bounded concurrency (max 2 for mobile/network stability),
 * aggregated progress reporting, sibling cancellation on first failure, and secret-free error formatting.
 */
export async function runDirectUploadBatch({
  grants = [],
  getFileForGrant,
  maxConcurrency = DEFAULT_BATCH_CONCURRENCY,
  retryDelaysMs = DEFAULT_RETRY_DELAYS_MS,
  timeoutMs = DEFAULT_UPLOAD_TIMEOUT_MS,
  fetchImpl = globalThis.fetch,
  useXhr = typeof XMLHttpRequest !== "undefined",
  signal = null,
  onProgress = null,
  onSlotStart = null,
  executeGrantImpl = executeDirectUploadGrant,
} = {}) {
  if (!Array.isArray(grants) || grants.length === 0) return [];
  if (signal?.aborted) throw createAbortError();

  const concurrency = Math.max(1, Math.min(2, Number(maxConcurrency) || DEFAULT_BATCH_CONCURRENCY));
  const totalBytes = grants.reduce((sum, g) => sum + Math.max(1, Number(g?.byteSize || 0)), 0);
  const loadedByIndex = new Array(grants.length).fill(0);
  const results = new Array(grants.length);

  const batchAbort = typeof AbortController !== "undefined" ? new AbortController() : null;
  const onParentAbort = () => batchAbort?.abort();
  signal?.addEventListener?.("abort", onParentAbort, { once: true });

  const emitProgress = (grant, idx, protocol) => {
    const loadedTotal = loadedByIndex.reduce((acc, v) => acc + v, 0);
    const percent = totalBytes > 0 ? Math.min(100, Math.round((loadedTotal / totalBytes) * 100)) : 100;
    onProgress?.({
      loaded: loadedTotal,
      total: totalBytes,
      percent,
      activeCount: loadedByIndex.filter((v) => v > 0).length,
      completedCount: results.filter(Boolean).length,
      totalCount: grants.length,
      slotLabel: describeGrantSlotSafely(grant, idx),
      protocol: protocol || null,
    });
  };

  let cursor = 0;
  let firstError = null;

  const worker = async () => {
    while (true) {
      if (firstError || signal?.aborted || batchAbort?.signal?.aborted) return;
      const idx = cursor;
      cursor += 1;
      if (idx >= grants.length) return;

      const grant = grants[idx];
      const slotLabel = describeGrantSlotSafely(grant, idx);
      const localFile = getFileForGrant?.(grant, idx);
      if (!localFile) {
        firstError = createUploadError(`${slotLabel} is missing from selection.`, {
          category: "UPLOAD_FILE_READ_FAILED",
        });
        firstError.slotLabel = slotLabel;
        batchAbort?.abort();
        return;
      }

      const fileBytes = Math.max(1, Number(localFile.size || grant.byteSize || 1));
      onSlotStart?.({ grant, index: idx, totalCount: grants.length, slotLabel });

      try {
        const res = await executeGrantImpl({
          file: localFile,
          grant,
          fetchImpl,
          useXhr,
          retryDelaysMs,
          timeoutMs,
          signal: batchAbort?.signal || signal || null,
          onProgress: ({ loaded = 0, protocol } = {}) => {
            loadedByIndex[idx] = Math.min(fileBytes, Math.max(0, Number(loaded || 0)));
            emitProgress(grant, idx, protocol);
          },
        });
        loadedByIndex[idx] = fileBytes;
        results[idx] = { grant, fileBytes, uploadResult: res };
        emitProgress(grant, idx, res?.protocol);
      } catch (err) {
        if (!firstError) {
          if (signal?.aborted && (err?.name === "AbortError" || err?.code === "UPLOAD_CANCELLED")) {
            firstError = err;
          } else {
            const category = err?.category || (err?.name === "AbortError" ? "UPLOAD_CANCELLED" : "UPLOAD_ERROR");
            const statusPart = err?.statusCode ? ` (HTTP ${err.statusCode})` : "";
            const redactTerms = [grant?.fileName, localFile?.name, grant?.storagePath, grant?.token];
            const wrapped = createUploadError(
              `${slotLabel} upload failed [${category}${statusPart}]: ${sanitizeUploadErrorMessage(err?.message, "Transfer interrupted.", redactTerms)}`,
              { category, statusCode: err?.statusCode ?? null, protocol: err?.protocol || null, redactTerms }
            );
            wrapped.slotLabel = slotLabel;
            wrapped.slotIndex = grant?.slotIndex ?? null;
            firstError = wrapped;
          }
          batchAbort?.abort();
        }
        return;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(concurrency, grants.length) }, () => worker()));
    if (signal?.aborted && (!firstError || firstError?.code !== "UPLOAD_CANCELLED")) {
      throw createAbortError();
    }
    if (firstError) throw firstError;
    return results;
  } finally {
    signal?.removeEventListener?.("abort", onParentAbort);
  }
}
