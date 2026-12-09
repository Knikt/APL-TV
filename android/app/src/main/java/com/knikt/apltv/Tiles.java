package com.knikt.apltv;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.json.JSONObject;

/* (2.0) The multiview's other tiles on Android (js/multiview.js): up to three more ExoPlayers, each in its own view
   under the page, placed in the page's coordinates like the main video (Player.java). They start silent; the page
   gives the sound to one of them (volume). A tile that cannot play (the device has no decoder left, a dead stream)
   tells the page: __aplEvent("mverror", {i, why}). Stopped when the app goes to the background, back on return. */
@UnstableApi
final class Tiles {
    private static final int N = 4;
    private final Activity act;
    private final FrameLayout stage;
    private final Handler ui = new Handler(Looper.getMainLooper());
    private final ExoPlayer[] exo = new ExoPlayer[N];
    private final PlayerView[] view = new PlayerView[N];
    private final String[] url = new String[N];
    private final double[][] rect = new double[N][];
    private final boolean[] loud = new boolean[N];
    private WebView web;
    private boolean away = false;

    Tiles(Activity act, FrameLayout stage) { this.act = act; this.stage = stage; }
    void page(WebView w) { web = w; }

    private void event(int i, String why) {
        final WebView w = web;
        if (w == null) return;
        final String js = "window.__aplEvent&&__aplEvent('mverror',{i:" + i + ",why:" + JSONObject.quote(why) + "})";
        ui.post(() -> w.evaluateJavascript(js, null));
    }

    private ExoPlayer make(final int i) {
        DefaultExtractorsFactory ex = new DefaultExtractorsFactory()
            .setTsExtractorFlags(DefaultTsPayloadReaderFactory.FLAG_ALLOW_NON_IDR_KEYFRAMES | DefaultTsPayloadReaderFactory.FLAG_DETECT_ACCESS_UNITS);
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory()
            .setUserAgent("APL TV (Android)").setAllowCrossProtocolRedirects(true).setConnectTimeoutMs(15000).setReadTimeoutMs(20000);
        // a small cushion each: four players share the memory the app may use
        DefaultLoadControl load = new DefaultLoadControl.Builder().setBufferDurationsMs(8000, 20000, 2000, 4000).setTargetBufferBytes(16 << 20).build();
        ExoPlayer p = new ExoPlayer.Builder(act, new DefaultRenderersFactory(act).setEnableDecoderFallback(true))
            .setMediaSourceFactory(new DefaultMediaSourceFactory(http, ex))
            .setLoadControl(load)
            .build();
        p.addListener(new androidx.media3.common.Player.Listener() {
            @Override public void onPlayerError(PlaybackException e) {
                event(i, e.getErrorCodeName() + (e.getCause() != null ? " " + e.getCause().getClass().getSimpleName() : ""));
            }
        });
        PlayerView v = new PlayerView(act);
        v.setUseController(false);
        v.setShutterBackgroundColor(Color.BLACK);
        v.setFocusable(false);
        v.setResizeMode(AspectRatioFrameLayout.RESIZE_MODE_FIT);
        if (v.getSubtitleView() != null) v.getSubtitleView().setVisibility(View.GONE);
        v.setPlayer(p);
        stage.addView(v, 0, new FrameLayout.LayoutParams(1, 1));     // under the page, like the main video
        view[i] = v;
        return p;
    }

    private void place(int i) {
        PlayerView v = view[i];
        double[] r = rect[i];
        if (v == null || r == null) return;
        float k = (web != null && web.getWidth() > 0 ? web.getWidth() : act.getResources().getDisplayMetrics().widthPixels) / Player.pageW;
        FrameLayout.LayoutParams p = new FrameLayout.LayoutParams(Math.max(1, Math.round((float) r[2] * k)), Math.max(1, Math.round((float) r[3] * k)));
        p.leftMargin = Math.round((float) r[0] * k);
        p.topMargin = Math.round((float) r[1] * k);
        v.setLayoutParams(p);
    }

    private void start(int i) {
        if (url[i] == null) return;
        if (exo[i] == null) exo[i] = make(i);
        ExoPlayer p = exo[i];
        place(i);
        view[i].setVisibility(View.VISIBLE);
        MediaItem.Builder b = new MediaItem.Builder().setUri(Uri.parse(url[i]));
        String l = url[i].toLowerCase();
        if (l.contains(".m3u8") || l.contains("/hls/") || l.contains("format=m3u8")) b.setMimeType(MimeTypes.APPLICATION_M3U8);
        else if (l.contains(".mpd")) b.setMimeType(MimeTypes.APPLICATION_MPD);
        p.setVolume(loud[i] ? 1f : 0f);
        p.setMediaItem(b.build());
        p.setPlayWhenReady(true);
        p.prepare();
    }

    private void free(int i) {
        if (exo[i] != null) { try { exo[i].stop(); exo[i].release(); } catch (Exception e) { /* already gone */ } exo[i] = null; }
        if (view[i] != null) { view[i].setPlayer(null); stage.removeView(view[i]); view[i] = null; }
    }

    /* ---------- the page's calls (js/multiview.js through MainActivity's bridge) ---------- */
    void play(int i, String u, double x, double y, double w, double h) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { url[i] = u; rect[i] = new double[]{x, y, w, h}; loud[i] = false; if (!away) start(i); });
    }
    void volume(int i, boolean on) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { loud[i] = on; if (exo[i] != null) exo[i].setVolume(on ? 1f : 0f); });
    }
    void stop(int i) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { url[i] = null; rect[i] = null; loud[i] = false; free(i); });
    }
    void replace() { ui.post(() -> { for (int i = 0; i < N; i++) place(i); }); }

    /* The app in the background: the decoders go back to the device; the same tiles again on return */
    void suspend() { ui.post(() -> { away = true; for (int i = 0; i < N; i++) free(i); }); }
    void restore() { ui.post(() -> { if (!away) return; away = false; for (int i = 0; i < N; i++) start(i); }); }
    /* The page is gone (MainActivity.pageGone) or the app closes: at once, on Android's main thread, before a new page goes over the video */
    void releaseNow() { for (int i = 0; i < N; i++) { url[i] = null; rect[i] = null; loud[i] = false; free(i); } away = false; }
}
