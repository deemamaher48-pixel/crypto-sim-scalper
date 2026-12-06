DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE roles && ARRAY['public', 'anon']::name[]
      AND concat(qual, ' ', with_check) ~ '(^|[^A-Za-z0-9_.]|public\.)has_role\('
  ) THEN
    RAISE EXCEPTION 'has_role policies must target authenticated before revoking anonymous execution';
  END IF;
END $$;
REVOKE EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.has_role(uuid, public.app_role) TO authenticated, service_role;
DO $$
BEGIN
  IF has_function_privilege('anon', 'public.has_role(uuid, public.app_role)', 'EXECUTE') THEN
    RAISE EXCEPTION 'anonymous execution must be denied';
  END IF;
  IF NOT has_function_privilege('authenticated', 'public.has_role(uuid, public.app_role)', 'EXECUTE')
     OR NOT has_function_privilege('service_role', 'public.has_role(uuid, public.app_role)', 'EXECUTE') THEN
    RAISE EXCEPTION 'authenticated and service execution must remain available';
  END IF;
END $$;