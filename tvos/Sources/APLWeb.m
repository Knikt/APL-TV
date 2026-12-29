#import "APLWeb.h"
#import <dlfcn.h>
#import <objc/message.h>

#define ASK(ret, ...) ((ret(*)(id, SEL, ##__VA_ARGS__))objc_msgSend)

static Class named(NSString *n) {
    static dispatch_once_t once;
    dispatch_once(&once, ^{
        for (NSString *p in @[@"/System/Library/Frameworks/WebKit.framework/WebKit", @"/System/Library/PrivateFrameworks/WebKit.framework/WebKit"])
            if (dlopen(p.UTF8String, RTLD_NOW)) return;
    });
    return NSClassFromString(n);
}
static BOOL put(id o, NSString *key, id value) {
    @try { [o setValue:value forKey:key]; return YES; } @catch (NSException *e) { NSLog(@"APLTV web: no %@", key); return NO; }
}

@interface APLWeb ()
@property (nonatomic, readwrite, nullable) UIView *view;
@end

@implementation APLWeb {
    NSURL *_page, *_folder;
}

- (instancetype)initWithScript:(NSString *)script store:(NSURL *)store {
    self = [super init];
    Class View = named(@"WKWebView"), Config = named(@"WKWebViewConfiguration"), Script = named(@"WKUserScript");
    if (!View || !Config || !Script) return self;
    id cfg = [Config new], prefs = [cfg valueForKey:@"preferences"];
    // the page comes from the app (file://) and talks to IPTV providers, which send no CORS headers (as MainActivity.java)
    put(cfg, @"allowUniversalAccessFromFileURLs", @YES);
    put(prefs, @"allowFileAccessFromFileURLs", @YES);
    put(cfg, @"allowsInlineMediaPlayback", @YES);
    put(cfg, @"mediaTypesRequiringUserActionForPlayback", @0);
#if DEBUG
    put(prefs, @"developerExtrasEnabled", @YES);
#endif
    id kept = [self storeAt:store];
    if (kept) put(cfg, @"websiteDataStore", kept);
    SEL init = NSSelectorFromString(@"initWithSource:injectionTime:forMainFrameOnly:");
    id s = ASK(id, NSString *, NSInteger, BOOL)([Script alloc], init, script, 0, YES);
    [[cfg valueForKey:@"userContentController"] performSelector:NSSelectorFromString(@"addUserScript:") withObject:s];

    UIView *v = ASK(id, CGRect, id)([View alloc], NSSelectorFromString(@"initWithFrame:configuration:"), CGRectMake(0, 0, 1920, 1080), cfg);
    if (!v) return self;
    put(v, @"UIDelegate", self);
    put(v, @"navigationDelegate", self);
    // the video plays under the page
    v.opaque = NO;
    v.backgroundColor = UIColor.clearColor;
    UIScrollView *scroll = [v valueForKey:@"scrollView"];
    scroll.backgroundColor = UIColor.clearColor;
    scroll.scrollEnabled = NO;
    scroll.contentInsetAdjustmentBehavior = UIScrollViewContentInsetAdjustmentNever;      // (1047 points high otherwise: the TV's edges left out)
    // the remote is the app's (Screen.swift): the page never has the focus
    v.userInteractionEnabled = NO;
#if DEBUG
    if (@available(tvOS 16.4, *)) put(v, @"inspectable", @YES);
#endif
    _view = v;
    return self;
}

/* What the page keeps goes in the app's caches, the only folder an Apple TV lets it write in: WebKit's own choice
   (Library/WebKit) is refused there, and nothing would be kept from one start to the next. */
- (id)storeAt:(NSURL *)folder {
    Class Conf = named(@"_WKWebsiteDataStoreConfiguration"), Store = named(@"WKWebsiteDataStore");
    SEL with = NSSelectorFromString(@"_initWithConfiguration:");
    if (!Conf || ![Store instancesRespondToSelector:with]) return nil;
    id c = [Conf new];
    [[NSFileManager defaultManager] createDirectoryAtURL:folder withIntermediateDirectories:YES attributes:nil error:NULL];
    NSDictionary *places = @{ @"generalStorageDirectory": @"Storage", @"_webStorageDirectory": @"LocalStorage", @"_indexedDBDatabaseDirectory": @"IndexedDB", @"networkCacheDirectory": @"Network",
                              @"_cacheStorageDirectory": @"CacheStorage", @"_serviceWorkerRegistrationDirectory": @"ServiceWorkers", @"_webSQLDatabaseDirectory": @"WebSQL",
                              @"_cookieStorageFile": @"Cookies.binarycookies", @"hstsStorageDirectory": @"HSTS", @"mediaCacheDirectory": @"MediaCache", @"mediaKeysStorageDirectory": @"MediaKeys",
                              @"_resourceLoadStatisticsDirectory": @"Statistics", @"applicationCacheDirectory": @"AppCache", @"deviceIdHashSaltsStorageDirectory": @"Salts" };
    for (NSString *k in places) {
        NSString *bare = [k hasPrefix:@"_"] ? [k substringFromIndex:1] : k;
        NSString *set = [NSString stringWithFormat:@"%@set%@%@:", [k hasPrefix:@"_"] ? @"_" : @"", [bare substringToIndex:1].uppercaseString, [bare substringFromIndex:1]];
        SEL sel = NSSelectorFromString(set);
        if ([c respondsToSelector:sel]) @try { ASK(void, id)(c, sel, [folder URLByAppendingPathComponent:places[k]]); } @catch (NSException *e) { NSLog(@"APLTV web: %@ refused", k); }
    }
    @try { return ASK(id, id)([Store alloc], with, c); } @catch (NSException *e) { NSLog(@"APLTV web: its own folder refused: %@", e.reason); return nil; }
}

- (void)open:(NSURL *)page folder:(NSURL *)folder {
    _page = page; _folder = folder;
    if (_view) ASK(id, id, id)(_view, NSSelectorFromString(@"loadFileURL:allowingReadAccessToURL:"), page, folder);
}
- (void)reload { if (_page) [self open:_page folder:_folder]; }
- (void)run:(NSString *)js { [self run:js done:nil]; }
- (void)run:(NSString *)js done:(void (^)(id, NSError *))done {
    if (_view) ASK(void, id, id)(_view, NSSelectorFromString(@"evaluateJavaScript:completionHandler:"), js, done);
}

#pragma mark - WebKit's delegates

- (void)webView:(id)w runJavaScriptTextInputPanelWithPrompt:(NSString *)prompt defaultText:(NSString *)text initiatedByFrame:(id)frame completionHandler:(void (^)(NSString *))done {
    NSString *r = nil;
    if ([prompt hasPrefix:@"apltv:"] && [[frame valueForKey:@"mainFrame"] boolValue] && _asked) r = _asked([prompt substringFromIndex:6], text ?: @"[]");
    done(r);
}
// a link never takes the page away: only its own files are shown in it (a frame inside it goes where it wants)
- (void)webView:(id)w decidePolicyForNavigationAction:(id)action decisionHandler:(void (^)(NSInteger))decide {
    id frame = [action valueForKey:@"targetFrame"];
    NSURL *u = [[action valueForKey:@"request"] URL];
    BOOL top = !frame || [[frame valueForKey:@"mainFrame"] boolValue];
    decide(!top || u.isFileURL || [u.scheme isEqualToString:@"about"] ? 1 : 0);
}
- (void)webView:(id)w didFailProvisionalNavigation:(id)n withError:(NSError *)e { if (_failed) _failed(e.localizedDescription); }
- (void)webViewWebContentProcessDidTerminate:(id)w { if (_died) _died(); }

@end
