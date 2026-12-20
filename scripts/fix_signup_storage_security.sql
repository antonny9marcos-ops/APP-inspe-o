-- Correção de segurança (20/12/2026): cadastro e storage.
-- Idempotente. Já aplicado em produção.

-- 1) O cargo NUNCA vem de raw_user_meta_data: esse campo é preenchido por
--    quem se cadastra, e permitia criar uma conta já como Admin. Toda conta
--    nasce Cliente; a Edge Function admin-users define o cargo depois.
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  INSERT INTO public.perfis (id, nome, role, avatar_url)
  VALUES (
    new.id,
    COALESCE(new.raw_user_meta_data->>'full_name', 'Novo Usuário'),
    'Cliente',
    'https://picsum.photos/seed/default/100'
  );
  RETURN new;
END;
$$;

-- 2) Só Admin, ou o servidor (service_role), altera cargo e setor.
CREATE OR REPLACE FUNCTION public.prevent_self_role_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() IS DISTINCT FROM 'service_role'
     AND public.my_role() IS DISTINCT FROM 'Admin' THEN
    IF NEW.role IS DISTINCT FROM OLD.role OR NEW.setor IS DISTINCT FROM OLD.setor THEN
      RAISE EXCEPTION 'Apenas administradores podem alterar cargo (role) ou setor.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

-- 3) Funções internas não ficam expostas na API. my_role() continua
--    liberada para authenticated porque as políticas RLS dependem dela.
ALTER FUNCTION public.check_is_admin() SET search_path = public;
REVOKE EXECUTE ON FUNCTION public.check_is_admin() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.handle_new_user() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.prevent_self_role_change() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.rls_auto_enable() FROM PUBLIC, anon, authenticated;
REVOKE EXECUTE ON FUNCTION public.my_role() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.my_role() TO authenticated;

-- 4) Storage: enviar e listar exige login com perfil ativo. O bucket segue
--    público, então as fotos ainda abrem pelo link direto.
DROP POLICY IF EXISTS "Allow anonymous uploads" ON storage.objects;
DROP POLICY IF EXISTS "Allow anonymous read access" ON storage.objects;
DROP POLICY IF EXISTS "evidencias_insert_com_perfil" ON storage.objects;
CREATE POLICY "evidencias_insert_com_perfil" ON storage.objects
  FOR INSERT TO authenticated
  WITH CHECK (bucket_id = 'evidencias' AND public.my_role() IS NOT NULL);
DROP POLICY IF EXISTS "evidencias_select_com_perfil" ON storage.objects;
CREATE POLICY "evidencias_select_com_perfil" ON storage.objects
  FOR SELECT TO authenticated
  USING (bucket_id = 'evidencias' AND public.my_role() IS NOT NULL);
