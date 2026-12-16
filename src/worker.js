import { toko } from './toko.js';
import { buildPushPayload } from '@block65/webcrypto-web-push';
const STATUS = ['Baru','Dijemput','Dicuci','Disetrika','Diantar','Selesai'];
const J = (d, s = 200) => new Response(JSON.stringify(d), { status: s, headers: { 'content-type': 'application/json' } });
const rp = n => 'Rp' + Number(n).toLocaleString('id-ID');

const SCHEMA = [
  'create table if not exists settings(k text primary key, v text)',
  "create table if not exists services(id integer primary key autoincrement, name text, price integer, unit text default 'kg', active integer default 1)",
  'create table if not exists orders(code text primary key, name text, phone text, address text, note text, items text, total integer, status text, history text, created integer, fee integer default 0)',
  'create table if not exists push_subs(id integer primary key autoincrement, sub text unique)',
  "create table if not exists users(id integer primary key autoincrement, username text not null unique, password_hash text not null, role text not null check(role in ('owner','admin','cashier')), name text not null, active integer not null default 1, created integer not null)",
  'create table if not exists sessions(token_hash text primary key, user_id integer not null references users(id) on delete cascade, expires integer not null, created integer not null)',
  'create index if not exists idx_sessions_expiry on sessions(expires)',
  'create table if not exists rate_limits(k text primary key, n integer not null, exp integer not null)',
  'create table if not exists expenses(id integer primary key autoincrement, name text not null, amount integer not null, d text not null, created integer not null)'
];
let schemaReady = false;
// Tabel dibuat otomatis saat pertama dipakai: tidak perlu menjalankan SQL manual.
async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map(q => env.DB.prepare(q)));
  try { await env.DB.prepare('alter table orders add column fee integer default 0').run(); } catch (e) {}
  schemaReady = true;
}
const validVapid = v => v && !String(v).startsWith('ISI_') ? v : '';
const geminiKey = env => env.GEMINI_API_KEY || (/^AIza/.test(env.GEMINI_MODEL || '') ? env.GEMINI_MODEL : '');
const geminiModel = env => /^gemini-[\w.\-]+$/.test(env.GEMINI_MODEL || '') ? env.GEMINI_MODEL : 'gemini-2.5-flash';
async function shopData(env) {
  const s = Object.fromEntries((await env.DB.prepare('select k,v from settings').all()).results.map(r => [r.k, r.v]));
  const services = (await env.DB.prepare('select * from services where active=1 order by name').all()).results;
  return { shop: s, services };
}
async function geminiRaw(env, sys, text) {
  const key = geminiKey(env);
  if (!key) return { error: 'GEMINI_API_KEY belum diisi di Cloudflare (Settings > Variables and secrets), lalu Deploy.' };
  // gemini-2.5-flash sudah usang di Google; urutan di bawah memakai model yang masih aktif
  const models = [...new Set([/^gemini-[\w.\-]+$/.test(env.GEMINI_MODEL || '') ? env.GEMINI_MODEL : '', 'gemini-3.5-flash-lite', 'gemini-3.8-flash', 'gemini-2.5-flash-lite'].filter(Boolean))];
  let error = '';
  for (const model of models) {
    try {
      const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-goog-api-key': key },
        body: JSON.stringify({ systemInstruction: { parts: [{ text: sys }] }, contents: [{ role: 'user', parts: [{ text }] }] })
      });
      const d = await r.json().catch(() => ({}));
      const t = (d.candidates?.[0]?.content?.parts || []).map(x => x.text || '').join('').trim();
      if (r.ok && t) return { text: t, model };
      error = `${model}: ${d.error?.message || 'HTTP ' + r.status}`;
      console.error('gemini', error);
      if (r.status === 401 || r.status === 403 || (r.status === 400 && /api key/i.test(error))) break;
    } catch (e) { error = String(e.message || e); }
  }
  return { error };
}
async function gemini(env, sys, text) {
  const r = await geminiRaw(env, sys, text);
  return r.text || 'Maaf, asisten sedang sibuk. Silakan hubungi kami langsung.';
}
async function push(env, title, body) {
  if (!validVapid(env.VAPID_PUBLIC) || !env.VAPID_PRIVATE) return;
  const subs = (await env.DB.prepare('select * from push_subs').all()).results;
  await Promise.all(subs.map(async s => {
    try {
      const sub = JSON.parse(s.sub);
      const pl = await buildPushPayload({ data: JSON.stringify({ title, body }), options: { ttl: 3600 } }, sub,
        { subject: env.VAPID_EMAIL, publicKey: env.VAPID_PUBLIC, privateKey: env.VAPID_PRIVATE });
      const r = await fetch(sub.endpoint, pl);
      if (r.status === 404 || r.status === 410) await env.DB.prepare('delete from push_subs where id=?').bind(s.id).run();
    } catch (e) {}
  }));
}
const shape = o => ({ ...o, items: JSON.parse(o.items), history: JSON.parse(o.history) });
const hex = b => [...new Uint8Array(b)].map(x => x.toString(16).padStart(2,'0')).join('');
async function hash(v) { return hex(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(v))); }
async function passwordHash(password, salt = crypto.getRandomValues(new Uint8Array(16))) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({name:'PBKDF2',salt,iterations:120000,hash:'SHA-256'},key,256);
  return hex(salt) + ':' + hex(bits);
}
async function verifyPassword(password, stored) {
  const [saltHex, expected] = String(stored||'').split(':');
  if (!saltHex || !expected) return false;
  const salt = new Uint8Array(saltHex.match(/.{2}/g).map(x=>parseInt(x,16)));
  const actual = await passwordHash(password, salt);
  return actual === stored;
}
function token() { const b = new Uint8Array(32); crypto.getRandomValues(b); return [...b].map(x=>x.toString(16).padStart(2,'0')).join(''); }
// Pembatas laju berbasis D1 (gagal-terbuka bila tabel belum ada)
async function limited(env, req, name, max, windowMs) {
  try {
    const now = Date.now(), k = name + ':' + (req.headers.get('cf-connecting-ip') || 'x');
    const r = await env.DB.prepare('insert into rate_limits(k,n,exp) values(?,1,?) on conflict(k) do update set n=case when exp<? then 1 else n+1 end, exp=case when exp<? then ? else exp end returning n')
      .bind(k, now + windowMs, now, now, now + windowMs).first();
    return r.n > max;
  } catch (e) { return false; }
}
const TOO_MANY = () => J({ error: 'Terlalu banyak permintaan. Coba lagi beberapa menit lagi.' }, 429);
async function ensureOwner(env) {
  if (!env.ADMIN_PASSWORD) return;
  const row = await env.DB.prepare('select id,password_hash from users where username=?').bind('owner').first();
  // Password owner selalu mengikuti secret ADMIN_PASSWORD
  if (row) { let ok = false; try { ok = await verifyPassword(env.ADMIN_PASSWORD, row.password_hash); } catch (e) {} if (!ok) await env.DB.prepare("update users set password_hash=?, role='owner', active=1 where id=?").bind(await passwordHash(env.ADMIN_PASSWORD), row.id).run(); }
  if (!row) await env.DB.prepare('insert into users(username,password_hash,role,name,active,created) values(?,?,?,?,1,?)').bind('owner', await passwordHash(env.ADMIN_PASSWORD), 'owner', 'Owner', Date.now()).run();
}
async function currentUser(req, env) {
  const bypass = env.BYPASS_LOGIN === 'true' ? { id: 1, username: 'owner', role: 'owner', name: 'Owner', active: 1, bypass: true } : null;
  const raw = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i,'');
  if (!raw) return bypass;
  const row = await env.DB.prepare('select u.id,u.username,u.role,u.name,u.active from sessions s join users u on u.id=s.user_id where s.token_hash=? and s.expires>?').bind(await hash(raw), Date.now()).first();
  return row && row.active ? row : bypass;
}

export default {
  async fetch(req, env, ctx) {
    const p = new URL(req.url).pathname, m = req.method;
    try {
      if (p.startsWith('/api/') && p !== '/api/health') {
        if (!env.DB) return J({ error: 'Database D1 belum terhubung (binding bernama DB)' }, 500);
        await ensureSchema(env);
      }
      if (p.startsWith('/api/toko')) return await toko(req, env, p, m, { J, currentUser, limited, gemini });
      if (p === '/api/health') return J({ ok: true, time: Date.now() });
      if (p === '/api/shop') return J({ ...(await shopData(env)), vapid: validVapid(env.VAPID_PUBLIC) });

      if (p === '/api/auth/login' && m === 'POST') {
        if (await limited(env, req, 'login', 10, 600000)) return TOO_MANY();
        await env.DB.prepare('delete from sessions where expires<?').bind(Date.now()).run().catch(() => {});
        if (!env.ADMIN_PASSWORD) return J({ error: 'Password owner belum diatur. Tambahkan secret ADMIN_PASSWORD di Cloudflare lalu klik Deploy.' }, 500);
        await ensureOwner(env);
        const b = await req.json(), username = String(b.username||'').trim().toLowerCase(), password = String(b.password||'');
        if (!username || !password || password.length > 200) return J({error:'Username dan password wajib diisi'},400);
        const u = await env.DB.prepare('select * from users where username=? and active=1').bind(username).first();
        if (!u || !(await verifyPassword(password, u.password_hash))) return J({error:'Username atau password salah'},401);
        const t = token(), expires = Date.now() + 7*86400000;
        await env.DB.prepare('insert into sessions(token_hash,user_id,expires,created) values(?,?,?,?)').bind(await hash(t),u.id,expires,Date.now()).run();
        return J({token:t, expires, user:{id:u.id,username:u.username,role:u.role,name:u.name}});
      }
      if (p === '/api/auth/me') { const u=await currentUser(req,env); return u?J({user:u}):J({error:'unauthorized'},401); }
      if (p === '/api/auth/logout' && m === 'POST') { const raw=(req.headers.get('authorization')||'').replace(/^Bearer\s+/i,''); if(raw) await env.DB.prepare('delete from sessions where token_hash=?').bind(await hash(raw)).run(); return J({ok:true}); }


      if (p === '/api/order' && m === 'POST') {
        if (await limited(env, req, 'order', 10, 600000)) return TOO_MANY();
        const b = await req.json();
        if (!b.name || !b.phone || !b.address || !b.items?.length) return J({ error: 'Data belum lengkap' }, 400);
        const sv = (await env.DB.prepare('select * from services where active=1').all()).results, items = [];
        for (const i of b.items) { const s = sv.find(x => x.id === i.id); if (s && i.qty > 0) items.push({ name: s.name, price: s.price, unit: s.unit, qty: Math.min(+i.qty, 1000) }); }
        if (!items.length) return J({ error: 'Layanan tidak valid' }, 400);
        const sub = items.reduce((t, i) => t + i.price * i.qty, 0), st = (await shopData(env)).shop,
          fee = (+st.free_min > 0 && sub >= +st.free_min) ? 0 : (+st.ongkir || 0), total = sub + fee, code = Math.random().toString(36).slice(2, 8).toUpperCase();
        await env.DB.prepare('insert into orders(code,name,phone,address,note,items,total,status,history,created,fee) values(?,?,?,?,?,?,?,?,?,?,?)').bind(code, b.name.slice(0, 80), b.phone.slice(0, 20), b.address.slice(0, 300),
          (b.note || '').slice(0, 300), JSON.stringify(items), total, 'Baru', JSON.stringify([{ s: 'Baru', t: Date.now() }]), Date.now(), fee).run();
        ctx.waitUntil(push(env, '🧺 Pesanan baru ' + code, `${b.name} • ${rp(total)}`));
        return J({ code });
      }

      let r = p.match(/^\/api\/order\/(\w+)$/);
      if (r) {
        const o = await env.DB.prepare('select * from orders where code=?').bind(r[1].toUpperCase()).first();
        if (!o) return J({ error: 'Kode tidak ditemukan' }, 404);
        return J({ ...shape(o), phone: undefined, address: undefined });
      }

      if (p === '/api/chat' && m === 'POST') {
        if (await limited(env, req, 'chat', 20, 60000)) return J({ reply: 'Terlalu banyak pertanyaan, coba sebentar lagi ya 🙏' });
        const { message, code } = await req.json();
        if (!message || message.length > 500) return J({ reply: 'Pesan kosong atau terlalu panjang.' });
        const { shop, services } = await shopData(env);
        let ctxo = '';
        if (code) { const o = await env.DB.prepare('select * from orders where code=?').bind(String(code).toUpperCase()).first(); if (o) ctxo = `\nPesanan pelanggan ${o.code}: status "${o.status}", total ${rp(o.total)}, item: ${shape(o).items.map(i => i.qty + ' ' + i.unit + ' ' + i.name).join(', ')}.`; }
        const sys = `Kamu asisten ramah untuk laundry "${shop.name || 'Laundry'}". Jawab singkat dalam Bahasa Indonesia, hanya berdasarkan data berikut. Jika tidak tahu, sarankan menghubungi pemilik${shop.phone ? ' di ' + shop.phone : ''}. Jangan mengarang harga.
Info toko: ${shop.info || '-'}
Daftar layanan: ${services.map(s => `${s.name} ${rp(s.price)}/${s.unit}`).join('; ') || '-'}
Ongkir jemput-antar: ${+shop.ongkir ? rp(shop.ongkir) : 'gratis'}${+shop.free_min > 0 ? ', gratis jika belanja minimal ' + rp(shop.free_min) : ''}.
Urutan proses: ${STATUS.join(' → ')}.${ctxo}`;
        return J({ reply: await gemini(env, sys, message) });
      }

      if (p.startsWith('/api/admin/')) {
        const user = await currentUser(req, env);
        if (!user) return J({ error: 'unauthorized' }, 401);
        const D = env.DB;
        if (p === '/api/admin/users' && m === 'GET') {
          if (user.role !== 'owner') return J({error:'forbidden'},403);
          return J((await D.prepare('select id,username,role,name,active,created from users order by created desc').all()).results);
        }
        if (p === '/api/admin/users' && m === 'POST') {
          if (user.role !== 'owner') return J({error:'forbidden'},403);
          const b=await req.json(), username=String(b.username||'').trim().toLowerCase(), password=String(b.password||''), role=String(b.role||'cashier'), name=String(b.name||'').trim();
          if(!/^[a-z0-9._-]{3,30}$/.test(username)||password.length<8||password.length>200||!name||name.length>80||!['admin','cashier'].includes(role)) return J({error:'Data tidak valid. Username 3-30 karakter, password minimal 8 karakter.'},400);
          try { await D.prepare('insert into users(username,password_hash,role,name,active,created) values(?,?,?,?,1,?)').bind(username,await passwordHash(password),role,name,Date.now()).run(); return J({ok:true}); } catch(e) { const msg=String(e&&e.message||e); console.error(msg); return /UNIQUE|constraint/i.test(msg)&&/UNIQUE/i.test(msg)?J({error:'Username sudah digunakan'},409):J({error:'Gagal membuat akun: '+msg.slice(0,160)},500); }
        }
        let ur=p.match(/^\/api\/admin\/users\/(\d+)\/toggle$/);
        if(ur && m==='POST') { if(user.role!=='owner') return J({error:'forbidden'},403); await D.prepare("update users set active=1-active where id=? and role<>'owner'").bind(ur[1]).run(); await D.prepare('delete from sessions where user_id=?').bind(ur[1]).run(); return J({ok:true}); }
        if (['admin','owner'].includes(user.role) === false && !['/api/admin/orders','/api/admin/order','/api/admin/push'].some(x=>p.startsWith(x))) return J({error:'forbidden'},403);
        if (p === '/api/admin/orders') return J((await D.prepare('select * from orders order by created desc limit 100').all()).results.map(shape));
        if (p === '/api/admin/services') return J((await D.prepare('select * from services order by name').all()).results);
        if (p === '/api/admin/push' && m === 'POST') { await D.prepare('insert or ignore into push_subs(sub) values(?)').bind(JSON.stringify(await req.json())).run(); return J({ ok: 1 }); }
        if (p === '/api/admin/ai-test' && m === 'POST') {
          if (user.role === 'cashier') return J({ error: 'forbidden' }, 403);
          const r = await geminiRaw(env, 'Jawab satu kalimat pendek dalam Bahasa Indonesia.', 'Katakan halo.');
          return J(r.text ? { ok: true, model: r.model, reply: r.text } : { ok: false, error: r.error });
        }
        if (p === '/api/admin/expenses') {
          if (user.role === 'cashier') return J({ error: 'forbidden' }, 403);
          if (m === 'GET') return J((await D.prepare('select id,name,amount,d from expenses order by created desc limit 300').all()).results);
          if (m === 'POST') {
            const b = await req.json(), name = String(b.name || '').trim().slice(0, 120), amount = Math.round(+b.amount);
            if (!name || !(amount > 0)) return J({ error: 'Isi keterangan dan nominal pengeluaran' }, 400);
            const d = new Date(Date.now() + 7 * 36e5).toISOString().slice(0, 10);
            await D.prepare('insert into expenses(name,amount,d,created) values(?,?,?,?)').bind(name, amount, d, Date.now()).run();
            return J({ ok: true });
          }
        }
        const ex = p.match(/^\/api\/admin\/expenses\/(\d+)\/delete$/);
        if (ex && m === 'POST') { if (user.role === 'cashier') return J({ error: 'forbidden' }, 403); await D.prepare('delete from expenses where id=?').bind(+ex[1]).run(); return J({ ok: true }); }
        if (p === '/api/admin/report') { if(user.role==='cashier') return J({error:'forbidden'},403); return J((await D.prepare("select strftime('%Y-%m-%d',created/1000,'unixepoch','+7 hours') d,count(*) n,sum(case when status='Selesai' then total else 0 end) done,sum(total) t from orders group by d order by d desc limit 30").all()).results); }
        if (p === '/api/admin/shop' && m === 'POST') { if(user.role!=='owner') return J({error:'forbidden'},403);
          const b = await req.json();
          for (const k of ['name', 'tagline', 'color', 'logo', 'phone', 'info', 'ongkir', 'free_min']) if (k in b) await D.prepare('insert or replace into settings values(?,?)').bind(k, String(b[k]).slice(0, 200000)).run();
          return J({ ok: 1 });
        }
        if (p === '/api/admin/service' && m === 'POST') { if(user.role!=='owner') return J({error:'forbidden'},403); const b = await req.json(); if (!String(b.name || '').trim() || !(+b.price >= 0)) return J({ error: 'Nama dan harga layanan tidak valid' }, 400); await D.prepare('insert into services(name,price,unit) values(?,?,?)').bind(b.name, +b.price, b.unit || 'kg').run(); return J({ ok: 1 }); }
        r = p.match(/^\/api\/admin\/service\/(\d+)$/);
        if (r) { if(user.role!=='owner') return J({error:'forbidden'},403); if (m === 'DELETE') await D.prepare('delete from services where id=?').bind(r[1]).run(); else await D.prepare('update services set active=1-active where id=?').bind(r[1]).run(); return J({ ok: 1 }); }
        r = p.match(/^\/api\/admin\/order\/(\w+)\/(status|ai|delete)$/);
        if (r) {
          const o = await D.prepare('select * from orders where code=?').bind(r[1]).first(); if (!o) return J({ error: 'x' }, 404);
          if (r[2] === 'delete') { if(user.role!=='owner') return J({error:'forbidden'},403); await D.prepare('delete from orders where code=?').bind(r[1]).run(); return J({ ok: 1 }); }
          if (r[2] === 'status') {
            const { status } = await req.json(); if (!STATUS.includes(status)) return J({ error: 'x' }, 400);
            const event = JSON.stringify({ s: status, t: Date.now() });
            await D.prepare("update orders set status=?,history=json_insert(history,'$[#]',json(?)) where code=?").bind(status, event, r[1]).run(); return J({ ok: 1 });
          }
          const sh = (await shopData(env)).shop;
          return J({ text: await gemini(env, 'Kamu admin laundry. Tulis 1 pesan WhatsApp singkat, ramah, bahasa Indonesia, tanpa tanda kutip.',
            `Laundry: ${sh.name}. Pelanggan: ${o.name}. Kode: ${o.code}. Status sekarang: ${o.status}. Total: ${rp(o.total)}. Beri kabar status ini, dan bila status "Diantar" atau "Selesai" ingatkan pembayaran.`) });
        }
      }
      return J({ error: 'not found' }, 404);
    } catch (e) {
      if (e instanceof SyntaxError) return J({ error: 'Permintaan tidak valid' }, 400);
      console.error(e);
      return J({ error: 'Terjadi kesalahan server' }, 500);
    }
  }
};
