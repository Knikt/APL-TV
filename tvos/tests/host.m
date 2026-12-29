/* host.m: the Apple TV's helper on a Mac, for tests: host <data folder> <JSON of the variables> <file.js>...
   Built by tools/make-tvos.py --host. Its log goes to the standard output. */
#import "../Sources/APLNode.h"
int main(int c, const char **v) {
    @autoreleasepool {
        setvbuf(stdout, NULL, _IOLBF, 0);
        NSMutableArray *files = [NSMutableArray array];
        for (int i = 4; i < c; i++) [files addObject:@(v[i])];
        NSDictionary *vars = [NSJSONSerialization JSONObjectWithData:[@(v[3]) dataUsingEncoding:NSUTF8StringEncoding] options:0 error:NULL] ?: @{};
        APLNode *n = [[APLNode alloc] initWithFolder:@(v[1]) data:@(v[2]) log:^(NSString *l) { printf("%s\n", l.UTF8String); if ([l isEqualToString:@"##exit"]) exit(0); }];
        [n start:files vars:vars];
        dispatch_main();
    }
}
