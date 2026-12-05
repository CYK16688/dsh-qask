#define QASK_WEB_TEST 1
#import "../../src/native/web-workbench.m"

static void check(BOOL value, NSString *description) {
    if (!value) { fprintf(stderr,"%s\n",description.UTF8String); exit(1); }
}
static BOOL waitUntil(BOOL (^predicate)(void)) {
    NSDate *end = [NSDate dateWithTimeIntervalSinceNow:12];
    while (!predicate() && end.timeIntervalSinceNow > 0)
        [NSRunLoop.currentRunLoop runUntilDate:[NSDate dateWithTimeIntervalSinceNow:0.02]];
    return predicate();
}
static id evaluate(WKWebView *web, NSString *js) {
    __block BOOL done = NO; __block id result;
    [web evaluateJavaScript:js completionHandler:^(id value,NSError *error){check(error == nil,error.localizedDescription); result=value;done=YES;}];
    check(waitUntil(^BOOL{return done;}),@"JavaScript result timed out");
    return result;
}

@interface WebWorkbenchFixture : WebWorkbench
@property(nonatomic,copy) NSString *pausedURL;
@end
@implementation WebWorkbenchFixture
- (void)dispatchPane:(SitePane *)pane text:(NSString *)text completion:(void (^)(NSString *,NSString *))completion {
    if (![self.pausedURL isEqual:pane.site[@"url"]]) [super dispatchPane:pane text:text completion:completion];
}
@end

static void waitForPages(WebWorkbench *app) {
    check(waitUntil(^BOOL{
        for (SitePane *p in app.panes) if (p.web.loading || !p.web.URL) return NO;
        return YES;
    }),@"loopback fixtures did not load");
}

static NSMenuItem *recipientItem(WebWorkbench *app, SitePane *pane) {
    for (NSMenuItem *item in app.recipientMenu.itemArray)
        if ([item.representedObject isEqual:pane.site[@"url"]]) return item;
    return nil;
}

int main(int argc, const char *argv[]) {
    @autoreleasepool {
        if (argc == 3 && strcmp(argv[1],"--remove") == 0) {
            [NSApplication sharedApplication];
            NSDictionary *settings = [NSDictionary dictionaryWithContentsOfURL:[[NSURL fileURLWithPath:@(argv[2])] URLByAppendingPathComponent:@"web-workbench.plist"]];
            NSUUID *profile = [[NSUUID alloc] initWithUUIDString:settings[@"storeId"]];
            if (!profile) return 0;
            WKWebViewConfiguration *bootstrap = [WKWebViewConfiguration new];
            bootstrap.websiteDataStore = WKWebsiteDataStore.nonPersistentDataStore;
            WKWebView *empty = [[WKWebView alloc] initWithFrame:NSZeroRect configuration:bootstrap];
            check([evaluate(empty,@"true") boolValue],@"WebKit initialization failed");
            __block BOOL removed = NO, pending = NO;
            check(waitUntil(^BOOL{
                if (!removed && !pending) {
                    pending = YES;
                    [WKWebsiteDataStore removeDataStoreForIdentifier:profile completionHandler:^(NSError *error){
                        removed = !error; pending = NO;
                    }];
                }
                return removed;
            }),@"test profile cleanup timed out");
            return 0;
        }
        if (argc == 4 && strcmp(argv[1],"--reopen") == 0) {
            [NSApplication sharedApplication];
            NSDictionary *saved = [NSDictionary dictionaryWithContentsOfURL:[[NSURL fileURLWithPath:@(argv[2])] URLByAppendingPathComponent:@"web-workbench.plist"]];
            WKWebViewConfiguration *configuration = [WKWebViewConfiguration new];
            NSUUID *identifier = [[NSUUID alloc] initWithUUIDString:saved[@"storeId"]];
            configuration.websiteDataStore = [WKWebsiteDataStore dataStoreForIdentifier:identifier];
            WKWebView *view = [[WKWebView alloc] initWithFrame:NSMakeRect(0,0,400,400) configuration:configuration];
            [view loadRequest:[NSURLRequest requestWithURL:[NSURL URLWithString:@(argv[3])]]];
            check(waitUntil(^BOOL{return !view.loading && view.URL != nil;}),@"cold restore timed out");
            check([evaluate(view,@"document.cookie") containsString:@"qaskfixture=retained"],@"persistent login missing after process restart");
            return 0;
        }
        check(argc == 4,@"expected data directory, adapter script and local fixture origin");
        [NSApplication sharedApplication]; [NSApp setActivationPolicy:NSApplicationActivationPolicyAccessory];
        NSString *code = [NSString stringWithContentsOfFile:@(argv[2]) encoding:NSUTF8StringEncoding error:nil];
        WebWorkbenchFixture *app = [[WebWorkbenchFixture alloc] initWithDirectory:[NSURL fileURLWithPath:@(argv[1])] adapter:code];
        [app applicationDidFinishLaunching:[NSNotification notificationWithName:NSApplicationDidFinishLaunchingNotification object:NSApp]];
        check(waitUntil(^BOOL{return app.ready;}),@"workbench did not initialize");
        if (strcmp(argv[3],"--empty-legacy") == 0) {
            check(app.sites.count == 0 && app.panes.count == 0 && app.suggestedSites.count == 0,@"an intentionally emptied legacy list must remain empty");
            [app openSelectedSites:@[]];
            [app.window close];
            return 0;
        }
        BOOL restoreBroadcast = strcmp(argv[3],"--restore-broadcast") == 0;
        BOOL restoreCompleted = strcmp(argv[3],"--restore-completed") == 0;
        BOOL restoreDraft = strcmp(argv[3],"--restore-draft") == 0;
        if (restoreBroadcast || restoreCompleted || restoreDraft) {
            check(app.visiblePanes.count == 4,@"broadcast websites were not reopened");
            waitForPages(app);
            SitePane *missing = app.visiblePanes[0], *first = app.visiblePanes[1];
            SitePane *login = app.visiblePanes[2], *pending = app.visiblePanes[3];
            check(login.recipient.state == NSControlStateValueOff,@"recipient choice was lost");
            if (restoreDraft) {
                check([app.draft.string isEqual:@"尚未发送的草稿"] && app.sendButton.enabled,@"the unsent draft was lost");
                check(!app.retryRecipients && !app.broadcastResults.count && !app.retryButton.enabled,@"cleared results came back");
            } else if (restoreCompleted) {
                check(!app.draft.string.length && !app.retryRecipients && !app.sendButton.enabled,@"a completed draft must stay cleared");
                check([first.status isEqual:@"filled"] && [missing.status isEqual:@"filled"] && [pending.status isEqual:@"filled"],
                      @"completed results did not survive reopening");
                [app newBroadcast:nil];
                app.draft.string = @"尚未发送的草稿";
                [app textDidChange:nil];
            } else {
                check([app.draft.string isEqual:@"关闭前的广播"],@"broadcast text was lost");
                check([first.status isEqual:@"filled"] && [missing.status isEqual:@"unavailable"],@"settled results were lost");
                check([pending.status isEqual:@"interrupted"] && pending.retry.hidden,@"an interrupted recipient must require manual review");
                check(!app.sending && !app.sendButton.enabled && app.retryButton.enabled && missing.retry.enabled,
                      @"reload must allow retry only for definite failures");
                check(missing.recipient.state == NSControlStateValueOn && pending.recipient.state == NSControlStateValueOff &&
                      first.recipient.state == NSControlStateValueOff && !first.recipient.enabled,@"only definite failures may be preselected");
                [app broadcast:nil];
                check([evaluate(first.web,@"document.querySelector('textarea').value") isEqual:@""] &&
                      [evaluate(pending.web,@"document.querySelector('textarea').value") isEqual:@""],@"reopen resent an old draft");
                NSMenuItem *failed = recipientItem(app,missing);
                check([NSApp sendAction:failed.action to:failed.target from:failed] &&
                      missing.recipient.state == NSControlStateValueOff && !app.retryButton.enabled,
                      @"deselecting the failed website in the menu must disable batch retry");
                evaluate(pending.web,@"document.body.innerHTML='<textarea aria-label=\"message\"></textarea>'");
                [pending.recipient performClick:nil];
                check(app.retryButton.enabled && recipientItem(app,pending).state == NSControlStateValueOn,
                      @"manually selecting the interrupted website must enable targeted retry");
                [app retry:nil];
                check(waitUntil(^BOOL{return !app.sending;}),@"interrupted-site retry timeout");
                check([pending.status isEqual:@"filled"] && [evaluate(pending.web,@"document.querySelector('textarea').value") isEqual:@"关闭前的广播"],
                      @"manual retry must send the retained original draft to the selected website");
                check([evaluate(first.web,@"document.querySelector('textarea').value") isEqual:@""] &&
                      [missing.status isEqual:@"unavailable"],@"targeted retry repeated a different delivery");
                evaluate(missing.web,@"document.body.innerHTML='<textarea aria-label=\"message\"></textarea>'");
                [app retryOne:missing.retry];
                check(waitUntil(^BOOL{return !app.sending;}),@"last retry timeout");
                check(!app.draft.string.length && !app.retryRecipients && app.resetButton.enabled &&
                      [missing.status isEqual:@"filled"] && [pending.status isEqual:@"filled"],@"settled broadcasts must clear the draft but keep the results");
            }
            [app.window close];
            return 0;
        }
        check(app.panes.count == 0 && app.sites.count >= 7,@"first launch must show presets without contacting them");
        NSArray *recommendations = @[@"https://chatgpt.com/", @"https://gemini.google.com/app"];
        check([app.suggestedSites isEqual:recommendations] && app.paneCount == 2,@"first launch must suggest the default pair in a two-pane layout");
        SitePicker *defaults = [[SitePicker alloc] initWithSites:app.sites checked:app.suggestedSites];
        check([[defaults.selectedSites valueForKey:@"url"] isEqual:recommendations],@"defaults must be checked in the site picker");
        defaults.names[0].stringValue = @"比较助手";
        check([defaults.editedSites[0][@"name"] isEqual:@"比较助手"],@"renaming a preset must preserve its URL");
        NSStackView *presetRow = (NSStackView *)defaults.list.arrangedSubviews[0];
        [(NSButton *)presetRow.arrangedSubviews.lastObject performClick:nil];
        check(![[defaults.editedSites valueForKey:@"url"] containsObject:recommendations[0]],@"the removed preset must be gone from the saved list");
        NSPopUpButton *presetSelection = [NSPopUpButton new];
        [presetSelection addItemWithTitle:@"添加预设"]; [presetSelection addItemWithTitle:@"ChatGPT"];
        presetSelection.lastItem.representedObject = app.presets[0];
        [presetSelection selectItemAtIndex:1]; [defaults addPreset:presetSelection];
        check([defaults.selectedSites.lastObject[@"url"] isEqual:recommendations[0]],@"deleted presets must be available to add again");
        check(!HTTPURL(@"file:///etc/hosts") && !HTTPURL(@"https://me:pass@example.test/"),@"invalid site URI accepted");
        NSString *origin = @(argv[3]);
        NSMutableArray *sites = [NSMutableArray array];
        for (NSString *page in @[@"ready",@"missing",@"login",@"changes"]) {
            [sites addObject:[app addSite:@{@"name":page,@"url":[origin stringByAppendingFormat:@"/%@",page]}]];
        }
        [app.layout selectItemWithTag:4]; [app selectLayout:app.layout];
        [app openSelectedSites:sites];
        waitForPages(app);
        SitePane *first=app.panes[0], *missing=app.panes[1], *login=app.panes[2], *changed=app.panes[3];
        check(app.visiblePanes.count == 4 && app.grid.arrangedSubviews.count == 2,@"four-pane layout must show two rows");
        evaluate(changed.web,@"window.layoutState = 'retained'");
        [app.layout selectItemWithTag:2]; [app selectLayout:app.layout];
        check(app.visiblePanes.count == 2 && !changed.view.superview,@"hidden sites must be out of the layout");
        [app.layout selectItemWithTag:3]; [app selectLayout:app.layout];
        check(app.visiblePanes.count == 3 && app.grid.arrangedSubviews.count == 1,@"three-pane layout must show a single row");
        [app.layout selectItemWithTag:6]; [app selectLayout:app.layout];
        check(app.visiblePanes[3] == changed && [evaluate(changed.web,@"window.layoutState") isEqual:@"retained"],@"restoring a layout must keep the same live page");
        SitePicker *order = [[SitePicker alloc] initWithSites:sites checked:[sites valueForKey:@"url"]];
        NSStackView *secondRow = (NSStackView *)order.list.arrangedSubviews[1];
        [(NSButton *)secondRow.arrangedSubviews[3] performClick:nil];
        check([order.selectedSites[0] isEqual:sites[1]] && [order.selectedSites[1] isEqual:sites[0]],@"up must reorder the checked sites");
        order.names[0].stringValue = @"缺少输入框";
        [app openSelectedSites:order.selectedSites];
        check(app.visiblePanes[0] == missing && app.visiblePanes[1] == first,@"committed order must keep existing WebKit panes");
        check([missing.recipient.title isEqual:@"缺少输入框"],@"editing a name must update an open pane without reloading it");
        NSDictionary *orderedSettings = [NSDictionary dictionaryWithContentsOfURL:app.settingsURL];
        check([orderedSettings[@"layout"] isEqual:@6] && [orderedSettings[@"open"] isEqual:[order.selectedSites valueForKey:@"url"]],@"saved order or layout mismatch");
        check([evaluate(first.web,@"typeof window.QaskWeb + '/' + typeof window.dshDesktop + '/' + typeof window.process") isEqual:@"undefined/undefined/undefined"],@"remote page inherited host globals");
        NSMenuItem *item = recipientItem(app,first);
        check(item.state == NSControlStateValueOn && [NSApp sendAction:item.action to:item.target from:item] &&
              first.recipient.state == NSControlStateValueOff,@"the recipient menu must update the pane checkbox");
        [first.recipient performClick:nil];
        check(recipientItem(app,first).state == NSControlStateValueOn,@"the pane checkbox must update the recipient menu");
        app.draft.string=@"原生广播";
        [app updateControls]; [app broadcast:nil];
        check(waitUntil(^BOOL{return !app.sending;}),@"broadcast timeout");
        for (SitePane *p in app.panes) fprintf(stderr,"%s: %s\n",[p.site[@"name"] UTF8String],p.feedback.stringValue.UTF8String);
        check([first.status isEqual:@"filled"],@"custom site was not filled");
        check([missing.status isEqual:@"unavailable"],@"missing editor should be retryable");
        check([login.status isEqual:@"blocked"],@"login page was not blocked");
        check([changed.status isEqual:@"fill-uncertain"],@"changed location should require manual review");
        check([evaluate(first.web,@"document.querySelector('textarea').value") isEqual:app.draft.string],@"wrong draft");
        check([evaluate(login.web,@"document.querySelector('textarea').value") isEqual:@""],@"login input received text");
        evaluate(missing.web,@"document.body.innerHTML='<textarea aria-label=\"message\"></textarea>'");
        evaluate(first.web,@"document.querySelector('textarea').value=''");
        evaluate(changed.web,@"document.querySelector('textarea').value=''");
        check(missing.retry.enabled && !missing.retry.hidden,@"specific retry should be available");
        [app retryOne:missing.retry]; check(waitUntil(^BOOL{return !app.sending;}),@"retry timeout");
        check([missing.status isEqual:@"filled"],@"explicit failure did not retry");
        check([evaluate(first.web,@"document.querySelector('textarea').value") isEqual:@""],@"successful site was retried");
        check([evaluate(changed.web,@"document.querySelector('textarea').value") isEqual:@""],@"ambiguous site was retried");
        check([login.status isEqual:@"blocked"],@"single-site retry must not clear other results");
        [login.recipient performClick:nil];
        check(!app.retryButton.enabled && !app.sendButton.enabled,@"completed recipients should not receive duplicate delivery");
        [app newBroadcast:nil];
        check(!app.draft.string.length && !app.retryRecipients && !first.status && !login.status && !app.resetButton.enabled,@"clearing the draft must also clear the prior delivery state");
        evaluate(first.web,@"document.cookie='qaskfixture=retained; Max-Age=3600; path=/'; true");
        [app openSelectedSites:@[]]; [app openSelectedSites:@[sites[0]]];
        SitePane *reopened = app.panes[0];
        check(waitUntil(^BOOL{return !reopened.web.loading && reopened.web.URL != nil;}),@"reopen timed out");
        check([evaluate(reopened.web,@"document.cookie") containsString:@"qaskfixture=retained"],@"workspace login state did not survive close and reopen");
        NSString *identifier = app.store.identifier.UUIDString;
        NSDictionary *saved = [NSDictionary dictionaryWithContentsOfURL:app.settingsURL];
        check([identifier isEqual:saved[@"storeId"]] && [saved[@"open"] isEqual:@[sites[0][@"url"]]],@"persistent profile or saved sites mismatch");
        [app openSelectedSites:order.selectedSites];
        waitForPages(app);
        login = app.visiblePanes[2]; login.recipient.state = NSControlStateValueOff;
        [app changeRecipient:login.recipient];
        missing = app.visiblePanes[0]; first = app.visiblePanes[1]; changed = app.visiblePanes[3];
        app.pausedURL = changed.site[@"url"];
        app.draft.string = @"关闭前的广播";
        [app textDidChange:nil];
        [app broadcast:nil];
        check(waitUntil(^BOOL{return [missing.status isEqual:@"unavailable"] && [first.status isEqual:@"filled"];}),@"partial broadcast timed out");
        check(app.sending,@"fixture must exit with one pending website");
        [app.window close];
    }
    return 0;
}
