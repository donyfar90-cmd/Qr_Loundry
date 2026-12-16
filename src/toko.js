const T = [
  'create table if not exists shop_products(id integer primary key autoincrement,name text not null,cat text,price integer not null,cost integer default 0,stock integer not null default 0 check(stock>=0),barcode text,img text,active integer default 1)',
  'create table if not exists shop_orders(code text primary key,src text,name text,phone text,address text,items text,total integer,ongkir integer,courier text,pay text,status text,created integer)',
  'create table if not exists shop_img(id text primary key,data text)'
];
const DEF = { name: 'Loundry & online Shope', color: '#ee5a1f', logo: '', side: '', banners: [], cats: ['Sembako', 'Jajanan', 'Mainan', 'Lainnya'].map(n => ({ n })), pays: [{ n: 'Bayar di tempat (COD)' }, { n: 'QRIS', info: 'Scan lalu kirim bukti bayar' }], ships: [{ n: 'Antar toko', fee: 5000 }, { n: 'Ambil di toko', fee: 0 }] };
let ready;
export async function toko(req, env, p, m, { J, currentUser, limited, gemini }) {
  const D = env.DB, q = (s, ...a) => D.prepare(s).bind(...a);
  if (!ready) { await D.batch(T.map(s => q(s))); ready = true; }
  const cfg = async () => ({ ...DEF, ...JSON.parse((await q("select v from settings where k='toko'").first())?.v || '{}') });
  const rows = async s => (await q(s).all()).results;
  let r;
  if ((r = p.match(/^\/api\/toko\/img\/([\w-]+)$/))) {
    const i = await q('select data from shop_img where id=?', r[1]).first();
    const x = i && i.data.match(/^data:(image\/(?:jpeg|png|webp));base64,(.+)$/);
    if (!x) return J({ error: 'x' }, 404);
    return new Response(Uint8Array.from(atob(x[2]), c => c.charCodeAt(0)), { headers: { 'content-type': x[1], 'cache-control': 'public,max-age=31536000' } });
  }
  if (p === '/api/toko') return J({ cfg: await cfg(), products: await rows('select id,name,cat,price,stock,img from shop_products where active=1 order by name') });
  if ((r = p.match(/^\/api\/toko\/order\/(\w+)$/))) return J(await q('select code,status,total from shop_orders where code=?', r[1].toUpperCase()).first() || { error: 'Kode tidak ditemukan' });

  // pos=true: penjualan langsung di kasir
  const sell = async (b, pos) => {
    const c = await cfg(), items = [], want = {};
    for (const i of b.items || []) { const n = Math.floor(+i.qty); if (n > 0 && n <= 1000) want[+i.id] = (want[+i.id] || 0) + n; }
    for (const [id, qty] of Object.entries(want)) {
      const x = await q('select * from shop_products where id=? and active=1', +id).first();
      if (!x || x.stock < qty) return J({ error: 'Stok tidak cukup: ' + (x?.name || id) }, 400);
      items.push({ id: x.id, name: x.name, price: x.price, cost: x.cost, qty });
    }
    if (!items.length) return J({ error: 'Keranjang kosong' }, 400);
    const ship = pos ? null : c.ships.find(s => s.n === b.courier);
    if (!pos && (!ship || !b.name || !b.phone || !b.address)) return J({ error: 'Lengkapi nama, WhatsApp, alamat, dan pengiriman' }, 400);
    const ongkir = +ship?.fee || 0, total = ongkir + items.reduce((t, i) => t + i.price * i.qty, 0);
    const code = crypto.randomUUID().slice(0, 8).toUpperCase(), s = v => String(v || '').slice(0, 300);
    try {
      await D.batch([...items.map(i => q('update shop_products set stock=stock-? where id=?', i.qty, i.id)),
        q('insert into shop_orders values(?,?,?,?,?,?,?,?,?,?,?,?)', code, pos ? 'kasir' : 'online', s(b.name), s(b.phone), s(b.address), JSON.stringify(items), total, ongkir, s(ship?.n), s(b.pay || 'Tunai'), pos ? 'Selesai' : 'Baru', Date.now())]);
    } catch (e) { return J({ error: 'Stok berubah, coba lagi' }, 409); }
    return J({ code, total });
  };
  if (p === '/api/toko/order' && m === 'POST') {
    if (await limited(env, req, 'toko', 10, 600000)) return J({ error: 'Terlalu banyak pesanan, coba lagi nanti' }, 429);
    return sell(await req.json(), false);
  }

  if (p === '/api/toko/chat' && m === 'POST') {
    if (await limited(env, req, 'chat', 20, 60000)) return J({ reply: 'Coba sebentar lagi ya.' });
    const msg = String((await req.json()).message || '').trim();
    if (!msg || msg.length > 500) return J({ reply: 'Pesan kosong atau terlalu panjang.' });
    const c = await cfg(), list = await rows('select name,cat,price,stock from shop_products where active=1 limit 300');
    return J({ reply: await gemini(env, `Kamu asisten ramah toko "${c.name}". Jawab singkat dalam Bahasa Indonesia hanya dari data ini, jangan mengarang. Jika tidak tahu, sarankan menghubungi toko.
Produk (nama|kategori|harga Rp|stok): ${list.map(x => [x.name, x.cat, x.price, x.stock].join('|')).join('; ') || '-'}
Pembayaran: ${c.pays.map(x => x.n + (x.info ? ' (' + x.info + ')' : '')).join(', ')}
Pengiriman: ${c.ships.map(x => x.n + ' Rp' + (+x.fee || 0)).join(', ')}`, msg) });
  }

  const u = await currentUser(req, env);
  if (!u) return J({ error: 'unauthorized' }, 401);
  const boss = u.role !== 'cashier';
  if (p === '/api/toko/admin') return J({ role: u.role, cfg: await cfg(), products: await rows('select * from shop_products where active=1 order by name'), orders: (await rows('select * from shop_orders order by created desc limit 200')).map(o => ({ ...o, items: JSON.parse(o.items) })) });
  if (m !== 'POST') return J({ error: 'not found' }, 404);
  const b = await req.json();
  if (p === '/api/toko/pos') return sell(b, true);
  if (p === '/api/toko/status') {
    if (!['Diproses', 'Dikirim', 'Selesai', 'Batal'].includes(b.status)) return J({ error: 'x' }, 400);
    const o = await q('select items from shop_orders where code=?', b.code).first();
    if (!o) return J({ error: 'x' }, 404);
    const back = b.status === 'Batal' ? JSON.parse(o.items).map(i => q("update shop_products set stock=stock+? where id=? and exists(select 1 from shop_orders where code=? and status<>'Batal')", i.qty, i.id, b.code)) : [];
    await D.batch([...back, q("update shop_orders set status=? where code=? and status<>'Batal'", b.status, b.code)]);
    return J({ ok: 1 });
  }
  if (!boss) return J({ error: 'Khusus owner/admin' }, 403);
  if (p === '/api/toko/upload') {
    if (!/^data:image\/(jpeg|png|webp);base64,/.test(b.data) || b.data.length > 400000) return J({ error: 'Gambar tidak valid atau terlalu besar' }, 400);
    const id = crypto.randomUUID();
    await q('insert into shop_img values(?,?)', id, b.data).run();
    return J({ url: '/api/toko/img/' + id });
  }
  if (p === '/api/toko/product') {
    if (b.del) await q('update shop_products set active=0 where id=?', +b.id).run();
    else {
      const v = [String(b.name || '').trim(), String(b.cat || ''), Math.round(+b.price), Math.round(+b.cost || 0), Math.floor(+b.stock || 0), String(b.barcode || '').trim(), String(b.img || '')];
      if (!v[0] || !(v[2] >= 0) || v[4] < 0) return J({ error: 'Nama, harga, atau stok tidak valid' }, 400);
      await (+b.id ? q('update shop_products set name=?,cat=?,price=?,cost=?,stock=?,barcode=?,img=? where id=?', ...v, +b.id) : q('insert into shop_products(name,cat,price,cost,stock,barcode,img) values(?,?,?,?,?,?,?)', ...v)).run();
    }
    return J({ ok: 1 });
  }
  if (p === '/api/toko/settings' && u.role === 'owner') {
    await q("insert or replace into settings values('toko',?)", JSON.stringify(b)).run();
    return J({ ok: 1 });
  }
  return J({ error: 'forbidden' }, 403);
}
