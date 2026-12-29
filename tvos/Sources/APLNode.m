/* APLNode.m: see APLNode.h. The functions given to helper/node.js as `native`, in five groups: bytes, zlib and
   cryptography, files, network (TCP and TLS by Network.framework, UDP by a plain socket), timers.
   Errors: a file function returns -errno; a network one says it in an event. Events all go through one function of
   helper/node.js, native.event(kind, id, a, b, c), always on the helper's queue. */
#import "APLNode.h"
#import <JavaScriptCore/JavaScriptCore.h>
#import <Network/Network.h>
#import <CommonCrypto/CommonCrypto.h>
#import <Security/Security.h>
#import <zlib.h>
#import <arpa/inet.h>
#import <dirent.h>
#import <fcntl.h>
#import <ifaddrs.h>
#import <net/if.h>
#import <netdb.h>
#import <netinet/tcp.h>
#import <sys/mount.h>
#import <sys/stat.h>
#import <sys/socket.h>

@interface APLInflate : NSObject { @public z_stream z; BOOL any, gzip, over; } @end
@implementation APLInflate
- (void)dealloc { inflateEnd(&z); }
@end

@interface APLHash : NSObject { @public int kind; CC_MD5_CTX md5; CC_SHA1_CTX sha1; CC_SHA256_CTX sha256; } @end
@implementation APLHash @end

@interface APLAes : NSObject { @public CCCryptorRef c; } @end
@implementation APLAes
- (void)dealloc { if (c) CCCryptorRelease(c); }
@end

// a connection: one the helper makes (c, Network.framework: TLS, IPv4 and IPv6), or one that comes to it (io, a plain socket)
@interface APLTcp : NSObject { @public nw_connection_t c; dispatch_io_t io; int fd; BOOL want, asking, open, over; }
- (void)stop;
@end
@implementation APLTcp
- (void)stop { over = YES; if (c) nw_connection_cancel(c); else dispatch_io_close(io, DISPATCH_IO_STOP); }
@end

@interface APLDoor : NSObject { @public dispatch_source_t src; } @end
@implementation APLDoor @end

@interface APLUdp : NSObject { @public int fd; dispatch_source_t src; } @end
@implementation APLUdp @end

@implementation APLNode {
    NSString *_folder, *_data;
    void (^_log)(NSString *);
    dispatch_queue_t _q;
    JSContext *_js;
    JSGlobalContextRef _ctx;
    JSObjectRef _event;
    NSMutableDictionary<NSNumber *, id> *_things;       // what the page of helper/node.js holds by a number
    int _last;
}

static APLNode *gNode;                  // one helper, as long as the app runs: the C functions below find it here

#pragma mark - bytes in, bytes out

typedef struct { uint8_t *p; size_t n; } Bytes;

static Bytes bytesOf(JSContextRef ctx, JSValueRef v) {
    Bytes b = { NULL, 0 };
    if (!v || !JSValueIsObject(ctx, v)) return b;
    JSObjectRef o = (JSObjectRef)v;
    JSTypedArrayType t = JSValueGetTypedArrayType(ctx, v, NULL);
    if (t == kJSTypedArrayTypeNone) return b;
    if (t == kJSTypedArrayTypeArrayBuffer) { b.p = JSObjectGetArrayBufferBytesPtr(ctx, o, NULL); b.n = JSObjectGetArrayBufferByteLength(ctx, o, NULL); return b; }
    // (the pointer is the whole buffer's, not where this array starts in it)
    uint8_t *base = JSObjectGetTypedArrayBytesPtr(ctx, o, NULL);
    b.n = JSObjectGetTypedArrayByteLength(ctx, o, NULL);
    b.p = base ? base + JSObjectGetTypedArrayByteOffset(ctx, o, NULL) : NULL;
    return b;
}
static void freeBytes(void *p, void *x) { free(p); }
static JSValueRef own(JSContextRef ctx, void *p, size_t n) { return JSObjectMakeArrayBufferWithBytesNoCopy(ctx, p ?: malloc(1), n, freeBytes, NULL, NULL); }
static JSValueRef copied(JSContextRef ctx, const void *p, size_t n) { void *m = malloc(n ?: 1); if (n) memcpy(m, p, n); return own(ctx, m, n); }
static JSValueRef num(JSContextRef ctx, double d) { return JSValueMakeNumber(ctx, d); }
static JSValueRef str(JSContextRef ctx, NSString *s) { JSStringRef r = JSStringCreateWithCFString((__bridge CFStringRef)(s ?: @"")); JSValueRef v = JSValueMakeString(ctx, r); JSStringRelease(r); return v; }
static double numArg(JSContextRef ctx, size_t n, const JSValueRef a[], size_t i, double d) { if (i >= n || JSValueIsUndefined(ctx, a[i]) || JSValueIsNull(ctx, a[i])) return d; double x = JSValueToNumber(ctx, a[i], NULL); return isnan(x) ? d : x; }
static NSString *strArg(JSContextRef ctx, size_t n, const JSValueRef a[], size_t i) {
    if (i >= n) return @"";
    JSStringRef r = JSValueToStringCopy(ctx, a[i], NULL);
    if (!r) return @"";
    NSString *s = CFBridgingRelease(JSStringCopyCFString(NULL, r));
    JSStringRelease(r);
    return s ?: @"";
}
static void thrown(JSContextRef ctx, JSValueRef *ex, NSString *m) { if (!ex) return; JSValueRef v = str(ctx, m); *ex = JSObjectMakeError(ctx, 1, &v, NULL); }
/* a part [from, to) of a Buffer, whatever numbers it was asked with */
static Bytes part(JSContextRef ctx, size_t n, const JSValueRef a[]) {
    Bytes b = bytesOf(ctx, n ? a[0] : NULL);
    double f = numArg(ctx, n, a, 1, 0), t = numArg(ctx, n, a, 2, b.n);
    f = MAX(0, MIN(f, b.n)); t = MAX(f, MIN(t, b.n));
    b.p += (size_t)f; b.n = (size_t)t - (size_t)f;
    return b;
}

#define FN(name) static JSValueRef name(JSContextRef ctx, JSObjectRef fn, JSObjectRef me, size_t n, const JSValueRef a[], JSValueRef *ex)

FN(n_utf8) {
    Bytes b = part(ctx, n, a);
    UniChar *o = malloc(sizeof(UniChar) * (b.n + 1));
    size_t k = 0, i = 0;
    while (i < b.n) {
        uint8_t c = b.p[i];
        if (c < 0x80) { o[k++] = c; i++; continue; }
        int more = c >= 0xC2 && c <= 0xDF ? 1 : (c & 0xF0) == 0xE0 ? 2 : c >= 0xF0 && c <= 0xF4 ? 3 : 0;
        uint32_t u = more == 1 ? c & 0x1F : more == 2 ? c & 0x0F : c & 7;
        int j = 1;
        for (; j <= more && i + j < b.n; j++) {
            uint8_t d = b.p[i + j], lo = 0x80, hi = 0xBF;
            if (j == 1) { if (c == 0xE0) lo = 0xA0; else if (c == 0xED) hi = 0x9F; else if (c == 0xF0) lo = 0x90; else if (c == 0xF4) hi = 0x8F; }
            if (d < lo || d > hi) break;
            u = u << 6 | (d & 0x3F);
        }
        if (!more || j <= more) { o[k++] = 0xFFFD; i += j; continue; }       // not UTF-8: one mark for the broken character
        if (u >= 0x10000) { u -= 0x10000; o[k++] = 0xD800 + (u >> 10); o[k++] = 0xDC00 + (u & 0x3FF); } else o[k++] = u;
        i += more + 1;
    }
    JSStringRef s = JSStringCreateWithCharacters(o, k);
    JSValueRef v = JSValueMakeString(ctx, s);
    JSStringRelease(s); free(o);
    return v;
}
FN(n_latin1) {
    Bytes b = part(ctx, n, a);
    UniChar *o = malloc(sizeof(UniChar) * (b.n + 1));
    for (size_t i = 0; i < b.n; i++) o[i] = b.p[i];
    JSStringRef s = JSStringCreateWithCharacters(o, b.n);
    JSValueRef v = JSValueMakeString(ctx, s);
    JSStringRelease(s); free(o);
    return v;
}
FN(n_hex) {
    Bytes b = part(ctx, n, a);
    static const char *d = "0123456789abcdef";
    char *o = malloc(b.n * 2 + 1);
    for (size_t i = 0; i < b.n; i++) { o[i * 2] = d[b.p[i] >> 4]; o[i * 2 + 1] = d[b.p[i] & 15]; }
    o[b.n * 2] = 0;
    JSStringRef s = JSStringCreateWithUTF8CString(o);
    JSValueRef v = JSValueMakeString(ctx, s);
    JSStringRelease(s); free(o);
    return v;
}
FN(n_base64) { Bytes b = part(ctx, n, a); return str(ctx, [[NSData dataWithBytesNoCopy:b.p ?: (uint8_t *)"" length:b.n freeWhenDone:NO] base64EncodedStringWithOptions:0]); }
// text to bytes: the string's own characters read once, whatever the encoding
FN(n_bytes) {
    NSString *enc = strArg(ctx, n, a, 1);
    JSStringRef s = n ? JSValueToStringCopy(ctx, a[0], ex) : NULL;
    if (!s) return JSValueMakeUndefined(ctx);
    size_t len = JSStringGetLength(s);
    const JSChar *c = JSStringGetCharactersPtr(s);
    JSValueRef v;
    if ([enc isEqualToString:@"latin1"]) {
        uint8_t *o = malloc(len ?: 1);
        for (size_t i = 0; i < len; i++) o[i] = (uint8_t)c[i];
        v = own(ctx, o, len);
    } else if ([enc isEqualToString:@"hex"]) {
        uint8_t *o = malloc(len / 2 + 1); size_t k = 0;
        #define HEX(x) ((x) >= '0' && (x) <= '9' ? (x) - '0' : ((x) | 32) >= 'a' && ((x) | 32) <= 'f' ? ((x) | 32) - 'a' + 10 : -1)
        for (size_t i = 0; i + 1 < len; i += 2) { int h = HEX(c[i]), l = HEX(c[i + 1]); if (h < 0 || l < 0) break; o[k++] = h << 4 | l; }
        v = own(ctx, o, k);
    } else if ([enc isEqualToString:@"base64"]) {
        uint8_t *o = malloc(len * 3 / 4 + 3); size_t k = 0; uint32_t w = 0; int bits = 0;
        for (size_t i = 0; i < len; i++) {
            JSChar x = c[i]; int d;
            if (x >= 'A' && x <= 'Z') d = x - 'A'; else if (x >= 'a' && x <= 'z') d = x - 'a' + 26; else if (x >= '0' && x <= '9') d = x - '0' + 52;
            else if (x == '+' || x == '-') d = 62; else if (x == '/' || x == '_') d = 63; else if (x == '=') break; else continue;
            w = w << 6 | d; bits += 6;
            if (bits >= 8) { bits -= 8; o[k++] = w >> bits & 255; }
        }
        v = own(ctx, o, k);
    } else {
        uint8_t *o = malloc(len * 3 + 1); size_t k = 0;
        for (size_t i = 0; i < len; i++) {
            uint32_t u = c[i];
            if (u >= 0xD800 && u <= 0xDBFF && i + 1 < len && c[i + 1] >= 0xDC00 && c[i + 1] <= 0xDFFF) u = 0x10000 + ((u - 0xD800) << 10) + (c[++i] - 0xDC00);
            else if (u >= 0xD800 && u <= 0xDFFF) u = 0xFFFD;
            if (u < 0x80) o[k++] = u;
            else if (u < 0x800) { o[k++] = 0xC0 | u >> 6; o[k++] = 0x80 | (u & 63); }
            else if (u < 0x10000) { o[k++] = 0xE0 | u >> 12; o[k++] = 0x80 | (u >> 6 & 63); o[k++] = 0x80 | (u & 63); }
            else { o[k++] = 0xF0 | u >> 18; o[k++] = 0x80 | (u >> 12 & 63); o[k++] = 0x80 | (u >> 6 & 63); o[k++] = 0x80 | (u & 63); }
        }
        v = own(ctx, realloc(o, k ?: 1), k);
    }
    JSStringRelease(s);
    return v;
}
FN(n_find) {
    if (n < 2) return num(ctx, -1);
    Bytes h = bytesOf(ctx, a[0]), w = bytesOf(ctx, a[1]);
    double f = numArg(ctx, n, a, 2, 0);
    if (f < 0) f = MAX(0, f + h.n);
    if (f > h.n || !w.n || w.n > h.n - (size_t)f) return num(ctx, -1);
    uint8_t *at = memmem(h.p + (size_t)f, h.n - (size_t)f, w.p, w.n);
    return num(ctx, at ? at - h.p : -1);
}
FN(n_compare) {
    if (n < 2) return num(ctx, 0);
    Bytes x = bytesOf(ctx, a[0]), y = bytesOf(ctx, a[1]);
    int c = MIN(x.n, y.n) ? memcmp(x.p, y.p, MIN(x.n, y.n)) : 0;
    return num(ctx, c < 0 ? -1 : c > 0 ? 1 : x.n < y.n ? -1 : x.n > y.n ? 1 : 0);
}

#pragma mark - what is kept by a number

static double keep(id thing) { APLNode *me = gNode; me->_things[@(++me->_last)] = thing; return me->_last; }
static id kept(JSContextRef ctx, size_t n, const JSValueRef a[]) { return gNode->_things[@((int)numArg(ctx, n, a, 0, 0))]; }
FN(n_drop) { [gNode->_things removeObjectForKey:@((int)numArg(ctx, n, a, 0, 0))]; return JSValueMakeUndefined(ctx); }

#pragma mark - zlib, cryptography

FN(n_inflate) {
    APLInflate *i = [APLInflate new];
    int bits = (int)numArg(ctx, n, a, 0, 47);            // 47: gzip or zlib, said by its first bytes; -15: neither around it
    i->gzip = bits > 15;
    if (inflateInit2(&i->z, bits) != Z_OK) { thrown(ctx, ex, @"zlib"); return JSValueMakeUndefined(ctx); }
    return num(ctx, keep(i));
}
FN(n_inflatePush) {           // (id, bytes, room): one piece of what comes out, or null; [piece, how much was read, whether it is the end]
    APLInflate *i = kept(ctx, n, a);
    Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL);
    if (![i isKindOfClass:APLInflate.class]) { thrown(ctx, ex, @"zlib: closed"); return JSValueMakeUndefined(ctx); }
    size_t room = 131072;
    uint8_t *o = malloc(room);
    i->z.next_in = b.p; i->z.avail_in = (uInt)b.n; i->z.next_out = o; i->z.avail_out = (uInt)room;
    int r = i->over ? Z_STREAM_END : inflate(&i->z, Z_NO_FLUSH);
    size_t got = room - i->z.avail_out, used = b.n - i->z.avail_in;
    if (r == Z_STREAM_END && i->gzip && used < b.n && b.p[used] == 0x1f) { inflateReset(&i->z); r = Z_OK; }       // another gzip member after this one
    if (r == Z_STREAM_END) i->over = YES;
    if (r != Z_OK && r != Z_STREAM_END && r != Z_BUF_ERROR) { free(o); thrown(ctx, ex, [NSString stringWithFormat:@"%s", i->z.msg ?: "incorrect data"]); return JSValueMakeUndefined(ctx); }
    JSValueRef v[3] = { got ? own(ctx, realloc(o, got), got) : JSValueMakeNull(ctx), num(ctx, i->over ? b.n : used), JSValueMakeBoolean(ctx, i->over) };
    if (!got) free(o);
    return JSObjectMakeArray(ctx, 3, v, NULL);
}
FN(n_hash) {
    NSString *k = strArg(ctx, n, a, 0).lowercaseString;
    APLHash *h = [APLHash new];
    h->kind = [k isEqualToString:@"md5"] ? 1 : [k isEqualToString:@"sha1"] ? 2 : [k isEqualToString:@"sha256"] ? 3 : 0;
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    if (h->kind == 1) CC_MD5_Init(&h->md5); else if (h->kind == 2) CC_SHA1_Init(&h->sha1); else if (h->kind == 3) CC_SHA256_Init(&h->sha256);
#pragma clang diagnostic pop
    else { thrown(ctx, ex, @"Digest method not supported"); return JSValueMakeUndefined(ctx); }
    return num(ctx, keep(h));
}
FN(n_hashAdd) {
    APLHash *h = kept(ctx, n, a); Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL);
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    if (h && b.n) { if (h->kind == 1) CC_MD5_Update(&h->md5, b.p, (CC_LONG)b.n); else if (h->kind == 2) CC_SHA1_Update(&h->sha1, b.p, (CC_LONG)b.n); else CC_SHA256_Update(&h->sha256, b.p, (CC_LONG)b.n); }
#pragma clang diagnostic pop
    return JSValueMakeUndefined(ctx);
}
FN(n_hashEnd) {
    APLHash *h = kept(ctx, n, a); uint8_t o[32]; size_t len = 0;
    if (!h) { thrown(ctx, ex, @"Digest already called"); return JSValueMakeUndefined(ctx); }
#pragma clang diagnostic push
#pragma clang diagnostic ignored "-Wdeprecated-declarations"
    if (h->kind == 1) { CC_MD5_Final(o, &h->md5); len = 16; } else if (h->kind == 2) { CC_SHA1_Final(o, &h->sha1); len = 20; } else { CC_SHA256_Final(o, &h->sha256); len = 32; }
#pragma clang diagnostic pop
    n_drop(ctx, fn, me, n, a, ex);
    return copied(ctx, o, len);
}
FN(n_aes) {                   // (key, iv, padding): AES-128-CBC, to read
    Bytes k = bytesOf(ctx, n ? a[0] : NULL), iv = bytesOf(ctx, n > 1 ? a[1] : NULL);
    APLAes *x = [APLAes new];
    if (k.n != 16 || iv.n != 16) { thrown(ctx, ex, k.n != 16 ? @"Invalid key length" : @"Invalid initialization vector"); return JSValueMakeUndefined(ctx); }
    CCCryptorCreate(kCCDecrypt, kCCAlgorithmAES, numArg(ctx, n, a, 2, 1) ? kCCOptionPKCS7Padding : 0, k.p, k.n, iv.p, &x->c);
    return num(ctx, keep(x));
}
FN(n_aesAdd) {
    APLAes *x = kept(ctx, n, a); Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL); size_t got = 0;
    if (!x) { thrown(ctx, ex, @"Unsupported state"); return JSValueMakeUndefined(ctx); }
    uint8_t *o = malloc(b.n + 32);
    CCCryptorUpdate(x->c, b.p, b.n, o, b.n + 32, &got);
    return own(ctx, o, got);
}
FN(n_aesEnd) {
    APLAes *x = kept(ctx, n, a); uint8_t o[32]; size_t got = 0;
    if (!x) { thrown(ctx, ex, @"Unsupported state"); return JSValueMakeUndefined(ctx); }
    CCCryptorStatus s = CCCryptorFinal(x->c, o, 32, &got);
    n_drop(ctx, fn, me, n, a, ex);
    if (s != kCCSuccess) { thrown(ctx, ex, @"bad decrypt: wrong final block length"); return JSValueMakeUndefined(ctx); }
    return copied(ctx, o, got);
}
FN(n_random) { size_t k = (size_t)numArg(ctx, n, a, 0, 0); uint8_t *o = malloc(k ?: 1); if (SecRandomCopyBytes(kSecRandomDefault, k, o) != errSecSuccess) { free(o); thrown(ctx, ex, @"no random numbers"); return JSValueMakeUndefined(ctx); } return own(ctx, o, k); }
FN(n_verify) {                // (a P-256 public key as in its PEM, the bytes, their ECDSA signature): SHA-256
    Bytes k = bytesOf(ctx, n ? a[0] : NULL), b = bytesOf(ctx, n > 1 ? a[1] : NULL), s = bytesOf(ctx, n > 2 ? a[2] : NULL);
    if (k.n < 65 || k.p[k.n - 65] != 4) return JSValueMakeBoolean(ctx, false);
    NSData *raw = [NSData dataWithBytes:k.p + k.n - 65 length:65];               // the point, after what says which curve it is on
    SecKeyRef key = SecKeyCreateWithData((__bridge CFDataRef)raw, (__bridge CFDictionaryRef)@{ (id)kSecAttrKeyType: (id)kSecAttrKeyTypeECSECPrimeRandom, (id)kSecAttrKeyClass: (id)kSecAttrKeyClassPublic, (id)kSecAttrKeySizeInBits: @256 }, NULL);
    BOOL ok = key && SecKeyVerifySignature(key, kSecKeyAlgorithmECDSASignatureMessageX962SHA256, (__bridge CFDataRef)[NSData dataWithBytes:b.p length:b.n], (__bridge CFDataRef)[NSData dataWithBytes:s.p length:s.n], NULL);
    if (key) CFRelease(key);
    return JSValueMakeBoolean(ctx, ok);
}

#pragma mark - files

#define PATH(i) strArg(ctx, n, a, i).fileSystemRepresentation
static JSValueRef told(JSContextRef ctx, double r) { return num(ctx, r < 0 ? -errno : r); }
#define SAID(r) told(ctx, r)
FN(n_open) { return SAID(open(PATH(0), (int)numArg(ctx, n, a, 1, O_RDONLY) | O_CLOEXEC, (mode_t)numArg(ctx, n, a, 2, 0644))); }
FN(n_close) { return SAID(close((int)numArg(ctx, n, a, 0, -1))); }
FN(n_read) {                  // (fd, buffer, from in it, how much, place in the file or null)
    Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL); size_t at = (size_t)numArg(ctx, n, a, 2, 0), len = (size_t)numArg(ctx, n, a, 3, 0); double pos = numArg(ctx, n, a, 4, -1);
    if (at > b.n) at = b.n;
    if (len > b.n - at) len = b.n - at;
    ssize_t r = pos >= 0 ? pread((int)numArg(ctx, n, a, 0, -1), b.p + at, len, (off_t)pos) : read((int)numArg(ctx, n, a, 0, -1), b.p + at, len);
    return SAID(r);
}
FN(n_write) {
    Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL); size_t at = (size_t)numArg(ctx, n, a, 2, 0), len = (size_t)numArg(ctx, n, a, 3, b.n), done = 0; double pos = numArg(ctx, n, a, 4, -1);
    int fd = (int)numArg(ctx, n, a, 0, -1);
    if (at > b.n) at = b.n;
    if (len > b.n - at) len = b.n - at;
    while (done < len) {
        ssize_t r = pos >= 0 ? pwrite(fd, b.p + at + done, len - done, (off_t)pos + done) : write(fd, b.p + at + done, len - done);
        if (r < 0) { if (errno == EINTR) continue; return num(ctx, -errno); }
        done += r;
    }
    return num(ctx, done);
}
static JSValueRef statOf(JSContextRef ctx, int r, struct stat *s) {
    if (r < 0) return num(ctx, -errno);
    JSValueRef v[6] = { num(ctx, s->st_mode), num(ctx, s->st_size), num(ctx, s->st_mtimespec.tv_sec * 1000.0 + s->st_mtimespec.tv_nsec / 1e6), num(ctx, s->st_ino), num(ctx, s->st_dev), num(ctx, s->st_ctimespec.tv_sec * 1000.0) };
    return JSObjectMakeArray(ctx, 6, v, NULL);
}
FN(n_stat) { struct stat s; return statOf(ctx, stat(PATH(0), &s), &s); }
FN(n_lstat) { struct stat s; return statOf(ctx, lstat(PATH(0), &s), &s); }
FN(n_fstat) { struct stat s; return statOf(ctx, fstat((int)numArg(ctx, n, a, 0, -1), &s), &s); }
FN(n_list) {
    DIR *d = opendir(PATH(0));
    if (!d) return num(ctx, -errno);
    NSMutableArray *l = [NSMutableArray array];
    for (struct dirent *e; (e = readdir(d));) { NSString *s = @(e->d_name); if (s && ![s isEqualToString:@"."] && ![s isEqualToString:@".."]) [l addObject:s]; }
    closedir(d);
    return [JSValue valueWithObject:l inContext:gNode->_js].JSValueRef;
}
FN(n_mkdir) { return SAID(mkdir(PATH(0), 0755)); }
FN(n_unlink) { return SAID(unlink(PATH(0))); }
FN(n_rmdir) { return SAID(rmdir(PATH(0))); }
FN(n_rename) { return SAID(rename(PATH(0), PATH(1))); }
FN(n_truncate) { return SAID(ftruncate((int)numArg(ctx, n, a, 0, -1), (off_t)numArg(ctx, n, a, 1, 0))); }
FN(n_sync) { return SAID(fsync((int)numArg(ctx, n, a, 0, -1))); }
FN(n_access) { return SAID(access(PATH(0), (int)numArg(ctx, n, a, 1, 0))); }
FN(n_real) { char o[PATH_MAX]; return realpath(PATH(0), o) ? str(ctx, @(o)) : num(ctx, -errno); }
FN(n_statfs) {
    struct statfs s;
    if (statfs(PATH(0), &s) < 0) return num(ctx, -errno);
    JSValueRef v[4] = { num(ctx, s.f_bsize), num(ctx, s.f_blocks), num(ctx, s.f_bfree), num(ctx, s.f_bavail) };
    return JSObjectMakeArray(ctx, 4, v, NULL);
}

#pragma mark - events

- (void)say:(const char *)kind id:(double)i a:(JSValueRef)x b:(JSValueRef)y c:(JSValueRef)z {
    if (!_event) return;
    JSValueRef none = JSValueMakeUndefined(_ctx), ex = NULL, v[5] = { str(_ctx, @(kind)), num(_ctx, i), x ?: none, y ?: none, z ?: none };
    JSObjectCallAsFunction(_ctx, _event, NULL, 5, v, &ex);
    if (ex) [self failed:[JSValue valueWithJSValueRef:ex inContext:_js]];
}
- (void)failed:(JSValue *)e { _log([NSString stringWithFormat:@"error %@ %@", e, [e isObject] ? [e valueForProperty:@"stack"] : @""]); }
#define SAY(k, i, x, y, z) [gNode say:k id:i a:x b:y c:z]

FN(n_timer) {
    double t = numArg(ctx, n, a, 0, 0), ms = MAX(0, MIN(numArg(ctx, n, a, 1, 0), 2147483647.0));
    if (ms <= 0) dispatch_async(gNode->_q, ^{ SAY("timer", t, NULL, NULL, NULL); });
    else dispatch_after(dispatch_time(DISPATCH_TIME_NOW, (int64_t)(ms * NSEC_PER_MSEC)), gNode->_q, ^{ SAY("timer", t, NULL, NULL, NULL); });
    return JSValueMakeUndefined(ctx);
}
FN(n_log) { gNode->_log(strArg(ctx, n, a, 0)); return JSValueMakeUndefined(ctx); }
FN(n_event) { gNode->_event = (JSObjectRef)a[0]; JSValueProtect(gNode->_ctx, a[0]); return JSValueMakeUndefined(ctx); }

#pragma mark - TCP and TLS

static NSString *nameOf(int c) {
    switch (c) {
        case ECONNREFUSED: return @"ECONNREFUSED"; case ECONNRESET: return @"ECONNRESET"; case ETIMEDOUT: return @"ETIMEDOUT"; case EHOSTUNREACH: return @"EHOSTUNREACH";
        case ENETUNREACH: return @"ENETUNREACH"; case EADDRINUSE: return @"EADDRINUSE"; case EPIPE: return @"EPIPE"; case ENETDOWN: return @"ENETDOWN"; case ECANCELED: return @"ECONNABORTED"; case ENOTCONN: return @"ENOTCONN";
        default: return [NSString stringWithFormat:@"E%d", c];
    }
}
static NSString *codeOf(nw_error_t e) {
    int c = nw_error_get_error_code(e);
    if (nw_error_get_error_domain(e) == nw_error_domain_dns) return @"ENOTFOUND";
    if (nw_error_get_error_domain(e) == nw_error_domain_tls) return c <= -9807 && c >= -9843 && c != -9824 && c != -9836 ? @"ERR_TLS_CERT" : @"EPROTO";
    return nameOf(c);
}
static NSString *textOf(nw_error_t e) { CFErrorRef c = nw_error_copy_cf_error(e); NSString *s = CFBridgingRelease(CFErrorCopyDescription(c)); CFRelease(c); return s; }

- (JSValueRef)bytes:(dispatch_data_t)d {
    size_t len = dispatch_data_get_size(d); uint8_t *o = malloc(len ?: 1);
    dispatch_data_apply(d, ^bool(dispatch_data_t r, size_t at, const void *p, size_t k) { memcpy(o + at, p, k); return true; });
    return own(_ctx, o, len);
}
- (void)read:(APLTcp *)t id:(int)i {
    if (t->asking || !t->want || !t->open || t->over) return;
    t->asking = YES;
    if (t->io) {
        dispatch_io_read(t->io, 0, 65536, _q, ^(bool done, dispatch_data_t d, int e) {
            if (done) t->asking = NO;
            if (t->over) return;
            size_t len = d ? dispatch_data_get_size(d) : 0;
            if (len) SAY("data", i, [self bytes:d], NULL, NULL);
            if (t->over || !done) return;
            if (e) { [t stop]; SAY("error", i, str(self->_ctx, nameOf(e)), str(self->_ctx, @(strerror(e))), NULL); return; }
            if (!len) { t->want = NO; SAY("end", i, NULL, NULL, NULL); return; }
            [self read:t id:i];
        });
        return;
    }
    nw_connection_receive(t->c, 1, 65536, ^(dispatch_data_t d, nw_content_context_t x, bool whole, nw_error_t e) {
        t->asking = NO;
        if (t->over) return;
        if (d) {
            SAY("data", i, [self bytes:d], NULL, NULL);
        }
        if (t->over) return;
        if (e) { t->over = YES; nw_connection_cancel(t->c); SAY("error", i, str(self->_ctx, codeOf(e)), str(self->_ctx, textOf(e)), NULL); return; }
        // (whole is said with the last bytes of the connection only: x is final)
        if (whole && (!x || nw_content_context_get_is_final(x))) { t->want = NO; SAY("end", i, NULL, NULL, NULL); return; }
        [self read:t id:i];
    });
}
- (int)hold:(nw_connection_t)c {
    APLTcp *t = [APLTcp new];
    t->c = c; t->want = YES;
    int i = (int)keep(t);
    nw_connection_set_queue(c, _q);
    __block nw_error_t waited = nil;
    nw_connection_set_state_changed_handler(c, ^(nw_connection_state_t s, nw_error_t e) {
        if (t->over && s != nw_connection_state_cancelled) return;
        if (s == nw_connection_state_ready) { t->open = YES; SAY("connect", i, NULL, NULL, NULL); [self read:t id:i]; }
        // (Network.framework waits for a better network where Node gives up: a refusal is said at once)
        else if (s == nw_connection_state_failed || (s == nw_connection_state_waiting && e)) {
            waited = e; t->over = YES; nw_connection_cancel(c);
            SAY("error", i, str(self->_ctx, codeOf(waited)), str(self->_ctx, textOf(waited)), NULL);
        }
        else if (s == nw_connection_state_cancelled) { t->over = YES; [self->_things removeObjectForKey:@(i)]; SAY("close", i, NULL, NULL, NULL); }
    });
    return i;
}
FN(n_connect) {               // (host, port, TLS, any certificate, the name to ask for, 4 for IPv4 only)
    NSString *host = strArg(ctx, n, a, 0), *name = strArg(ctx, n, a, 4); BOOL tls = numArg(ctx, n, a, 2, 0), any = numArg(ctx, n, a, 3, 0), v4 = numArg(ctx, n, a, 5, 0) == 4;
    APLNode *node = gNode;
    dispatch_queue_t q = node->_q;
    nw_endpoint_t to = nw_endpoint_create_host(host.UTF8String, [NSString stringWithFormat:@"%d", (int)numArg(ctx, n, a, 1, 0)].UTF8String);
    nw_parameters_t p = nw_parameters_create_secure_tcp(!tls ? NW_PARAMETERS_DISABLE_PROTOCOL : ^(nw_protocol_options_t o) {
        sec_protocol_options_t s = nw_tls_copy_sec_protocol_options(o);
        if (name.length) sec_protocol_options_set_tls_server_name(s, name.UTF8String);
        sec_protocol_options_add_tls_application_protocol(s, "http/1.1");
        if (any) sec_protocol_options_set_verify_block(s, ^(sec_protocol_metadata_t m, sec_trust_t t, sec_protocol_verify_complete_t done) { done(true); }, q);
    }, ^(nw_protocol_options_t o) { nw_tcp_options_set_no_delay(o, true); nw_tcp_options_set_enable_keepalive(o, true); });
    nw_parameters_set_prefer_no_proxy(p, true);
    if (v4) nw_ip_options_set_version(nw_protocol_stack_copy_internet_protocol(nw_parameters_copy_default_protocol_stack(p)), nw_ip_version_4);
    nw_connection_t c = nw_connection_create(to, p);
    int i = [node hold:c];
    nw_connection_start(c);
    return num(ctx, i);
}
FN(n_send) {                  // (id, bytes, whether they are the last)
    APLTcp *t = kept(ctx, n, a); Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL); BOOL last = numArg(ctx, n, a, 2, 0);
    int i = (int)numArg(ctx, n, a, 0, 0);
    if (![t isKindOfClass:APLTcp.class] || t->over) return JSValueMakeBoolean(ctx, false);
    dispatch_data_t d = b.n ? dispatch_data_create(b.p, b.n, gNode->_q, DISPATCH_DATA_DESTRUCTOR_DEFAULT) : NULL;
    double len = b.n;
    if (t->io) {
        int fd = t->fd;
        dispatch_io_write(t->io, 0, d ?: dispatch_data_empty, gNode->_q, ^(bool done, dispatch_data_t rest, int e) {
            if (!done || t->over) return;
            if (e) { [t stop]; SAY("error", i, str(gNode->_ctx, nameOf(e)), str(gNode->_ctx, @(strerror(e))), NULL); return; }
            if (last) shutdown(fd, SHUT_WR);
            SAY("sent", i, num(gNode->_ctx, len), JSValueMakeBoolean(gNode->_ctx, last), NULL);
        });
        return JSValueMakeBoolean(ctx, true);
    }
    nw_connection_send(t->c, d, last ? NW_CONNECTION_FINAL_MESSAGE_CONTEXT : NW_CONNECTION_DEFAULT_STREAM_CONTEXT, last || !d, ^(nw_error_t e) {
        if (!t->over) SAY("sent", i, num(gNode->_ctx, len), JSValueMakeBoolean(gNode->_ctx, last), NULL);
    });
    return JSValueMakeBoolean(ctx, true);
}
FN(n_want) { APLTcp *t = kept(ctx, n, a); if ([t isKindOfClass:APLTcp.class]) { t->want = numArg(ctx, n, a, 1, 0); [gNode read:t id:(int)numArg(ctx, n, a, 0, 0)]; } return JSValueMakeUndefined(ctx); }
FN(n_shut) { APLTcp *t = kept(ctx, n, a); if ([t isKindOfClass:APLTcp.class]) { if (!t->over) [t stop]; } return JSValueMakeUndefined(ctx); }
FN(n_listen) {                // (port, this device only): a number, or -errno. A plain socket: Network.framework refuses a port left a moment ago (TIME_WAIT)
    APLNode *node = gNode;
    int fd = socket(AF_INET, SOCK_STREAM, 0), yes = 1;
    struct sockaddr_in me4 = { .sin_len = sizeof(me4), .sin_family = AF_INET, .sin_port = htons((int)numArg(ctx, n, a, 0, 0)), .sin_addr.s_addr = htonl(numArg(ctx, n, a, 1, 0) ? INADDR_LOOPBACK : INADDR_ANY) };
    socklen_t len = sizeof me4;
    setsockopt(fd, SOL_SOCKET, SO_REUSEADDR, &yes, sizeof yes);
    if (fd < 0 || bind(fd, (struct sockaddr *)&me4, len) < 0 || listen(fd, 128) < 0) { int e = errno; if (fd >= 0) close(fd); return num(ctx, -e); }
    getsockname(fd, (struct sockaddr *)&me4, &len);
    fcntl(fd, F_SETFL, O_NONBLOCK);
    APLDoor *door = [APLDoor new];
    int i = (int)keep(door), port = ntohs(me4.sin_port);
    door->src = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, fd, 0, node->_q);
    dispatch_source_set_event_handler(door->src, ^{
        struct sockaddr_in f; socklen_t fl = sizeof f; int c;
        while ((c = accept(fd, (struct sockaddr *)&f, &fl)) >= 0) {
            int on = 1;
            fcntl(c, F_SETFL, O_NONBLOCK);
            setsockopt(c, SOL_SOCKET, SO_NOSIGPIPE, &on, sizeof on);
            setsockopt(c, IPPROTO_TCP, TCP_NODELAY, &on, sizeof on);
            APLTcp *t = [APLTcp new];
            int k = (int)keep(t);
            t->fd = c; t->want = t->open = YES;
            t->io = dispatch_io_create(DISPATCH_IO_STREAM, c, node->_q, ^(int e) { close(c); [node->_things removeObjectForKey:@(k)]; SAY("close", k, NULL, NULL, NULL); });
            dispatch_io_set_low_water(t->io, 1);
            char h[INET_ADDRSTRLEN]; inet_ntop(AF_INET, &f.sin_addr, h, sizeof h);
            SAY("client", i, num(node->_ctx, k), str(node->_ctx, @(h)), num(node->_ctx, ntohs(f.sin_port)));
            [node read:t id:k];
            fl = sizeof f;
        }
    });
    dispatch_source_set_cancel_handler(door->src, ^{ close(fd); [node->_things removeObjectForKey:@(i)]; SAY("close", i, NULL, NULL, NULL); });
    dispatch_resume(door->src);
    dispatch_async(node->_q, ^{ SAY("listening", i, num(node->_ctx, port), NULL, NULL); });
    return num(ctx, i);
}
FN(n_unlisten) { APLDoor *d = kept(ctx, n, a); if ([d isKindOfClass:APLDoor.class]) dispatch_source_cancel(d->src); return JSValueMakeUndefined(ctx); }

#pragma mark - UDP, names, this device

FN(n_udp) {
    APLUdp *u = [APLUdp new];
    u->fd = socket(AF_INET, SOCK_DGRAM, 0);
    struct sockaddr_in me4 = { .sin_len = sizeof(me4), .sin_family = AF_INET, .sin_port = htons((int)numArg(ctx, n, a, 0, 0)), .sin_addr.s_addr = INADDR_ANY };
    if (u->fd < 0 || bind(u->fd, (struct sockaddr *)&me4, sizeof me4) < 0) { int e = errno; if (u->fd >= 0) close(u->fd); return num(ctx, -e); }
    fcntl(u->fd, F_SETFL, O_NONBLOCK);
    int i = (int)keep(u), fd = u->fd;
    u->src = dispatch_source_create(DISPATCH_SOURCE_TYPE_READ, fd, 0, gNode->_q);
    dispatch_source_set_event_handler(u->src, ^{
        uint8_t b[65536]; struct sockaddr_in f; socklen_t fl = sizeof f; ssize_t r;
        for (int k = 0; k < 64 && (r = recvfrom(fd, b, sizeof b, 0, (struct sockaddr *)&f, &fl)) >= 0; k++) {
            char h[INET_ADDRSTRLEN]; inet_ntop(AF_INET, &f.sin_addr, h, sizeof h);
            JSContextRef c = gNode->_ctx;
            SAY("message", i, copied(c, b, r), str(c, @(h)), num(c, ntohs(f.sin_port)));
            fl = sizeof f;
        }
    });
    dispatch_source_set_cancel_handler(u->src, ^{ close(fd); });
    dispatch_resume(u->src);
    return num(ctx, i);
}
FN(n_udpSend) {               // (id, bytes, address, port)
    APLUdp *u = kept(ctx, n, a); Bytes b = bytesOf(ctx, n > 1 ? a[1] : NULL);
    struct sockaddr_in to = { .sin_len = sizeof(to), .sin_family = AF_INET, .sin_port = htons((int)numArg(ctx, n, a, 3, 0)) };
    if (!u || inet_pton(AF_INET, strArg(ctx, n, a, 2).UTF8String, &to.sin_addr) != 1) return num(ctx, -EINVAL);
    return SAID(sendto(u->fd, b.p, b.n, 0, (struct sockaddr *)&to, sizeof to));
}
FN(n_udpPort) { APLUdp *u = kept(ctx, n, a); struct sockaddr_in s; socklen_t l = sizeof s; return num(ctx, u && getsockname(u->fd, (struct sockaddr *)&s, &l) == 0 ? ntohs(s.sin_port) : 0); }
FN(n_udpClose) { APLUdp *u = kept(ctx, n, a); if (u) { dispatch_source_cancel(u->src); n_drop(ctx, fn, me, n, a, ex); } return JSValueMakeUndefined(ctx); }
FN(n_lookup) {                // (a number for the answer, host)
    double i = numArg(ctx, n, a, 0, 0); NSString *h = strArg(ctx, n, a, 1); APLNode *node = gNode;
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
        struct addrinfo ask = { .ai_socktype = SOCK_STREAM }, *r = NULL;
        NSMutableArray *l = [NSMutableArray array];
        if (getaddrinfo(h.UTF8String, NULL, &ask, &r) == 0) for (struct addrinfo *x = r; x; x = x->ai_next) {
            char o[INET6_ADDRSTRLEN];
            const void *p = x->ai_family == AF_INET ? (void *)&((struct sockaddr_in *)x->ai_addr)->sin_addr : (void *)&((struct sockaddr_in6 *)x->ai_addr)->sin6_addr;
            if (inet_ntop(x->ai_family, p, o, sizeof o)) [l addObject:@{ @"address": @(o), @"family": x->ai_family == AF_INET ? @4 : @6 }];
        }
        if (r) freeaddrinfo(r);
        dispatch_async(node->_q, ^{ SAY("names", i, [JSValue valueWithObject:l inContext:node->_js].JSValueRef, NULL, NULL); });
    });
    return JSValueMakeUndefined(ctx);
}
FN(n_nets) {
    struct ifaddrs *l = NULL; NSMutableArray *o = [NSMutableArray array];
    if (getifaddrs(&l) == 0) for (struct ifaddrs *x = l; x; x = x->ifa_next) {
        if (!x->ifa_addr || x->ifa_addr->sa_family != AF_INET || !(x->ifa_flags & IFF_UP)) continue;
        char h[INET_ADDRSTRLEN]; inet_ntop(AF_INET, &((struct sockaddr_in *)x->ifa_addr)->sin_addr, h, sizeof h);
        [o addObject:@{ @"name": @(x->ifa_name), @"address": @(h), @"family": @"IPv4", @"internal": @((x->ifa_flags & IFF_LOOPBACK) != 0) }];
    }
    if (l) freeifaddrs(l);
    return [JSValue valueWithObject:o inContext:gNode->_js].JSValueRef;
}

#pragma mark - start

- (instancetype)initWithFolder:(NSString *)folder data:(NSString *)data log:(void (^)(NSString *))log {
    if ((self = [super init])) {
        _folder = folder; _data = data; _log = [log copy];
        _things = [NSMutableDictionary dictionary];
        _q = dispatch_queue_create("com.knikt.apltv.helper", dispatch_queue_attr_make_with_qos_class(DISPATCH_QUEUE_SERIAL_WITH_AUTORELEASE_POOL, QOS_CLASS_USER_INITIATED, 0));
    }
    return self;
}
- (NSString *)source:(NSString *)file { return [NSString stringWithContentsOfFile:[_folder stringByAppendingPathComponent:file] encoding:NSUTF8StringEncoding error:NULL]; }
- (void)start:(NSArray<NSString *> *)files vars:(NSDictionary *)vars {
    dispatch_async(_q, ^{
        gNode = self;
        self->_js = [JSContext new];
        self->_js.name = @"APL TV helper";
        self->_ctx = self->_js.JSGlobalContextRef;
        __weak APLNode *me = self;
        self->_js.exceptionHandler = ^(JSContext *c, JSValue *e) { [me failed:e]; };
        static const struct { const char *name; JSObjectCallAsFunctionCallback fn; } all[] = {
            { "utf8", n_utf8 }, { "latin1", n_latin1 }, { "hex", n_hex }, { "base64", n_base64 }, { "bytes", n_bytes }, { "find", n_find }, { "compare", n_compare }, { "drop", n_drop },
            { "inflate", n_inflate }, { "inflatePush", n_inflatePush }, { "hash", n_hash }, { "hashAdd", n_hashAdd }, { "hashEnd", n_hashEnd }, { "aes", n_aes }, { "aesAdd", n_aesAdd }, { "aesEnd", n_aesEnd }, { "random", n_random }, { "verify", n_verify },
            { "open", n_open }, { "close", n_close }, { "read", n_read }, { "write", n_write }, { "stat", n_stat }, { "lstat", n_lstat }, { "fstat", n_fstat }, { "list", n_list }, { "mkdir", n_mkdir }, { "unlink", n_unlink }, { "rmdir", n_rmdir },
            { "rename", n_rename }, { "truncate", n_truncate }, { "sync", n_sync }, { "access", n_access }, { "real", n_real }, { "statfs", n_statfs },
            { "timer", n_timer }, { "log", n_log }, { "onEvent", n_event }, { "connect", n_connect }, { "send", n_send }, { "want", n_want }, { "shut", n_shut }, { "listen", n_listen }, { "unlisten", n_unlisten },
            { "udp", n_udp }, { "udpSend", n_udpSend }, { "udpPort", n_udpPort }, { "udpClose", n_udpClose }, { "lookup", n_lookup }, { "nets", n_nets },
        };
        JSValue *native = [JSValue valueWithNewObjectInContext:self->_js];
        for (size_t i = 0; i < sizeof all / sizeof *all; i++) {
            JSStringRef s = JSStringCreateWithUTF8CString(all[i].name);
            JSObjectSetProperty(self->_ctx, (JSObjectRef)native.JSValueRef, s, JSObjectMakeFunctionWithCallback(self->_ctx, s, all[i].fn), kJSPropertyAttributeNone, NULL);
            JSStringRelease(s);
        }
        native[@"data"] = self->_data;
        native[@"folder"] = self->_folder;
        native[@"totalmem"] = @(NSProcessInfo.processInfo.physicalMemory);
        self->_js[@"native"] = native;
        self->_js[@"vars"] = vars;
        [self->_js evaluateScript:[self source:@"node.js"] withSourceURL:[NSURL URLWithString:@"node.js"]];
        for (NSString *f in files) {
            NSString *src = [self source:f];
            if (!src) { self->_log([f stringByAppendingString:@": not in the app"]); continue; }
            // a Node module: its own scope, and a `return` at its top is allowed (service.js has one). On one line, so its line numbers stay
            JSValue *fn = [self->_js evaluateScript:[NSString stringWithFormat:@"(function (exports, require, module, __filename, __dirname) {%@\n})", src] withSourceURL:[NSURL URLWithString:f]];
            if (fn.isObject) [self->_js[@"runModule"] callWithArguments:@[f, fn]];
        }
    });
}
- (void)run:(NSString *)js done:(void (^)(NSString *))done {
    dispatch_async(_q, ^{ JSValue *v = [self->_js evaluateScript:js]; if (done) done(v.isUndefined || v.isNull ? nil : v.toString); });
}
@end
