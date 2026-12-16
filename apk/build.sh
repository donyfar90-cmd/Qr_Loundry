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
  npm i @capacitor/core@7 @capacitor/cli@7 @capacitor/android@7 @capacitor/local-notifications@7 @capacitor/push-notifications@7 >/dev/null
  cat > capacitor.config.json <<JSON
{"appId":"com.laundry.$1","appName":"$2","webDir":"www","server":{"url":"$3","androidScheme":"https"},"plugins":{"LocalNotifications":{"smallIcon":"ic_launcher","iconColor":"#0d9488"}}}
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

  # Tambahkan izin notifikasi & background service/receiver untuk notifikasi pesanan saat app tertutup
  MANIFEST="android/app/src/main/AndroidManifest.xml"
  python3 - "$MANIFEST" "$3" <<'PY'
import sys, xml.etree.ElementTree as ET
manifest_path, app_url = sys.argv[1], sys.argv[2]
ET.register_namespace('android', 'http://schemas.android.com/apk/res/android')
tree = ET.parse(manifest_path)
root = tree.getroot()
ns = {'android': 'http://schemas.android.com/apk/res/android'}
perms = [
    'android.permission.POST_NOTIFICATIONS',
    'android.permission.RECEIVE_BOOT_COMPLETED',
    'android.permission.VIBRATE',
    'android.permission.WAKE_LOCK',
    'android.permission.BLUETOOTH',
    'android.permission.BLUETOOTH_ADMIN',
    'android.permission.BLUETOOTH_CONNECT',
    'android.permission.BLUETOOTH_SCAN'
]
existing = {el.attrib.get('{http://schemas.android.com/apk/res/android}name') for el in root.findall('uses-permission')}
for perm in perms:
    if perm not in existing:
        p_el = ET.Element('uses-permission', {'{http://schemas.android.com/apk/res/android}name': perm})
        root.insert(0, p_el)
tree.write(manifest_path, encoding='utf-8', xml_declaration=True)
PY

  # Tambahkan background order watcher di MainActivity.java agar notifikasi pesanan baru tetap muncul meski APK ditutup
  PKG_DIR="android/app/src/main/java/com/laundry/$1"
  cat > "$PKG_DIR/MainActivity.java" <<JAVA
package com.laundry.$1;

import android.Manifest;
import android.bluetooth.BluetoothAdapter;
import android.bluetooth.BluetoothDevice;
import android.bluetooth.BluetoothSocket;
import android.util.Base64;
import android.view.ViewGroup;
import androidx.core.graphics.Insets;
import androidx.core.view.ViewCompat;
import androidx.core.view.WindowInsetsCompat;
import java.io.OutputStream;
import java.util.UUID;
import org.json.JSONArray;
import org.json.JSONObject;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.media.RingtoneManager;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import androidx.core.app.ActivityCompat;
import androidx.core.app.NotificationCompat;
import androidx.core.content.ContextCompat;
import com.getcapacitor.BridgeActivity;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.HashSet;
import java.util.Set;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

public class MainActivity extends BridgeActivity {
  private static final String CHANNEL_ID = "laundry_orders_channel";
  private static final String PREFS_NAME = "laundry_bg_prefs";
  private static final String KEY_SEEN = "seen_order_codes";
  private static final String BASE_URL = "$3";
  private final Handler handler = new Handler(Looper.getMainLooper());
  private boolean initialized = false;
  private int notifId = 1001;

  private final Runnable pollRunnable = new Runnable() {
    @Override
    public void run() {
      if ("$1".equals("owner")) {
        new Thread(() -> checkNewOrders()).start();
      }
      handler.postDelayed(this, 10000);
    }
  };

  @Override
  public void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    try {
      getBridge().getWebView().addJavascriptInterface(new Object() {
        @android.webkit.JavascriptInterface
        public void setToken(String t) {
          getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).edit().putString("token", t == null ? "" : t).apply();
        }
      }, "NativeBridge");
    } catch (Exception ignored) {}
    try { getBridge().getWebView().addJavascriptInterface(new PrinterBridge(), "NativePrinter"); } catch (Exception ignored) {}
    try {
      ViewCompat.setOnApplyWindowInsetsListener(getBridge().getWebView(), (v, windowInsets) -> {
        Insets bars = windowInsets.getInsets(WindowInsetsCompat.Type.systemBars() | WindowInsetsCompat.Type.displayCutout());
        ViewGroup.MarginLayoutParams lp = (ViewGroup.MarginLayoutParams) v.getLayoutParams();
        lp.setMargins(bars.left, bars.top, bars.right, bars.bottom);
        v.setLayoutParams(lp);
        return WindowInsetsCompat.CONSUMED;
      });
      ViewCompat.requestApplyInsets(getBridge().getWebView());
    } catch (Exception ignored) {}
    createNotificationChannel();
    requestNotificationPermissionIfNeeded();
    if ("$1".equals("owner")) {
      handler.post(pollRunnable);
    }
  }

  @Override
  public void onDestroy() {
    handler.removeCallbacks(pollRunnable);
    super.onDestroy();
  }

  // Jembatan printer thermal Bluetooth (Classic SPP) untuk halaman web
  private class PrinterBridge {
    private boolean hasBt() {
      return Build.VERSION.SDK_INT < 31
          || ContextCompat.checkSelfPermission(MainActivity.this, Manifest.permission.BLUETOOTH_CONNECT) == PackageManager.PERMISSION_GRANTED;
    }

    @android.webkit.JavascriptInterface
    public boolean insetsHandled() { return true; }

    @android.webkit.JavascriptInterface
    public String listPrinters() {
      JSONObject out = new JSONObject();
      try {
        if (!hasBt()) {
          runOnUiThread(() -> ActivityCompat.requestPermissions(MainActivity.this, new String[]{Manifest.permission.BLUETOOTH_CONNECT}, 202));
          out.put("error", "perm");
          return out.toString();
        }
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        if (ad == null) { out.put("error", "Perangkat ini tidak mendukung Bluetooth"); return out.toString(); }
        if (!ad.isEnabled()) { out.put("error", "Bluetooth HP belum menyala. Nyalakan Bluetooth lalu coba lagi."); return out.toString(); }
        JSONArray arr = new JSONArray();
        for (BluetoothDevice d : ad.getBondedDevices()) {
          JSONObject o = new JSONObject();
          o.put("name", d.getName() == null ? d.getAddress() : d.getName());
          o.put("address", d.getAddress());
          arr.put(o);
        }
        out.put("devices", arr);
      } catch (Exception e) {
        try { out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
      }
      return out.toString();
    }

    @android.webkit.JavascriptInterface
    public String printBase64(String address, String b64) {
      JSONObject out = new JSONObject();
      BluetoothSocket sock = null;
      try {
        if (!hasBt()) { out.put("error", "perm"); return out.toString(); }
        byte[] data = Base64.decode(b64, Base64.DEFAULT);
        BluetoothAdapter ad = BluetoothAdapter.getDefaultAdapter();
        ad.cancelDiscovery();
        BluetoothDevice dev = ad.getRemoteDevice(address);
        UUID spp = UUID.fromString("00001101-0000-1000-8000-00805F9B34FB");
        try {
          sock = dev.createRfcommSocketToServiceRecord(spp);
          sock.connect();
        } catch (Exception first) {
          try { if (sock != null) sock.close(); } catch (Exception ignored) {}
          sock = (BluetoothSocket) dev.getClass().getMethod("createRfcommSocket", int.class).invoke(dev, 1);
          sock.connect();
        }
        OutputStream os = sock.getOutputStream();
        for (int i = 0; i < data.length; i += 256) {
          os.write(data, i, Math.min(256, data.length - i));
          os.flush();
          Thread.sleep(30);
        }
        Thread.sleep(400);
        out.put("ok", true);
      } catch (Exception e) {
        try { out.put("error", String.valueOf(e.getMessage())); } catch (Exception ignored) {}
      } finally {
        try { if (sock != null) sock.close(); } catch (Exception ignored) {}
      }
      return out.toString();
    }
  }

  private void requestNotificationPermissionIfNeeded() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
      if (ContextCompat.checkSelfPermission(this, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
        ActivityCompat.requestPermissions(this, new String[]{Manifest.permission.POST_NOTIFICATIONS}, 201);
      }
    }
  }

  private void createNotificationChannel() {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      NotificationChannel channel = new NotificationChannel(
          CHANNEL_ID,
          "Notifikasi Pesanan Laundry",
          NotificationManager.IMPORTANCE_HIGH
      );
      channel.setDescription("Pemberitahuan pesanan laundry masuk");
      channel.enableVibration(true);
      NotificationManager nm = getSystemService(NotificationManager.class);
      if (nm != null) {
        nm.createNotificationChannel(channel);
      }
    }
  }

  private void checkNewOrders() {
    try {
      String apiUrl = BASE_URL.endsWith("/")
          ? BASE_URL + "api/admin/orders"
          : BASE_URL + "/api/admin/orders";
      HttpURLConnection conn = (HttpURLConnection) new URL(apiUrl).openConnection();
      conn.setRequestMethod("GET");
      conn.setConnectTimeout(6000);
      conn.setReadTimeout(6000);
      String tk = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE).getString("token", "");
      if (!tk.isEmpty()) conn.setRequestProperty("Authorization", "Bearer " + tk);
      if (conn.getResponseCode() != 200) {
        conn.disconnect();
        return;
      }
      BufferedReader br = new BufferedReader(new InputStreamReader(conn.getInputStream()));
      StringBuilder sb = new StringBuilder();
      String line;
      while ((line = br.readLine()) != null) {
        sb.append(line);
      }
      br.close();
      conn.disconnect();

      String body = sb.toString();
      Set<String> currentCodes = new HashSet<>();
      Matcher m = Pattern.compile("\"code\":\"([A-Z0-9]+)\"").matcher(body);
      while (m.find()) {
        currentCodes.add(m.group(1));
      }
      if (currentCodes.isEmpty()) return;

      SharedPreferences prefs = getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE);
      Set<String> prev = prefs.getStringSet(KEY_SEEN, null);
      if (prev == null && !initialized) {
        prefs.edit().putStringSet(KEY_SEEN, currentCodes).apply();
        initialized = true;
        return;
      }
      initialized = true;
      Set<String> known = prev != null ? new HashSet<>(prev) : new HashSet<>();
      for (String code : currentCodes) {
        if (!known.contains(code)) {
          showOrderNotification(code);
        }
      }
      prefs.edit().putStringSet(KEY_SEEN, currentCodes).apply();
    } catch (Exception ignored) {
    }
  }

  private void showOrderNotification(String orderCode) {
    Intent intent = new Intent(this, MainActivity.class);
    intent.setFlags(Intent.FLAG_ACTIVITY_CLEAR_TOP | Intent.FLAG_ACTIVITY_SINGLE_TOP);
    PendingIntent pi = PendingIntent.getActivity(
        this,
        notifId,
        intent,
        PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE
    );
    Uri soundUri = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_NOTIFICATION);
    NotificationCompat.Builder builder = new NotificationCompat.Builder(this, CHANNEL_ID)
        .setSmallIcon(getApplicationInfo().icon)
        .setContentTitle("Pesanan Laundry Baru: " + orderCode)
        .setContentText("Ada pesanan baru masuk. Ketuk untuk membuka daftar pesanan.")
        .setSound(soundUri)
        .setVibrate(new long[]{0, 300, 120, 300})
        .setPriority(NotificationCompat.PRIORITY_HIGH)
        .setAutoCancel(true)
        .setContentIntent(pi);

    NotificationManager nm = (NotificationManager) getSystemService(Context.NOTIFICATION_SERVICE);
    if (nm != null) {
      nm.notify(notifId++, builder.build());
    }
  }
}
JAVA

  npx cap sync android >/dev/null
  (cd android && ./gradlew assembleDebug -q)
  cp android/app/build/outputs/apk/debug/app-debug.apk "$ROOT/out/$4.apk"
  cd "$ROOT"
}

build customer "Laundry"       "$APP_URL/"            laundry-customer
build owner    "Laundry Owner" "$APP_URL/admin.html"  laundry-owner
ls -la "$ROOT/out"
