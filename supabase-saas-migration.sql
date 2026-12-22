-- ============================================================================
-- Multi-Customer Birthday Website SaaS Platform — Additive PostgreSQL Schema
-- ============================================================================
-- Non-destructive migration:
-- - Preserves existing `public.birthday_sites` and `birthday-media` data.
-- - Adds `licenses`, `customer_sessions`, `customer_websites`,
--   `generated_links`, `website_media`, and `generation_reservations`.
-- - Never stores plain-text access codes in the database (SHA-256 `code_hash` only).
-- - Supports both `service_role` AND server-mediated `anon` RPC execution cleanly.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Customer Licenses Table (No Expiry Required, Hash-Only Access Code)
CREATE TABLE IF NOT EXISTS public.licenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  url_token_hash TEXT UNIQUE,
  url_token_prefix TEXT NOT NULL DEFAULT '',
  code_hash TEXT NOT NULL UNIQUE,
  code_prefix TEXT NOT NULL,
  customer_label TEXT NOT NULL DEFAULT '',
  activation_status TEXT NOT NULL DEFAULT 'issued'
    CHECK (activation_status IN ('issued', 'active', 'disabled', 'revoked')),
  max_generations INTEGER NOT NULL DEFAULT 3
    CHECK (max_generations >= 1 AND max_generations <= 100),
  generations_used INTEGER NOT NULL DEFAULT 0
    CHECK (generations_used >= 0),
  activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  last_failed_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT licenses_usage_within_max CHECK (generations_used <= max_generations)
);

-- Ensure columns exist cleanly if an earlier version of this migration was applied
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS url_token_hash TEXT;
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS url_token_prefix TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS customer_label TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS failed_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS last_failed_at TIMESTAMPTZ;
ALTER TABLE IF EXISTS public.licenses
  ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ;
CREATE UNIQUE INDEX IF NOT EXISTS licenses_url_token_hash_uidx
  ON public.licenses(url_token_hash)
  WHERE url_token_hash IS NOT NULL;

CREATE INDEX IF NOT EXISTS licenses_status_created_idx
  ON public.licenses(activation_status, created_at DESC);

-- 2. Server-Validated Customer Sessions Table
CREATE TABLE IF NOT EXISTS public.customer_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id UUID NOT NULL REFERENCES public.licenses(id) ON DELETE CASCADE,
  session_token_hash TEXT NOT NULL UNIQUE,
  recovery_code_hash TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Authorized Browser',
  user_agent_hash TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  expires_at TIMESTAMPTZ NOT NULL DEFAULT (NOW() + INTERVAL '90 days'),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS customer_sessions_license_active_idx
  ON public.customer_sessions(license_id, is_active, expires_at);

-- 3. Immutable Customer Website Snapshots Table
CREATE TABLE IF NOT EXISTS public.customer_websites (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  license_id UUID NOT NULL REFERENCES public.licenses(id) ON DELETE CASCADE,
  generation_number INTEGER NOT NULL CHECK (generation_number >= 1),
  display_name TEXT NOT NULL DEFAULT '',
  partner_name TEXT NOT NULL DEFAULT '',
  snapshot_config JSONB NOT NULL,
  status TEXT NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'disabled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT customer_websites_license_gen_unique UNIQUE (license_id, generation_number)
);

CREATE INDEX IF NOT EXISTS customer_websites_license_created_idx
  ON public.customer_websites(license_id, created_at DESC);

-- 4. Public Website Links Table (Unguessable Slug -> Immutable Snapshot)
CREATE TABLE IF NOT EXISTS public.generated_links (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id UUID NOT NULL UNIQUE REFERENCES public.customer_websites(id) ON DELETE CASCADE,
  license_id UUID NOT NULL REFERENCES public.licenses(id) ON DELETE CASCADE,
  public_slug TEXT NOT NULL UNIQUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  view_count BIGINT NOT NULL DEFAULT 0,
  last_viewed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS generated_links_license_idx
  ON public.generated_links(license_id, created_at DESC);

-- 5. Permanent Website Media Objects Table
CREATE TABLE IF NOT EXISTS public.website_media (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  website_id UUID NOT NULL REFERENCES public.customer_websites(id) ON DELETE CASCADE,
  license_id UUID NOT NULL REFERENCES public.licenses(id) ON DELETE CASCADE,
  slot_key TEXT NOT NULL,
  media_kind TEXT NOT NULL CHECK (media_kind IN ('image', 'video', 'audio')),
  storage_bucket TEXT NOT NULL DEFAULT 'customer-media',
  storage_path TEXT NOT NULL UNIQUE,
  mime_type TEXT NOT NULL,
  file_name TEXT NOT NULL,
  byte_size BIGINT NOT NULL CHECK (byte_size > 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  CONSTRAINT website_media_slot_unique UNIQUE (website_id, slot_key)
);

CREATE INDEX IF NOT EXISTS website_media_website_idx
  ON public.website_media(website_id);

-- 6. Atomic Generation Reservations (Prevents Concurrent Races & Guarantees Rollback)
CREATE TABLE IF NOT EXISTS public.generation_reservations (
  website_id UUID PRIMARY KEY,
  license_id UUID NOT NULL REFERENCES public.licenses(id) ON DELETE CASCADE,
  generation_number INTEGER NOT NULL CHECK (generation_number >= 1),
  status TEXT NOT NULL DEFAULT 'reserved' CHECK (status IN ('reserved', 'committed', 'rolled_back')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 6b. Server-Side Access Attempt & Temporary Lockout Scopes (protects unknown tokens & un-targeted probes)
CREATE TABLE IF NOT EXISTS public.access_attempt_limits (
  scope_key TEXT PRIMARY KEY,
  failed_attempts INTEGER NOT NULL DEFAULT 0 CHECK (failed_attempts >= 0),
  last_failed_at TIMESTAMPTZ,
  locked_until TIMESTAMPTZ,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 7. Strict Row-Level Security (RLS) Across All SaaS Tables
ALTER TABLE public.licenses ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.customer_websites ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generated_links ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.website_media ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.generation_reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.access_attempt_limits ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.licenses FROM anon, authenticated;
REVOKE ALL ON TABLE public.customer_sessions FROM anon, authenticated;
REVOKE ALL ON TABLE public.customer_websites FROM anon, authenticated;
REVOKE ALL ON TABLE public.generated_links FROM anon, authenticated;
REVOKE ALL ON TABLE public.website_media FROM anon, authenticated;
REVOKE ALL ON TABLE public.generation_reservations FROM anon, authenticated;
REVOKE ALL ON TABLE public.access_attempt_limits FROM anon, authenticated;

-- 8. Private Storage Bucket `customer-media` & Header-Scoped Policies
-- Guarded with exception handling so managed Supabase storage.objects ownership
-- never rolls back public.licenses or RPC creation when executed in SQL Editor.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES (
  'customer-media',
  'customer-media',
  false,
  26214400,
  ARRAY[
    'image/jpeg',
    'image/jpg',
    'image/png',
    'image/webp',
    'video/mp4',
    'video/webm',
    'audio/mpeg',
    'audio/mp3',
    'audio/wav',
    'audio/x-wav',
    'audio/wave',
    'audio/ogg',
    'application/ogg',
    'audio/mp4',
    'audio/x-m4a',
    'audio/m4a'
  ]
)
ON CONFLICT (id) DO UPDATE SET
  public = false,
  file_size_limit = EXCLUDED.file_size_limit,
  allowed_mime_types = EXCLUDED.allowed_mime_types;

CREATE OR REPLACE FUNCTION public.saas_verify_storage_session(
  p_object_name TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_folders TEXT[];
  v_headers JSONB;
  v_sess_hash TEXT;
BEGIN
  IF COALESCE(auth.role(), '') = 'service_role' THEN
    RETURN TRUE;
  END IF;

  v_folders := storage.foldername(p_object_name);
  IF v_folders IS NULL OR array_length(v_folders, 1) < 2 THEN
    RETURN FALSE;
  END IF;

  v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  v_sess_hash := COALESCE(
    v_headers ->> 'x-saas-session-hash',
    v_headers ->> 'X-Saas-Session-Hash',
    ''
  );
  IF length(v_sess_hash) <> 64 THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1
    FROM public.customer_sessions s
    JOIN public.licenses l ON l.id = s.license_id
    WHERE s.session_token_hash = v_sess_hash
      AND s.is_active = TRUE
      AND s.expires_at > NOW()
      AND l.id::TEXT = v_folders[1]
      AND l.activation_status IN ('issued', 'active')
      AND (
        EXISTS (
          SELECT 1
          FROM public.generation_reservations gr
          WHERE gr.website_id::TEXT = v_folders[2]
            AND gr.license_id = l.id
            AND gr.status = 'reserved'
        )
        OR EXISTS (
          SELECT 1
          FROM public.customer_websites cw
          WHERE cw.id::TEXT = v_folders[2]
            AND cw.license_id = l.id
        )
      )
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.saas_is_published_media(
  p_object_name TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
BEGIN
  RETURN EXISTS (
    SELECT 1
    FROM public.website_media wm
    JOIN public.generated_links gl ON gl.website_id = wm.website_id
    JOIN public.customer_websites cw ON cw.id = wm.website_id
    WHERE wm.storage_path = p_object_name
      AND gl.is_active = TRUE
      AND cw.status = 'published'
  );
END;
$$;

DO $$
BEGIN
  DROP POLICY IF EXISTS "customer_media_service_role_all" ON storage.objects;
  DROP POLICY IF EXISTS "customer_media_session_write" ON storage.objects;
  DROP POLICY IF EXISTS "customer_media_session_update" ON storage.objects;
  DROP POLICY IF EXISTS "customer_media_session_delete" ON storage.objects;
  DROP POLICY IF EXISTS "customer_media_published_read" ON storage.objects;

  CREATE POLICY "customer_media_service_role_all"
  ON storage.objects FOR ALL
  TO service_role
  USING (bucket_id = 'customer-media')
  WITH CHECK (bucket_id = 'customer-media');

  CREATE POLICY "customer_media_published_read"
  ON storage.objects FOR SELECT
  TO anon, authenticated
  USING (
    bucket_id = 'customer-media'
    AND public.saas_is_published_media(name)
  );

  CREATE POLICY "customer_media_session_write"
  ON storage.objects FOR INSERT
  TO anon, authenticated
  WITH CHECK (
    bucket_id = 'customer-media'
    AND public.saas_verify_storage_session(name)
  );

  CREATE POLICY "customer_media_session_update"
  ON storage.objects FOR UPDATE
  TO anon, authenticated
  USING (
    bucket_id = 'customer-media'
    AND public.saas_verify_storage_session(name)
  )
  WITH CHECK (
    bucket_id = 'customer-media'
    AND public.saas_verify_storage_session(name)
  );

  CREATE POLICY "customer_media_session_delete"
  ON storage.objects FOR DELETE
  TO anon, authenticated
  USING (
    bucket_id = 'customer-media'
    AND public.saas_verify_storage_session(name)
  );
EXCEPTION
  WHEN insufficient_privilege THEN
    RAISE WARNING 'Skipped storage.objects policy updates due to table ownership. Configure SUPABASE_SERVICE_ROLE_KEY on the server or create customer-media policies in Supabase Dashboard -> Storage -> Policies.';
END $$;

-- 9. Cleanly Create or Replace SaaS RPCs (Non-destructive; no CASCADE drops)

-- Admin: Create License (stores SHA-256 url_token_hash + code_hash only, requires authenticated admin in public.admin_users)
CREATE OR REPLACE FUNCTION public.saas_admin_create_license(
  p_id UUID,
  p_url_token_hash TEXT,
  p_url_token_prefix TEXT,
  p_code_hash TEXT,
  p_code_prefix TEXT,
  p_customer_label TEXT,
  p_max_generations INTEGER DEFAULT 3
)
RETURNS TABLE (
  id UUID,
  url_token_prefix TEXT,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER,
  activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND au.role IN ('admin', 'superadmin')
    ) THEN
      RAISE EXCEPTION 'Unauthorized: administrator registration in public.admin_users is required'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_url_token_hash IS NULL OR length(p_url_token_hash) <> 64 THEN
    RAISE EXCEPTION 'Invalid customer URL token hash';
  END IF;
  IF p_code_hash IS NULL OR length(p_code_hash) <> 64 THEN
    RAISE EXCEPTION 'Invalid access code hash';
  END IF;

  RETURN QUERY
  INSERT INTO public.licenses (
    id, url_token_hash, url_token_prefix, code_hash, code_prefix, customer_label, activation_status, max_generations, generations_used
  ) VALUES (
    COALESCE(p_id, gen_random_uuid()),
    p_url_token_hash,
    COALESCE(NULLIF(trim(p_url_token_prefix), ''), 'tok'),
    p_code_hash,
    COALESCE(p_code_prefix, 'BDAY-****'),
    LEFT(COALESCE(NULLIF(trim(p_customer_label), ''), 'Customer'), 80),
    'issued',
    GREATEST(1, LEAST(100, COALESCE(p_max_generations, 3))),
    0
  )
  RETURNING
    licenses.id, licenses.url_token_prefix, licenses.code_prefix, licenses.customer_label, licenses.activation_status,
    licenses.max_generations, licenses.generations_used, licenses.activated_at,
    licenses.revoked_at, licenses.created_at, licenses.updated_at;
END;
$$;

-- Admin: List All Licenses with Published Websites History
CREATE OR REPLACE FUNCTION public.saas_admin_list_licenses()
RETURNS TABLE (
  id UUID,
  url_token_prefix TEXT,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER,
  activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ,
  websites JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND au.role IN ('admin', 'superadmin')
    ) THEN
      RAISE EXCEPTION 'Unauthorized: administrator registration in public.admin_users is required'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  RETURN QUERY
  SELECT
    l.id,
    l.url_token_prefix,
    l.code_prefix,
    l.customer_label,
    l.activation_status,
    l.max_generations,
    l.generations_used,
    l.activated_at,
    l.revoked_at,
    l.created_at,
    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'websiteId', cw.id,
            'generationNumber', cw.generation_number,
            'displayName', cw.display_name,
            'partnerName', cw.partner_name,
            'publicSlug', gl.public_slug,
            'publicUrl', '/website/' || gl.public_slug,
            'isActive', gl.is_active,
            'viewCount', gl.view_count,
            'createdAt', cw.created_at
          )
          ORDER BY cw.generation_number ASC
        )
        FROM public.customer_websites cw
        LEFT JOIN public.generated_links gl ON gl.website_id = cw.id
        WHERE cw.license_id = l.id
      ),
      '[]'::jsonb
    ) AS websites
  FROM public.licenses l
  ORDER BY l.created_at DESC;
END;
$$;

-- Admin: Disable / Revoke / Re-Enable License (revoking deactivates sessions)
CREATE OR REPLACE FUNCTION public.saas_admin_set_status(
  p_license_id UUID,
  p_activation_status TEXT
)
RETURNS TABLE (
  id UUID,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER,
  revoked_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND au.role IN ('admin', 'superadmin')
    ) THEN
      RAISE EXCEPTION 'Unauthorized: administrator registration in public.admin_users is required'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_activation_status NOT IN ('issued', 'active', 'disabled', 'revoked') THEN
    RAISE EXCEPTION 'Invalid license status';
  END IF;

  IF p_activation_status IN ('disabled', 'revoked') THEN
    UPDATE public.customer_sessions
    SET is_active = FALSE, revoked_at = NOW()
    WHERE license_id = p_license_id AND is_active = TRUE;
  END IF;

  RETURN QUERY
  UPDATE public.licenses l
  SET
    activation_status = p_activation_status,
    revoked_at = CASE WHEN p_activation_status = 'revoked' THEN NOW() ELSE NULL END,
    updated_at = NOW()
  WHERE l.id = p_license_id
  RETURNING l.id, l.code_prefix, l.customer_label, l.activation_status,
    l.max_generations, l.generations_used, l.revoked_at;
END;
$$;

-- Admin: Issue Replacement Access Code Hash (revokes prior sessions safely)
CREATE OR REPLACE FUNCTION public.saas_admin_reissue_code(
  p_license_id UUID,
  p_new_code_hash TEXT,
  p_new_code_prefix TEXT
)
RETURNS TABLE (
  id UUID,
  url_token_prefix TEXT,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
BEGIN
  IF COALESCE(auth.role(), '') <> 'service_role' THEN
    IF auth.uid() IS NULL OR NOT EXISTS (
      SELECT 1
      FROM public.admin_users au
      WHERE au.user_id = auth.uid()
        AND au.role IN ('admin', 'superadmin')
    ) THEN
      RAISE EXCEPTION 'Unauthorized: administrator registration in public.admin_users is required'
        USING ERRCODE = '42501';
    END IF;
  END IF;

  IF p_new_code_hash IS NULL OR length(p_new_code_hash) <> 64 THEN
    RAISE EXCEPTION 'Invalid replacement access code hash';
  END IF;

  UPDATE public.customer_sessions
  SET is_active = FALSE, revoked_at = NOW()
  WHERE license_id = p_license_id AND is_active = TRUE;

  RETURN QUERY
  UPDATE public.licenses l
  SET
    code_hash = p_new_code_hash,
    code_prefix = COALESCE(p_new_code_prefix, 'BDAY-****'),
    activation_status = CASE WHEN l.activation_status = 'revoked' THEN 'issued' ELSE l.activation_status END,
    revoked_at = NULL,
    failed_attempts = 0,
    last_failed_at = NULL,
    locked_until = NULL,
    updated_at = NOW()
  WHERE l.id = p_license_id
  RETURNING l.id, l.url_token_prefix, l.code_prefix, l.customer_label, l.activation_status,
    l.max_generations, l.generations_used;
END;
$$;

-- Public License Prompt Metadata (never exposes code_hash, url_token_hash, or websites)
CREATE OR REPLACE FUNCTION public.saas_lookup_license_public(
  p_token_hash TEXT DEFAULT NULL,
  p_license_id UUID DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  customer_label TEXT,
  url_token_prefix TEXT,
  code_prefix TEXT,
  activation_status TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT l.id, l.customer_label, l.url_token_prefix, l.code_prefix, l.activation_status
  FROM public.licenses l
  WHERE (p_token_hash IS NOT NULL AND l.url_token_hash = p_token_hash)
     OR (p_token_hash IS NULL AND p_license_id IS NOT NULL AND l.id = p_license_id)
  LIMIT 1;
END;
$$;

-- Customer: Verify Access Code & Bind Isolated Server Session
CREATE OR REPLACE FUNCTION public.saas_activate_license(
  p_code_hash TEXT,
  p_session_token_hash TEXT,
  p_recovery_code_hash TEXT,
  p_url_token_hash TEXT DEFAULT NULL,
  p_license_id UUID DEFAULT NULL,
  p_device_label TEXT DEFAULT 'Authorized Browser',
  p_user_agent_hash TEXT DEFAULT ''
)
RETURNS TABLE (
  ok BOOLEAN,
  error_code TEXT,
  error_message TEXT,
  license_id UUID,
  url_token_prefix TEXT,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER,
  websites JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lic public.licenses%ROWTYPE;
  v_scope public.access_attempt_limits%ROWTYPE;
  v_sites JSONB;
  v_max_attempts CONSTANT INTEGER := 3;
  v_lock_minutes CONSTANT INTEGER := 15;
  v_next_attempts INTEGER;
  v_scope_key TEXT;
  v_target_locked BOOLEAN := FALSE;
  v_lic_matched BOOLEAN := FALSE;
BEGIN
  IF p_url_token_hash IS NOT NULL OR p_license_id IS NOT NULL THEN
    SELECT * INTO v_lic
    FROM public.licenses l
    WHERE (p_url_token_hash IS NULL OR l.url_token_hash = p_url_token_hash)
      AND (p_license_id IS NULL OR l.id = p_license_id)
    FOR UPDATE;
    v_target_locked := FOUND;
  END IF;

  IF v_target_locked THEN
    IF v_lic.locked_until IS NOT NULL AND v_lic.locked_until > NOW() THEN
      RETURN QUERY SELECT FALSE, 'ACCESS_LOCKED'::TEXT,
        'Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.'::TEXT,
        NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
      RETURN;
    END IF;

    IF v_lic.locked_until IS NOT NULL AND v_lic.locked_until <= NOW() THEN
      UPDATE public.licenses
      SET failed_attempts = 0, locked_until = NULL, last_failed_at = NULL
      WHERE id = v_lic.id;
      v_lic.failed_attempts := 0;
      v_lic.locked_until := NULL;
    END IF;

    IF p_code_hash IS NULL OR length(p_code_hash) <> 64 OR v_lic.code_hash <> p_code_hash THEN
      v_next_attempts := COALESCE(v_lic.failed_attempts, 0) + 1;
      IF v_next_attempts >= v_max_attempts THEN
        UPDATE public.licenses
        SET failed_attempts = v_next_attempts,
            last_failed_at = NOW(),
            locked_until = NOW() + make_interval(mins => v_lock_minutes),
            updated_at = NOW()
        WHERE id = v_lic.id;

        RETURN QUERY SELECT FALSE, 'ACCESS_LOCKED'::TEXT,
          'Too many incorrect access code attempts. Access is temporarily locked for 15 minutes.'::TEXT,
          NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
        RETURN;
      END IF;

      UPDATE public.licenses
      SET failed_attempts = v_next_attempts,
          last_failed_at = NOW(),
          updated_at = NOW()
      WHERE id = v_lic.id;

      RETURN QUERY SELECT FALSE, 'INVALID_LICENSE'::TEXT, 'Invalid customer access code or link.'::TEXT,
        NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
      RETURN;
    END IF;
  ELSE
    v_scope_key := COALESCE(
      CASE WHEN p_url_token_hash IS NOT NULL THEN 'tok:' || p_url_token_hash ELSE NULL END,
      CASE WHEN p_license_id IS NOT NULL THEN 'id:' || p_license_id::TEXT ELSE NULL END,
      'ua:' || COALESCE(NULLIF(p_user_agent_hash, ''), 'global')
    );

    INSERT INTO public.access_attempt_limits (scope_key, failed_attempts)
    VALUES (v_scope_key, 0)
    ON CONFLICT (scope_key) DO NOTHING;

    SELECT * INTO v_scope
    FROM public.access_attempt_limits a
    WHERE a.scope_key = v_scope_key
    FOR UPDATE;

    IF v_scope.locked_until IS NOT NULL AND v_scope.locked_until > NOW() THEN
      RETURN QUERY SELECT FALSE, 'ACCESS_LOCKED'::TEXT,
        'Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.'::TEXT,
        NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
      RETURN;
    END IF;

    IF v_scope.locked_until IS NOT NULL AND v_scope.locked_until <= NOW() THEN
      UPDATE public.access_attempt_limits
      SET failed_attempts = 0, locked_until = NULL, last_failed_at = NULL, updated_at = NOW()
      WHERE scope_key = v_scope_key;
      v_scope.failed_attempts := 0;
      v_scope.locked_until := NULL;
    END IF;

    IF p_url_token_hash IS NULL AND p_license_id IS NULL AND p_code_hash IS NOT NULL AND length(p_code_hash) = 64 THEN
      SELECT * INTO v_lic
      FROM public.licenses l
      WHERE l.code_hash = p_code_hash
      FOR UPDATE;
      v_lic_matched := FOUND;
    END IF;

    IF NOT v_lic_matched THEN
      v_next_attempts := COALESCE(v_scope.failed_attempts, 0) + 1;
      IF v_next_attempts >= v_max_attempts THEN
        UPDATE public.access_attempt_limits
        SET failed_attempts = v_next_attempts,
            last_failed_at = NOW(),
            locked_until = NOW() + make_interval(mins => v_lock_minutes),
            updated_at = NOW()
        WHERE scope_key = v_scope_key;

        RETURN QUERY SELECT FALSE, 'ACCESS_LOCKED'::TEXT,
          'Too many incorrect access code attempts. Access is temporarily locked for 15 minutes.'::TEXT,
          NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
        RETURN;
      END IF;

      UPDATE public.access_attempt_limits
      SET failed_attempts = v_next_attempts,
          last_failed_at = NOW(),
          updated_at = NOW()
      WHERE scope_key = v_scope_key;

      RETURN QUERY SELECT FALSE, 'INVALID_LICENSE'::TEXT, 'Invalid customer access code or link.'::TEXT,
        NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
      RETURN;
    END IF;

    IF v_lic.locked_until IS NOT NULL AND v_lic.locked_until > NOW() THEN
      RETURN QUERY SELECT FALSE, 'ACCESS_LOCKED'::TEXT,
        'Too many incorrect access code attempts. Access is temporarily locked. Please wait before trying again.'::TEXT,
        NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
      RETURN;
    END IF;

    UPDATE public.access_attempt_limits
    SET failed_attempts = 0, locked_until = NULL, last_failed_at = NULL, updated_at = NOW()
    WHERE scope_key = v_scope_key;
  END IF;

  IF v_lic.activation_status IN ('disabled', 'revoked') THEN
    RETURN QUERY SELECT FALSE, ('LICENSE_' || upper(v_lic.activation_status))::TEXT,
      ('This license has been ' || v_lic.activation_status || '. Contact administrator.')::TEXT,
      v_lic.id, v_lic.url_token_prefix, v_lic.code_prefix, v_lic.customer_label, v_lic.activation_status,
      v_lic.max_generations, v_lic.generations_used, '[]'::jsonb;
    RETURN;
  END IF;

  UPDATE public.licenses
  SET activation_status = CASE WHEN activation_status = 'issued' THEN 'active' ELSE activation_status END,
      activated_at = COALESCE(activated_at, NOW()),
      failed_attempts = 0,
      last_failed_at = NULL,
      locked_until = NULL,
      updated_at = NOW()
  WHERE id = v_lic.id
  RETURNING * INTO v_lic;

  INSERT INTO public.customer_sessions (
    license_id, session_token_hash, recovery_code_hash, device_label, user_agent_hash
  ) VALUES (
    v_lic.id,
    p_session_token_hash,
    p_recovery_code_hash,
    LEFT(COALESCE(NULLIF(trim(p_device_label), ''), 'Authorized Browser'), 80),
    COALESCE(p_user_agent_hash, '')
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'websiteId', cw.id,
        'generationNumber', cw.generation_number,
        'displayName', cw.display_name,
        'partnerName', cw.partner_name,
        'publicSlug', gl.public_slug,
        'publicUrl', '/website/' || gl.public_slug,
        'worldUrl', '/website/' || gl.public_slug || '/world.html',
        'createdAt', cw.created_at
      )
      ORDER BY cw.generation_number ASC
    ),
    '[]'::jsonb
  ) INTO v_sites
  FROM public.customer_websites cw
  JOIN public.generated_links gl ON gl.website_id = cw.id
  WHERE cw.license_id = v_lic.id;

  RETURN QUERY SELECT
    TRUE, 'ACTIVATED'::TEXT, 'License verified.'::TEXT,
    v_lic.id, v_lic.url_token_prefix, v_lic.code_prefix, v_lic.customer_label, v_lic.activation_status,
    v_lic.max_generations, v_lic.generations_used, v_sites;
END;
$$;

-- Customer: Validate Active Session Token (optionally scoped to URL token or license ID)
CREATE OR REPLACE FUNCTION public.saas_validate_session(
  p_session_token_hash TEXT,
  p_expected_url_token_hash TEXT DEFAULT NULL,
  p_expected_license_id UUID DEFAULT NULL
)
RETURNS TABLE (
  valid BOOLEAN,
  license_id UUID,
  url_token_prefix TEXT,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER,
  device_label TEXT,
  websites JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_sess public.customer_sessions%ROWTYPE;
  v_lic public.licenses%ROWTYPE;
  v_sites JSONB;
BEGIN
  IF p_session_token_hash IS NULL OR length(p_session_token_hash) <> 64 THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, NULL::TEXT, '[]'::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_sess
  FROM public.customer_sessions s
  WHERE s.session_token_hash = p_session_token_hash
    AND s.is_active = TRUE
    AND s.revoked_at IS NULL
    AND s.expires_at > NOW()
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, NULL::TEXT, '[]'::jsonb;
    RETURN;
  END IF;

  SELECT * INTO v_lic FROM public.licenses l WHERE l.id = v_sess.license_id;
  IF NOT FOUND OR v_lic.activation_status IN ('disabled', 'revoked') THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, NULL::TEXT, '[]'::jsonb;
    RETURN;
  END IF;

  IF p_expected_url_token_hash IS NOT NULL AND v_lic.url_token_hash IS DISTINCT FROM p_expected_url_token_hash THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, NULL::TEXT, '[]'::jsonb;
    RETURN;
  END IF;

  IF p_expected_license_id IS NOT NULL AND v_lic.id IS DISTINCT FROM p_expected_license_id THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, NULL::TEXT, '[]'::jsonb;
    RETURN;
  END IF;

  UPDATE public.customer_sessions SET last_seen_at = NOW() WHERE id = v_sess.id;

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'websiteId', cw.id,
        'generationNumber', cw.generation_number,
        'displayName', cw.display_name,
        'partnerName', cw.partner_name,
        'publicSlug', gl.public_slug,
        'publicUrl', '/website/' || gl.public_slug,
        'worldUrl', '/website/' || gl.public_slug || '/world.html',
        'createdAt', cw.created_at
      )
      ORDER BY cw.generation_number ASC
    ),
    '[]'::jsonb
  ) INTO v_sites
  FROM public.customer_websites cw
  JOIN public.generated_links gl ON gl.website_id = cw.id
  WHERE cw.license_id = v_lic.id;

  RETURN QUERY SELECT
    TRUE, v_lic.id, v_lic.url_token_prefix, v_lic.code_prefix, v_lic.customer_label, v_lic.activation_status,
    v_lic.max_generations, v_lic.generations_used, v_sess.device_label, v_sites;
END;
$$;

-- Customer: Recover Session When Storage Is Cleared
CREATE OR REPLACE FUNCTION public.saas_recover_session(
  p_code_hash TEXT,
  p_recovery_code_hash TEXT,
  p_new_session_token_hash TEXT,
  p_new_recovery_code_hash TEXT,
  p_url_token_hash TEXT DEFAULT NULL,
  p_license_id UUID DEFAULT NULL,
  p_device_label TEXT DEFAULT 'Recovered Browser',
  p_user_agent_hash TEXT DEFAULT ''
)
RETURNS TABLE (
  ok BOOLEAN,
  license_id UUID,
  url_token_prefix TEXT,
  code_prefix TEXT,
  customer_label TEXT,
  activation_status TEXT,
  max_generations INTEGER,
  generations_used INTEGER,
  websites JSONB
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lic public.licenses%ROWTYPE;
  v_sites JSONB;
BEGIN
  SELECT * INTO v_lic
  FROM public.licenses l
  WHERE l.code_hash = p_code_hash
    AND (p_url_token_hash IS NULL OR l.url_token_hash = p_url_token_hash)
    AND (p_license_id IS NULL OR l.id = p_license_id)
  LIMIT 1;

  IF NOT FOUND OR v_lic.activation_status IN ('disabled', 'revoked') THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
    RETURN;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.customer_sessions s
    WHERE s.license_id = v_lic.id AND s.recovery_code_hash = p_recovery_code_hash
  ) THEN
    RETURN QUERY SELECT FALSE, NULL::UUID, NULL::TEXT, NULL::TEXT, NULL::TEXT, NULL::TEXT, 0, 0, '[]'::jsonb;
    RETURN;
  END IF;

  UPDATE public.customer_sessions
  SET is_active = FALSE, revoked_at = NOW()
  WHERE license_id = v_lic.id AND is_active = TRUE;

  INSERT INTO public.customer_sessions (
    license_id, session_token_hash, recovery_code_hash, device_label, user_agent_hash
  ) VALUES (
    v_lic.id, p_new_session_token_hash, p_new_recovery_code_hash,
    LEFT(COALESCE(NULLIF(trim(p_device_label), ''), 'Recovered Browser'), 80),
    COALESCE(p_user_agent_hash, '')
  );

  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object(
        'websiteId', cw.id,
        'generationNumber', cw.generation_number,
        'displayName', cw.display_name,
        'partnerName', cw.partner_name,
        'publicSlug', gl.public_slug,
        'publicUrl', '/website/' || gl.public_slug,
        'worldUrl', '/website/' || gl.public_slug || '/world.html',
        'createdAt', cw.created_at
      )
      ORDER BY cw.generation_number ASC
    ),
    '[]'::jsonb
  ) INTO v_sites
  FROM public.customer_websites cw
  JOIN public.generated_links gl ON gl.website_id = cw.id
  WHERE cw.license_id = v_lic.id;

  RETURN QUERY SELECT
    TRUE, v_lic.id, v_lic.url_token_prefix, v_lic.code_prefix, v_lic.customer_label, v_lic.activation_status,
    v_lic.max_generations, v_lic.generations_used, v_sites;
END;
$$;

CREATE OR REPLACE FUNCTION public.saas_revoke_session(
  p_session_token_hash TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.customer_sessions
  SET is_active = FALSE, revoked_at = NOW()
  WHERE session_token_hash = p_session_token_hash;
  RETURN FOUND;
END;
$$;

-- Atomic Generation Slot Reservation (FOR UPDATE Lock)
CREATE OR REPLACE FUNCTION public.saas_reserve_generation_slot(
  p_license_id UUID,
  p_website_id UUID
)
RETURNS TABLE (
  ok BOOLEAN,
  error_code TEXT,
  error_message TEXT,
  generation_number INTEGER,
  max_generations INTEGER,
  generations_used INTEGER,
  generations_remaining INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_lic public.licenses%ROWTYPE;
  v_next_gen INTEGER;
BEGIN
  SELECT * INTO v_lic
  FROM public.licenses l
  WHERE l.id = p_license_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'LICENSE_NOT_FOUND'::TEXT, 'License record not found.'::TEXT,
      NULL::INTEGER, 0, 0, 0;
    RETURN;
  END IF;

  IF v_lic.activation_status IN ('disabled', 'revoked') THEN
    RETURN QUERY SELECT FALSE, ('LICENSE_' || upper(v_lic.activation_status))::TEXT,
      'This license has been disabled or revoked.'::TEXT,
      NULL::INTEGER, v_lic.max_generations, v_lic.generations_used, 0;
    RETURN;
  END IF;

  IF v_lic.generations_used >= v_lic.max_generations THEN
    RETURN QUERY SELECT FALSE, 'GENERATION_LIMIT_REACHED'::TEXT,
      format('Maximum limit of %s public website generations reached.', v_lic.max_generations),
      NULL::INTEGER, v_lic.max_generations, v_lic.generations_used, 0;
    RETURN;
  END IF;

  v_next_gen := v_lic.generations_used + 1;

  UPDATE public.licenses
  SET
    generations_used = v_next_gen,
    activation_status = CASE WHEN activation_status = 'issued' THEN 'active' ELSE activation_status END,
    activated_at = COALESCE(activated_at, NOW()),
    updated_at = NOW()
  WHERE id = p_license_id;

  INSERT INTO public.generation_reservations (website_id, license_id, generation_number, status)
  VALUES (p_website_id, p_license_id, v_next_gen, 'reserved');

  RETURN QUERY SELECT
    TRUE,
    'RESERVED'::TEXT,
    'Generation credit reserved.'::TEXT,
    v_next_gen,
    v_lic.max_generations,
    v_next_gen,
    GREATEST(0, v_lic.max_generations - v_next_gen);
END;
$$;

CREATE OR REPLACE FUNCTION public.saas_commit_generation(
  p_website_id UUID,
  p_license_id UUID,
  p_display_name TEXT,
  p_partner_name TEXT,
  p_snapshot_config JSONB,
  p_public_slug TEXT,
  p_media_items JSONB DEFAULT '[]'::jsonb
)
RETURNS TABLE (
  ok BOOLEAN,
  error_code TEXT,
  error_message TEXT,
  website_id UUID,
  public_slug TEXT,
  generation_number INTEGER,
  max_generations INTEGER,
  generations_used INTEGER,
  generations_remaining INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res public.generation_reservations%ROWTYPE;
  v_lic public.licenses%ROWTYPE;
  v_item JSONB;
BEGIN
  SELECT * INTO v_res
  FROM public.generation_reservations r
  WHERE r.website_id = p_website_id AND r.license_id = p_license_id
  FOR UPDATE;

  IF NOT FOUND OR v_res.status <> 'reserved' THEN
    RETURN QUERY SELECT FALSE, 'RESERVATION_INVALID'::TEXT,
      'Generation reservation was not found or already finalized.'::TEXT,
      NULL::UUID, NULL::TEXT, 0, 0, 0, 0;
    RETURN;
  END IF;

  SELECT * INTO v_lic FROM public.licenses l WHERE l.id = p_license_id FOR SHARE;
  IF NOT FOUND OR v_lic.activation_status IN ('disabled', 'revoked') THEN
    RETURN QUERY SELECT FALSE, 'LICENSE_INACTIVE'::TEXT,
      'License is no longer active.'::TEXT,
      NULL::UUID, NULL::TEXT, 0, 0, 0, 0;
    RETURN;
  END IF;

  INSERT INTO public.customer_websites (
    id, license_id, generation_number, display_name, partner_name, snapshot_config, status
  ) VALUES (
    p_website_id, p_license_id, v_res.generation_number,
    LEFT(COALESCE(p_display_name, ''), 80),
    LEFT(COALESCE(p_partner_name, ''), 80),
    p_snapshot_config,
    'published'
  );

  INSERT INTO public.generated_links (website_id, license_id, public_slug, is_active)
  VALUES (p_website_id, p_license_id, p_public_slug, TRUE);

  FOR v_item IN SELECT * FROM jsonb_array_elements(COALESCE(p_media_items, '[]'::jsonb))
  LOOP
    INSERT INTO public.website_media (
      website_id, license_id, slot_key, media_kind, storage_bucket, storage_path, mime_type, file_name, byte_size
    ) VALUES (
      p_website_id,
      p_license_id,
      v_item ->> 'slot_key',
      v_item ->> 'media_kind',
      COALESCE(NULLIF(v_item ->> 'storage_bucket', ''), 'customer-media'),
      v_item ->> 'storage_path',
      v_item ->> 'mime_type',
      v_item ->> 'file_name',
      GREATEST(1, COALESCE((v_item ->> 'byte_size')::BIGINT, 1))
    );
  END LOOP;

  UPDATE public.generation_reservations gr
  SET status = 'committed', updated_at = NOW()
  WHERE gr.website_id = p_website_id
    AND gr.license_id = p_license_id;

  RETURN QUERY SELECT
    TRUE,
    'COMMITTED'::TEXT,
    'Website published successfully.'::TEXT,
    p_website_id,
    p_public_slug,
    v_res.generation_number,
    v_lic.max_generations,
    v_lic.generations_used,
    GREATEST(0, v_lic.max_generations - v_lic.generations_used);
END;
$$;

CREATE OR REPLACE FUNCTION public.saas_abort_generation(
  p_website_id UUID,
  p_license_id UUID
)
RETURNS TABLE (
  rolled_back BOOLEAN,
  generations_used INTEGER,
  generations_remaining INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_res public.generation_reservations%ROWTYPE;
  v_lic public.licenses%ROWTYPE;
BEGIN
  SELECT * INTO v_res
  FROM public.generation_reservations r
  WHERE r.website_id = p_website_id AND r.license_id = p_license_id
  FOR UPDATE;

  SELECT * INTO v_lic
  FROM public.licenses l
  WHERE l.id = p_license_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 0, 0;
    RETURN;
  END IF;

  IF v_res.website_id IS NULL OR v_res.status <> 'reserved' THEN
    RETURN QUERY SELECT FALSE, v_lic.generations_used, GREATEST(0, v_lic.max_generations - v_lic.generations_used);
    RETURN;
  END IF;

  UPDATE public.generation_reservations gr
  SET status = 'rolled_back', updated_at = NOW()
  WHERE gr.website_id = p_website_id
    AND gr.license_id = p_license_id;

  UPDATE public.licenses l
  SET generations_used = GREATEST(0, l.generations_used - 1), updated_at = NOW()
  WHERE l.id = p_license_id
  RETURNING * INTO v_lic;

  RETURN QUERY SELECT TRUE, v_lic.generations_used, GREATEST(0, v_lic.max_generations - v_lic.generations_used);
END;
$$;

CREATE OR REPLACE FUNCTION public.saas_get_published_site(
  p_slug TEXT
)
RETURNS TABLE (
  website_id UUID,
  public_slug TEXT,
  generation_number INTEGER,
  display_name TEXT,
  partner_name TEXT,
  snapshot_config JSONB,
  created_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_slug IS NULL OR p_slug !~ '^[a-zA-Z0-9_-]{3,80}$' THEN
    RETURN;
  END IF;

  UPDATE public.generated_links gl
  SET view_count = gl.view_count + 1, last_viewed_at = NOW()
  WHERE gl.public_slug = p_slug AND gl.is_active = TRUE;

  RETURN QUERY
  SELECT
    w.id,
    gl.public_slug,
    w.generation_number,
    w.display_name,
    w.partner_name,
    w.snapshot_config,
    w.created_at
  FROM public.generated_links gl
  JOIN public.customer_websites w ON w.id = gl.website_id
  WHERE gl.public_slug = p_slug
    AND gl.is_active = TRUE
    AND w.status = 'published'
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.saas_read_media_meta(
  p_slug TEXT,
  p_slot_key TEXT
)
RETURNS TABLE (
  storage_bucket TEXT,
  storage_path TEXT,
  mime_type TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  SELECT wm.storage_bucket, wm.storage_path, wm.mime_type
  FROM public.generated_links gl
  JOIN public.customer_websites cw ON cw.id = gl.website_id
  JOIN public.website_media wm ON wm.website_id = cw.id
  WHERE gl.public_slug = p_slug
    AND gl.is_active = TRUE
    AND cw.status = 'published'
    AND wm.slot_key = p_slot_key
  LIMIT 1;
END;
$$;

-- 10. Database-Level Admin Role Registry & JWT Role Verification
CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL UNIQUE,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'superadmin')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.admin_users FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.saas_verify_admin_user()
RETURNS TABLE (
  is_admin BOOLEAN,
  role TEXT,
  user_id UUID,
  email TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID;
  v_email TEXT;
  v_table_role TEXT;
  v_table_email TEXT;
BEGIN
  v_uid := auth.uid();
  v_email := lower(trim(COALESCE(auth.jwt() ->> 'email', '')));
  IF v_uid IS NULL THEN
    RETURN QUERY SELECT FALSE, NULL::TEXT, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  SELECT au.role, au.email
  INTO v_table_role, v_table_email
  FROM public.admin_users au
  WHERE au.user_id = v_uid
  LIMIT 1;

  IF v_table_role IS NOT NULL THEN
    RETURN QUERY SELECT TRUE, v_table_role, v_uid, COALESCE(NULLIF(v_table_email, ''), v_email);
    RETURN;
  END IF;

  RETURN QUERY SELECT FALSE, NULL::TEXT, v_uid, v_email;
END;
$$;

-- Privileges: Admin functions restricted strictly to authenticated users (+ internal public.admin_users check);
-- customer/public runtime functions support server-mediated calls cleanly.
REVOKE ALL ON FUNCTION public.saas_admin_create_license(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.saas_admin_list_licenses() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.saas_admin_set_status(UUID, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.saas_admin_reissue_code(UUID, TEXT, TEXT) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.saas_verify_admin_user() FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.saas_admin_create_license(UUID, TEXT, TEXT, TEXT, TEXT, TEXT, INTEGER) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saas_admin_list_licenses() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saas_admin_set_status(UUID, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saas_admin_reissue_code(UUID, TEXT, TEXT) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.saas_verify_admin_user() TO authenticated, service_role;

GRANT EXECUTE ON FUNCTION public.saas_lookup_license_public(TEXT, UUID) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_activate_license(TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_validate_session(TEXT, TEXT, UUID) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_recover_session(TEXT, TEXT, TEXT, TEXT, TEXT, UUID, TEXT, TEXT) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_revoke_session(TEXT) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_reserve_generation_slot(UUID, UUID) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_commit_generation(UUID, UUID, TEXT, TEXT, JSONB, TEXT, JSONB) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_abort_generation(UUID, UUID) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_get_published_site(TEXT) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_read_media_meta(TEXT, TEXT) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_verify_storage_session(TEXT) TO service_role, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.saas_is_published_media(TEXT) TO service_role, anon, authenticated;

NOTIFY pgrst, 'reload schema';
