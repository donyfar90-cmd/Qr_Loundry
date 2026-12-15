// Setup sekali jalan: npm run setup
// Membuat kunci VAPID, mengisi wrangler.toml, migrasi D1, deploy, dan menyimpan secret ke Cloudflare.
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import readline from 'node:readline/promises';

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const ask = async (q, d = '') => ((await rl.question(q + (d ? ` [${d}]` : '') + ': ')).trim() || d);
const run = (args, input) => {
  const r = spawnSync('npx', ['wrangler', ...args], { input, stdio: [input ? 'pipe' : 'inherit', 'inherit', 'inherit'], shell: process.platform === 'win32' });
  if (r.status !== 0) { console.error('\n✖ Gagal: wrangler ' + args.join(' ')); process.exit(1); }
};
const env = {};
if (existsSync('.dev.vars')) for (const l of readFileSync('.dev.vars', 'utf8').split('\n')) { const m = l.match(/^([A-Z_]+)=(.*)$/); if (m) env[m[1]] = m[2]; }

console.log('\n== Setup Laundry QR ==\n(pastikan sudah `npx wrangler login`)\n');
env.ADMIN_PASSWORD = await ask('Password owner (min. 8 karakter)', env.ADMIN_PASSWORD);
if ((env.ADMIN_PASSWORD || '').length < 8) { console.error('Password minimal 8 karakter.'); process.exit(1); }
env.GEMINI_API_KEY = await ask('Gemini API key (kosongkan untuk lewati)', env.GEMINI_API_KEY || '');
const email = await ask('Email kontak untuk Web Push', 'email@anda.com');

let toml = readFileSync('wrangler.toml', 'utf8');
const pubSet = !/ISI_VAPID_PUBLIC_KEY/.test(toml);
if (!pubSet || !env.VAPID_PRIVATE) {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const j = publicKey.export({ format: 'jwk' }), d = privateKey.export({ format: 'jwk' }).d;
  const pub = Buffer.concat([Buffer.from([4]), Buffer.from(j.x, 'base64url'), Buffer.from(j.y, 'base64url')]).toString('base64url');
  toml = toml.replace(/VAPID_PUBLIC = ".*"/, `VAPID_PUBLIC = "${pub}"`);
  env.VAPID_PRIVATE = d;
  console.log('✔ Kunci VAPID baru dibuat');
}
toml = toml.replace(/VAPID_EMAIL = ".*"/, `VAPID_EMAIL = "mailto:${email}"`);
writeFileSync('wrangler.toml', toml);
writeFileSync('.dev.vars', Object.entries(env).map(([k, v]) => `${k}=${v}`).join('\n') + '\n');
rl.close();

run(['d1', 'migrations', 'apply', 'DB', '--remote']);
run(['deploy']);
for (const k of ['ADMIN_PASSWORD', 'VAPID_PRIVATE', 'GEMINI_API_KEY']) if (env[k]) run(['secret', 'put', k], env[k]);

console.log(`
✔ Selesai. Buka alamat Worker Anda + /admin.html, login: owner + password tadi.
Untuk auto-deploy GitHub, isi GitHub Secrets (nilai ada di .dev.vars, JANGAN di-commit):
  CLOUDFLARE_API_TOKEN, CLOUDFLARE_ACCOUNT_ID, ADMIN_PASSWORD, VAPID_PRIVATE, GEMINI_API_KEY
Lalu commit wrangler.toml (VAPID_PUBLIC sudah terisi) dan push ke main.`);
