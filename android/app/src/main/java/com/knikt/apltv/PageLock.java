package com.knikt.apltv;

import android.content.Context;
import android.os.Build;
import java.io.File;
import java.io.RandomAccessFile;
import java.nio.channels.FileLock;
import java.nio.channels.OverlappingFileLockException;

/* (3.8.4, crash report #483: a Formuler Z mini that installed an update) From Android 9 on, the page's data folder belongs to
   one process at a time: WebView keeps a lock on a file of it, tries 1.6 s, then throws and APL TV closed. Opened again right
   after an update or a stop, on a slow device, the process of before may take longer to go away. APL TV then waits for it on
   a black screen instead (MainActivity.onCreate). The lock file is never deleted to go faster: the old process may still
   hold the page's lists and settings open, and two of them at once would lose them. */
final class PageLock {
    private PageLock() { }
    static final int EVERY = 400, AT_MOST = 100;             // ms between two looks; 40 s in all, then WebView decides
    private static volatile boolean ours;                    // this process has its page: the lock is its own
    private static int looks;

    /* This process is about to make its page: from here on the file is never opened again (closing it would give up the
       lock WebView has just taken: a process's locks on a file go with the first of its openings that closes) */
    static void taken() { ours = true; }

    /* Another process still holds the page's folder */
    static boolean held(Context c) {
        if (ours || Build.VERSION.SDK_INT < 28 || looks >= AT_MOST) return false;
        File f = new File(c.getDir("webview", Context.MODE_PRIVATE), "webview_data.lock");
        if (!f.exists()) return false;
        try (RandomAccessFile r = new RandomAccessFile(f, "rw"); FileLock l = r.getChannel().tryLock()) {
            if (l != null) { if (looks > 0) android.util.Log.i("APLTV", "the page's folder is free after " + looks * EVERY + " ms"); return false; }
        } catch (OverlappingFileLockException e) { return false; } catch (Exception e) { return false; }
        if (looks++ == 0) android.util.Log.i("APLTV", "the page's folder is still held by the process of before: APL TV waits");
        return true;
    }
}
