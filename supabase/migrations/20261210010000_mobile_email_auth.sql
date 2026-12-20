-- Apply after secure-data-access.sql, before deploying the email-auth API.
-- Existing accounts keep access. New registrations are created only after verification.
BEGIN;

ALTER TABLE public.users
  ADD COLUMN IF NOT EXISTS email_verified_at timestamptz,
  ADD COLUMN IF NOT EXISTS session_version integer NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS public.auth_email_codes (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('registration', 'password_reset')),
  code_hash text NOT NULL,
  user_id integer REFERENCES public.users(id) ON DELETE CASCADE,
  registration jsonb,
  attempts integer NOT NULL DEFAULT 0,
  sends integer NOT NULL DEFAULT 1,
  window_started_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '10 minutes',
  delivered boolean NOT NULL DEFAULT false,
  consumed_at timestamptz,
  UNIQUE (email, purpose)
);
ALTER TABLE public.auth_email_codes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.auth_email_codes FROM PUBLIC, anon, authenticated;
GRANT SELECT, UPDATE ON public.auth_email_codes TO service_role;

-- These RPCs serialize resends and verification across all server instances.
CREATE OR REPLACE FUNCTION public.request_auth_email_code(
  p_id uuid, p_email text, p_purpose text, p_code_hash text,
  p_registration jsonb DEFAULT NULL, p_user_id integer DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE previous public.auth_email_codes%ROWTYPE; issued public.auth_email_codes%ROWTYPE;
BEGIN
  IF p_purpose NOT IN ('registration', 'password_reset') OR p_email <> lower(btrim(p_email))
    OR length(p_email) > 254 OR p_code_hash !~ '^[a-f0-9]{64}$' THEN
    RAISE EXCEPTION 'Invalid email challenge';
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_email || ':' || p_purpose, 0));
  -- Expired profile details and password hashes need not accumulate indefinitely.
  DELETE FROM public.auth_email_codes WHERE expires_at < now() - interval '1 day';
  SELECT * INTO previous FROM public.auth_email_codes WHERE email = p_email AND purpose = p_purpose FOR UPDATE;
  IF FOUND AND previous.sent_at > now() - interval '60 seconds' THEN
    RETURN jsonb_build_object('error', 'rate_limited', 'retry_after', greatest(1, ceil(extract(epoch FROM previous.sent_at + interval '60 seconds' - now()))));
  END IF;
  IF previous.window_started_at > now() - interval '1 hour' AND previous.sends >= 5 THEN
    RETURN jsonb_build_object('error', 'rate_limited', 'retry_after', greatest(1, ceil(extract(epoch FROM previous.window_started_at + interval '1 hour' - now()))));
  END IF;
  INSERT INTO public.auth_email_codes(id,email,purpose,code_hash,registration,user_id)
    VALUES(p_id,p_email,p_purpose,p_code_hash,p_registration,p_user_id)
  ON CONFLICT (email,purpose) DO UPDATE SET
    id = excluded.id, code_hash = excluded.code_hash, registration = excluded.registration,
    user_id = excluded.user_id, attempts = 0, delivered = false, consumed_at = NULL,
    sent_at = now(), expires_at = now() + interval '10 minutes',
    sends = CASE WHEN previous.window_started_at > now() - interval '1 hour' THEN previous.sends + 1 ELSE 1 END,
    window_started_at = CASE WHEN previous.window_started_at > now() - interval '1 hour' THEN previous.window_started_at ELSE now() END
  RETURNING * INTO issued;
  RETURN jsonb_build_object('challenge_id', issued.id, 'expires_at', issued.expires_at,
    'resend_at', issued.sent_at + interval '60 seconds');
END;
$$;

CREATE OR REPLACE FUNCTION public.consume_auth_email_code(
  p_id uuid, p_purpose text, p_code_hash text, p_password_hash text DEFAULT NULL
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE challenge public.auth_email_codes%ROWTYPE; account public.users%ROWTYPE;
BEGIN
  SELECT * INTO challenge FROM public.auth_email_codes WHERE id = p_id AND purpose = p_purpose FOR UPDATE;
  IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invalid_code'); END IF;
  IF challenge.consumed_at IS NOT NULL OR challenge.expires_at <= now() OR NOT challenge.delivered OR challenge.attempts >= 5 THEN
    RETURN jsonb_build_object('error', 'invalid_code');
  END IF;
  IF challenge.code_hash <> p_code_hash THEN
    UPDATE public.auth_email_codes SET attempts = attempts + 1 WHERE id = p_id;
    RETURN jsonb_build_object('error', 'invalid_code');
  END IF;
  IF p_purpose = 'registration' THEN
    IF challenge.registration IS NULL THEN RETURN jsonb_build_object('error', 'invalid_code'); END IF;
    BEGIN
      INSERT INTO public.users(name,email,password,student_id,department,phone,gender,google_subject,role,status,email_verified_at)
      VALUES(challenge.registration->>'name', challenge.email, challenge.registration->>'password',
        challenge.registration->>'student_id', challenge.registration->>'department', challenge.registration->>'phone',
        challenge.registration->>'gender', challenge.registration->>'google_subject', 'student', 'active', now()) RETURNING * INTO account;
    EXCEPTION WHEN unique_violation THEN
      UPDATE public.auth_email_codes SET consumed_at = now(), registration = NULL WHERE id = p_id;
      RETURN jsonb_build_object('error', 'account_exists');
    END;
    INSERT INTO public.activity_logs(action,details,user_name,role,timestamp)
      VALUES('register','School account registered and email verified.',account.name,account.role,now());
  ELSIF p_purpose = 'password_reset' THEN
    IF p_password_hash IS NULL OR p_password_hash !~ '^\$2[aby]\$' THEN RAISE EXCEPTION 'A hashed password is required'; END IF;
    UPDATE public.users SET password = p_password_hash, session_version = session_version + 1,
      email_verified_at = coalesce(email_verified_at, now())
      WHERE id = challenge.user_id AND email = challenge.email AND role = 'student' AND status = 'active' RETURNING * INTO account;
    IF NOT FOUND THEN RETURN jsonb_build_object('error', 'invalid_code'); END IF;
    INSERT INTO public.activity_logs(action,details,user_name,role,timestamp)
      VALUES('password_reset','Application password reset through email verification. Previous sessions revoked.',account.name,account.role,now());
  ELSE
    RETURN jsonb_build_object('error', 'invalid_code');
  END IF;
  UPDATE public.auth_email_codes SET consumed_at = now(), registration = NULL WHERE id = p_id;
  -- Passwords never leave the RPC. Only the trusted API receives Google identity.
  RETURN jsonb_build_object('user', to_jsonb(account) - 'password' - 'google_subject', 'google_subject', CASE WHEN p_purpose = 'registration' THEN account.google_subject ELSE NULL END);
END;
$$;

REVOKE ALL ON FUNCTION public.request_auth_email_code(uuid,text,text,text,jsonb,integer) FROM PUBLIC, anon, authenticated;
REVOKE ALL ON FUNCTION public.consume_auth_email_code(uuid,text,text,text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.request_auth_email_code(uuid,text,text,text,jsonb,integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.consume_auth_email_code(uuid,text,text,text) TO service_role;
NOTIFY pgrst, 'reload schema';
COMMIT;
