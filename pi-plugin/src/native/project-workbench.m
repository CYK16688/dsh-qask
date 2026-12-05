// Trusted, local Pi project UI. Only the main document can request the system folder picker.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <signal.h>
#import <unistd.h>

static NSURL *projectURL(NSString *input) {
    NSURLComponents *parts = [NSURLComponents componentsWithString:input];
    if (![parts.scheme isEqual:@"http"] || ![parts.host isEqual:@"127.0.0.1"] ||
        parts.user || parts.password || parts.fragment || parts.port.integerValue < 1 || parts.port.integerValue > 65535 ||
        [parts.percentEncodedPath rangeOfString:@"^/w/[A-Za-z0-9_-]{32}/$" options:NSRegularExpressionSearch].location == NSNotFound) return nil;
    NSSet *allowed = [NSSet setWithArray:@[@"cwd", @"session", @"run"]];
    NSMutableSet *seen = [NSMutableSet set];
    for (NSURLQueryItem *item in parts.queryItems) {
        if (![allowed containsObject:item.name] || !item.value.length || [seen containsObject:item.name]) return nil;
        [seen addObject:item.name];
    }
    return parts.URL;
}

@interface ProjectWindow : NSObject <NSApplicationDelegate, WKNavigationDelegate, WKUIDelegate>
@property(nonatomic,strong) NSURL *entry;
@property(nonatomic,strong) NSWindow *window;
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic) BOOL ready;
- (BOOL)trusted:(WKFrameInfo *)frame;
- (void)chooseDirectory:(void (^)(NSURL *))complete;
@end

@interface ProjectDirectoryPicker : NSObject <WKScriptMessageHandlerWithReply>
@property(nonatomic,weak) ProjectWindow *project;
@end

@implementation ProjectDirectoryPicker
- (void)userContentController:(WKUserContentController *)controller
    didReceiveScriptMessage:(WKScriptMessage *)message replyHandler:(void (^)(id, NSString *))reply {
    ProjectWindow *project = self.project;
    if (message.webView != project.web || ![project trusted:message.frameInfo] ||
        ![message.body isKindOfClass:NSString.class] || ![message.body isEqual:@"pickDirectory"]) {
        reply(nil, @"无法从此页面选择目录。");
        return;
    }
    [project chooseDirectory:^(NSURL *url) { reply(url.path ?: NSNull.null, nil); }];
}
@end

@implementation ProjectWindow
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
    config.preferences.javaScriptCanOpenWindowsAutomatically = NO;
    ProjectDirectoryPicker *picker = [ProjectDirectoryPicker new];
    picker.project = self;
    [config.userContentController addScriptMessageHandlerWithReply:picker contentWorld:WKContentWorld.pageWorld name:@"qaskProject"];
    self.web = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    self.web.navigationDelegate = self;
    self.web.UIDelegate = self;
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0, 0, 1180, 760)
        styleMask:NSWindowStyleMaskTitled | NSWindowStyleMaskClosable | NSWindowStyleMaskMiniaturizable | NSWindowStyleMaskResizable
        backing:NSBackingStoreBuffered defer:NO];
    self.window.contentMinSize = NSMakeSize(580, 420);
    self.window.releasedWhenClosed = NO;
    self.window.title = @"请外援 · 图形工作台";
    self.window.contentView = self.web;

    // The HTTP application also supplies CSP. Limit the WebKit view itself to resources
    // under this instance's mount. Blob and data images are local attachment previews.
    NSString *path = [NSURLComponents componentsWithURL:self.entry resolvingAgainstBaseURL:NO].percentEncodedPath;
    NSString *prefix = [NSString stringWithFormat:@"^http://127[.]0[.]0[.]1:%@%@",
        self.entry.port, path];
    NSArray *rules = @[
        @{@"trigger":@{@"url-filter":@".*"}, @"action":@{@"type":@"block"}},
        @{@"trigger":@{@"url-filter":prefix}, @"action":@{@"type":@"ignore-previous-rules"}},
        @{@"trigger":@{@"url-filter":@"^data:", @"resource-type":@[@"image"]}, @"action":@{@"type":@"ignore-previous-rules"}},
        @{@"trigger":@{@"url-filter":@"^blob:", @"resource-type":@[@"image"]},
          @"action":@{@"type":@"ignore-previous-rules"}}
    ];
    NSString *json = [[NSString alloc] initWithData:[NSJSONSerialization dataWithJSONObject:rules options:0 error:nil] encoding:NSUTF8StringEncoding];
    NSString *identifier = [@"qask-project-" stringByAppendingString:NSUUID.UUID.UUIDString];
    WKContentRuleListStore *store = WKContentRuleListStore.defaultStore;
    [store compileContentRuleListForIdentifier:identifier encodedContentRuleList:json completionHandler:^(WKContentRuleList *list, NSError *error) {
        if (!list || error) { [NSApp terminate:nil]; return; }
        [self.web.configuration.userContentController addContentRuleList:list];
        [store removeContentRuleListForIdentifier:identifier completionHandler:^(NSError *removalError) {}];
        [self.window center];
        [self.window makeKeyAndOrderFront:nil];
        [NSApp activateIgnoringOtherApps:YES];
        [self.web loadRequest:[NSURLRequest requestWithURL:self.entry]];
    }];
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)app { return YES; }
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    decision(action.targetFrame.isMainFrame && [action.request.URL isEqual:self.entry]
        ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decision {
    NSHTTPURLResponse *http = [response.response isKindOfClass:NSHTTPURLResponse.class] ? (NSHTTPURLResponse *)response.response : nil;
    BOOL allowed = response.isForMainFrame && [http.URL isEqual:self.entry] && http.statusCode == 200 &&
        [http.MIMEType.lowercaseString isEqual:@"text/html"] && response.canShowMIMEType;
    decision(allowed ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
    if (!allowed && !self.ready) [NSApp terminate:nil];
}
- (void)webView:(WKWebView *)web didFinishNavigation:(WKNavigation *)navigation {
    if (!self.ready && [web.URL isEqual:self.entry]) {
        self.ready = YES;
        fprintf(stdout, "READY\n"); fflush(stdout);
    }
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (!self.ready) [NSApp terminate:nil];
}
- (void)webView:(WKWebView *)web didFailNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (!self.ready) [NSApp terminate:nil];
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web { [NSApp terminate:nil]; }
- (BOOL)trusted:(WKFrameInfo *)frame { return frame.isMainFrame && [frame.request.URL isEqual:self.entry]; }
- (void)chooseDirectory:(void (^)(NSURL *))complete {
    if (self.window.attachedSheet) { complete(nil); return; }
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.title = @"选择项目目录";
    panel.prompt = @"选择";
    panel.canChooseDirectories = YES;
    panel.canChooseFiles = NO;
    panel.allowsMultipleSelection = NO;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        complete(result == NSModalResponseOK ? panel.URL : nil);
    }];
}
- (void)webView:(WKWebView *)web runOpenPanelWithParameters:(WKOpenPanelParameters *)parameters initiatedByFrame:(WKFrameInfo *)frame
    completionHandler:(void (^)(NSArray<NSURL *> *))complete {
    if (![self trusted:frame]) { complete(nil); return; }
    NSOpenPanel *panel = NSOpenPanel.openPanel;
    panel.canChooseDirectories = parameters.allowsDirectories;
    panel.canChooseFiles = !parameters.allowsDirectories;
    panel.allowsMultipleSelection = parameters.allowsMultipleSelection;
    [panel beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        complete(result == NSModalResponseOK ? panel.URLs : nil);
    }];
}
- (void)webView:(WKWebView *)web runJavaScriptConfirmPanelWithMessage:(NSString *)message initiatedByFrame:(WKFrameInfo *)frame
    completionHandler:(void (^)(BOOL))complete {
    if (![self trusted:frame]) { complete(NO); return; }
    NSAlert *alert = [NSAlert new]; alert.messageText = message;
    [alert addButtonWithTitle:@"确认"]; [alert addButtonWithTitle:@"取消"];
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        complete(result == NSAlertFirstButtonReturn);
    }];
}
@end

static dispatch_source_t watchSignal(int number, dispatch_block_t action) {
    signal(number, SIG_IGN);
    dispatch_source_t watcher = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL, number, 0, dispatch_get_main_queue());
    dispatch_source_set_event_handler(watcher, action); dispatch_resume(watcher);
    return watcher;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 1) return 64;
        pid_t parent = getppid();
        if (parent <= 1) return 0;
        char input[32768];
        if (!fgets(input, sizeof(input), stdin)) return 64;
        size_t length = strlen(input);
        if (!length || input[length - 1] != '\n') return 64;
        NSString *line = [[NSString alloc] initWithBytes:input length:length-1 encoding:NSUTF8StringEncoding];
        NSURL *entry = line ? projectURL(line) : nil;
        if (!entry) return 64;
        [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
        ProjectWindow *app = [ProjectWindow new]; app.entry = entry; NSApp.delegate = app;
        __attribute__((objc_precise_lifetime)) dispatch_source_t stop = watchSignal(SIGTERM, ^{[NSApp terminate:nil];});
        __attribute__((objc_precise_lifetime)) dispatch_source_t focus = watchSignal(SIGUSR1, ^{
            [app.window deminiaturize:nil]; [NSApp activateIgnoringOtherApps:YES]; [app.window makeKeyAndOrderFront:nil];
        });
        __attribute__((objc_precise_lifetime)) dispatch_source_t parentExit = dispatch_source_create(
            DISPATCH_SOURCE_TYPE_PROC, parent, DISPATCH_PROC_EXIT, dispatch_get_main_queue());
        if (!parentExit) return 70;
        dispatch_source_set_event_handler(parentExit, ^{[NSApp terminate:nil];}); dispatch_resume(parentExit);
        if (getppid() != parent) return 0;
        NSMenu *menu = [NSMenu new]; NSMenuItem *appMenu = [NSMenuItem new]; [menu addItem:appMenu];
        appMenu.submenu = [NSMenu new]; [appMenu.submenu addItemWithTitle:@"关闭工作台" action:@selector(performClose:) keyEquivalent:@"w"];
        [appMenu.submenu addItemWithTitle:@"退出图形工作台" action:@selector(terminate:) keyEquivalent:@"q"];
        NSMenuItem *edit = [NSMenuItem new]; [menu addItem:edit]; edit.submenu = [[NSMenu alloc] initWithTitle:@"编辑"];
        for (NSArray *item in @[@[@"撤销",@"undo:",@"z"],@[@"剪切",@"cut:",@"x"],@[@"复制",@"copy:",@"c"],@[@"粘贴",@"paste:",@"v"],@[@"全选",@"selectAll:",@"a"]])
            [edit.submenu addItemWithTitle:item[0] action:NSSelectorFromString(item[1]) keyEquivalent:item[2]];
        [edit.submenu addItem:NSMenuItem.separatorItem];
        [edit.submenu addItemWithTitle:@"开始听写…" action:@selector(startDictation:) keyEquivalent:@""];
        NSApp.mainMenu = menu;
        [NSApp run];
        return app.ready ? 0 : 1;
    }
}
