export const timezone = 'America/Sao_Paulo';
const monthFormat = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit' });

export function monthKey(date = new Date()) {
  const parts = monthFormat.formatToParts(date);
  const value = type => parts.find(part => part.type === type).value;
  return `${value('year')}-${value('month')}`;
}

export function monthTitle(month) {
  return new Intl.DateTimeFormat('pt-BR', { year: 'numeric', month: 'long', timeZone: 'UTC' })
    .format(new Date(`${month}-01T12:00:00Z`));
}

export async function annualLeaderboard(store, year, current) {
  const monthCount = year === current.slice(0, 4) ? Number(current.slice(5)) : 12;
  const months = Array.from({ length: monthCount }, (_, index) => `${year}-${String(index + 1).padStart(2, '0')}`);
  const reports = await Promise.all(months.map((month, index) => store.leaderboard(month, index === monthCount - 1)));
  const people = new Map();
  for (const rows of reports) {
    for (const row of rows) {
      const previous = people.get(row.id);
      people.set(row.id, { ...row, total: (previous?.total ?? 0) + Number(row.total) });
    }
  }
  return [...people.values()];
}

function previousMonth(key) {
  const [year, month] = key.split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
}

export function todayKey() {
  const now = new Date();
  const day = new Intl.DateTimeFormat('en-GB', { timeZone: timezone, day: '2-digit' }).format(now);
  return `${monthKey(now)}-${day}`;
}

function tally(rows, field) {
  const counts = new Map();
  for (const row of rows) {
    const key = row[field];
    if (key) counts.set(key, (counts.get(key) || 0) + 1);
  }
  return Array.from(counts, ([key, total]) => ({ [field]: key, total }));
}

const demoPeople = [
  { id: 'demo-1', name: 'Rafa Lima' },
  { id: 'demo-2', name: 'Bia Santos' },
  { id: 'demo-3', name: 'Guilherme Costa' },
  { id: 'demo-4', name: 'Nanda Reis' },
  { id: 'demo-5', name: 'Caio Melo' },
];
export const demoLogin = { email: 'demo@monster.app', password: 'Monster123' };
const demoStorage = 'contador-monster:demo:v1';
const demoUser = demoPeople[2];

function demoRecords() {
  const saved = localStorage.getItem(demoStorage);
  if (saved) return JSON.parse(saved);
  const month = monthKey();
  const rows = [
    [month, [12, 9, 6, 4, 2]],
    [previousMonth(month), [7, 13, 4, 8, 2]],
  ].flatMap(([period, counts]) => counts.flatMap((count, index) =>
    Array.from({ length: count }, (_, number) => ({
      id: `seed-${period}-${index}-${number}`,
      userId: demoPeople[index].id,
      month: period,
      variant: ['mango-loco', 'ultra-white', 'pipeline', 'original'][ (index + number) % 4 ],
      day: period === month
        ? `${period}-${String(1 + (number * 3 + index) % Number(todayKey().slice(-2))).padStart(2, '0')}`
        : `${period}-${String(1 + (number * 3 + index) % 28).padStart(2, '0')}`,
    }))));
  localStorage.setItem(demoStorage, JSON.stringify(rows));
  return rows;
}

export function demoStore() {
  let signedIn = false;
  function requireLogin() {
    if (!signedIn) throw Object.assign(new Error('Entre para continuar.'), { code: '42501' });
  }

  return {
    user: () => signedIn ? demoUser : null,
    async signIn(email, password) {
      if (email.toLowerCase() !== demoLogin.email || password !== demoLogin.password) {
        throw new Error('Credenciais de demonstração incorretas.');
      }
      signedIn = true;
      return demoUser;
    },
    async signOut() { signedIn = false; },
    async leaderboard(month) {
      requireLogin();
      const want = month || monthKey();
      const records = demoRecords().filter(row => row.month === want);
      return demoPeople.map(person => ({
        ...person, total: records.filter(row => row.userId === person.id).length,
      }));
    },
    async dailyRecords(day) {
      requireLogin();
      const records = demoRecords().filter(row => row.day === day);
      return demoPeople.flatMap(person => tally(records.filter(row => row.userId === person.id), 'variant')
        .map(row => ({ ...row, member_id: person.id, name: person.name })));
    },
    async metrics(month) {
      requireLogin();
      const all = demoRecords();
      const rows = all.filter(row => row.month === month);
      const prior = previousMonth(month);
      const today = todayKey();
      const priorRows = all.filter(row => row.month === prior);
      const comparable = month !== monthKey() || priorRows.every(row => row.day);
      const previous = comparable ? priorRows.filter(row =>
        month !== monthKey() || row.day.slice(-2) <= today.slice(-2)).length : null;
      return {
        total: rows.length,
        people: new Set(rows.map(row => row.userId)).size,
        days: tally(rows, 'day'),
        flavors: tally(rows, 'variant'),
        previous,
      };
    },
    async save(id, variant) {
      requireLogin();
      const append = () => {
        requireLogin();
        const records = demoRecords();
        if (records.some(row => row.id === id)) return;
        records.push({ id, userId: demoUser.id, month: monthKey(), day: todayKey(), variant });
        localStorage.setItem(demoStorage, JSON.stringify(records));
      };
      if (navigator.locks) await navigator.locks.request(demoStorage, append);
      else append();
    },
  };
}

export async function cloudStore(config) {
  const { createClient } = await new Promise((resolve, reject) => {
    const script = document.createElement('script');
    script.src = new URL('./vendor/supabase/supabase.js', import.meta.url).href;
    script.onload = () => resolve(window.supabase);
    script.onerror = reject;
    document.head.append(script);
  });
  const client = createClient(config.supabaseUrl, config.supabaseKey);

  async function getProfile(user) {
    if (!user) return null;
    const profile = await client.rpc('monster_profile').maybeSingle();
    if (!profile.error) return profile.data && { ...profile.data, email: user.email, accountReady: true };
    if (profile.error.code !== 'PGRST202') throw profile.error;
    const { data, error } = await client.from('sector_members').select('id,name')
      .eq('id', user.id).eq('active', true).maybeSingle();
    if (error) throw error;
    return data && { ...data, email: user.email };
  }

  return {
    async changePassword(email, current, password) {
      const check = createClient(config.supabaseUrl, config.supabaseKey, {
        auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false, storageKey: 'monster-password-check' },
      });
      const { error: verifyError } = await check.auth.signInWithPassword({ email, password: current });
      if (verifyError) throw new Error(verifyError.code === 'invalid_credentials'
        ? 'Senha atual incorreta.' : 'Não foi possível verificar sua senha atual.');
      const { error } = await check.auth.updateUser({ password });
      await check.auth.signOut({ scope: 'local' }).catch(() => {});
      if (error) throw new Error('O Supabase recusou a nova senha. Verifique os requisitos ou tente novamente.');
    },
    async saveAvatar(image) {
      const { error } = await client.rpc('monster_set_avatar', { image });
      if (error) throw new Error('Não foi possível salvar a foto.');
    },
    async createMember(details) {
      const { error } = await client.functions.invoke('create-sector-user', { body: details });
      if (error) {
        const response = error.context instanceof Response ? await error.context.json().catch(() => null) : null;
        throw new Error(response?.message || 'Não foi possível criar a conta. Confira a função no Supabase.');
      }
    },
    onSignOut(callback) {
      client.auth.onAuthStateChange(event => {
        if (event === 'SIGNED_OUT') callback();
      });
    },
    async user() {
      // Get the persisted session first to avoid showing an error on a fresh visit.
      const { data, error } = await client.auth.getSession();
      if (error) throw error;
      return getProfile(data.session?.user);
    },
    async signIn(email, password) {
      const { data, error } = await client.auth.signInWithPassword({ email, password });
      if (error) {
        if (error.code === 'invalid_credentials') throw new Error('E-mail ou senha incorretos.');
        throw new Error('Não foi possível entrar. Verifique sua conexão e tente novamente.');
      }
      const profile = await getProfile(data.user);
      if (!profile) {
        await client.auth.signOut({ scope: 'local' });
        throw new Error('Esta conta precisa ser liberada pelo responsável do setor.');
      }
      return profile;
    },
    async signOut() {
      const { error } = await client.auth.signOut({ scope: 'local' });
      if (error) throw error;
    },
    async leaderboard(month, withAvatars = true) {
      const params = { period: month ? `${month}-01` : null };
      if (withAvatars) {
        const { data, error } = await client.rpc('monster_leaderboard_with_avatars', params);
        if (!error) return data;
        if (error.code !== 'PGRST202') throw error;
      }
      const { data, error } = await client.rpc('monster_leaderboard', params);
      if (error) throw error;
      return data;
    },
    async dailyRecords(day) {
      const { data, error } = await client.rpc('monster_daily_records', { selected_day: day });
      if (error) throw error;
      return data;
    },
    async adminDailyEntries(day, member) {
      const { data, error } = await client.rpc('monster_admin_daily_entries', { selected_day: day, selected_member: member });
      if (error) throw error;
      return data;
    },
    async changeRecord(record, replacement) {
      const { error } = await client.rpc('monster_admin_change_record', {
        target_id: record.id, expected_variant: record.variant, replacement,
      });
      if (error) throw error;
    },
    async metrics(month) {
      const { data, error } = await client.rpc('monster_metrics', { period: `${month}-01` });
      if (error) throw error;
      return data;
    },
    async save(id, variant) {
      const { error } = await client.rpc('monster_record', { record_id: id, variant_id: variant });
      if (error) throw error;
    },
  };
}
