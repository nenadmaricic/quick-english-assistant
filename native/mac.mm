#include <initializer_list>
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>

static NSRunningApplication *app;
static id field, windowRef, selectionRange;
static NSString *original;
static bool copied, whole, selectedDraft;
static bool teams(){return [app.bundleIdentifier isEqual:@"com.microsoft.teams2"];}
static bool toolbarAllowed(NSString *bundleId){
    return [bundleId isEqual:@"com.microsoft.teams2"] || [bundleId isEqual:@"com.microsoft.teams"];
}
static id rootElement(){
    return CFBridgingRelease(AXUIElementCreateApplication(app.processIdentifier));
}
static NSDictionary *error(NSString *reason){return @{@"error":reason};}
static id attribute(id element, CFStringRef key){
    if(!element) return nil;
    CFTypeRef value=nullptr;
    if(AXUIElementCopyAttributeValue((__bridge AXUIElementRef)element,key,&value)!=kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}
static void pauseFor(double seconds){
    // When a command runs on the main queue, a nested run loop with no
    // sources may exit immediately. Pump events when available, then wait
    // out the remaining interval using a monotonic clock.
    const double deadline=NSProcessInfo.processInfo.systemUptime+seconds;
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
    double remaining;
    while((remaining=deadline-NSProcessInfo.processInfo.systemUptime)>0)
        [NSThread sleepForTimeInterval:remaining];
}
static bool activeSource(){
    return app && !app.terminated && [app isEqual:NSWorkspace.sharedWorkspace.frontmostApplication]
        && !IsSecureEventInputEnabled();
}
static id focused(bool *protectedField=nullptr){
    if(!activeSource()) return nil;
    id root=rootElement();
    id element=attribute(root,kAXFocusedUIElementAttribute);
    // WebView2 may expose a container to the app and a textbox to the system.
    if(teams() && (!element || [attribute(element,kAXRoleAttribute) isEqual:@"AXWebArea"] ||
        [attribute(element,kAXRoleAttribute) isEqual:@"AXGroup"])){
        id system=CFBridgingRelease(AXUIElementCreateSystemWide());
        id focus=attribute(system,kAXFocusedUIElementAttribute);
        pid_t pid=0;
        if(focus && AXUIElementGetPid((__bridge AXUIElementRef)focus,&pid)==kAXErrorSuccess &&
           pid==app.processIdentifier) element=focus;
    }
    if([attribute(element,kAXSubroleAttribute) isEqual:@"AXSecureTextField"]){
        if(protectedField) *protectedField=true;
        return nil;
    }
    if(!attribute(element,kAXRoleAttribute)) return nil;
    return element;
}
static NSString *textForRange(id element, id range){
    if(!element || !range) return nil;
    CFTypeRef result=nullptr;
    auto status=AXUIElementCopyParameterizedAttributeValue((__bridge AXUIElementRef)element,
        kAXStringForRangeParameterizedAttribute,(__bridge CFTypeRef)range,&result);
    if(status!=kAXErrorSuccess)return nil;
    id text=CFBridgingRelease(result);
    return [text isKindOfClass:NSString.class]?text:nil;
}
static id fullRange(CFIndex length){
    CFRange full=CFRangeMake(0,length);
    return CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&full));
}
// A contenteditable field may expose just its zero-width caret marker via AX.
// Never strip characters from a real message or expand a nonempty selection.
static bool markerOnly(NSString *value){
    if(!value.length) return false;
    NSCharacterSet *markers=[NSCharacterSet characterSetWithCharactersInString:@"\u200B\uFEFF"];
    return ![value stringByTrimmingCharactersInSet:markers].length;
}
static NSString *draftValue(){
    id value=attribute(field,kAXValueAttribute);
    if([value isKindOfClass:NSString.class] && [value length] && !markerOnly(value)) return value;
    id count=attribute(field,kAXNumberOfCharactersAttribute);
    if(![count isKindOfClass:NSNumber.class] || [count integerValue]<=0 || [count integerValue]>20000) return nil;
    return textForRange(field,fullRange([count integerValue]));
}
static NSString *selectedText(id element){
    id value=attribute(element,kAXSelectedTextAttribute);
    if([value isKindOfClass:NSString.class] && [value length]) return value;
    NSString *text=textForRange(element,selectionRange);
    if(text.length || !selectionRange) return text;
    // Some controls expose only a UTF-16 range and their full value.
    CFRange range;
    if(!AXValueGetValue((__bridge AXValueRef)selectionRange,kAXValueTypeCFRange,&range) ||
       range.location<0 || range.length<=0) return nil;
    id full=attribute(element,kAXValueAttribute);
    if(![full isKindOfClass:NSString.class] || (NSUInteger)range.location>[full length] ||
       (NSUInteger)range.length>[full length]-range.location) return nil;
    return [full substringWithRange:NSMakeRange(range.location,range.length)];
}
static id sourceWindow(id element){
    id window=attribute(element,kAXWindowAttribute)?:attribute(rootElement(),kAXFocusedWindowAttribute);
    if(window || !teams()) return window;
    // Some Teams builds expose neither the compose field nor its AX window.
    // Match the frontmost visible Teams window by ID, without reading its title.
    NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(
        kCGWindowListOptionOnScreenOnly|kCGWindowListExcludeDesktopElements,kCGNullWindowID));
    for(NSDictionary *item in windows){
        if([item[(__bridge NSString *)kCGWindowOwnerPID] intValue]==app.processIdentifier &&
           [item[(__bridge NSString *)kCGWindowLayer] intValue]==0)
            return item[(__bridge NSString *)kCGWindowNumber];
    }
    return nil;
}
static bool sameFocus(){
    bool secure=false;
    id current=focused(&secure);
    return !secure && activeSource() && (field ? [current isEqual:field] : !current) &&
        [windowRef isEqual:sourceWindow(current)];
}
static bool writable(id element,CFStringRef key){
    Boolean allowed=false;
    return element && AXUIElementIsAttributeSettable((__bridge AXUIElementRef)element,key,&allowed)==kAXErrorSuccess && allowed;
}
static bool collapsed(id range){
    CFRange value;
    auto ax=(__bridge AXValueRef)range;
    return ax && AXValueGetValue(ax,kAXValueTypeCFRange,&value) && value.location>=0 && value.length==0;
}
static bool editable(){
    if(!field || [attribute(field,kAXEnabledAttribute) isEqual:@NO]) return false;
    id role=attribute(field,kAXRoleAttribute);
    id flag=attribute(field,kAXIsEditableAttribute)?:attribute(field,CFSTR("AXEditable"));
    if([flag isEqual:@NO]) return false;
    bool textbox=[role isEqual:@"AXTextArea"] || [role isEqual:@"AXTextField"];
    // A Teams web area can contain the entire conversation. Never select all there.
    if([role isEqual:@"AXWebArea"]) return false;
    if(!textbox && ![role isEqual:@"AXComboBox"]) return [flag isEqual:@YES] && writable(field,kAXValueAttribute);
    return [flag isEqual:@YES] || writable(field,kAXValueAttribute) ||
        writable(field,kAXSelectedTextAttribute) || (teams() && textbox);
}
static bool same(){
    if(!sameFocus()) return false;
    id range=attribute(field,kAXSelectedTextRangeAttribute);
    if(copied) return !selectionRange || [selectionRange isEqual:range];
    return [selectionRange isEqual:range] && [original isEqual:selectedText(field)];
}
static bool sendCommand(CGKeyCode key);
static NSString *teamsSelection(bool *empty, int polls);
static bool unchangedDraft(NSString *value, NSString *selected, id current, bool inTeams){
    if(![original isEqual:value]) return false;
    if(selectionRange ? ![selectionRange isEqual:current] : current!=nil) return false;
    return !selected.length || (inTeams && collapsed(current) && markerOnly(selected));
}
static bool selectTeamsText(bool (^selectAll)(), NSString *(^read)(), bool (^stillFocused)()){
    if(!selectAll()) return false;
    // WebView2 may report a writable AX range but ignore the write or publish
    // the range asynchronously. Wait for the real selection before pinning it.
    pauseFor(0.035);
    if(!stillFocused() || ![original isEqual:read()] || !stillFocused()) return false;
    selectionRange=attribute(field,kAXSelectedTextRangeAttribute);
    copied=true; // Require another exact Copy immediately before paste.
    return true;
}
static bool selectDraft(){
    if(!sameFocus()) return false;
    if(selectedDraft) return true; // The full selection must still match on a fresh Copy.
    if(!editable()) return false;
    id current=attribute(field,kAXSelectedTextRangeAttribute);
    if(!unchangedDraft(draftValue(),attribute(field,kAXSelectedTextAttribute),current,teams())) return false;
    id role=attribute(field,kAXRoleAttribute);
    if(teams() && ([role isEqual:@"AXTextField"] || [role isEqual:@"AXTextArea"])){
        return selectTeamsText(^bool{ return sameFocus() && sendCommand(kVK_ANSI_A); },
            ^NSString *{ return teamsSelection(nullptr,60); }, ^bool{ return sameFocus(); });
    }
    if(!writable(field,kAXSelectedTextRangeAttribute)) return false;
    selectionRange=fullRange(original.length);
    return AXUIElementSetAttributeValue((__bridge AXUIElementRef)field,kAXSelectedTextRangeAttribute,
        (__bridge CFTypeRef)selectionRange)==kAXErrorSuccess;
}
static NSArray *snapshot(NSPasteboard *board){
    NSMutableArray *backup=[NSMutableArray array];
    NSArray *items=board.pasteboardItems;
    if(!items || (board.types.count && !items.count)) return nil;
    for(NSPasteboardItem *item in items){
        if(!item.types.count) return nil;
        NSPasteboardItem *copy=[NSPasteboardItem new];
        for(NSString *type in item.types){
            if([type isEqual:@"org.nspasteboard.ConcealedType"]) return nil;
            NSData *bytes=[item dataForType:type];
            if(!bytes || ![copy setData:bytes forType:type]) return nil;
        }
        [backup addObject:copy];
    }
    return backup;
}
static void restore(NSPasteboard *board, NSInteger owned, NSArray *backup){
    if(owned!=board.changeCount) return;
    [board clearContents];
    if(backup.count) [board writeObjects:backup];
}
static bool modifiersHeld(){
    auto flags=kCGEventFlagMaskAlternate|kCGEventFlagMaskShift|kCGEventFlagMaskControl|kCGEventFlagMaskCommand;
    return (CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState)&flags)!=0;
}
static bool sendKey(CGKeyCode key, CGEventFlags flags){
    CGEventRef down=CGEventCreateKeyboardEvent(nullptr,key,true);
    CGEventRef up=CGEventCreateKeyboardEvent(nullptr,key,false);
    bool sent=down && up && activeSource() && !modifiersHeld();
    if(sent){
        for(auto event : {down,up}){
            CGEventSetFlags(event,flags);
            CGEventPostToPid(app.processIdentifier,event);
        }
    }
    if(down) CFRelease(down);
    if(up) CFRelease(up);
    return sent;
}
static bool sendCommand(CGKeyCode key){return sendKey(key,kCGEventFlagMaskCommand);}
// Teams sometimes exposes a web area without an AX selected text or range.
// Only consume a new Copy result. Never use pre-existing clipboard text.
static NSString *copySelection(NSPasteboard *board, bool (^stillFocused)(), bool (^sendCopy)(), bool *empty=nullptr, int polls=60){
    NSInteger before=board.changeCount;
    NSArray *backup=snapshot(board);
    if(!backup || !stillFocused() || before!=board.changeCount || !sendCopy()) return nil;
    // Use an elapsed-time budget so a slow poll does not extend the timeout.
    const double deadline=NSProcessInfo.processInfo.systemUptime+polls*0.015;
    while(board.changeCount==before){
        const double remaining=deadline-NSProcessInfo.processInfo.systemUptime;
        if(remaining<=0) break;
        pauseFor(MIN(0.015,remaining));
    }
    NSInteger owned=board.changeCount;
    if(owned==before){
        if(empty) *empty=stillFocused();
        return nil;
    }
    NSString *value=nil;
    @try {
        value=[board stringForType:NSPasteboardTypeString];
        if(owned!=board.changeCount || !stillFocused()) return nil;
        if(empty && !value.length && (!board.types.count || value)) *empty=true;
    } @finally {
        restore(board,owned,backup);
    }
    return value;
}
static constexpr int initialCopyPolls=32;
static NSString *teamsSelection(bool *empty=nullptr, int polls=60){
    if(!teams() || !activeSource()) return nil;
    for(int i=0;i<70 && modifiersHeld();i++) pauseFor(0.015);
    if(modifiersHeld()) return nil;
    return copySelection(NSPasteboard.generalPasteboard, ^bool{
        bool secure=false;
        id now=focused(&secure);
        return !secure && activeSource() && (!field || [field isEqual:now]);
    }, ^bool{ return sendCommand(kVK_ANSI_C); },empty,polls);
}
// Only paste after a fresh Copy matches the exact text captured in Teams.
// Check the destination again on both sides of the clipboard write.
static bool paste(NSPasteboard *board, NSString *text, bool (^verify)(), bool (^stillSelected)(), bool (^sendPaste)()){
    if(!verify()) return false;
    NSInteger before=board.changeCount;
    NSArray *backup=snapshot(board);
    if(!backup || !stillSelected() || before!=board.changeCount) return false;
    NSInteger owned=[board clearContents];
    bool sent=false;
    @try {
        if(![board setString:text forType:NSPasteboardTypeString]) return false;
        owned=board.changeCount;
        if(stillSelected() && owned==board.changeCount && sendPaste()){
            sent=true;
            pauseFor(0.65);
        }
    } @finally {
        restore(board,owned,backup);
    }
    return sent;
}
static void clearTarget(){copied=whole=selectedDraft=false;app=nil;field=nil;windowRef=nil;selectionRange=nil;original=nil;}
// Never expand a known nonempty selection to the full draft if reading it failed.
static NSString *captureText(NSString *selected, id range, bool inTeams,
                              NSString *(^copy)(bool *), NSString *(^readDraft)()){
    bool hasSelection=selected.length && !(inTeams && collapsed(range) && markerOnly(selected));
    bool empty=false;
    if(inTeams){
        // Teams can expose an AX range and a writable AXSelectedText while the
        // actual composer uses a different selection. Use the same plain-text
        // representation for capture and the final pre-paste check.
        NSString *text=copy(&empty);
        if(text.length){
            copied=true;
            return text;
        }
    }
    if(hasSelection){
        copied=inTeams; // Even an AX-only capture must pass a fresh Copy before paste.
        return selected;
    }
    if(range && !collapsed(range)) return nil;
    if(inTeams && !empty) return nil;
    NSString *text=readDraft();
    whole=text.length>0;
    return text;
}
// An opaque Teams WebView is not itself a draft. Require fresh evidence of
// a caret before using keyboard selection. Never use Select All on this path.
static NSString *keyboardDraft(bool (^key)(CGKeyCode,CGEventFlags), NSString *(^read)(bool *)){
    NSString *sample=nil;
    for(CGKeyCode arrow : {kVK_LeftArrow,kVK_RightArrow}){
        if(!key(arrow,kCGEventFlagMaskShift)) return nil;
        bool empty=false;
        sample=read(&empty);
        if(sample.length) break;
        if(!empty) return nil;
    }
    if(!sample.length || [sample rangeOfComposedCharacterSequenceAtIndex:0].length!=sample.length)
        return nil;
    // Move to the beginning of the editor, then extend to the end. Unlike
    // Command+A these keys cannot select the page when there's no editing caret.
    if(!key(kVK_UpArrow,kCGEventFlagMaskCommand) ||
       !key(kVK_DownArrow,kCGEventFlagMaskCommand|kCGEventFlagMaskShift)) return nil;
    NSString *text=read(nullptr);
    return text.length && [text containsString:sample] ? text : nil;
}
static bool opaqueTeamsField(){
    id role=attribute(field,kAXRoleAttribute);
    return !role || [@[@"AXWebArea",@"AXGroup",@"AXScrollArea",@"AXWindow",@"AXUnknown",
                             @"AXTextArea",@"AXTextField",@"AXApplication"] containsObject:role];
}
static NSString *readFocusedDraft(){
    if(!sameFocus()) return nil;
    bool canRead=editable();
    if(canRead){
        NSString *value=draftValue();
        if(value.length && !markerOnly(value)) return value;
    }
    if(!teams() || !sameFocus()) return nil;
    id role=attribute(field,kAXRoleAttribute);
    NSString *text=nil;
    if(canRead && ([role isEqual:@"AXTextField"] || [role isEqual:@"AXTextArea"])){
        if(!sendCommand(kVK_ANSI_A)) return nil;
        pauseFor(0.035);
        if(sameFocus()) text=teamsSelection();
    }else if(opaqueTeamsField()){
        if([attribute(field,kAXEnabledAttribute) isEqual:@NO]) return nil;
        text=keyboardDraft(^bool(CGKeyCode key,CGEventFlags flags){
            if(!sameFocus() || !sendKey(key,flags)) return false;
            pauseFor(0.035);
            return true;
        }, ^NSString *(bool *empty){
            return sameFocus() ? teamsSelection(empty,empty ? 18 : 60) : nil;
        });
    }
    if(!text.length || !sameFocus()) return nil;
    copied=selectedDraft=true;
    selectionRange=attribute(field,kAXSelectedTextRangeAttribute);
    return text;
}
// Passive discovery is geometry-only. Keep the native handles in this process
// so an action can be rejected if the user moved to another field or selection.
static NSString *anchorId;
static bool equalAttribute(id left,id right){return left==right || [left isEqual:right];}
static bool frameOf(id element,CGRect *rect){
    if([element isKindOfClass:NSNumber.class]){
        NSArray *windows=CFBridgingRelease(CGWindowListCopyWindowInfo(kCGWindowListOptionIncludingWindow,
            [element unsignedIntValue]));
        NSDictionary *bounds=windows.firstObject[(__bridge NSString *)kCGWindowBounds];
        return bounds && CGRectMakeWithDictionaryRepresentation((__bridge CFDictionaryRef)bounds,rect);
    }
    id position=attribute(element,kAXPositionAttribute), size=attribute(element,kAXSizeAttribute);
    return position && size &&
        AXValueGetValue((__bridge AXValueRef)position,kAXValueTypeCGPoint,&rect->origin) &&
        AXValueGetValue((__bridge AXValueRef)size,kAXValueTypeCGSize,&rect->size);
}
static bool rangeBounds(CGRect *rect){
    if(!field || !selectionRange) return false;
    CFTypeRef value=nullptr;
    if(AXUIElementCopyParameterizedAttributeValue((__bridge AXUIElementRef)field,
        kAXBoundsForRangeParameterizedAttribute,(__bridge CFTypeRef)selectionRange,&value)!=kAXErrorSuccess)
        return false;
    id bounds=CFBridgingRelease(value);
    return bounds && AXValueGetValue((__bridge AXValueRef)bounds,kAXValueTypeCGRect,rect)
        && rect->size.height>0;
}
static NSDictionary *probe(bool unchanged){
    CGRect rect=CGRectZero;
    bool selected=selectionRange && !collapsed(selectionRange);
    if(!windowRef || !activeSource() || [attribute(field,kAXEnabledAttribute) isEqual:@NO]) return @{};
    bool editor=editable();
    bool fallback=!(selected || editor);
    if(fallback && (!teams() || !opaqueTeamsField())) return @{};
    // Keep the toolbar pinned to the Teams window as the compose field gains
    // focus. The field and selection still identify the target for every action.
    CGRect window=CGRectZero;
    bool hasWindow=frameOf(windowRef,&window) && window.size.width>0 && window.size.height>0;
    if(editor){
        if((!frameOf(field,&rect) || rect.size.height<=0 || rect.size.width<=0) && !rangeBounds(&rect))
            fallback=true;
    }else if(selected && !rangeBounds(&rect) && !frameOf(field,&rect)) fallback=true;
    if(fallback || rect.size.height<=0){
        if(!hasWindow) return @{};
        rect=window;
        fallback=true;
    }
    if(rect.size.height<=0 || !activeSource()) return @{};
    if(!unchanged) anchorId=NSUUID.UUID.UUIDString;
    NSMutableDictionary *anchor=[@{@"id":anchorId,@"x":@(rect.origin.x),@"y":@(rect.origin.y),
        @"width":@(rect.size.width),@"height":@(rect.size.height),@"fallback":@(fallback)} mutableCopy];
    if(hasWindow) anchor[@"corner"]=@{@"x":@(CGRectGetMaxX(window)),@"y":@(CGRectGetMaxY(window))};
    return @{@"anchor":anchor};
}
// The helper sends only a Teams/non-Teams transition, never an app name.
static void reportForeground(){
    static int last=-1;
    bool current=toolbarAllowed(NSWorkspace.sharedWorkspace.frontmostApplication.bundleIdentifier);
    if(last==current) return;
    last=current;
    puts(current ? "{\"teamsActive\":true}" : "{\"teamsActive\":false}");
    fflush(stdout);
}
static void watchForeground(){
    static dispatch_once_t once;
    dispatch_once(&once,^{
        [NSWorkspace.sharedWorkspace.notificationCenter
            addObserverForName:NSWorkspaceDidActivateApplicationNotification object:nil
            queue:NSOperationQueue.mainQueue usingBlock:^(NSNotification *){reportForeground();}];
    });
    reportForeground();
}
static NSDictionary *execute(NSDictionary *request){
    NSString *op=request[@"op"];
    if([op isEqual:@"clear"]){clearTarget();return @{};}
    if([op isEqual:@"permission"]) return @{@"trusted":AXIsProcessTrusted() ? @YES : @NO};
    if([op isEqual:@"probe"] || ([op isEqual:@"capture"] && [request[@"instant"] boolValue]))
        watchForeground();
    if(!AXIsProcessTrusted())return error(@"macOS blocked selection access. Check Settings → Selection access, or paste with ⌘V.");
    bool inspecting=[op isEqual:@"probe"];
    if(inspecting || [op isEqual:@"capture"]){
        NSString *previous=anchorId;
        id priorApp=app, priorField=field, priorWindow=windowRef, priorRange=selectionRange;
        anchorId=nil;
        clearTarget();
        pauseFor(0.001);
        app=NSWorkspace.sharedWorkspace.frontmostApplication;
        if(!inspecting && app.processIdentifier==getppid())
            return error(@"Quick English has focus. Click in your draft and press the shortcut again.");
        // Only the global shortcut can capture from other apps. Check before querying AX.
        if((inspecting || request[@"guard"] || [request[@"instant"] boolValue]) && !toolbarAllowed(app.bundleIdentifier))
            return inspecting ? @{} : error(@"Switch back to Teams and choose the action again.");
        if(inspecting && !activeSource()) return @{};
        AXUIElementRef system=AXUIElementCreateSystemWide();
        AXUIElementSetMessagingTimeout(system,inspecting ? 0.08 : 0.25);
        CFRelease(system);
        bool secure=false;
        field=focused(&secure);
        if(secure || !activeSource()) return error(@"Protected input or focus changed. Select your text again.");
        windowRef=sourceWindow(field);
        selectionRange=attribute(field,kAXSelectedTextRangeAttribute);
        bool unchanged=previous && [app isEqual:priorApp] && equalAttribute(field,priorField)
            && [windowRef isEqual:priorWindow] && equalAttribute(selectionRange,priorRange);
        if(inspecting){
            if(unchanged) anchorId=previous;
            return probe(unchanged);
        }
        if(request[@"guard"] && (!unchanged || ![request[@"guard"] isEqual:previous]))
            return error(@"Focus or selection changed. Choose the action again.");
        original=captureText(selectedText(field),selectionRange,teams(),
            ^NSString *(bool *empty){
                // Teams can report a caret for a real selection. Give the initial
                // Copy time to finish before trying to select the whole draft.
                return teamsSelection(empty,initialCopyPolls);
            },
            ^NSString *{ return readFocusedDraft(); });
        if(!original.length){
            if(teams()) return error(@"Couldn’t read the Teams draft. Click inside the message, or press ⌘A there before the shortcut.");
            return error(@"No editable draft found. Select text first or paste it here.");
        }
        // A caret reported before Copy can resolve to the real selection when
        // the shortcut modifiers are released. Pin that range for subsequent checks.
        if(copied && !whole && (!selectionRange || collapsed(selectionRange))){
            id current=attribute(field,kAXSelectedTextRangeAttribute);
            if(current && !collapsed(current)) selectionRange=current;
        }
        bool replace=whole ? sameFocus() && (teams() || writable(field,kAXSelectedTextRangeAttribute)) :
            (copied || (selectionRange && !collapsed(selectionRange))) && same();
        return @{@"text":original,@"source":app.localizedName?:@"Mac", @"replace":@(replace),
                 @"copied":@(copied),@"whole":@(whole)};
    }
    NSString *text=request[@"text"];
    if(![op isEqual:@"replace"]|| !text.length || !original || app.terminated) return error(@"No active selection.");
    if([request[@"instant"] boolValue]){
        if(!toolbarAllowed(app.bundleIdentifier) || !sameFocus())return error(@"Teams focus changed.");
    }else [app activateWithOptions:0];
    pauseFor(0.025);
    for(int i=0;i<60 && (!app.active || modifiersHeld());i++) pauseFor(0.02);
    if(!activeSource() || modifiersHeld()) return error(@"Could not restore focus. Use Copy.");
    if((whole && !selectDraft()) || !same())
        return error(@"Selection changed. Use Copy or select the message again.");
    AXUIElementRef element=(__bridge AXUIElementRef)field;
    if(!copied && writable(field,kAXSelectedTextAttribute)){
        if(AXUIElementSetAttributeValue(element,kAXSelectedTextAttribute,(__bridge CFStringRef)text)!=kAXErrorSuccess)
            return error(@"Write unconfirmed. Check the source before using Copy.");
    }else if(!paste(NSPasteboard.generalPasteboard,text,
        ^bool{ return !copied || [original isEqual:teamsSelection()]; },
        ^bool{ return same(); }, ^bool{ return sendCommand(kVK_ANSI_V); }))
        return error(@"Could not verify the selection. Check the draft and use Copy.");
    clearTarget();
    return @{};
}
// Keep the main run loop available for workspace notifications while stdin is idle.
int main(){
    @autoreleasepool{
        dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
            char *line=nullptr;
            size_t size=0;
            while(getline(&line,&size,stdin)>0){
                dispatch_sync(dispatch_get_main_queue(),^{
                    @autoreleasepool{
                        NSDictionary *reply;
                        @try{
                            NSData *bytes=[NSData dataWithBytes:line length:strlen(line)];
                            reply=execute([NSJSONSerialization JSONObjectWithData:bytes options:0 error:nil]);
                        }@catch(NSException *exception){
                            clearTarget();reply=error(@"Accessibility unavailable. Use manual copy and paste.");
                        }
                        NSData *output=[NSJSONSerialization dataWithJSONObject:reply options:0 error:nil];
                        fwrite(output.bytes,1,output.length,stdout);
                        fputc('\n',stdout);fflush(stdout);
                    }
                });
            }
            free(line);
            dispatch_async(dispatch_get_main_queue(),^{ CFRunLoopStop(CFRunLoopGetMain()); });
        });
        CFRunLoopRun();
    }
    return 0;
}
