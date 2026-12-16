# Laundry QR — GitHub + Cloudflare + Gemini

## Memasang versi ini ke Cloudflare `qr-loundry` yang sudah ada
1. GitHub → repo `Qr_Loundry` → hapus isi lama (atau timpa), lalu **Add file → Upload files** dengan isi folder ini. Cloudflare yang terhubung ke GitHub akan deploy otomatis.
2. Cloudflare → Workers & Pages → `qr-loundry` → Settings → **Variables and secrets** → tambah secret `ADMIN_PASSWORD` (password owner, min. 8 karakter) dan `GEMINI_API_KEY` (kunci Gemini). Hapus secret salah nama `GEMINI_MODEL` jika berisi kunci. Klik **Deploy**.
3. Pastikan Settings → Bindings ada **D1 bernama `DB`** yang menunjuk ke database `qr-loundry`.
4. Buka `/admin.html` → login `owner` + `ADMIN_PASSWORD`. **Tabel database dibuat otomatis**, tidak perlu menjalankan SQL manual.

**Mode tanpa login (sementara):** `wrangler.toml` berisi `BYPASS_LOGIN = "true"`, jadi `/admin.html` langsung terbuka tanpa password. Untuk mengamankan kembali, ubah menjadi `"false"` (atau hapus baris itu) lalu commit.

**Printer thermal Bluetooth (APK):** pasangkan printer lebih dulu di Pengaturan > Bluetooth HP, lalu di aplikasi buka tab Printer > Hubungkan Bluetooth > pilih printer > Cetak Uji Struk. Butuh APK versi terbaru (otomatis dibuild GitHub Actions saat `apk/` berubah; uninstall APK lama sebelum install yang baru). Di Chrome biasa hanya printer BLE yang bisa dicari.

Catatan: pengeluaran kini tersimpan di database (sinkron antar HP). Variabel `VAPID_*` di dashboard dipertahankan (`keep_vars`). Notifikasi push hanya aktif bila `VAPID_PUBLIC`, `VAPID_PRIVATE`, dan `VAPID_EMAIL` terisi.

Satu Cloudflare Worker melayani web pelanggan (`public/index.html`), aplikasi owner PWA (`public/admin.html`), API (`src/worker.js`), database D1, Web Push, dan AI Gemini.
Kode di GitHub → GitHub Actions → otomatis migrasi D1 + deploy ke Cloudflare.

## Cara tercepat (1 perintah)
```bash
npm install
npx wrangler login
npm run setup     # tanya password owner + Gemini API key, buat kunci push, migrasi D1, deploy, simpan secret
```
Kunci Gemini disimpan sebagai **secret Cloudflare** (dan `.dev.vars` lokal yang di-gitignore), tidak pernah masuk repo. Setelah itu push ke GitHub dan isi Secrets seperti di bawah agar auto-deploy aktif.

## Deploy manual (langkah demi langkah)

### 1. Cloudflare
1. `npm install` lalu `npx wrangler login`
2. Database D1 `qr-loundry` sudah tertaut di `wrangler.toml`. Jika membuat baru: `npx wrangler d1 create qr-loundry` → salin `database_id`.
3. Kunci push: `npx web-push generate-vapid-keys` → public key ke `VAPID_PUBLIC` di `wrangler.toml`, private key jadi secret `VAPID_PRIVATE`. Ubah juga `VAPID_EMAIL`.
4. Buat **API Token**: Cloudflare Dashboard → My Profile → API Tokens → template *Edit Cloudflare Workers* (tambahkan izin *D1 → Edit*). Catat juga **Account ID** (Workers & Pages → kanan).

### 2. GitHub
1. Push folder ini ke repo (branch `main`).
2. Repo → Settings → Secrets and variables → Actions → **Secrets**:
   `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID`, `ADMIN_PASSWORD`, `VAPID_PRIVATE`, `GEMINI_API_KEY` (opsional, gratis di https://aistudio.google.com/apikey).
3. Tab **Variables** → `APP_URL` = `https://qr-loundry.<akun>.workers.dev` (tanpa `/` di akhir; dipakai untuk smoke test dan build APK).
4. Setiap push ke `main` menjalankan `.github/workflows/deploy.yml`: cek sintaks → dry-run → migrasi D1 → deploy → sinkron secret → tes `/api/health`. Pull request hanya menjalankan pengecekan. Tanpa secret Cloudflare, tahap deploy dilewati (tidak error).

### 3. Pakai
Buka `/admin.html` → login `owner` + `ADMIN_PASSWORD` → Pengaturan (nama, logo, warna, info AI) → QR muncul, cetak. Tekan **Aktifkan notifikasi HP**.
Custom domain: Worker → Settings → Domains & Routes. iPhone: Safari → Bagikan → Tambah ke Layar Utama dulu, baru aktifkan notifikasi.

### Alternatif: Cloudflare Workers Builds (tanpa GitHub Actions)
Worker `qr-loundry` → Settings → Builds → Connect GitHub, branch `main`, build command `npm install`, deploy command `npx wrangler deploy`. Migrasi D1 harus dijalankan manual (`npm run migrate`). Memakai keduanya sekaligus aman, hanya redundan.

## Migrasi database
`migrations/` berisi SQL idempoten (`IF NOT EXISTS`) sehingga aman untuk database lama yang sudah berisi pesanan: `0001_init` (tabel dasar), `0002_multi_device` (akun & sesi), `0003_rate_limit` (pembatas laju). Jalankan manual dengan `npm run migrate`. Database lama tanpa kolom `fee`: `npx wrangler d1 execute qr-loundry --remote --command "ALTER TABLE orders ADD COLUMN fee INTEGER DEFAULT 0"`.

## Pengembangan lokal
Salin `.dev.vars.example` menjadi `.dev.vars`, isi nilainya, lalu `npx wrangler d1 migrations apply DB --local` dan `npm run dev`.

## Keamanan
Login dibatasi 10 percobaan/10 menit per IP, pesan 10/10 menit, chat AI 20/menit. Jangan menaruh password atau private key di GitHub; gunakan Secrets.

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

