package com.knikt.apltv;

import android.app.Activity;
import android.graphics.Color;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.View;
import android.webkit.WebView;
import android.widget.FrameLayout;

import androidx.media3.common.MediaItem;
import androidx.media3.common.MimeTypes;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DecoderCounters;
import androidx.media3.exoplayer.DefaultLoadControl;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.mediacodec.MediaCodecInfo;
import androidx.media3.exoplayer.mediacodec.MediaCodecSelector;
import androidx.media3.exoplayer.source.DefaultMediaSourceFactory;
import androidx.media3.extractor.DefaultExtractorsFactory;
import androidx.media3.extractor.ts.DefaultTsPayloadReaderFactory;
import androidx.media3.ui.AspectRatioFrameLayout;
import androidx.media3.ui.PlayerView;

import org.json.JSONObject;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;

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
    private final boolean[] held = new boolean[N];          // (3.8.2) a movie paused by its viewer
    // (3.6) the layout "a small one on top": this tile over the main video, not beside it
    private final boolean[] top = new boolean[N];
    // (2.3) a movie or an episode: where it starts (ms, -1 live), and where it is, read every second for the page
    private final long[] at = new long[N];
    private volatile long[] posMs = new long[N], durMs = new long[N];
    /* (3.8.11, #223) since when each one's picture stands still: a stream whose server goes quiet, or ends, is no error for the
       player. Nor is a chip's decoder that takes one more video and gives a few pictures only (seen on the emulator: the player
       says it plays, the sound goes on, silent in a tile): the pictures shown are counted. The page looks at it every second
       and opens that tile again (js/multiview.js watch); stuck: the sound goes on without a picture, then with Android's own
       decoder first (soft) */
    private final long[] moved = new long[N];
    private final int[] shown = new int[N];
    private volatile long[] stillMs = new long[N];
    private volatile boolean[] stuck = new boolean[N];
    private final boolean[] soft = new boolean[N];
    private static final MediaCodecSelector SOFT = (mime, secure, tunnel) -> {
        List<MediaCodecInfo> l = new ArrayList<>(MediaCodecSelector.DEFAULT.getDecoderInfos(mime, secure, tunnel));
        if (mime.startsWith("video/")) Collections.sort(l, (a, b) -> Boolean.compare(b.softwareOnly, a.softwareOnly));
        return l;
    };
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
        // (2.4.2) the main player's renderers: MP2 and Dolby sound with our own decoders where the device has none (or a silent one)
        ExoPlayer p = new ExoPlayer.Builder(act, new Player.SyncedRenderers(act).setEnableDecoderFallback(true).setMediaCodecSelector(soft[i] ? SOFT : MediaCodecSelector.DEFAULT))
            .setMediaSourceFactory(new TsSounds(null).with(new DefaultMediaSourceFactory(http, ex), http).setLoadErrorHandlingPolicy(new Tls.Policy()))       // (3.5, #152) not the description for the blind
            .setLoadControl(load)
            .build();
        // (3.8.11) a stream with several qualities: Full HD at most in a tile, as on an LG (its 4K is for the whole screen)
        p.setTrackSelectionParameters(p.getTrackSelectionParameters().buildUpon().setMaxVideoSize(1920, 1080).build());
        p.addListener(new androidx.media3.common.Player.Listener() {
            @Override public void onPlayerError(PlaybackException e) {
                if (url[i] != null && exo[i] != null && Tls.letIn(act, e, Player.urlOf(e, url[i]))) { exo[i].prepare(); return; }       // (3.8.3, #221)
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
        // under the page, like the main video; on top of that one: its surface over the main one's (said before it is on screen), its view just under the page
        if (top[i] && v.getVideoSurfaceView() instanceof android.view.SurfaceView) ((android.view.SurfaceView) v.getVideoSurfaceView()).setZOrderMediaOverlay(true);
        if (top[i]) v.setBackgroundColor(Color.BLACK);          // a wide film's own black bands, not the big one's picture
        int page = web == null ? -1 : stage.indexOfChild(web);
        stage.addView(v, top[i] && page > 0 ? page : 0, new FrameLayout.LayoutParams(1, 1));
        view[i] = v;
        return p;
    }

    private void place(int i) {
        PlayerView v = view[i];
        double[] r = rect[i];
        if (v == null || r == null) return;
        float k = Player.pageK(web, act);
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
        p.setVolume(loud[i] ? level : 0f);
        if (at[i] > 0) p.setMediaItem(b.build(), at[i]); else p.setMediaItem(b.build());
        p.setPlayWhenReady(!held[i]);
        p.prepare();
        moved[i] = SystemClock.elapsedRealtime(); shown[i] = 0;
        if (loud[i]) told();
    }

    // (2.3) the movies' places, each second while one plays (the page reads them on its own thread); (3.8.11) and every tile's stillness
    private final Runnable tick = new Runnable() {
        @Override public void run() {
            boolean any = false;
            long[] p = new long[N], d = new long[N], q = new long[N];
            boolean[] k = new boolean[N];
            long now = SystemClock.elapsedRealtime();
            for (int i = 0; i < N; i++) {
                if (exo[i] == null) continue;
                any = true;
                DecoderCounters c = exo[i].getVideoDecoderCounters();          // null: no picture in it (a radio)
                if (c != null) c.ensureUpdated();
                int n = c == null ? 0 : c.renderedOutputBufferCount;
                boolean plays = exo[i].isPlaying();
                if (held[i] || (c == null ? plays : n != shown[i])) moved[i] = now;
                shown[i] = n;
                q[i] = now - moved[i];
                k[i] = plays && c != null && q[i] > 3000;
                if (at[i] < 0) continue;
                p[i] = Math.max(0, exo[i].getCurrentPosition());
                d[i] = Math.max(0, exo[i].getDuration());
            }
            posMs = p; durMs = d; stillMs = q; stuck = k;
            if (any) ui.postDelayed(this, 1000);
        }
    };
    private void ticking() { ui.removeCallbacks(tick); ui.postDelayed(tick, 1000); }

    private void free(int i) {
        // (2.3) a movie going away with the app: it comes back where it was
        if (exo[i] != null && at[i] >= 0 && url[i] != null) { long c = exo[i].getCurrentPosition(); if (c > 0) at[i] = c; }
        if (exo[i] != null) { try { exo[i].stop(); exo[i].release(); } catch (Exception e) { /* already gone */ } exo[i] = null; }
        if (view[i] != null) { view[i].setPlayer(null); stage.removeView(view[i]); view[i] = null; }
    }

    /* ---------- the page's calls (js/multiview.js through MainActivity's bridge) ---------- */
    void play(int i, String u, double x, double y, double w, double h) { play(i, u, x, y, w, h, -1); }
    // (2.3) start (s): a movie or an episode from there (0 from the beginning); -1 a channel
    void play(int i, String u, double x, double y, double w, double h, double start) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { url[i] = u; rect[i] = new double[]{x, y, w, h}; loud[i] = false; held[i] = false; at[i] = start < 0 ? -1 : Math.round(start * 1000); long[] q = stillMs.clone(); q[i] = 0; stillMs = q; if (!away) start(i); ticking(); });
    }
    // (3.6) the page turned or changed size: the same tile, elsewhere
    void move(int i, double x, double y, double w, double h) { if (i >= 0 && i < N) ui.post(() -> { if (url[i] == null) return; rect[i] = new double[]{x, y, w, h}; place(i); }); }
    void top(int i, boolean on) { if (i >= 0 && i < N) ui.post(() -> top[i] = on); }
    // (3.8.2) its own controls (js/multiview.js controls): paused or not, and elsewhere in it (s)
    void hold(int i, boolean on) { if (i >= 0 && i < N) ui.post(() -> { held[i] = on; if (exo[i] != null) exo[i].setPlayWhenReady(!on); }); }
    void seek(int i, double s) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { long to = Math.max(0, Math.round(s * 1000)); if (at[i] >= 0) at[i] = to; if (exo[i] != null) exo[i].seekTo(to); long[] p = posMs.clone(); p[i] = to; posMs = p; });
    }
    double pos(int i) { long[] p = posMs; return i < 0 || i >= N ? 0 : p[i] / 1000.0; }
    double dur(int i) { long[] d = durMs; return i < 0 || i >= N ? 0 : d[i] / 1000.0; }
    boolean stuck(int i) { boolean[] k = stuck; return i >= 0 && i < N && k[i]; }
    void soft(int i, boolean on) { if (i >= 0 && i < N) ui.post(() -> soft[i] = on); }
    double still(int i) { long[] q = stillMs; return i < 0 || i >= N ? 0 : q[i] / 1000.0; }
    void volume(int i, boolean on) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { loud[i] = on; if (exo[i] != null) exo[i].setVolume(on ? level : 0f); told(); });
    }
    void stop(int i) {
        if (i < 0 || i >= N) return;
        ui.post(() -> { url[i] = null; rect[i] = null; loud[i] = false; free(i); told(); });
    }
    // (2.5.7) lowered or silent while another app speaks (Player.java soundFocus)
    private float level = 1f;
    Runnable changed;
    private void told() { if (changed != null) changed.run(); }
    boolean heard() { for (int i = 0; i < N; i++) if (loud[i] && exo[i] != null) return true; return false; }
    void level(float f) { level = f; for (int i = 0; i < N; i++) if (exo[i] != null) exo[i].setVolume(loud[i] ? f : 0f); }
    void replace() { ui.post(() -> { for (int i = 0; i < N; i++) place(i); }); }

    /* The app in the background: the decoders go back to the device; the same tiles again on return */
    void suspend() { ui.post(() -> { away = true; for (int i = 0; i < N; i++) free(i); told(); }); }
    void restore() { ui.post(() -> { if (!away) return; away = false; for (int i = 0; i < N; i++) start(i); ticking(); }); }
    /* The page is gone (MainActivity.pageGone) or the app closes: at once, on Android's main thread, before a new page goes over the video */
    void releaseNow() { for (int i = 0; i < N; i++) { url[i] = null; rect[i] = null; loud[i] = false; free(i); } away = false; }
}
