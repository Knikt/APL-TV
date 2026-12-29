#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/* APL TV's page on an Apple TV. tvOS has WebKit, for its own use: no header, no permission from Apple's store. This app
   isn't on that store. Everything WebKit is asked here, by name, and each name is looked for first: on a tvOS that has
   taken one away, `view` is nil or the setting is left out, and the app says so instead of closing. */
@interface APLWeb : NSObject
/// nil: this tvOS has no WebKit to give.
@property (nonatomic, readonly, nullable) UIView *view;
/// The page's call to the app (prompt("apltv:<name>", <JSON>)): the answer, as JSON. On the main thread, from the page itself only, never from a frame in it.
@property (nonatomic, copy, nullable) NSString *_Nullable (^asked)(NSString *name, NSString *args);
/// The page's process stopped (memory, a crash).
@property (nonatomic, copy, nullable) void (^died)(void);
@property (nonatomic, copy, nullable) void (^failed)(NSString *why);
/// script: run in the page before its own files. store: the folder for what the page keeps.
- (instancetype)initWithScript:(NSString *)script store:(NSURL *)store;
- (void)open:(NSURL *)page folder:(NSURL *)folder;
- (void)reload;
- (void)run:(NSString *)js;
- (void)run:(NSString *)js done:(nullable void (^)(id _Nullable value, NSError *_Nullable error))done;
@end

NS_ASSUME_NONNULL_END
