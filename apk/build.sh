#!/usr/bin/env bash
# Membuat 2 APK (customer & owner) yang membungkus website Cloudflare Anda.
set -e
[ -n "$APP_URL" ] || { echo "Variable APP_URL belum diisi (Settings > Secrets and variables > Actions > Variables)"; exit 1; }
APP_URL="${APP_URL%/}"
ROOT="$PWD"; mkdir -p "$ROOT/out"

build() { # id, nama aplikasi, url, nama file
  rm -rf "$ROOT/.build/$1"; mkdir -p "$ROOT/.build/$1/www"; cd "$ROOT/.build/$1"
  echo '<!doctype html><title>Laundry</title>' > www/index.html
  npm init -y >/dev/null
  npm i @capacitor/core@7 @capacitor/cli@7 @capacitor/android@7 >/dev/null
  cat > capacitor.config.json <<JSON
{"appId":"com.laundry.$1","appName":"$2","webDir":"www","server":{"url":"$3","androidScheme":"https"}}
JSON
  npx cap add android >/dev/null
  for d in android/app/src/main/res/mipmap-*; do
    if [ -d "$d" ]; then
      rm -f "$d/ic_launcher.xml" "$d/ic_launcher_round.xml"
      cp "$ROOT/public/icon-512.png" "$d/ic_launcher.png"
      cp "$ROOT/public/icon-512.png" "$d/ic_launcher_round.png"
      cp "$ROOT/public/icon-512.png" "$d/ic_launcher_foreground.png"
    fi
  done
  npx cap sync android >/dev/null
  (cd android && ./gradlew assembleDebug -q)
  cp android/app/build/outputs/apk/debug/app-debug.apk "$ROOT/out/$4.apk"
  cd "$ROOT"
}

build customer "Laundry"       "$APP_URL/"            laundry-customer
build owner    "Laundry Owner" "$APP_URL/admin.html"  laundry-owner
ls -la "$ROOT/out"
