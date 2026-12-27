package com.knikt.apltv;

import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DataSource;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManager;
import androidx.media3.exoplayer.drm.DefaultDrmSessionManagerProvider;
import androidx.media3.exoplayer.drm.DrmSessionManager;
import androidx.media3.exoplayer.drm.DrmSessionManagerProvider;
import androidx.media3.exoplayer.drm.FrameworkMediaDrm;
import androidx.media3.exoplayer.drm.LocalMediaDrmCallback;

import org.json.JSONArray;
import org.json.JSONObject;

import java.nio.charset.StandardCharsets;
import java.util.Iterator;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/* DRM for the channels whose playlist says it with TiviMate / Kodi #KODIPROP lines. js/data.js (drmFrom) reads them and
   gives { manifest: "mpd", type: "clearkey" | "widevine" | "playready", key: "KID:KEY" or url + headers }.
   ClearKey keys (hex or base64) are answered here; a licence address is ExoPlayer's own business. */
@UnstableApi
final class Drm {
    final String manifest, type, key, url;
    final Map<String, String> headers;

    private Drm(String manifest, String type, String key, String url, Map<String, String> headers) {
        this.manifest = manifest; this.type = type; this.key = key; this.url = url; this.headers = headers;
    }

    static Drm parse(String json) {
        if (json == null || json.isEmpty()) return null;
        try {
            JSONObject o = new JSONObject(json), h = o.optJSONObject("headers");
            Map<String, String> headers = new LinkedHashMap<>();
            if (h != null) for (Iterator<String> it = h.keys(); it.hasNext(); ) { String k = it.next(); headers.put(k, h.optString(k)); }
            return new Drm(o.optString("manifest"), o.optString("type"), o.optString("key"), o.optString("url"), headers);
        } catch (Exception e) {
            return null;
        }
    }

    /* A DASH stream: its address says it, or its playlist does */
    static boolean dash(String url, Drm d) { return url.toLowerCase(Locale.ROOT).contains(".mpd") || (d != null && "mpd".equals(d.manifest)); }

    private UUID uuid() {
        switch (type) {
            case "clearkey": return C.CLEARKEY_UUID;
            case "widevine": return C.WIDEVINE_UUID;
            case "playready": return C.PLAYREADY_UUID;
            default: return null;
        }
    }

    /* the item the player receives: scheme and licence address for ExoPlayer, and this object for Provider (the local key) */
    static void apply(MediaItem.Builder b, Drm d) {
        UUID u = d == null ? null : d.uuid();
        if (u == null) return;
        MediaItem.DrmConfiguration.Builder dc = new MediaItem.DrmConfiguration.Builder(u).setLicenseRequestHeaders(d.headers);
        if (!d.url.isEmpty()) dc.setLicenseUri(d.url);
        b.setDrmConfiguration(dc.build()).setTag(d);
    }

    /* One for every ExoPlayer (Player.java, Tiles.java): the ClearKey keys of the playlist, else ExoPlayer's own way (a
       licence address, or no DRM at all: no Widevine session opened for a stream that has none) */
    static final class Provider implements DrmSessionManagerProvider {
        private final DefaultDrmSessionManagerProvider normal = new DefaultDrmSessionManagerProvider();
        Provider(DataSource.Factory data) { normal.setDrmHttpDataSourceFactory(data); }

        @Override public DrmSessionManager get(MediaItem item) {
            Object tag = item.localConfiguration != null ? item.localConfiguration.tag : null;
            String keys = tag instanceof Drm && "clearkey".equals(((Drm) tag).type) ? jwk(((Drm) tag).key) : null;
            if (keys == null) return normal.get(item);
            return new DefaultDrmSessionManager.Builder()
                .setUuidAndExoMediaDrmProvider(C.CLEARKEY_UUID, FrameworkMediaDrm.DEFAULT_PROVIDER)
                .build(new LocalMediaDrmCallback(keys.getBytes(StandardCharsets.UTF_8)));
        }
    }

    private static final Pattern PAIR = Pattern.compile("([A-Za-z0-9+/=_-]+)\\s*:\\s*([A-Za-z0-9+/=_-]+)");

    /* KID:KEY pairs (one or more, separated by commas or spaces) -> the JWK set ClearKey expects; null when there is none */
    private static String jwk(String raw) {
        try {
            JSONArray keys = new JSONArray();
            Matcher m = PAIR.matcher(raw);
            while (m.find()) {
                byte[] kid = bytes(m.group(1)), key = bytes(m.group(2));
                if (kid == null || key == null) continue;
                JSONObject k = new JSONObject();
                k.put("kty", "oct");
                k.put("kid", b64u(kid));
                k.put("k", b64u(key));
                keys.put(k);
            }
            if (keys.length() == 0) return null;
            JSONObject root = new JSONObject();
            root.put("keys", keys);
            return root.toString();
        } catch (Exception e) {
            return null;
        }
    }

    private static byte[] bytes(String s) {
        s = s.trim();
        if (s.isEmpty()) return null;
        if ((s.length() & 1) == 0 && s.matches("[0-9a-fA-F]+")) {
            byte[] out = new byte[s.length() / 2];
            for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
            return out;
        }
        try {
            String t = s.replace('-', '+').replace('_', '/');
            int pad = (4 - (t.length() & 3)) & 3;
            for (int i = 0; i < pad; i++) t += "=";
            return android.util.Base64.decode(t, android.util.Base64.DEFAULT);
        } catch (Exception e) {
            return null;
        }
    }

    private static String b64u(byte[] b) {
        return android.util.Base64.encodeToString(b, android.util.Base64.URL_SAFE | android.util.Base64.NO_WRAP | android.util.Base64.NO_PADDING);
    }
}
