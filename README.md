# Laundry QR — GitHub + Cloudflare + Gemini

Satu Cloudflare Worker melayani: web pelanggan (`public/index.html`), aplikasi owner PWA (`public/admin.html`), API (`src/worker.js`), database D1, Web Push, dan AI Gemini.

## Setup
1. Push folder ini ke repo GitHub.
2. Di komputer: `npm install` lalu `npx wrangler login`
3. Buat database: `npx wrangler d1 create laundry` → salin `database_id` ke `wrangler.toml`.
4. Buat tabel: `npx wrangler d1 execute laundry --remote --file=schema.sql`
5. Buat kunci push: `npx web-push generate-vapid-keys`
   - Public key → isi `VAPID_PUBLIC` di `wrangler.toml`
   - Private key → `npx wrangler secret put VAPID_PRIVATE`
6. Kunci Gemini (gratis di https://aistudio.google.com/apikey): `npx wrangler secret put GEMINI_API_KEY`
7. Password owner: `npx wrangler secret put ADMIN_PASSWORD`
8. Deploy: `npx wrangler deploy` → dapat alamat `https://laundry-qr.<akun>.workers.dev`
9. Auto-deploy dari GitHub: Cloudflare Dashboard → Workers & Pages → worker Anda → Settings → Builds → Connect repository GitHub. (Secret tetap dari langkah 5–7.)
10. Buka `/admin.html` → login → Pengaturan (nama, logo, warna, info AI) → QR muncul, cetak. Tekan **Aktifkan notifikasi HP**.

Custom domain: Worker → Settings → Domains & Routes.
iPhone: buka admin.html di Safari → Bagikan → Tambah ke Layar Utama, baru aktifkan notifikasi.

## Fitur tambahan
- **Ongkir:** atur di Pengaturan (tarif tetap + opsional gratis ongkir minimal belanja). Dihitung di server.
- **Laporan:** tab Laporan → omzet hari ini / 7 hari / 30 hari dan rincian per hari (zona WIB).
- **Login:** cukup satu password (`ADMIN_PASSWORD`), tersimpan di HP Anda.
- Jika database sudah dibuat sebelumnya: `npx wrangler d1 execute laundry --remote --command "ALTER TABLE orders ADD COLUMN fee INTEGER DEFAULT 0"`

## APK Android (customer & owner)
APK dibuat otomatis oleh GitHub Actions (`.github/workflows/build-apk.yml`), tidak perlu Android Studio.
1. Deploy Worker dulu (langkah di atas) sampai punya alamat `https://....workers.dev` atau domain sendiri.
2. GitHub repo → Settings → Secrets and variables → Actions → tab **Variables** → New variable: `APP_URL` = alamat tersebut (tanpa `/` di akhir).
3. Tab **Actions** → *Build APK* → Run workflow (±10 menit).
4. Unduh `laundry-customer.apk` dan `laundry-owner.apk` dari halaman **Releases** (`apk-latest`). Install di HP (izinkan "install dari sumber tidak dikenal").
- APK owner membuka `/admin.html`; APK customer membuka halaman pemesanan. Isinya selalu terbaru karena memuat website langsung.
- Notifikasi saat app tertutup: Web Push tidak jalan di APK pembungkus. Untuk notifikasi background, owner install via Chrome → menu ⋮ → *Install app* (PWA). APK tetap berbunyi & notifikasi saat dibuka.

## Mode multi-device (beberapa HP dalam satu outlet)
- Semua perangkat membuka URL Worker yang sama. Data pesanan, layanan, status, dan laporan tersimpan di D1 sehingga bukan bergantung pada penyimpanan lokal HP.
- Jalankan `migrations/0002_multi_device.sql` ke D1 yang sama untuk menambahkan tabel `users` dan `sessions` (aman dijalankan berulang karena memakai `IF NOT EXISTS`). Data tabel lama tidak dihapus. Alternatif: jalankan ulang `schema.sql`.
- Pastikan secret `ADMIN_PASSWORD` sudah dibuat sebelum login pertama. Login pertama dengan username `owner` dan password dari secret tersebut akan membuat akun owner awal.
- Owner masuk ke `/admin.html` → tab **Akun** untuk membuat akun `admin` atau `cashier`. Gunakan akun berbeda pada masing-masing HP. Satu akun boleh dipakai di beberapa perangkat, tetapi lebih baik satu akun per petugas.
- Role owner: seluruh pengaturan, layanan, laporan, pesanan, dan manajemen akun. Role admin: operasional pesanan, layanan baca, dan laporan. Role kasir: melihat pesanan, memperbarui status, dan mengirim pesan WhatsApp AI.
- Password akun staf disimpan dalam bentuk hash PBKDF2-SHA256 dengan salt acak. Token sesi berlaku 7 hari dan tersimpan pada perangkat. Keluar dari aplikasi mengakhiri sesi perangkat tersebut. Menonaktifkan akun staf juga mencabut sesi aktifnya.
- Dashboard admin menyegarkan pesanan otomatis setiap 5 detik. Perangkat harus tersambung internet untuk melihat perubahan dari perangkat lain.

### Deploy perubahan
1. Commit dan push semua file ke GitHub.
2. Di Cloudflare D1, jalankan `migrations/0002_multi_device.sql` terhadap database `laundry` yang sama (jangan membuat database baru bila aplikasi sudah memakai D1).
3. Deploy Worker terbaru.
4. Buka `/admin.html`, login `owner` menggunakan password dari secret `ADMIN_PASSWORD`, lalu buat akun staf dari tab **Akun**.
5. Buka URL yang sama di HP owner, admin, dan kasir. Login memakai akun masing-masing.

Catatan: perubahan ini menambahkan autentikasi sesi dan akun staf. Setelah deploy pertama, jangan menghapus tabel `orders`, `services`, atau `settings`; data lama tetap dipertahankan.

## Deploy otomatis GitHub → Cloudflare Workers (konfigurasi QR_Loundry)

Nama Worker di Cloudflare harus **qr-loundry** dan harus sama dengan `name = "qr-loundry"` di `wrangler.toml`.

### Pengaturan Cloudflare Workers Builds
1. Cloudflare Dashboard → Workers & Pages → buka Worker `qr-loundry` → Settings → Builds.
2. Connect repository GitHub dan pilih branch produksi `main`.
3. Root directory: `/` (kosongkan jika UI memakai default root).
4. Build command: `npm install`.
5. Deploy command: `npx wrangler deploy`.
6. Simpan pengaturan. Push commit baru ke branch `main` untuk memicu build.

### Resource yang sudah ditautkan
- D1 binding: `DB`
- D1 database name: `qr-loundry`
- D1 database ID: `40cfd5e3-3ed4-4585-a3ca-b14263e35fc7`
- KV `QR_Loundry` belum dipakai oleh kode saat ini; jangan tambahkan binding KV karena Worker tidak memanggil KV.

### Secrets Worker
Di Worker `qr-loundry` → Settings → Variables and Secrets, tambahkan sebagai **Secret**:
- `ADMIN_PASSWORD` — wajib sebelum login Owner pertama kali.
- `VAPID_PRIVATE` — wajib untuk Web Push.
- `GEMINI_API_KEY` — opsional, untuk asisten AI.

Di `wrangler.toml`, isi `VAPID_PUBLIC` dengan public key VAPID yang sepasang dengan `VAPID_PRIVATE`, dan ubah `VAPID_EMAIL` menjadi email kontak yang benar. Jangan menaruh private key atau password di GitHub.

### Database yang sudah ada
Jangan jalankan `schema.sql` pada database produksi yang sudah berisi data. Untuk menambahkan tabel akun multi-perangkat, jalankan hanya `migrations/0002_multi_device.sql` jika tabel `users` dan `sessions` belum ada. File tersebut memakai `IF NOT EXISTS` dan aman dijalankan ulang. Jangan menghapus database lama.
