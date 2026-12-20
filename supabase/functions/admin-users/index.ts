// Edge Function: admin-users
//
// Cria e exclui contas de login. Roda no servidor porque exige a
// service_role, que nunca pode ir para o navegador. Só atende quem tem
// role = 'Admin' em `perfis`. Com isso o cadastro público do Supabase
// ("Allow new users to sign up") deve ficar SEMPRE desativado.
//
// Deploy: supabase functions deploy admin-users

import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const ROLES = ["Admin", "Inspetor", "Cliente"];

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
}

const text = (v: unknown) => (typeof v === "string" ? v.trim() : "");

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return json({ error: "Método não permitido." }, 405);

  const token = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (!token) return json({ error: "Não autenticado." }, 401);

  const admin = createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    { auth: { persistSession: false, autoRefreshToken: false } },
  );

  const { data: { user: caller }, error: authError } = await admin.auth.getUser(token);
  if (authError || !caller) return json({ error: "Não autenticado." }, 401);

  const { data: profile } = await admin
    .from("perfis").select("role").eq("id", caller.id).maybeSingle();
  if (profile?.role !== "Admin") {
    return json({ error: "Apenas administradores podem gerenciar usuários." }, 403);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return json({ error: "Corpo inválido." }, 400);
  }

  if (body?.action === "create") {
    const nome = text(body.nome);
    const email = text(body.email);
    const password = typeof body.password === "string" ? body.password : "";
    const role = text(body.role);
    const setor = role === "Inspetor" ? text(body.setor) || null : null;

    if (!nome || !email) return json({ error: "Nome e e-mail são obrigatórios." }, 400);
    if (password.length < 6) return json({ error: "A senha deve ter pelo menos 6 caracteres." }, 400);
    if (!ROLES.includes(role)) return json({ error: "Nível de acesso inválido." }, 400);

    const { data, error } = await admin.auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: { full_name: nome },
    });
    if (error || !data.user) {
      const exists = error?.code === "email_exists";
      return json({
        error: exists
          ? `O e-mail "${email}" já está cadastrado no sistema.`
          : error?.message ?? "Não foi possível criar o usuário.",
      }, exists ? 409 : 400);
    }

    // O trigger já criou o perfil como Cliente; aqui entra o cargo real.
    const { error: profileError } = await admin.from("perfis").upsert({
      id: data.user.id, nome, role, setor, cargo: role,
    }, { onConflict: "id" });
    if (profileError) {
      await admin.auth.admin.deleteUser(data.user.id);
      return json({ error: "Erro ao criar o perfil: " + profileError.message }, 500);
    }
    return json({ id: data.user.id });
  }

  if (body?.action === "delete") {
    const id = text(body.id);
    if (!id) return json({ error: "Usuário não informado." }, 400);
    if (id === caller.id) return json({ error: "Você não pode remover a própria conta." }, 400);

    // Apaga o login; o perfil e as notificações caem junto (ON DELETE CASCADE).
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  return json({ error: "Ação inválida." }, 400);
});
