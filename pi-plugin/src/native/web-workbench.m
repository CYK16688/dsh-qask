// Pi's optional macOS site viewer. The trusted controls live in AppKit.
// External documents receive no message handlers, local server URLs or extension APIs.
#import <Cocoa/Cocoa.h>
#import <WebKit/WebKit.h>
#import <signal.h>
#import <CommonCrypto/CommonDigest.h>

static NSURL *HTTPURL(NSString *value) {
    if (![value isKindOfClass:NSString.class]) return nil;
    NSURL *url = [NSURL URLWithString:[value stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet]];
    if (!url.host.length || url.user != nil || url.password != nil) return nil;
    return [@[@"http", @"https"] containsObject:url.scheme.lowercaseString] ? url : nil;
}
// The same newly opened profile may have multiple Pi processes before either saves its site list.
static NSUUID *profileID(NSURL *directory) {
    NSData *path = [directory.URLByResolvingSymlinksInPath.path dataUsingEncoding:NSUTF8StringEncoding];
    unsigned char hash[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(path.bytes,(CC_LONG)path.length,hash);
    hash[6] = (hash[6] & 0x0f) | 0x80;
    hash[8] = (hash[8] & 0x3f) | 0x80;
    return [[NSUUID alloc] initWithUUIDBytes:hash];
}
static NSStackView *stack(NSUserInterfaceLayoutOrientation direction) {
    NSStackView *view = [NSStackView new];
    view.orientation = direction;
    view.spacing = 8;
    view.alignment = direction == NSUserInterfaceLayoutOrientationHorizontal ? NSLayoutAttributeCenterY : NSLayoutAttributeLeading;
    view.distribution = NSStackViewDistributionFill;
    return view;
}
static NSTextField *label(NSString *text) {
    NSTextField *field = [NSTextField labelWithString:text ?: @""];
    field.lineBreakMode = NSLineBreakByTruncatingTail;
    [field setContentCompressionResistancePriority:NSLayoutPriorityDefaultLow forOrientation:NSLayoutConstraintOrientationHorizontal];
    return field;
}
static void fill(NSView *child, NSView *container, CGFloat margin) {
    child.translatesAutoresizingMaskIntoConstraints = NO;
    [container addSubview:child];
    [NSLayoutConstraint activateConstraints:@[
        [child.topAnchor constraintEqualToAnchor:container.topAnchor constant:margin],
        [child.leadingAnchor constraintEqualToAnchor:container.leadingAnchor constant:margin],
        [child.trailingAnchor constraintEqualToAnchor:container.trailingAnchor constant:-margin],
        [child.bottomAnchor constraintEqualToAnchor:container.bottomAnchor constant:-margin]]];
}
static void clearStack(NSStackView *container) {
    for (NSView *v in container.arrangedSubviews.copy) { [container removeArrangedSubview:v]; [v removeFromSuperview]; }
}
static NSUInteger layoutCount(id value) {
    if ([value isEqual:@3] || [value isEqual:@"triple"]) return 3;
    if ([value isEqual:@4] || [value isEqual:@"quad"]) return 4;
    if ([value isEqual:@6] || [value isEqual:@"hexa"]) return 6;
    return 2;
}

@interface SitePicker : NSObject
@property(nonatomic,strong) NSStackView *list;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *sites;
@property(nonatomic,strong) NSMutableArray<NSButton *> *toggles;
@property(nonatomic,strong) NSMutableArray<NSTextField *> *names;
- (instancetype)initWithSites:(NSArray<NSDictionary *> *)sites checked:(NSArray<NSString *> *)checked;
- (NSArray<NSDictionary *> *)editedSites;
- (NSArray<NSDictionary *> *)selectedSites;
@end
@implementation SitePicker
- (instancetype)initWithSites:(NSArray<NSDictionary *> *)sites checked:(NSArray<NSString *> *)checked {
    if (!(self = [super init])) return nil;
    self.sites = [NSMutableArray array];
    self.toggles = [NSMutableArray array];
    self.names = [NSMutableArray array];
    self.list = stack(NSUserInterfaceLayoutOrientationVertical);
    self.list.spacing = 2;
    for (NSDictionary *site in sites) [self appendSite:site checked:[checked containsObject:site[@"url"]]];
    return self;
}
- (void)appendSite:(NSDictionary *)site checked:(BOOL)checked {
    NSUInteger previous = [[self.sites valueForKey:@"url"] indexOfObject:site[@"url"]];
    if (previous != NSNotFound) {
        if (checked) self.toggles[previous].state = NSControlStateValueOn;
        return;
    }
    if (self.sites.count >= 64) return;
    [self.sites addObject:site];
    NSStackView *row = stack(NSUserInterfaceLayoutOrientationHorizontal);
    NSButton *toggle = [NSButton checkboxWithTitle:@"" target:nil action:nil];
    toggle.toolTip = [@"打开 " stringByAppendingString:site[@"name"]];
    [toggle setAccessibilityLabel:toggle.toolTip];
    toggle.state = checked ? NSControlStateValueOn : NSControlStateValueOff;
    [self.toggles addObject:toggle];
    [row addArrangedSubview:toggle];
    NSTextField *name = [NSTextField textFieldWithString:site[@"name"]];
    [name setAccessibilityLabel:[@"网站名称 " stringByAppendingString:site[@"url"]]];
    [row addArrangedSubview:name];
    [name.widthAnchor constraintEqualToConstant:130].active = YES;
    [self.names addObject:name];
    NSTextField *url = label(site[@"url"]);
    url.toolTip = site[@"url"];
    [row addArrangedSubview:url];
    [url.widthAnchor constraintEqualToConstant:172].active = YES;
    for (NSNumber *direction in @[@-1,@1]) {
        BOOL earlier = direction.integerValue < 0;
        NSButton *move = [NSButton buttonWithTitle:earlier ? @"↑" : @"↓" target:self action:@selector(moveSite:)];
        move.tag = direction.integerValue;
        move.toolTip = earlier ? @"上移" : @"下移";
        [move setAccessibilityLabel:[NSString stringWithFormat:@"%@ %@",move.toolTip,site[@"name"]]];
        [row addArrangedSubview:move];
    }
    NSButton *remove = [NSButton buttonWithTitle:@"移除" target:self action:@selector(removeSite:)];
    [remove setAccessibilityLabel:[@"移除 " stringByAppendingString:site[@"name"]]];
    [row addArrangedSubview:remove];
    [self.list addArrangedSubview:row];
    [self resizeRows];
    [self updateButtons];
}
- (void)resizeRows {
    NSView *document = self.list.superview;
    if (!document.enclosingScrollView) return;
    CGFloat height = MAX(document.enclosingScrollView.contentSize.height,self.sites.count*34);
    [document setFrameSize:NSMakeSize(document.frame.size.width,height)];
}
- (void)updateButtons {
    NSArray<NSStackView *> *rows = (NSArray<NSStackView *> *)self.list.arrangedSubviews;
    for (NSUInteger index = 0; index < rows.count; index++) {
        [(NSButton *)rows[index].arrangedSubviews[3] setEnabled:index > 0];
        [(NSButton *)rows[index].arrangedSubviews[4] setEnabled:index + 1 < rows.count];
    }
}
- (void)addPreset:(NSPopUpButton *)sender {
    NSDictionary *site = sender.selectedItem.representedObject;
    if (site) [self appendSite:site checked:YES];
    [sender selectItemAtIndex:0];
}
- (void)removeSite:(NSButton *)sender {
    NSView *row = sender.superview;
    NSUInteger index = [self.list.arrangedSubviews indexOfObjectIdenticalTo:row];
    if (index == NSNotFound) return;
    [self.sites removeObjectAtIndex:index]; [self.toggles removeObjectAtIndex:index]; [self.names removeObjectAtIndex:index];
    [self.list removeArrangedSubview:row]; [row removeFromSuperview];
    [self resizeRows]; [self updateButtons];
}
- (void)moveSite:(NSButton *)sender {
    NSView *row = sender.superview;
    NSUInteger previous = [self.list.arrangedSubviews indexOfObjectIdenticalTo:row];
    if (previous == NSNotFound) return;
    NSInteger next = (NSInteger)previous + sender.tag;
    if (next < 0 || (NSUInteger)next >= self.sites.count) return;
    [self.sites exchangeObjectAtIndex:previous withObjectAtIndex:(NSUInteger)next];
    [self.toggles exchangeObjectAtIndex:previous withObjectAtIndex:(NSUInteger)next];
    [self.names exchangeObjectAtIndex:previous withObjectAtIndex:(NSUInteger)next];
    [self.list removeArrangedSubview:row]; [row removeFromSuperview];
    [self.list insertArrangedSubview:row atIndex:(NSUInteger)next];
    [self updateButtons];
}
- (NSArray<NSDictionary *> *)editedSites {
    NSMutableArray<NSDictionary *> *sites = [NSMutableArray array];
    for (NSUInteger index = 0; index < self.sites.count; index++) {
        NSString *url = self.sites[index][@"url"];
        NSString *name = [self.names[index].stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        [sites addObject:@{@"name":name.length ? name : HTTPURL(url).host, @"url":url}];
    }
    return sites;
}
- (NSArray<NSDictionary *> *)selectedSites {
    NSMutableArray<NSDictionary *> *selected = self.editedSites.mutableCopy;
    for (NSUInteger i = selected.count; i > 0; i--)
        if (self.toggles[i-1].state != NSControlStateValueOn) [selected removeObjectAtIndex:i-1];
    return selected;
}
@end

@interface SiteListDocument : NSView
@end
@implementation SiteListDocument
- (BOOL)isFlipped { return YES; }
@end

static NSString *outcome(NSString *status) {
    return status ? @{@"sent":@"已触发发送", @"filled":@"已填入，请在网页确认发送", @"blocked":@"未填入",
             @"unavailable":@"未填入", @"uncertain":@"未确认发送，请核对网页", @"fill-uncertain":@"未确认填入，请核对网页",
             @"interrupted":@"投递中断，请核对网页消息和草稿"}[status] : nil;
}
static BOOL retryable(NSString *status) {
    return [status isEqual:@"blocked"] || [status isEqual:@"unavailable"];
}
static BOOL needsReview(NSString *status) {
    return [status isEqual:@"uncertain"] || [status isEqual:@"fill-uncertain"] || [status isEqual:@"interrupted"];
}

@interface SitePane : NSObject <WKNavigationDelegate, WKUIDelegate>
@property(nonatomic,copy) NSDictionary *site;
@property(nonatomic,strong) WKWebView *web;
@property(nonatomic,strong) NSStackView *view;
@property(nonatomic,strong) NSButton *recipient;
@property(nonatomic,strong) NSTextField *address;
@property(nonatomic,strong) NSTextField *feedback;
@property(nonatomic,strong) NSButton *retry;
@property(nonatomic,strong) NSMutableArray<NSWindow *> *popups;
@property(nonatomic,copy) NSString *status;
@property(nonatomic) NSUInteger generation;
- (instancetype)initWithSite:(NSDictionary *)site store:(WKWebsiteDataStore *)store;
- (void)close;
@end

@implementation SitePane
- (instancetype)initWithSite:(NSDictionary *)site store:(WKWebsiteDataStore *)store {
    if (!(self = [super init])) return nil;
    self.site = site;
    self.popups = [NSMutableArray array];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = store;
    self.web = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,420,360) configuration:config];
    self.web.navigationDelegate = self;
    self.web.UIDelegate = self;
    self.web.allowsBackForwardNavigationGestures = YES;
    self.recipient = [NSButton checkboxWithTitle:site[@"name"] target:nil action:nil];
    self.recipient.state = NSControlStateValueOn;
    self.recipient.toolTip = @"勾选后接收广播";
    self.address = label(site[@"url"]);
    self.feedback = label(@"");
    self.retry = [NSButton buttonWithTitle:@"重试此网站" target:nil action:nil];
    self.retry.hidden = YES;
    NSStackView *footer = stack(NSUserInterfaceLayoutOrientationHorizontal);
    [footer addArrangedSubview:self.feedback];
    [footer addArrangedSubview:self.retry];
    NSStackView *header = stack(NSUserInterfaceLayoutOrientationHorizontal);
    [header addArrangedSubview:self.recipient];
    [header addArrangedSubview:self.address];
    [header addArrangedSubview:[NSButton buttonWithTitle:@"后退" target:self action:@selector(goBack:)]];
    [header addArrangedSubview:[NSButton buttonWithTitle:@"刷新" target:self action:@selector(reload:)]];
    self.view = stack(NSUserInterfaceLayoutOrientationVertical);
    [self.view addArrangedSubview:header];
    [self.view addArrangedSubview:self.web];
    [self.view addArrangedSubview:footer];
    [header.widthAnchor constraintEqualToAnchor:self.view.widthAnchor].active = YES;
    [self.web.widthAnchor constraintEqualToAnchor:self.view.widthAnchor].active = YES;
    [footer.widthAnchor constraintEqualToAnchor:self.view.widthAnchor].active = YES;
    [self.web loadRequest:[NSURLRequest requestWithURL:HTTPURL(site[@"url"])]];
    return self;
}
- (void)goBack:(id)sender { if (self.web.canGoBack) [self.web goBack]; }
- (void)reload:(id)sender {
    if (self.web.URL) [self.web reload];
    else [self.web loadRequest:[NSURLRequest requestWithURL:HTTPURL(self.site[@"url"])]];
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationAction:(WKNavigationAction *)action
    decisionHandler:(void (^)(WKNavigationActionPolicy))decision {
    // Subframes may use about:blank, but no local/custom scheme can replace a chat document.
    BOOL blank = [action.request.URL.absoluteString isEqual:@"about:blank"] && (web != self.web || !action.targetFrame.mainFrame);
    decision((HTTPURL(action.request.URL.absoluteString) || blank) && !action.shouldPerformDownload
             ? WKNavigationActionPolicyAllow : WKNavigationActionPolicyCancel);
}
- (void)webView:(WKWebView *)web decidePolicyForNavigationResponse:(WKNavigationResponse *)response
    decisionHandler:(void (^)(WKNavigationResponsePolicy))decision {
    decision(response.canShowMIMEType ? WKNavigationResponsePolicyAllow : WKNavigationResponsePolicyCancel);
}
- (void)webView:(WKWebView *)web didStartProvisionalNavigation:(WKNavigation *)navigation {
    if (web == self.web) self.generation++;
}
- (void)webView:(WKWebView *)web didCommitNavigation:(WKNavigation *)navigation {
    if (web == self.web) {
        self.address.stringValue = web.URL.host ?: @"";
        self.address.toolTip = web.URL.absoluteString;
    }
}
- (void)webView:(WKWebView *)web didFailProvisionalNavigation:(WKNavigation *)navigation withError:(NSError *)error {
    if (web == self.web && error.code != NSURLErrorCancelled && !self.status.length) self.feedback.stringValue = error.localizedDescription;
}
- (void)webViewWebContentProcessDidTerminate:(WKWebView *)web {
    if (web == self.web) { self.generation++; self.feedback.stringValue = @"网页进程已退出，可刷新恢复。"; }
}
- (WKWebView *)webView:(WKWebView *)web createWebViewWithConfiguration:(WKWebViewConfiguration *)configuration
    forNavigationAction:(WKNavigationAction *)action windowFeatures:(WKWindowFeatures *)features {
    BOOL blank = [action.request.URL.absoluteString isEqual:@"about:blank"] || !action.request.URL;
    if (action.targetFrame || self.popups.count >= 6 || (!blank && !HTTPURL(action.request.URL.absoluteString))) return nil;
    WKWebView *popup = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,740,640) configuration:configuration];
    popup.navigationDelegate = self;
    popup.UIDelegate = self;
    NSWindow *window = [[NSWindow alloc] initWithContentRect:popup.frame styleMask:NSWindowStyleMaskTitled |
        NSWindowStyleMaskClosable | NSWindowStyleMaskResizable backing:NSBackingStoreBuffered defer:NO];
    window.releasedWhenClosed = NO;
    window.contentView = popup;
    window.title = action.request.URL.host ?: @"网页";
    [self.popups addObject:window];
    __weak SitePane *owner = self;
    __weak NSWindow *popupWindow = window;
    __block id listener;
    listener = [NSNotificationCenter.defaultCenter addObserverForName:NSWindowWillCloseNotification object:window queue:nil
        usingBlock:^(NSNotification *note) {
            [owner.popups removeObject:popupWindow];
            [NSNotificationCenter.defaultCenter removeObserver:listener];
            listener = nil;
        }];
    [window center]; [window makeKeyAndOrderFront:nil];
    return popup;
}
- (void)webViewDidClose:(WKWebView *)web { if (web != self.web) [web.window close]; }
- (void)webView:(WKWebView *)web requestMediaCapturePermissionForOrigin:(WKSecurityOrigin *)origin initiatedByFrame:(WKFrameInfo *)frame
    type:(WKMediaCaptureType)type decisionHandler:(void (^)(WKPermissionDecision))decision {
    decision(WKPermissionDecisionDeny);
}
- (void)close {
    self.generation++;
    for (NSWindow *window in self.popups.copy) [window close];
    [self.web stopLoading];
    self.web.navigationDelegate = nil;
    self.web.UIDelegate = nil;
    [self.view removeFromSuperview];
}
@end

@interface WebWorkbench : NSObject <NSApplicationDelegate, NSWindowDelegate, NSTextViewDelegate>
@property(nonatomic,copy) NSString *bundleJS;
@property(nonatomic,strong) NSURL *settingsURL;
@property(nonatomic,strong) NSURL *broadcastURL;
@property(nonatomic,strong) NSMutableSet<NSString *> *excludedRecipients;
@property(nonatomic,strong) NSMutableSet<NSString *> *retryRecipients;
@property(nonatomic,strong) NSMutableDictionary<NSString *, NSDictionary *> *broadcastResults;
@property(nonatomic,strong) NSUUID *profileIdentifier;
@property(nonatomic,strong) WKWebsiteDataStore *store;
@property(nonatomic,strong) WKWebView *compiler;
@property(nonatomic,strong) WKContentWorld *world;
@property(nonatomic,strong) NSWindow *window;
@property(nonatomic,strong) NSStackView *grid;
@property(nonatomic,strong) NSTextView *draft;
@property(nonatomic,strong) NSTextField *summary;
@property(nonatomic,strong) NSTextField *broadcastRecovery;
@property(nonatomic,strong) NSTextField *broadcastWarning;
@property(nonatomic,strong) NSButton *sendButton, *retryButton, *selectButton, *resetButton;
@property(nonatomic,strong) NSPopUpButton *layout, *recipientMenu;
@property(nonatomic,strong) NSMutableArray<NSDictionary *> *sites;
@property(nonatomic,copy) NSArray<NSDictionary *> *presets;
@property(nonatomic,strong) NSMutableArray<SitePane *> *panes;
@property(nonatomic,copy) NSArray<NSDictionary *> *openSites;
@property(nonatomic,copy) NSArray<NSString *> *suggestedSites;
@property(nonatomic,copy) NSArray<SitePane *> *visiblePanes;
@property(nonatomic) NSUInteger paneCount;
@property(nonatomic) BOOL sending;
@property(nonatomic) BOOL ready;
- (instancetype)initWithDirectory:(NSURL *)directory adapter:(NSString *)adapter;
- (void)openSelectedSites:(NSArray<NSDictionary *> *)sites;
- (void)dispatchPane:(SitePane *)pane text:(NSString *)text completion:(void (^)(NSString *,NSString *))completion;
@end

@implementation WebWorkbench
- (instancetype)initWithDirectory:(NSURL *)directory adapter:(NSString *)adapter {
    if (!(self = [super init])) return nil;
    self.bundleJS = adapter;
    self.settingsURL = [directory URLByAppendingPathComponent:@"web-workbench.plist"];
    self.broadcastURL = [directory URLByAppendingPathComponent:@"web-broadcast.plist"];
    self.excludedRecipients = [NSMutableSet set];
    self.broadcastResults = [NSMutableDictionary dictionary];
    self.panes = [NSMutableArray array];
    self.sites = [NSMutableArray array];
    self.openSites = @[];
    self.visiblePanes = @[];
    NSDictionary *settings = [NSDictionary dictionaryWithContentsOfURL:self.settingsURL];
    self.paneCount = layoutCount(settings[@"layout"]);
    NSString *identifier = settings[@"storeId"];
    NSUUID *storeId = [identifier isKindOfClass:NSString.class] ? [[NSUUID alloc] initWithUUIDString:identifier] : nil;
    self.profileIdentifier = storeId ?: profileID(directory);
    self.world = [WKContentWorld worldWithName:@"QaskWebAdapter"];
    WKWebViewConfiguration *config = [WKWebViewConfiguration new];
    config.websiteDataStore = [WKWebsiteDataStore nonPersistentDataStore];
    self.compiler = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:config];
    return self;
}
- (void)applicationDidFinishLaunching:(NSNotification *)note {
    self.window = [[NSWindow alloc] initWithContentRect:NSMakeRect(0,0,1120,760) styleMask:NSWindowStyleMaskTitled |
        NSWindowStyleMaskClosable | NSWindowStyleMaskResizable | NSWindowStyleMaskMiniaturizable backing:NSBackingStoreBuffered defer:NO];
    self.window.title = @"请外援 · 网页对话";
    self.window.releasedWhenClosed = NO;
    self.window.delegate = self;
    self.window.minSize = NSMakeSize(580,380);
    NSStackView *root = stack(NSUserInterfaceLayoutOrientationVertical);
    fill(root, self.window.contentView, 12);
    NSStackView *toolbar = stack(NSUserInterfaceLayoutOrientationHorizontal);
    self.selectButton = [NSButton buttonWithTitle:@"选择网站…" target:self action:@selector(pickSites:)];
    self.layout = [NSPopUpButton new];
    for (NSNumber *count in @[@2,@3,@4,@6]) {
        [self.layout addItemWithTitle:[NSString stringWithFormat:@"%@ 格",count]];
        self.layout.lastItem.tag = count.integerValue;
    }
    self.layout.target = self;
    self.layout.action = @selector(selectLayout:);
    [self.layout setAccessibilityLabel:@"窗口布局"];
    self.summary = label(@"请选择要打开的网站。");
    [toolbar addArrangedSubview:self.selectButton]; [toolbar addArrangedSubview:self.layout]; [toolbar addArrangedSubview:self.summary];
    [root addArrangedSubview:toolbar];
    self.grid = stack(NSUserInterfaceLayoutOrientationVertical);
    self.grid.distribution = NSStackViewDistributionFillEqually;
    [root addArrangedSubview:self.grid];
    [self.grid.widthAnchor constraintEqualToAnchor:root.widthAnchor].active = YES;
    NSScrollView *scroll = [NSTextView scrollableTextView];
    self.draft = scroll.documentView;
    self.draft.richText = NO;
    self.draft.delegate = self;
    self.draft.font = [NSFont systemFontOfSize:14];
    [self.draft setAccessibilityLabel:@"广播消息"];
    [root addArrangedSubview:scroll];
    [scroll.widthAnchor constraintEqualToAnchor:root.widthAnchor].active = YES;
    [scroll.heightAnchor constraintEqualToConstant:64].active = YES;
    NSStackView *actions = stack(NSUserInterfaceLayoutOrientationHorizontal);
    self.recipientMenu = [[NSPopUpButton alloc] initWithFrame:NSZeroRect pullsDown:YES];
    self.recipientMenu.menu.autoenablesItems = NO;
    self.sendButton = [NSButton buttonWithTitle:@"广播给勾选网站" target:self action:@selector(broadcast:)];
    self.retryButton = [NSButton buttonWithTitle:@"重试勾选网站" target:self action:@selector(retry:)];
    self.resetButton = [NSButton buttonWithTitle:@"清空广播" target:self action:@selector(newBroadcast:)];
    [actions addArrangedSubview:self.recipientMenu];
    for (NSButton *button in @[self.sendButton,self.retryButton,self.resetButton]) [actions addArrangedSubview:button];
    [root addArrangedSubview:actions];
    self.broadcastRecovery = label(@"");
    self.broadcastRecovery.hidden = YES;
    [root addArrangedSubview:self.broadcastRecovery];
    self.broadcastWarning = label(@"网页广播状态未能保存，退出前请核对投递情况。");
    self.broadcastWarning.hidden = YES;
    [root addArrangedSubview:self.broadcastWarning];
    [self updateControls];
    [self.window center]; [self.window makeKeyAndOrderFront:nil];
    [NSApp activateIgnoringOtherApps:YES];
    NSString *presets = [self.bundleJS stringByAppendingString:@"\nreturn QaskWeb.webChatPresets"];
    [self.compiler callAsyncJavaScript:presets arguments:@{} inFrame:nil inContentWorld:self.world completionHandler:^(id value,NSError *error) {
        if (error || ![value isKindOfClass:NSArray.class]) {
            fprintf(stderr,"Could not initialize web adapters.\n"); [NSApp terminate:nil]; return;
        }
        NSDictionary *saved = [NSDictionary dictionaryWithContentsOfURL:self.settingsURL];
        self.presets = value;
        BOOL hasSavedSites = [saved[@"sites"] isKindOfClass:NSArray.class];
        BOOL migrated = !hasSavedSites && [self importSites];
        if (hasSavedSites) for (id site in saved[@"sites"]) [self addSite:site];
        else if (!migrated) for (NSDictionary *site in self.presets) [self addSite:site];
        NSMutableArray *open = [NSMutableArray array];
        if ([saved[@"open"] isKindOfClass:NSArray.class]) {
            for (id url in saved[@"open"]) {
                for (NSDictionary *site in self.sites) if ([site[@"url"] isEqual:url]) { [open addObject:site]; break; }
            }
        } else if ([saved[@"suggestions"] isKindOfClass:NSArray.class]) {
            self.suggestedSites = saved[@"suggestions"];
        } else if (!hasSavedSites) {
            NSUInteger amount = migrated ? self.paneCount : 2;
            self.suggestedSites = [[self.sites subarrayWithRange:NSMakeRange(0,MIN(amount,self.sites.count))] valueForKey:@"url"];
        }
        self.openSites = open;
        [self restoreBroadcast];
        [self.layout selectItemWithTag:(NSInteger)self.paneCount];
        [self renderPanes];
        self.ready = YES;
        [self updateControls];
        fprintf(stdout,"READY\n"); fflush(stdout);
    }];
}
- (void)restoreBroadcast {
    NSDictionary *saved = [NSDictionary dictionaryWithContentsOfURL:self.broadcastURL];
    if (![saved[@"version"] isEqual:@1] || ![saved[@"draft"] isKindOfClass:NSString.class]) return;
    self.draft.string = saved[@"draft"];
    NSArray *retry = [saved[@"retry"] isKindOfClass:NSArray.class] ? saved[@"retry"] : nil;
    BOOL legacySentDraft = [saved[@"previousText"] isEqual:self.draft.string];
    if (retry || legacySentDraft) self.retryRecipients = [NSMutableSet set];
    NSArray *excluded = [saved[@"excluded"] isKindOfClass:NSArray.class] ? saved[@"excluded"] : @[];
    NSDictionary *results = [saved[@"results"] isKindOfClass:NSDictionary.class] ? saved[@"results"] : @{};
    BOOL unresolved = NO;
    for (NSDictionary *site in self.sites) {
        NSString *url = site[@"url"];
        if ([excluded containsObject:url]) [self.excludedRecipients addObject:url];
        id row = results[url];
        if (![row isKindOfClass:NSDictionary.class]) continue;
        id status = row[@"status"], message = row[@"message"];
        if (![status isKindOfClass:NSString.class] || !outcome(status)) continue;
        self.broadcastResults[url] = @{@"status":status, @"message":[message isKindOfClass:NSString.class] ? message : @""};
        BOOL failed = retryable(status);
        unresolved |= failed || needsReview(status);
        if (failed && (retry ? [retry containsObject:url] : ![excluded containsObject:url]))
            [self.retryRecipients addObject:url];
    }
    if (legacySentDraft && !retry && !unresolved && self.broadcastResults.count) {
        self.draft.string = @"";
        self.retryRecipients = nil;
    }
}
- (void)saveBroadcastWithRetry:(NSSet<NSString *> *)retry {
    NSMutableDictionary *state = [@{@"version":@1, @"draft":self.draft.string,
        @"excluded":self.excludedRecipients.allObjects, @"results":self.broadcastResults} mutableCopy];
    if (retry) state[@"retry"] = retry.allObjects;
    NSData *data = [NSPropertyListSerialization dataWithPropertyList:state format:NSPropertyListBinaryFormat_v1_0 options:0 error:nil];
    self.broadcastWarning.hidden = [data writeToURL:self.broadcastURL options:NSDataWritingAtomic error:nil];
}
- (void)showBroadcastResult:(SitePane *)pane {
    NSDictionary *result = self.broadcastResults[pane.site[@"url"]];
    pane.status = result[@"status"];
    NSString *status = outcome(pane.status) ?: @"";
    NSString *message = result[@"message"];
    pane.feedback.stringValue = message.length ? [NSString stringWithFormat:@"%@ · %@",status,message] : status;
    pane.feedback.toolTip = pane.feedback.stringValue;
}
- (BOOL)importSites {
    NSURL *dir = self.settingsURL.URLByDeletingLastPathComponent;
    const char *key = "dsh-multipane.web-chat";
    unsigned char bytes[CC_SHA256_DIGEST_LENGTH];
    CC_SHA256(key,(CC_LONG)strlen(key),bytes);
    NSMutableString *name = [NSMutableString string];
    for (NSUInteger i = 0; i < sizeof(bytes); i++) [name appendFormat:@"%02x",bytes[i]];
    NSString *path = [NSString stringWithFormat:@"browser-storage/preferences/%@.json",name];
    NSData *entry = [NSData dataWithContentsOfURL:[dir URLByAppendingPathComponent:path]];
    NSDictionary *row = entry ? [NSJSONSerialization JSONObjectWithData:entry options:0 error:nil] : nil;
    NSDictionary *settings;
    if ([row isKindOfClass:NSDictionary.class] && [row[@"key"] isEqual:@(key)] && [row[@"value"] isKindOfClass:NSString.class]) {
        settings = [NSJSONSerialization JSONObjectWithData:[row[@"value"] dataUsingEncoding:NSUTF8StringEncoding] options:0 error:nil];
    }
    if (![settings isKindOfClass:NSDictionary.class]) {
        NSData *data = [NSData dataWithContentsOfURL:[dir URLByAppendingPathComponent:@"web-chat.json"]];
        settings = data ? [NSJSONSerialization JSONObjectWithData:data options:0 error:nil] : nil;
    }
    if (![settings isKindOfClass:NSDictionary.class]) return NO;
    BOOL savedSites = [settings[@"sites"] isKindOfClass:NSArray.class];
    if (savedSites) for (id site in settings[@"sites"]) [self addSite:site];
    else if ([settings[@"urls"] isKindOfClass:NSArray.class]) {
        for (id url in settings[@"urls"]) if ([url isKindOfClass:NSString.class]) [self addSite:@{@"url":url}];
    } else return NO;
    self.paneCount = layoutCount(settings[@"layout"]);
    return YES;
}
- (NSDictionary *)addSite:(id)item {
    if (![item isKindOfClass:NSDictionary.class]) return nil;
    NSURL *url = HTTPURL(item[@"url"]);
    if (!url || self.sites.count >= 64) return nil;
    for (NSDictionary *site in self.sites) if ([url.absoluteString isEqual:site[@"url"]]) return site;
    NSString *name = item[@"name"];
    NSDictionary *site = @{@"name":([name isKindOfClass:NSString.class] && name.length ? name : url.host), @"url":url.absoluteString};
    [self.sites addObject:site];
    return site;
}
- (void)openSelectedSites:(NSArray<NSDictionary *> *)sites {
    self.suggestedSites = nil;
    self.openSites = sites;
    NSArray *urls = [sites valueForKey:@"url"];
    for (SitePane *pane in self.panes.copy) {
        if ([urls containsObject:pane.site[@"url"]]) continue;
        [pane close];
        [self.panes removeObjectIdenticalTo:pane];
    }
    [self renderPanes];
    [self saveSettings];
}
- (void)selectLayout:(NSPopUpButton *)sender {
    self.paneCount = layoutCount(@(sender.selectedTag));
    [self renderPanes];
    [self saveSettings];
}
- (void)renderPanes {
    NSMutableArray<SitePane *> *visible = [NSMutableArray array];
    NSUInteger count = MIN(self.paneCount,self.openSites.count);
    if (count && !self.store) self.store = [WKWebsiteDataStore dataStoreForIdentifier:self.profileIdentifier];
    for (NSDictionary *site in [self.openSites subarrayWithRange:NSMakeRange(0,count)]) {
        SitePane *pane;
        for (SitePane *cached in self.panes) if ([cached.site[@"url"] isEqual:site[@"url"]]) { pane = cached; break; }
        if (!pane) {
            pane = [[SitePane alloc] initWithSite:site store:self.store];
            pane.recipient.target = self; pane.recipient.action = @selector(changeRecipient:);
            pane.retry.target = self; pane.retry.action = @selector(retryOne:);
            [self showBroadcastResult:pane];
            [self.panes addObject:pane];
        } else if (![pane.site[@"name"] isEqual:site[@"name"]]) {
            pane.site = site;
            pane.recipient.title = site[@"name"];
        }
        [visible addObject:pane];
    }
    for (NSStackView *row in self.grid.arrangedSubviews.copy) clearStack(row);
    clearStack(self.grid);
    self.visiblePanes = visible;
    NSUInteger columns = self.paneCount == 3 || self.paneCount == 6 ? 3 : 2;
    for (NSUInteger i = 0; i < self.paneCount; i += columns) {
        NSStackView *row = stack(NSUserInterfaceLayoutOrientationHorizontal);
        row.alignment = NSLayoutAttributeTop; row.distribution = NSStackViewDistributionFillEqually;
        [self.grid addArrangedSubview:row];
        [row.widthAnchor constraintEqualToAnchor:self.grid.widthAnchor].active = YES;
        for (NSUInteger j = i; j < i + columns; j++) {
            NSView *cell = j < visible.count ? visible[j].view : [NSView new];
            [row addArrangedSubview:cell]; [cell.heightAnchor constraintEqualToAnchor:row.heightAnchor].active = YES;
        }
    }
    if (!visible.count) self.summary.stringValue = self.suggestedSites.count ? @"确认打开已勾选的网站，或调整选择。" : @"请选择要打开的网站。";
    else if (self.openSites.count > visible.count) self.summary.stringValue = [NSString stringWithFormat:@"显示 %lu 个网站，共选择 %lu 个。", (unsigned long)visible.count, (unsigned long)self.openSites.count];
    else self.summary.stringValue = @"勾选接收网站，在下方输入广播。";
    [self updateControls];
}
- (void)saveSettings {
    NSMutableDictionary *settings = [@{@"storeId":self.profileIdentifier.UUIDString, @"sites":self.sites, @"layout":@(self.paneCount)} mutableCopy];
    if (self.suggestedSites) settings[@"suggestions"] = self.suggestedSites;
    else settings[@"open"] = [self.openSites valueForKey:@"url"];
    NSError *error;
    NSData *encoded = [NSPropertyListSerialization dataWithPropertyList:settings format:NSPropertyListBinaryFormat_v1_0 options:0 error:&error];
    if (![encoded writeToURL:self.settingsURL options:NSDataWritingAtomic error:&error]) self.summary.stringValue = @"网站设置未能保存。";
}
- (void)pickSites:(id)sender {
    NSAlert *alert = [NSAlert new];
    alert.messageText = @"选择并排打开的网站";
    [alert addButtonWithTitle:@"打开所选网站"]; [alert addButtonWithTitle:@"取消"];
    NSStackView *form = stack(NSUserInterfaceLayoutOrientationVertical);
    NSArray<NSString *> *current = self.suggestedSites ?: [self.openSites valueForKey:@"url"];
    SitePicker *picker = [[SitePicker alloc] initWithSites:self.sites checked:current];
    NSStackView *choices = picker.list;
    const CGFloat width = 520;
    CGFloat height = 34 * picker.sites.count;
    NSScrollView *scroll = [[NSScrollView alloc] initWithFrame:NSMakeRect(0,0,width,MAX(120,MIN(280,height)))];
    scroll.hasVerticalScroller = YES;
    NSView *list = [[SiteListDocument alloc] initWithFrame:NSMakeRect(0,0,width-20,MAX(scroll.frame.size.height,height))];
    scroll.documentView = list;
    choices.translatesAutoresizingMaskIntoConstraints = NO; [list addSubview:choices];
    [choices.topAnchor constraintEqualToAnchor:list.topAnchor].active = YES;
    [choices.leadingAnchor constraintEqualToAnchor:list.leadingAnchor].active = YES;
    [form addArrangedSubview:scroll];
    [scroll.heightAnchor constraintEqualToConstant:scroll.frame.size.height].active = YES;
    [scroll.widthAnchor constraintEqualToConstant:width].active = YES;
    NSStackView *add = stack(NSUserInterfaceLayoutOrientationHorizontal);
    NSPopUpButton *presets = [NSPopUpButton new];
    [presets addItemWithTitle:@"添加预设"];
    for (NSDictionary *site in self.presets) {
        [presets addItemWithTitle:site[@"name"]];
        presets.lastItem.representedObject = site;
    }
    presets.target = picker;
    presets.action = @selector(addPreset:);
    [add addArrangedSubview:presets];
    NSTextField *custom = [NSTextField textFieldWithString:@""];
    custom.placeholderString = @"添加自定义网站 · https://…"; [custom setAccessibilityLabel:@"自定义网站网址"];
    [add addArrangedSubview:custom]; [form addArrangedSubview:add];
    [add.widthAnchor constraintEqualToConstant:width].active = YES;
    form.frame = NSMakeRect(0,0,width,scroll.frame.size.height+40); alert.accessoryView = form;
    [alert beginSheetModalForWindow:self.window completionHandler:^(NSModalResponse result) {
        if (result != NSAlertFirstButtonReturn) return;
        NSMutableArray *open = picker.selectedSites.mutableCopy;
        NSString *entered = [custom.stringValue stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet];
        NSURL *url = entered.length ? HTTPURL(entered) : nil;
        if (entered.length && !url) { self.summary.stringValue = @"请输入有效的 HTTP 或 HTTPS 网址。"; return; }
        NSMutableArray *previous = self.sites;
        self.sites = picker.editedSites.mutableCopy;
        if (url) {
            NSDictionary *site = [self addSite:@{@"url":url.absoluteString}];
            if (!site) { self.sites = previous; self.summary.stringValue = @"网站列表已满。"; return; }
            if (![open containsObject:site]) [open addObject:site];
        }
        [self openSelectedSites:open];
        NSSet *urls = [NSSet setWithArray:[self.sites valueForKey:@"url"]];
        NSUInteger exclusions = self.excludedRecipients.count;
        NSUInteger results = self.broadcastResults.count;
        NSUInteger retry = self.retryRecipients.count;
        [self.excludedRecipients intersectSet:urls];
        [self.retryRecipients intersectSet:urls];
        for (NSString *url in self.broadcastResults.allKeys) {
            if (![urls containsObject:url]) [self.broadcastResults removeObjectForKey:url];
        }
        if (results != self.broadcastResults.count || exclusions != self.excludedRecipients.count ||
            retry != self.retryRecipients.count) {
            [self saveBroadcastWithRetry:self.retryRecipients];
            [self updateControls];
        }
    }];
}
- (BOOL)canSelectRecipient:(SitePane *)pane {
    return self.ready && !self.sending &&
        (!self.retryRecipients || !pane.status || retryable(pane.status) || needsReview(pane.status));
}
- (BOOL)recipientSelected:(SitePane *)pane {
    NSString *url = pane.site[@"url"];
    return self.retryRecipients ? [self.retryRecipients containsObject:url] : ![self.excludedRecipients containsObject:url];
}
- (void)updateControls {
    BOOL text = [self.draft.string stringByTrimmingCharactersInSet:NSCharacterSet.whitespaceAndNewlineCharacterSet].length > 0;
    BOOL recovery = self.retryRecipients != nil;
    NSUInteger checked = 0;
    [self.recipientMenu removeAllItems];
    [self.recipientMenu addItemWithTitle:@"接收网站"];
    for (SitePane *p in self.visiblePanes) {
        BOOL canRetry = recovery && retryable(p.status);
        BOOL selected = [self recipientSelected:p];
        BOOL enabled = [self canSelectRecipient:p];
        p.retry.hidden = !canRetry;
        p.retry.enabled = !self.sending && canRetry && text;
        p.recipient.state = selected ? NSControlStateValueOn : NSControlStateValueOff;
        p.recipient.enabled = enabled;
        NSMenuItem *item = [[NSMenuItem alloc] initWithTitle:p.site[@"name"] action:@selector(changeMenuRecipient:)
                                               keyEquivalent:@""];
        item.target = self;
        item.representedObject = p.site[@"url"];
        item.enabled = enabled;
        item.state = p.recipient.state;
        [self.recipientMenu.menu addItem:item];
        if (selected) checked++;
    }
    self.recipientMenu.itemArray[0].title = [NSString stringWithFormat:@"接收网站 · %lu/%lu",
        (unsigned long)checked,(unsigned long)self.visiblePanes.count];
    self.recipientMenu.enabled = self.ready && !self.sending && self.visiblePanes.count > 0;
    self.broadcastRecovery.hidden = self.sending || !recovery;
    if (recovery) {
        BOOL review = NO;
        for (NSDictionary *result in self.broadcastResults.allValues) review |= needsReview(result[@"status"]);
        self.broadcastRecovery.stringValue = review ? @"已保留草稿。请先在网页内核对，再勾选确认未投递的网站重试。"
                                                    : @"可勾选需要重试的网站，或清空广播开始下一条。";
    }
    self.selectButton.enabled = self.ready && !self.sending;
    self.layout.enabled = self.ready && !self.sending;
    self.sendButton.hidden = recovery;
    self.sendButton.enabled = self.ready && !self.sending && text && checked && !recovery;
    self.retryButton.hidden = !recovery;
    self.retryButton.enabled = self.ready && !self.sending && text && checked && recovery;
    self.resetButton.enabled = !self.sending && (self.draft.string.length > 0 || self.broadcastResults.count || recovery);
    self.draft.editable = self.ready && !self.sending;
}
- (void)setRecipient:(SitePane *)pane selected:(BOOL)selected {
    if (![self canSelectRecipient:pane]) return;
    NSString *url = pane.site[@"url"];
    NSMutableSet *selection = self.retryRecipients ?: self.excludedRecipients;
    BOOL include = self.retryRecipients ? selected : !selected;
    if (include) [selection addObject:url];
    else [selection removeObject:url];
    [self saveBroadcastWithRetry:self.retryRecipients];
    [self updateControls];
}
- (void)changeRecipient:(NSButton *)sender {
    for (SitePane *pane in self.visiblePanes) {
        if (pane.recipient != sender) continue;
        [self setRecipient:pane selected:sender.state == NSControlStateValueOn];
        return;
    }
}
- (void)changeMenuRecipient:(NSMenuItem *)sender {
    for (SitePane *pane in self.visiblePanes) {
        if (![pane.site[@"url"] isEqual:sender.representedObject]) continue;
        [self setRecipient:pane selected:![self recipientSelected:pane]];
        return;
    }
}
- (void)textDidChange:(NSNotification *)notification {
    if (self.ready && !self.sending) [self saveBroadcastWithRetry:self.retryRecipients];
    [self updateControls];
}
- (void)newBroadcast:(id)sender {
    self.retryRecipients = nil; self.draft.string = @"";
    [self.broadcastResults removeAllObjects];
    for (SitePane *p in self.panes) [self showBroadcastResult:p];
    [self saveBroadcastWithRetry:nil];
    [self updateControls]; [self.window makeFirstResponder:self.draft];
}
- (void)broadcast:(id)sender {
    if (!self.sendButton.enabled) return;
    [self.broadcastResults removeAllObjects];
    for (SitePane *pane in self.panes) [self showBroadcastResult:pane];
    [self sendDraftTo:[self checkedPanes]];
}
- (void)retry:(id)sender { if (self.retryButton.enabled) [self sendDraftTo:[self checkedPanes]]; }
- (void)retryOne:(NSButton *)sender {
    for (SitePane *pane in self.visiblePanes) {
        if (pane.retry == sender && sender.enabled) { [self sendDraftTo:@[pane]]; return; }
    }
}
- (NSArray<SitePane *> *)checkedPanes {
    NSMutableArray<SitePane *> *recipients = [NSMutableArray array];
    for (SitePane *pane in self.visiblePanes) {
        if ([self recipientSelected:pane]) [recipients addObject:pane];
    }
    return recipients;
}
- (void)sendDraftTo:(NSArray<SitePane *> *)recipients {
    NSString *text = self.draft.string.copy;
    if (!recipients.count) return;
    self.sending = YES; [self updateControls];
    __block NSUInteger remaining = recipients.count;
    self.summary.stringValue = [NSString stringWithFormat:@"正在投递到 %lu 个网站…",(unsigned long)remaining];
    // Record every outstanding recipient before any page can act. Only callbacks can resolve it.
    NSMutableSet<NSString *> *nextRetry = self.retryRecipients.mutableCopy ?: [NSMutableSet set];
    for (SitePane *pane in recipients) {
        NSString *url = pane.site[@"url"];
        [nextRetry removeObject:url];
        self.broadcastResults[url] = @{@"status":@"interrupted"};
    }
    [self saveBroadcastWithRetry:nextRetry];
    for (SitePane *pane in recipients) {
        pane.feedback.stringValue = @"正在投递…";
        [self dispatchPane:pane text:text completion:^(NSString *status, NSString *message) {
            NSString *url = pane.site[@"url"];
            self.broadcastResults[url] = @{@"status":status, @"message":message ?: @""};
            if (retryable(status)) [nextRetry addObject:url];
            [self showBroadcastResult:pane];
            if (--remaining == 0) {
                BOOL unresolved = NO;
                for (NSDictionary *result in self.broadcastResults.allValues)
                    unresolved |= retryable(result[@"status"]) || needsReview(result[@"status"]);
                self.retryRecipients = unresolved ? nextRetry : nil;
                if (!unresolved) self.draft.string = @"";
                self.sending = NO;
                self.summary.stringValue = @"请核对各网站的投递结果。";
                [self updateControls];
            }
            [self saveBroadcastWithRetry:remaining ? nextRetry : self.retryRecipients];
        }];
    }
}
// The generator runs in our empty document. Only its fixed, origin-checked script reaches the remote main frame.
- (void)dispatchPane:(SitePane *)pane text:(NSString *)text completion:(void (^)(NSString *,NSString *))completion {
    NSString *active = pane.web.URL.absoluteString;
    if (!HTTPURL(active) || pane.web.loading) { completion(@"unavailable",@"网页尚未就绪"); return; }
    NSUInteger generation = pane.generation;
    __block BOOL settled = NO, started = NO, canSend = NO;
    dispatch_source_t timer = dispatch_source_create(DISPATCH_SOURCE_TYPE_TIMER,0,0,dispatch_get_main_queue());
    void (^finish)(NSString *,NSString *) = ^(NSString *status, NSString *message) {
        if (settled) return;
        settled = YES; dispatch_source_cancel(timer); completion(status,message);
    };
    dispatch_source_set_event_handler(timer, ^{
        finish(started ? (canSend ? @"uncertain" : @"fill-uncertain") : @"unavailable", @"操作超时，请核对网页。");
    });
    dispatch_source_set_timer(timer, dispatch_time(DISPATCH_TIME_NOW,9*NSEC_PER_SEC), DISPATCH_TIME_FOREVER, 100*NSEC_PER_MSEC);
    dispatch_resume(timer);
    NSString *build = [self.bundleJS stringByAppendingString:
        @"\nif (!QaskWeb.canDispatchWebChat(site,active)) return {blocked:true};"
         "return {script:QaskWeb.buildWebChatDispatchScript(site,text,active,expiry),"
         "autoSend:QaskWeb.getWebChatAdapter(site).autoSend};"];
    NSDictionary *args = @{@"site":pane.site[@"url"],@"active":active,@"text":text,
                            @"expiry":@((long long)(NSDate.date.timeIntervalSince1970*1000 + 8000))};
    [self.compiler callAsyncJavaScript:build arguments:args inFrame:nil inContentWorld:self.world completionHandler:^(id value,NSError *error) {
        if (settled) return;
        if (error || ![value isKindOfClass:NSDictionary.class]) { finish(@"unavailable",@"无法准备网页适配器"); return; }
        if ([value[@"blocked"] boolValue]) { finish(@"blocked",@"请返回所选网站的聊天页"); return; }
        if (pane.generation != generation || ![active isEqual:pane.web.URL.absoluteString]) { finish(@"blocked",@"网页已切换"); return; }
        NSString *script = value[@"script"];
        if (![script isKindOfClass:NSString.class] || !script.length) { finish(@"unavailable",@"网页适配器不可用"); return; }
        canSend = [value[@"autoSend"] boolValue];
        started = YES;
        [pane.web callAsyncJavaScript:[@"return await " stringByAppendingString:script] arguments:@{} inFrame:nil inContentWorld:self.world
          completionHandler:^(id response, NSError *failure) {
            NSString *status = [response isKindOfClass:NSDictionary.class] ? response[@"status"] : nil;
            if (!failure && [status isKindOfClass:NSString.class] && outcome(status)) {
                NSString *reason = response[@"message"];
                finish(status,[reason isKindOfClass:NSString.class] ? reason : nil);
            } else finish(canSend ? @"uncertain" : @"fill-uncertain",@"未收到网页回执");
        }];
    }];
}
- (void)windowWillClose:(NSNotification *)notification {
    if (notification.object == self.window && NSApp.delegate == self) [NSApp terminate:nil];
}
- (BOOL)applicationShouldTerminateAfterLastWindowClosed:(NSApplication *)sender { return YES; }
- (void)applicationWillTerminate:(NSNotification *)note {
    for (SitePane *pane in self.panes) [pane close];
    [self.compiler stopLoading];
}
@end

#ifndef QASK_WEB_TEST
static dispatch_source_t watchSignal(int sig, dispatch_block_t handler) {
    signal(sig,SIG_IGN);
    dispatch_source_t source = dispatch_source_create(DISPATCH_SOURCE_TYPE_SIGNAL,sig,0,dispatch_get_main_queue());
    dispatch_source_set_event_handler(source,handler); dispatch_resume(source); return source;
}
int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc != 2) return 64;
        if (@available(macOS 14.0,*)) {
            pid_t parent = getppid();
            if (parent <= 1) return 0;
            NSURL *dir = [NSURL fileURLWithFileSystemRepresentation:argv[1] isDirectory:YES relativeToURL:nil];
            NSURL *executable = [NSURL fileURLWithPath:NSProcessInfo.processInfo.arguments[0]];
            NSURL *asset = [executable.URLByResolvingSymlinksInPath.URLByDeletingLastPathComponent URLByAppendingPathComponent:@"web-adapters.js"];
            NSString *code = [NSString stringWithContentsOfURL:asset encoding:NSUTF8StringEncoding error:nil];
            if (!code.length) { fprintf(stderr,"Missing web-adapters.js.\n"); return 66; }
            [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyRegular];
            WebWorkbench *app = [[WebWorkbench alloc] initWithDirectory:dir adapter:code];
            NSApp.delegate = app;
            __attribute__((objc_precise_lifetime)) dispatch_source_t term = watchSignal(SIGTERM, ^{[NSApp terminate:nil];});
            __attribute__((objc_precise_lifetime)) dispatch_source_t focus = watchSignal(SIGUSR1, ^{
                [NSApp activateIgnoringOtherApps:YES]; [app.window makeKeyAndOrderFront:nil];
            });
            __attribute__((objc_precise_lifetime)) dispatch_source_t parentExit = dispatch_source_create(
                DISPATCH_SOURCE_TYPE_PROC, parent, DISPATCH_PROC_EXIT, dispatch_get_main_queue());
            if (!parentExit) return 70;
            dispatch_source_set_event_handler(parentExit, ^{[NSApp terminate:nil];});
            dispatch_resume(parentExit);
            if (getppid() != parent) return 0;
            NSMenu *menu = [NSMenu new];
            NSMenuItem *appItem = [NSMenuItem new]; [menu addItem:appItem];
            NSMenu *appMenu = [NSMenu new]; appItem.submenu = appMenu;
            [appMenu addItemWithTitle:@"退出网页对话" action:@selector(terminate:) keyEquivalent:@"q"];
            NSMenuItem *edit = [NSMenuItem new]; [menu addItem:edit];
            NSMenu *editMenu = [[NSMenu alloc] initWithTitle:@"编辑"]; edit.submenu = editMenu;
            for (NSArray *option in @[@[@"剪切",@"cut:",@"x"],@[@"复制",@"copy:",@"c"],@[@"粘贴",@"paste:",@"v"],@[@"全选",@"selectAll:",@"a"]])
                [editMenu addItemWithTitle:option[0] action:NSSelectorFromString(option[1]) keyEquivalent:option[2]];
            NSApp.mainMenu = menu;
            [NSApp run];
            (void)term; (void)focus; (void)parentExit;
            return 0;
        }
        fprintf(stderr,"Pi 网页对话需要 macOS 14 或更高版本。\n");
        return 69;
    }
}
#endif
