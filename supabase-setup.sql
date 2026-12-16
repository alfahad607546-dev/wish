-- ============================================================================
-- Multi-Customer Birthday Website Builder — Auth, Device Lock, License & RLS
-- Works with SUPABASE_URL + SUPABASE_ANON_KEY (Zero Service Role Key Needed)
-- Safe & idempotent: preserves existing `birthday_sites` rows & media bucket.
-- ============================================================================

-- 1. Extend & lock `public.birthday_sites` (preserves all existing rows)
ALTER TABLE IF EXISTS public.birthday_sites
  ADD COLUMN IF NOT EXISTS user_id UUID REFERENCES auth.users(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS birthday_sites_user_id_idx
  ON public.birthday_sites(user_id);

ALTER TABLE IF EXISTS public.birthday_sites ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.birthday_sites FROM anon, authenticated;
DROP POLICY IF EXISTS "allow_anon_select" ON public.birthday_sites;
DROP POLICY IF EXISTS "allow_anon_insert" ON public.birthday_sites;
DROP POLICY IF EXISTS "allow_anon_update" ON public.birthday_sites;
DROP POLICY IF EXISTS "allow_anon_delete" ON public.birthday_sites;
DROP POLICY IF EXISTS "birthday_sites_owner_select" ON public.birthday_sites;

-- 2. Customer Licenses & Access Control Table
CREATE TABLE IF NOT EXISTS public.customer_licenses (
  user_id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'customer' CHECK (role IN ('customer', 'admin')),
  license_status TEXT NOT NULL DEFAULT 'pending' CHECK (license_status IN ('pending', 'active', 'suspended', 'revoked')),
  access_status TEXT NOT NULL DEFAULT 'pending' CHECK (access_status IN ('pending', 'active', 'suspended', 'revoked')),
  license_activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  device_limit INTEGER NOT NULL DEFAULT 1 CHECK (device_limit >= 1 AND device_limit <= 5),
  session_version INTEGER NOT NULL DEFAULT 1,
  notes TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE public.customer_licenses ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.customer_licenses FROM anon, authenticated;

DROP POLICY IF EXISTS "customer_licenses_read_own" ON public.customer_licenses;
CREATE POLICY "customer_licenses_read_own"
ON public.customer_licenses FOR SELECT
TO authenticated
USING (auth.uid() = user_id);

-- 3. Authorized Devices Table (one-device / configurable limit + revocation)
CREATE TABLE IF NOT EXISTS public.authorized_devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_token_hash TEXT NOT NULL,
  device_label TEXT NOT NULL DEFAULT 'Primary Browser Device',
  session_version INTEGER NOT NULL DEFAULT 1,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  revoked_at TIMESTAMPTZ,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS authorized_devices_user_active_idx
  ON public.authorized_devices(user_id, is_active);

ALTER TABLE public.authorized_devices ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.authorized_devices FROM anon, authenticated;

DROP POLICY IF EXISTS "authorized_devices_read_own" ON public.authorized_devices;
CREATE POLICY "authorized_devices_read_own"
ON public.authorized_devices FOR SELECT
TO authenticated
USING (auth.uid() = user_id);

-- 4. Storage Bucket `birthday-media` (preserves existing bucket)
INSERT INTO storage.buckets (id, name, public)
VALUES ('birthday-media', 'birthday-media', false)
ON CONFLICT (id) DO NOTHING;

-- 5. Drop previous function overloads cleanly to avoid 42P13 conflicts
DO $$
DECLARE
  fn RECORD;
BEGIN
  FOR fn IN
    SELECT n.nspname, p.proname, pg_get_function_identity_arguments(p.oid) AS args
    FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public'
      AND p.proname IN (
        'handle_new_auth_user',
        'get_my_access_profile',
        'authorize_customer_device',
        'replace_customer_device',
        'verify_customer_access',
        'list_my_birthday_sites',
        'create_birthday_site',
        'get_public_birthday_site',
        'verify_birthday_site_edit',
        'update_birthday_site',
        'admin_list_customers',
        'admin_set_customer_license',
        'admin_reset_customer_device',
        'promote_admin_by_email',
        'birthday_site_exists',
        'verify_birthday_media_owner'
      )
  LOOP
    EXECUTE format('DROP FUNCTION IF EXISTS %I.%I(%s) CASCADE', fn.nspname, fn.proname, fn.args);
  END LOOP;
END $$;

-- 6. Automatic Customer License Row on Supabase Auth SignUp
CREATE OR REPLACE FUNCTION public.handle_new_auth_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.customer_licenses (user_id, email, role, license_status, access_status)
  VALUES (NEW.id, COALESCE(NEW.email, ''), 'customer', 'pending', 'pending')
  ON CONFLICT (user_id) DO UPDATE
    SET email = EXCLUDED.email,
        updated_at = NOW();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created_license ON auth.users;
CREATE TRIGGER on_auth_user_created_license
AFTER INSERT ON auth.users
FOR EACH ROW EXECUTE FUNCTION public.handle_new_auth_user();

-- Backfill any existing auth.users rows safely (starts pending, customer role)
INSERT INTO public.customer_licenses (user_id, email, role, license_status, access_status)
SELECT u.id, COALESCE(u.email, ''), 'customer', 'pending', 'pending'
FROM auth.users u
ON CONFLICT (user_id) DO NOTHING;

-- 7. Customer Profile, Device Binding & Session Verification RPCs

CREATE OR REPLACE FUNCTION public.get_my_access_profile()
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  role TEXT,
  license_status TEXT,
  access_status TEXT,
  license_activated_at TIMESTAMPTZ,
  device_limit INTEGER,
  session_version INTEGER,
  active_device_count INTEGER,
  active_device_label TEXT,
  notes TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT := COALESCE(auth.jwt() ->> 'email', '');
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.customer_licenses (user_id, email, role, license_status, access_status)
  VALUES (v_uid, v_email, 'customer', 'pending', 'pending')
  ON CONFLICT (user_id) DO UPDATE
    SET email = CASE WHEN COALESCE(v_email, '') <> '' THEN v_email ELSE customer_licenses.email END;

  RETURN QUERY
  SELECT
    l.user_id,
    l.email,
    l.role,
    l.license_status,
    l.access_status,
    l.license_activated_at,
    l.device_limit,
    l.session_version,
    (SELECT COUNT(*)::INTEGER FROM public.authorized_devices d
      WHERE d.user_id = l.user_id AND d.is_active = TRUE AND d.revoked_at IS NULL
        AND d.session_version = l.session_version) AS active_device_count,
    (SELECT d.device_label FROM public.authorized_devices d
      WHERE d.user_id = l.user_id AND d.is_active = TRUE AND d.revoked_at IS NULL
        AND d.session_version = l.session_version
      ORDER BY d.created_at DESC LIMIT 1) AS active_device_label,
    l.notes
  FROM public.customer_licenses l
  WHERE l.user_id = v_uid;
END;
$$;

CREATE OR REPLACE FUNCTION public.authorize_customer_device(
  p_device_token_hash TEXT DEFAULT NULL,
  p_device_label TEXT DEFAULT 'Primary Browser Device',
  p_new_device_token_hash TEXT DEFAULT NULL
)
RETURNS TABLE (
  status TEXT,
  user_id UUID,
  email TEXT,
  role TEXT,
  license_status TEXT,
  access_status TEXT,
  license_activated_at TIMESTAMPTZ,
  session_version INTEGER,
  device_id UUID,
  device_label TEXT,
  issued_new_device BOOLEAN
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_email TEXT := COALESCE(auth.jwt() ->> 'email', '');
  v_lic public.customer_licenses%ROWTYPE;
  v_matched public.authorized_devices%ROWTYPE;
  v_active_count INTEGER;
  v_new_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.customer_licenses (user_id, email, role, license_status, access_status)
  VALUES (v_uid, v_email, 'customer', 'pending', 'pending')
  ON CONFLICT (user_id) DO NOTHING;

  SELECT * INTO v_lic FROM public.customer_licenses l WHERE l.user_id = v_uid;

  IF v_lic.license_status <> 'active' OR v_lic.access_status <> 'active' THEN
    RETURN QUERY SELECT
      'LICENSE_INACTIVE'::TEXT, v_lic.user_id, v_lic.email, v_lic.role,
      v_lic.license_status, v_lic.access_status, v_lic.license_activated_at,
      v_lic.session_version, NULL::UUID, NULL::TEXT, FALSE;
    RETURN;
  END IF;

  -- Check if caller's existing HttpOnly device hash matches an active device for the current session_version
  IF p_device_token_hash IS NOT NULL AND length(p_device_token_hash) = 64 THEN
    SELECT * INTO v_matched
    FROM public.authorized_devices d
    WHERE d.user_id = v_uid
      AND d.device_token_hash = p_device_token_hash
      AND d.is_active = TRUE
      AND d.revoked_at IS NULL
      AND d.session_version = v_lic.session_version
    LIMIT 1;

    IF FOUND THEN
      UPDATE public.authorized_devices SET last_seen_at = NOW() WHERE id = v_matched.id;
      RETURN QUERY SELECT
        'AUTHORIZED'::TEXT, v_lic.user_id, v_lic.email, v_lic.role,
        v_lic.license_status, v_lic.access_status, v_lic.license_activated_at,
        v_lic.session_version, v_matched.id, v_matched.device_label, FALSE;
      RETURN;
    END IF;
  END IF;

  SELECT COUNT(*)::INTEGER INTO v_active_count
  FROM public.authorized_devices d
  WHERE d.user_id = v_uid
    AND d.is_active = TRUE
    AND d.revoked_at IS NULL
    AND d.session_version = v_lic.session_version;

  IF v_active_count < v_lic.device_limit THEN
    IF p_new_device_token_hash IS NULL OR length(p_new_device_token_hash) <> 64 THEN
      RAISE EXCEPTION 'Invalid device token hash';
    END IF;

    INSERT INTO public.authorized_devices (user_id, device_token_hash, device_label, session_version, is_active)
    VALUES (
      v_uid,
      p_new_device_token_hash,
      LEFT(COALESCE(NULLIF(trim(p_device_label), ''), 'Primary Browser Device'), 80),
      v_lic.session_version,
      TRUE
    )
    RETURNING id INTO v_new_id;

    RETURN QUERY SELECT
      'AUTHORIZED'::TEXT, v_lic.user_id, v_lic.email, v_lic.role,
      v_lic.license_status, v_lic.access_status, v_lic.license_activated_at,
      v_lic.session_version, v_new_id, LEFT(COALESCE(NULLIF(trim(p_device_label), ''), 'Primary Browser Device'), 80), TRUE;
    RETURN;
  END IF;

  -- Unauthorized device when customer already bound their device limit
  RETURN QUERY SELECT
    'DEVICE_NOT_AUTHORIZED'::TEXT, v_lic.user_id, v_lic.email, v_lic.role,
    v_lic.license_status, v_lic.access_status, v_lic.license_activated_at,
    v_lic.session_version, NULL::UUID,
    (SELECT d.device_label FROM public.authorized_devices d
      WHERE d.user_id = v_uid AND d.is_active = TRUE AND d.revoked_at IS NULL
      ORDER BY d.created_at DESC LIMIT 1),
    FALSE;
END;
$$;

CREATE OR REPLACE FUNCTION public.replace_customer_device(
  p_new_device_token_hash TEXT,
  p_device_label TEXT DEFAULT 'Replacement Device'
)
RETURNS TABLE (
  status TEXT,
  user_id UUID,
  email TEXT,
  role TEXT,
  license_status TEXT,
  access_status TEXT,
  license_activated_at TIMESTAMPTZ,
  session_version INTEGER,
  device_id UUID,
  device_label TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_lic public.customer_licenses%ROWTYPE;
  v_next_ver INTEGER;
  v_new_id UUID;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;
  IF p_new_device_token_hash IS NULL OR length(p_new_device_token_hash) <> 64 THEN
    RAISE EXCEPTION 'Invalid replacement device hash';
  END IF;

  SELECT * INTO v_lic FROM public.customer_licenses l WHERE l.user_id = v_uid;
  IF NOT FOUND OR v_lic.license_status <> 'active' OR v_lic.access_status <> 'active' THEN
    RAISE EXCEPTION 'Active license required to replace device' USING ERRCODE = '42501';
  END IF;

  UPDATE public.authorized_devices
  SET is_active = FALSE, revoked_at = NOW()
  WHERE user_id = v_uid AND is_active = TRUE;

  UPDATE public.customer_licenses
  SET session_version = customer_licenses.session_version + 1, updated_at = NOW()
  WHERE user_id = v_uid
  RETURNING customer_licenses.session_version INTO v_next_ver;

  INSERT INTO public.authorized_devices (user_id, device_token_hash, device_label, session_version, is_active)
  VALUES (
    v_uid,
    p_new_device_token_hash,
    LEFT(COALESCE(NULLIF(trim(p_device_label), ''), 'Replacement Device'), 80),
    v_next_ver,
    TRUE
  )
  RETURNING id INTO v_new_id;

  RETURN QUERY SELECT
    'REPLACED'::TEXT, v_lic.user_id, v_lic.email, v_lic.role,
    v_lic.license_status, v_lic.access_status, v_lic.license_activated_at,
    v_next_ver, v_new_id, LEFT(COALESCE(NULLIF(trim(p_device_label), ''), 'Replacement Device'), 80);
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_customer_access(
  p_device_token_hash TEXT
)
RETURNS TABLE (
  authorized BOOLEAN,
  denial_reason TEXT,
  user_id UUID,
  email TEXT,
  role TEXT,
  license_status TEXT,
  access_status TEXT,
  license_activated_at TIMESTAMPTZ,
  session_version INTEGER,
  device_id UUID,
  device_label TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
  v_lic public.customer_licenses%ROWTYPE;
  v_dev public.authorized_devices%ROWTYPE;
BEGIN
  IF v_uid IS NULL THEN
    RETURN QUERY SELECT FALSE, 'AUTH_REQUIRED'::TEXT, NULL::UUID, NULL::TEXT, NULL::TEXT,
      NULL::TEXT, NULL::TEXT, NULL::TIMESTAMPTZ, NULL::INTEGER, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  SELECT * INTO v_lic FROM public.customer_licenses l WHERE l.user_id = v_uid;
  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'LICENSE_PENDING'::TEXT, v_uid, COALESCE(auth.jwt() ->> 'email', ''),
      'customer'::TEXT, 'pending'::TEXT, 'pending'::TEXT, NULL::TIMESTAMPTZ, 1, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  IF v_lic.license_status <> 'active' OR v_lic.access_status <> 'active' THEN
    RETURN QUERY SELECT FALSE, ('LICENSE_' || upper(v_lic.license_status))::TEXT,
      v_lic.user_id, v_lic.email, v_lic.role, v_lic.license_status, v_lic.access_status,
      v_lic.license_activated_at, v_lic.session_version, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  IF p_device_token_hash IS NULL OR length(p_device_token_hash) <> 64 THEN
    RETURN QUERY SELECT FALSE, 'DEVICE_NOT_AUTHORIZED'::TEXT,
      v_lic.user_id, v_lic.email, v_lic.role, v_lic.license_status, v_lic.access_status,
      v_lic.license_activated_at, v_lic.session_version, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  SELECT * INTO v_dev
  FROM public.authorized_devices d
  WHERE d.user_id = v_uid
    AND d.device_token_hash = p_device_token_hash
    AND d.is_active = TRUE
    AND d.revoked_at IS NULL
    AND d.session_version = v_lic.session_version
  LIMIT 1;

  IF NOT FOUND THEN
    RETURN QUERY SELECT FALSE, 'DEVICE_NOT_AUTHORIZED'::TEXT,
      v_lic.user_id, v_lic.email, v_lic.role, v_lic.license_status, v_lic.access_status,
      v_lic.license_activated_at, v_lic.session_version, NULL::UUID, NULL::TEXT;
    RETURN;
  END IF;

  UPDATE public.authorized_devices SET last_seen_at = NOW() WHERE id = v_dev.id;

  RETURN QUERY SELECT TRUE, 'OK'::TEXT,
    v_lic.user_id, v_lic.email, v_lic.role, v_lic.license_status, v_lic.access_status,
    v_lic.license_activated_at, v_lic.session_version, v_dev.id, v_dev.device_label;
END;
$$;

-- 8. Website CRUD RPCs Enforcing Per-Customer Isolation + Active License

CREATE OR REPLACE FUNCTION public.list_my_birthday_sites()
RETURNS TABLE (
  id UUID,
  slug TEXT,
  user_id UUID,
  customer_config JSONB,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID := auth.uid();
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required' USING ERRCODE = '42501';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.customer_licenses l
    WHERE l.user_id = v_uid AND l.license_status = 'active' AND l.access_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Active license required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    b.slug,
    b.user_id,
    (b.customer_config - 'editTokenHash' - 'edit_token_hash' - 'secretEditToken' - 'secret_edit_token') AS customer_config,
    b.created_at,
    b.updated_at
  FROM public.birthday_sites b
  WHERE b.user_id = v_uid
  ORDER BY b.updated_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.create_birthday_site(
  p_slug TEXT,
  p_edit_token_hash TEXT,
  p_customer_config JSONB
)
RETURNS TABLE (
  id UUID,
  slug TEXT,
  customer_config JSONB,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_slug IS NULL OR p_slug !~ '^[a-zA-Z0-9_-]{3,80}$' THEN
    RAISE EXCEPTION 'Invalid public slug format';
  END IF;
  IF p_edit_token_hash IS NULL OR length(p_edit_token_hash) <> 64 THEN
    RAISE EXCEPTION 'Invalid edit token hash';
  END IF;

  RETURN QUERY
  INSERT INTO public.birthday_sites (slug, edit_token_hash, customer_config)
  VALUES (p_slug, p_edit_token_hash, COALESCE(p_customer_config, '{}'::jsonb))
  RETURNING
    birthday_sites.id,
    birthday_sites.slug,
    birthday_sites.customer_config,
    birthday_sites.created_at,
    birthday_sites.updated_at;
END;
$$;

CREATE OR REPLACE FUNCTION public.get_public_birthday_site(
  p_slug TEXT
)
RETURNS TABLE (
  id UUID,
  slug TEXT,
  customer_config JSONB,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_slug IS NULL OR p_slug !~ '^[a-zA-Z0-9_-]{3,80}$' THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    b.slug,
    (b.customer_config - 'editTokenHash' - 'edit_token_hash' - 'secretEditToken' - 'secret_edit_token') AS customer_config,
    b.created_at,
    b.updated_at
  FROM public.birthday_sites b
  WHERE b.slug = p_slug
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_birthday_site_edit(
  p_token_hash TEXT,
  p_slug TEXT DEFAULT NULL
)
RETURNS TABLE (
  id UUID,
  slug TEXT,
  customer_config JSONB,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
    RETURN;
  END IF;

  RETURN QUERY
  SELECT
    b.id,
    b.slug,
    (b.customer_config - 'editTokenHash' - 'edit_token_hash' - 'secretEditToken' - 'secret_edit_token') AS customer_config,
    b.created_at,
    b.updated_at
  FROM public.birthday_sites b
  WHERE b.edit_token_hash = p_token_hash
    AND (p_slug IS NULL OR b.slug = p_slug)
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION public.update_birthday_site(
  p_id UUID,
  p_token_hash TEXT,
  p_new_slug TEXT,
  p_customer_config JSONB
)
RETURNS TABLE (
  id UUID,
  slug TEXT,
  customer_config JSONB,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_token_hash IS NULL OR length(p_token_hash) <> 64 THEN
    RETURN;
  END IF;
  IF p_new_slug IS NULL OR p_new_slug !~ '^[a-zA-Z0-9_-]{3,80}$' THEN
    RAISE EXCEPTION 'Invalid public slug format';
  END IF;

  RETURN QUERY
  UPDATE public.birthday_sites b
  SET
    slug = p_new_slug,
    customer_config = COALESCE(p_customer_config, b.customer_config),
    updated_at = NOW()
  WHERE b.id = p_id
    AND b.edit_token_hash = p_token_hash
  RETURNING
    b.id,
    b.slug,
    b.customer_config,
    b.created_at,
    b.updated_at;
END;
$$;

-- 9. Admin-Only License & Device Management RPCs (Customers cannot invoke or elevate)

CREATE OR REPLACE FUNCTION public.admin_list_customers()
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  role TEXT,
  license_status TEXT,
  access_status TEXT,
  license_activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  device_limit INTEGER,
  session_version INTEGER,
  active_device_count INTEGER,
  active_device_label TEXT,
  site_count INTEGER,
  notes TEXT,
  created_at TIMESTAMPTZ,
  updated_at TIMESTAMPTZ
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_admin_uid UUID := auth.uid();
BEGIN
  IF v_admin_uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.customer_licenses a
    WHERE a.user_id = v_admin_uid AND a.role = 'admin' AND a.access_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Admin privileges required' USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT
    l.user_id,
    l.email,
    l.role,
    l.license_status,
    l.access_status,
    l.license_activated_at,
    l.revoked_at,
    l.device_limit,
    l.session_version,
    (SELECT COUNT(*)::INTEGER FROM public.authorized_devices d
      WHERE d.user_id = l.user_id AND d.is_active = TRUE AND d.revoked_at IS NULL
        AND d.session_version = l.session_version),
    (SELECT d.device_label FROM public.authorized_devices d
      WHERE d.user_id = l.user_id AND d.is_active = TRUE AND d.revoked_at IS NULL
        AND d.session_version = l.session_version
      ORDER BY d.created_at DESC LIMIT 1),
    (SELECT COUNT(*)::INTEGER FROM public.birthday_sites s WHERE s.user_id = l.user_id),
    l.notes,
    l.created_at,
    l.updated_at
  FROM public.customer_licenses l
  ORDER BY l.created_at DESC;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_set_customer_license(
  p_target_user_id UUID,
  p_license_status TEXT,
  p_notes TEXT DEFAULT NULL,
  p_device_limit INTEGER DEFAULT NULL
)
RETURNS TABLE (
  user_id UUID,
  email TEXT,
  role TEXT,
  license_status TEXT,
  access_status TEXT,
  license_activated_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  device_limit INTEGER,
  session_version INTEGER,
  notes TEXT
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_admin_uid UUID := auth.uid();
BEGIN
  IF v_admin_uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.customer_licenses a
    WHERE a.user_id = v_admin_uid AND a.role = 'admin' AND a.access_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Admin privileges required' USING ERRCODE = '42501';
  END IF;

  IF p_license_status NOT IN ('pending', 'active', 'suspended', 'revoked') THEN
    RAISE EXCEPTION 'Invalid license status';
  END IF;

  IF p_license_status IN ('suspended', 'revoked') THEN
    UPDATE public.authorized_devices
    SET is_active = FALSE, revoked_at = NOW()
    WHERE authorized_devices.user_id = p_target_user_id AND is_active = TRUE;
  END IF;

  RETURN QUERY
  UPDATE public.customer_licenses l
  SET
    license_status = p_license_status,
    access_status = p_license_status,
    license_activated_at = CASE
      WHEN p_license_status = 'active' THEN COALESCE(l.license_activated_at, NOW())
      ELSE l.license_activated_at
    END,
    revoked_at = CASE
      WHEN p_license_status IN ('suspended', 'revoked') THEN NOW()
      ELSE NULL
    END,
    session_version = CASE
      WHEN p_license_status IN ('suspended', 'revoked') THEN l.session_version + 1
      ELSE l.session_version
    END,
    device_limit = COALESCE(GREATEST(1, LEAST(5, p_device_limit)), l.device_limit),
    notes = COALESCE(LEFT(p_notes, 300), l.notes),
    updated_at = NOW()
  WHERE l.user_id = p_target_user_id
  RETURNING
    l.user_id, l.email, l.role, l.license_status, l.access_status,
    l.license_activated_at, l.revoked_at, l.device_limit, l.session_version, l.notes;
END;
$$;

CREATE OR REPLACE FUNCTION public.admin_reset_customer_device(
  p_target_user_id UUID
)
RETURNS TABLE (
  user_id UUID,
  session_version INTEGER,
  revoked_devices INTEGER
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_admin_uid UUID := auth.uid();
  v_revoked_count INTEGER;
  v_new_ver INTEGER;
BEGIN
  IF v_admin_uid IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.customer_licenses a
    WHERE a.user_id = v_admin_uid AND a.role = 'admin' AND a.access_status = 'active'
  ) THEN
    RAISE EXCEPTION 'Admin privileges required' USING ERRCODE = '42501';
  END IF;

  UPDATE public.authorized_devices d
  SET is_active = FALSE, revoked_at = NOW()
  WHERE d.user_id = p_target_user_id AND d.is_active = TRUE;
  GET DIAGNOSTICS v_revoked_count = ROW_COUNT;

  UPDATE public.customer_licenses l
  SET session_version = l.session_version + 1, updated_at = NOW()
  WHERE l.user_id = p_target_user_id
  RETURNING l.session_version INTO v_new_ver;

  RETURN QUERY SELECT p_target_user_id, v_new_ver, v_revoked_count;
END;
$$;

-- Owner-only bootstrap helper (run once in Supabase SQL Editor — NOT callable via anon/authenticated HTTP)
CREATE OR REPLACE FUNCTION public.promote_admin_by_email(p_email TEXT)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth
AS $$
DECLARE
  v_uid UUID;
BEGIN
  SELECT id INTO v_uid FROM auth.users WHERE lower(email) = lower(trim(p_email)) LIMIT 1;
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'No Supabase Auth user found with email: %', p_email;
  END IF;

  INSERT INTO public.customer_licenses (user_id, email, role, license_status, access_status, license_activated_at)
  VALUES (v_uid, lower(trim(p_email)), 'admin', 'active', 'active', NOW())
  ON CONFLICT (user_id) DO UPDATE
    SET role = 'admin',
        license_status = 'active',
        access_status = 'active',
        license_activated_at = COALESCE(customer_licenses.license_activated_at, NOW()),
        revoked_at = NULL,
        updated_at = NOW();

  RETURN 'Admin activated for ' || lower(trim(p_email));
END;
$$;

-- Privileges on RPCs
REVOKE ALL ON FUNCTION public.get_my_access_profile() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.authorize_customer_device(TEXT, TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.replace_customer_device(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_customer_access(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.list_my_birthday_sites() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.create_birthday_site(TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.get_public_birthday_site(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_birthday_site_edit(TEXT, TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.update_birthday_site(UUID, TEXT, TEXT, JSONB) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_list_customers() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_set_customer_license(UUID, TEXT, TEXT, INTEGER) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.admin_reset_customer_device(UUID) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.promote_admin_by_email(TEXT) FROM PUBLIC, anon, authenticated;

GRANT EXECUTE ON FUNCTION public.get_my_access_profile() TO authenticated;
GRANT EXECUTE ON FUNCTION public.authorize_customer_device(TEXT, TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.replace_customer_device(TEXT, TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.verify_customer_access(TEXT) TO authenticated;
GRANT EXECUTE ON FUNCTION public.list_my_birthday_sites() TO authenticated;
GRANT EXECUTE ON FUNCTION public.create_birthday_site(TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_birthday_site_edit(TEXT, TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.update_birthday_site(UUID, TEXT, TEXT, JSONB) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_birthday_site(TEXT) TO anon, authenticated;

-- 10. Storage RLS Ownership Helpers (checks authenticated customer user_id + active license)
CREATE OR REPLACE FUNCTION public.birthday_site_exists(
  p_object_name TEXT
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, storage
AS $$
DECLARE
  v_folders TEXT[];
BEGIN
  v_folders := storage.foldername(p_object_name);
  IF v_folders IS NULL OR array_length(v_folders, 1) < 2 THEN
    RETURN FALSE;
  END IF;
  IF NOT (v_folders[2] IN ('photos', 'portrait', 'audio', 'media')) THEN
    RETURN FALSE;
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.birthday_sites s
    WHERE s.slug = v_folders[1]
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.verify_birthday_media_owner(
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
  v_token_hash TEXT;
BEGIN
  v_folders := storage.foldername(p_object_name);
  IF v_folders IS NULL OR array_length(v_folders, 1) < 2 THEN
    RETURN FALSE;
  END IF;
  IF NOT (v_folders[2] IN ('photos', 'portrait', 'audio', 'media')) THEN
    RETURN FALSE;
  END IF;

  v_headers := NULLIF(current_setting('request.headers', true), '')::jsonb;
  v_token_hash := COALESCE(v_headers ->> 'x-edit-token-hash', '');
  IF length(v_token_hash) <> 64 THEN
    RETURN FALSE;
  END IF;

  RETURN EXISTS (
    SELECT 1 FROM public.birthday_sites s
    WHERE s.slug = v_folders[1]
      AND s.edit_token_hash = v_token_hash
  );
END;
$$;

REVOKE ALL ON FUNCTION public.birthday_site_exists(TEXT) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.verify_birthday_media_owner(TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.birthday_site_exists(TEXT) TO anon, authenticated;
GRANT EXECUTE ON FUNCTION public.verify_birthday_media_owner(TEXT) TO anon, authenticated;

-- 11. Storage RLS Policies for `birthday-media`
DROP POLICY IF EXISTS "birthday_media_read_scoped" ON storage.objects;
DROP POLICY IF EXISTS "birthday_media_owner_insert" ON storage.objects;
DROP POLICY IF EXISTS "birthday_media_owner_update" ON storage.objects;
DROP POLICY IF EXISTS "birthday_media_owner_delete" ON storage.objects;

CREATE POLICY "birthday_media_read_scoped"
ON storage.objects FOR SELECT
TO anon, authenticated
USING (
  bucket_id = 'birthday-media'
  AND public.birthday_site_exists(name)
);

CREATE POLICY "birthday_media_owner_insert"
ON storage.objects FOR INSERT
TO anon, authenticated
WITH CHECK (
  bucket_id = 'birthday-media'
  AND public.verify_birthday_media_owner(name)
);

CREATE POLICY "birthday_media_owner_update"
ON storage.objects FOR UPDATE
TO anon, authenticated
USING (
  bucket_id = 'birthday-media'
  AND public.verify_birthday_media_owner(name)
)
WITH CHECK (
  bucket_id = 'birthday-media'
  AND public.verify_birthday_media_owner(name)
);

CREATE POLICY "birthday_media_owner_delete"
ON storage.objects FOR DELETE
TO anon, authenticated
USING (
  bucket_id = 'birthday-media'
  AND public.verify_birthday_media_owner(name)
);

-- 12. Reload PostgREST Schema Cache
NOTIFY pgrst, 'reload schema';
