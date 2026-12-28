package com.knikt.apltv;

import android.content.Context;
import android.content.SharedPreferences;

import java.net.Socket;
import java.net.URL;
import java.security.KeyStore;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Collections;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;

import javax.net.ssl.HostnameVerifier;
import javax.net.ssl.HttpsURLConnection;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLSession;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.TrustManager;
import javax.net.ssl.TrustManagerFactory;
import javax.net.ssl.X509ExtendedTrustManager;

/* (3.8.3, #221) A server whose certificate is not valid, for the video players. Many IPTV providers have an expired or
   self-made certificate: the helper reads their list all the same (Helper.java get, tlsMayRelax), and ExoPlayer refused
   their channels and films, a full list where nothing plays. The same rule here as in the helper and on a computer
   (desktop/certs.js): only a server the player was just refused by, never one that showed a valid certificate once
   (someone on the network could break it on purpose to read a login), and only for the players' own requests: every other
   connection keeps Android's own check, untouched. Nothing is installed before the first such refusal. Android 7 and
   later (before, Android does not say which server a certificate is for). */
@androidx.media3.common.util.UnstableApi
@android.annotation.TargetApi(24)
final class Tls {
    private Tls() {}
    private static final Set<String> in = Collections.synchronizedSet(new HashSet<>());
    private static volatile String refused = "";
    private static boolean on = false;

    private static boolean ours() { return Thread.currentThread().getName().startsWith("ExoPlayer"); }
    private static String low(String h) { return h == null ? "" : h.toLowerCase(Locale.US); }
    private static SharedPreferences seen(Context c) { return c.getApplicationContext().getSharedPreferences("tls_ok", Context.MODE_PRIVATE); }

    static boolean about(Throwable e) {
        for (Throwable t = e; t != null; t = t.getCause()) if (t instanceof CertificateException || t instanceof javax.net.ssl.SSLPeerUnverifiedException) return true;
        return false;
    }
    /** ExoPlayer asks a server that fails again and again for 6 s before it says so: a certificate refused stays refused. */
    static class Policy extends androidx.media3.exoplayer.upstream.DefaultLoadErrorHandlingPolicy {
        @Override public long getRetryDelayMsFor(androidx.media3.exoplayer.upstream.LoadErrorHandlingPolicy.LoadErrorInfo i) { return about(i.exception) ? androidx.media3.common.C.TIME_UNSET : super.getRetryDelayMsFor(i); }
    }
    /** A player's failure: true when its cause was a certificate and the server is let in now (play it again). */
    static boolean letIn(Context c, Throwable e, String url) {
        if (android.os.Build.VERSION.SDK_INT < 24) return false;
        if (!about(e)) return false;
        String h = "";
        // the server that was refused: the video's own at first, then the one a redirect or a playlist leads to
        if (on) h = refused; else try { URL u = new URL(url); if ("https".equalsIgnoreCase(u.getProtocol())) h = low(u.getHost()); } catch (Exception x) { /* no server */ }
        refused = "";
        if (!install(c)) return false;
        if (h.isEmpty()) return url != null && url.toLowerCase(Locale.US).startsWith("http:") && in.add("?" + url);       // http leading to https: asked once more, to know which
        if (seen(c).getBoolean(h, false) || !in.add(h)) return false;
        Set<String> kept = new HashSet<>(seen(c).getStringSet(KEPT, Collections.<String>emptySet()));
        if (kept.size() < 60 && kept.add(h)) seen(c).edit().putStringSet(KEPT, kept).apply();
        return true;
    }
    private static final String KEPT = " let in";
    /** The servers let in before on this device: at once. */
    static void again(Context c) {
        if (on || android.os.Build.VERSION.SDK_INT < 24) return;
        Set<String> kept = seen(c).getStringSet(KEPT, Collections.<String>emptySet());
        boolean any = false;
        for (String h : kept) if (!seen(c).getBoolean(h, false)) any |= in.add(h);
        if (any) install(c);
    }

    private static synchronized boolean install(Context c) {
        if (on) return true;
        try {
            TrustManagerFactory f = TrustManagerFactory.getInstance(TrustManagerFactory.getDefaultAlgorithm());
            f.init((KeyStore) null);
            X509ExtendedTrustManager sys = null;
            for (TrustManager t : f.getTrustManagers()) if (t instanceof X509ExtendedTrustManager) sys = (X509ExtendedTrustManager) t;
            if (sys == null) return false;
            SSLContext s = SSLContext.getInstance("TLS");
            s.init(null, new TrustManager[] { new Check(sys, seen(c)) }, null);
            final HostnameVerifier names = HttpsURLConnection.getDefaultHostnameVerifier();
            HttpsURLConnection.setDefaultSSLSocketFactory(s.getSocketFactory());
            HttpsURLConnection.setDefaultHostnameVerifier((host, session) -> {
                if (names.verify(host, session)) return true;
                if (!ours()) return false;
                if (in.contains(low(host))) return true;
                refused = low(host);
                return false;
            });
            on = true;
        } catch (Exception e) { return false; }
        return true;
    }

    // Android's own check first, always; its refusal is lifted for a server let in, for a player's request only
    private static final class Check extends X509ExtendedTrustManager {
        private final X509ExtendedTrustManager sys;
        private final SharedPreferences seen;
        Check(X509ExtendedTrustManager sys, SharedPreferences seen) { this.sys = sys; this.seen = seen; }
        private void after(CertificateException e, SSLSession s) throws CertificateException {
            String h = s == null ? "" : low(s.getPeerHost());
            if (e == null) { if (ours() && !h.isEmpty() && !seen.getBoolean(h, false)) seen.edit().putBoolean(h, true).apply(); return; }
            if (!ours() || h.isEmpty()) throw e;
            if (in.contains(h)) return;
            refused = h;
            throw e;
        }
        @Override public void checkServerTrusted(X509Certificate[] c, String how, Socket s) throws CertificateException {
            CertificateException no = null;
            try { sys.checkServerTrusted(c, how, s); } catch (CertificateException e) { no = e; }
            after(no, s instanceof SSLSocket ? ((SSLSocket) s).getHandshakeSession() : null);
        }
        @Override public void checkServerTrusted(X509Certificate[] c, String how, SSLEngine s) throws CertificateException {
            CertificateException no = null;
            try { sys.checkServerTrusted(c, how, s); } catch (CertificateException e) { no = e; }
            after(no, s == null ? null : s.getHandshakeSession());
        }
        @Override public void checkServerTrusted(X509Certificate[] c, String how) throws CertificateException { sys.checkServerTrusted(c, how); }
        @Override public void checkClientTrusted(X509Certificate[] c, String how) throws CertificateException { sys.checkClientTrusted(c, how); }
        @Override public void checkClientTrusted(X509Certificate[] c, String how, Socket s) throws CertificateException { sys.checkClientTrusted(c, how, s); }
        @Override public void checkClientTrusted(X509Certificate[] c, String how, SSLEngine s) throws CertificateException { sys.checkClientTrusted(c, how, s); }
        @Override public X509Certificate[] getAcceptedIssuers() { return sys.getAcceptedIssuers(); }
    }
}
