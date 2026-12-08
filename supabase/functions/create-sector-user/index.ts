const headers = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, apikey, x-client-info, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Content-Type': 'application/json',
};
const url = Deno.env.get('SUPABASE_URL') ?? '';
const publicKey = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const serviceKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';

function respond(status: number, message?: string) {
  return Response.json(message ? { message } : { ok: true }, { status, headers });
}

Deno.serve(async (request) => {
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers });
  if (request.method !== 'POST') return respond(405, 'Método inválido.');
  if (!url || !publicKey || !serviceKey) return respond(503, 'Serviço não configurado.');

  const authorization = request.headers.get('authorization');
  if (!authorization?.startsWith('Bearer ')) return respond(401, 'Entre novamente.');
  const userHeaders = { apikey: publicKey, authorization, 'Content-Type': 'application/json' };
  const serviceHeaders = {
    apikey: serviceKey, authorization: `Bearer ${serviceKey}`, 'Content-Type': 'application/json',
  };

  try {
    const userResponse = await fetch(`${url}/auth/v1/user`, { headers: userHeaders });
    if (!userResponse.ok) return respond(401, 'Sessão inválida.');
    const caller = await userResponse.json();
    const profileResponse = await fetch(`${url}/rest/v1/rpc/monster_profile`, {
      method: 'POST', headers: userHeaders, body: '{}',
    });
    if (!profileResponse.ok) return respond(503, 'Não foi possível conferir a permissão.');
    const [profile] = await profileResponse.json();
    if (profile?.id !== caller.id || profile.is_admin !== true) {
      return respond(403, 'Somente administradores podem criar contas.');
    }

    const payload = await request.text();
    if (payload.length > 4096) return respond(413, 'Dados muito longos.');
    let input;
    try { input = JSON.parse(payload); } catch { return respond(400, 'Dados inválidos.'); }
    const name = typeof input?.name === 'string' ? input.name.trim() : '';
    const email = typeof input?.email === 'string' ? input.email.trim().toLowerCase() : '';
    const password = input?.password;
    if (!name || name.length > 70 || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
        || typeof password !== 'string' || password.length < 8 || new TextEncoder().encode(password).length > 72) {
      return respond(400, 'Informe nome, e-mail válido e uma senha de 8 a 72 bytes.');
    }

    const created = await fetch(`${url}/auth/v1/admin/users`, {
      method: 'POST', headers: serviceHeaders, body: JSON.stringify({ email, password, email_confirm: true }),
    });
    if (!created.ok) {
      const error = await created.json().catch(() => ({}));
      if (['email_exists', 'user_already_exists'].includes(error.error_code ?? error.code)) {
        return respond(409, 'Já existe uma conta com esse e-mail.');
      }
      return respond(400, 'O Supabase recusou a criação da conta. Confira os dados e a senha.');
    }
    const member = await created.json();
    if (typeof member.id !== 'string') return respond(502, 'Não foi possível confirmar a conta criada.');
    try {
      const registration = await fetch(`${url}/rest/v1/sector_members`, {
        method: 'POST', headers: serviceHeaders,
        body: JSON.stringify({ id: member.id, name, active: true, is_admin: false }),
      });
      if (registration.ok) return respond(201);
    } catch {
      // Confirm the membership before compensating for an uncertain database response.
    }
    const check = await fetch(`${url}/rest/v1/sector_members?select=id&id=eq.${encodeURIComponent(member.id)}`,
      { headers: serviceHeaders });
    if (check.ok) {
      if ((await check.json()).some((row: { id: string }) => row.id === member.id)) return respond(201);
      await fetch(`${url}/auth/v1/admin/users/${encodeURIComponent(member.id)}`, {
        method: 'DELETE', headers: serviceHeaders,
      });
    }
    return respond(502, 'Não foi possível liberar a conta no setor. Confira Authentication → Users.');
  } catch {
    return respond(502, 'O serviço de contas está indisponível. Tente novamente.');
  }
});
