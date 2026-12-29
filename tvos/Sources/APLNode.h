#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/* The Node that APL TV's helper (app/service/service.js) runs on, on an Apple TV: Apple's own JavaScriptCore, with what
   the helper asks of Node written here (files, network, zlib, cryptography) and in helper/node.js (its modules).
   Everything of it lives on one queue, as a Node has one thread. */
@interface APLNode : NSObject
/// folder: where the .js files are; data: the folder the helper may write in; log: each line it says.
- (instancetype)initWithFolder:(NSString *)folder data:(NSString *)data log:(void (^)(NSString *line))log;
/// vars: put on `global` before the first file runs. files: run in this order, each as a Node module.
- (void)start:(NSArray<NSString *> *)files vars:(NSDictionary *)vars;
/// Runs a line of JavaScript on the helper's queue; its value, as text, comes back there.
- (void)run:(NSString *)js done:(nullable void (^)(NSString *_Nullable value))done;
@end

NS_ASSUME_NONNULL_END
