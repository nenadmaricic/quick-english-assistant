// Exercise the production clipboard code on a private pasteboard, without
// inspecting the user's clipboard or sending keys to their applications.
#define main nativeBridgeMain
#include "../native/mac.mm"
#undef main
#include <cassert>

// Match the bridge's main-queue execution before any UI or timers exist.
// A nested run loop can return immediately here when it has no input source.
static void testBridgeWait(){
    dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
        dispatch_sync(dispatch_get_main_queue(),^{
            @autoreleasepool{
                NSPasteboard *board=[NSPasteboard pasteboardWithUniqueName];
                auto yes=^bool{ return true; };
                bool empty=false;
                double start=NSProcessInfo.processInfo.systemUptime;
                assert(!copySelection(board,yes,yes,&empty,initialCopyPolls));
                double elapsed=NSProcessInfo.processInfo.systemUptime-start;
                printf("Main-queue Copy timeout %.1f ms\n",elapsed*1000);
                fflush(stdout);
                assert(empty && elapsed >= 0.475);
                // Simulate a WebView publishing to this private clipboard later,
                // independently of the helper's main run loop.
                auto readLater=^NSString *(NSString *value, bool *noSelection){
                    return copySelection(board,yes,^bool{
                        if(value){
                            dispatch_after(dispatch_time(DISPATCH_TIME_NOW,80*NSEC_PER_MSEC),
                                dispatch_get_global_queue(QOS_CLASS_USER_INITIATED,0),^{
                                    @autoreleasepool{
                                        NSPasteboardItem *item=[NSPasteboardItem new];
                                        [item setString:value forType:NSPasteboardTypeString];
                                        [board clearContents];
                                        [board writeObjects:@[item]];
                                    }
                                });
                        }
                        return true;
                    },noSelection,initialCopyPolls);
                };
                clearTarget();
                NSString *selected=captureText(nil,nil,true,
                    ^NSString *(bool *none){return readLater(@"phrase",none);},
                    ^NSString *{assert(false);return nil;});
                assert([selected isEqual:@"phrase"] && copied && !whole);
                clearTarget();
                NSString *full=captureText(nil,nil,true,
                    ^NSString *(bool *none){return readLater(nil,none);},
                    ^NSString *{
                        return keyboardDraft(^bool(CGKeyCode,CGEventFlags){return true;},
                            ^NSString *(bool *none){return readLater(none ? @"t" : @"Whole draft",none);});
                    });
                assert([full isEqual:@"Whole draft"] && whole);
                assert(!board.types.count);
                clearTarget();
                [board releaseGlobally];
                CFRunLoopStop(CFRunLoopGetMain());
            }
        });
    });
    CFRunLoopRun();
}

int main(){
    @autoreleasepool{
        testBridgeWait();
        assert(toolbarAllowed(@"com.microsoft.teams2"));
        assert(toolbarAllowed(@"com.microsoft.teams"));
        assert(!toolbarAllowed(@"com.apple.TextEdit"));
        assert(!toolbarAllowed(@"com.microsoft.edgemac"));
        assert(!toolbarAllowed(@"com.microsoft.teams2.helper"));
        assert(!toolbarAllowed(nil));
        NSPasteboard *board=[NSPasteboard pasteboardWithUniqueName];
        auto focused=^bool{ return true; };
        auto put=^bool(NSString *value){
            [board clearContents];
            return [board setString:value forType:NSPasteboardTypeString];
        };
        auto copy=^bool{ return put(@"Možeš li da proveriš MR?"); };
        assert(put(@"Prior text"));
        assert([board setString:@"<b>Prior text</b>" forType:NSPasteboardTypeHTML]);
        assert([copySelection(board,focused,copy) isEqual:@"Možeš li da proveriš MR?"]);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        assert([[board stringForType:NSPasteboardTypeHTML] isEqual:@"<b>Prior text</b>"]);

        // Exercise both halves of Teams revalidation without sending real key events.
        __block int pastes=0;
        auto deliver=^bool{
            pastes++;
            return [[board stringForType:NSPasteboardTypeString] isEqual:@"Translation"];
        };
        auto verify=^bool{
            return [original isEqual:copySelection(board,focused,copy)];
        };
        original=@"Changed draft";
        assert(!paste(board,@"Translation",verify,focused,deliver));
        assert(pastes==0);
        original=@"Možeš li da proveriš MR?";
        __block int checks=0;
        assert(!paste(board,@"Translation",verify,^bool{return ++checks==1;},deliver));
        assert(pastes==0);
        assert(paste(board,@"Translation",verify,focused,deliver));
        assert(pastes==1);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        assert([[board stringForType:NSPasteboardTypeHTML] isEqual:@"<b>Prior text</b>"]);
        CFRange caret=CFRangeMake(3,0), selected=CFRangeMake(3,2);
        assert(collapsed(CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&caret))));
        assert(!collapsed(CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&selected))));
        assert(!collapsed(nil));
        // Selection wins, even if Teams reports only a caret via accessibility.
        id caretRange=CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&caret));
        id selection=CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&selected));
        assert([selection isEqual:CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&selected))]);
        clearTarget();
        original=@"Draft";
        selectionRange=caretRange;
        assert(unchangedDraft(@"Draft",nil,caretRange,true));
        assert(unchangedDraft(@"Draft",@"\u200B",caretRange,true));
        assert(!unchangedDraft(@"Draft",@"\u200B",caretRange,false));
        assert(!unchangedDraft(@"Draft",@"D",caretRange,true));
        assert(!unchangedDraft(@"Draft!",nil,caretRange,true));
        assert(!unchangedDraft(@"Draft",nil,selection,true));
        assert(!unchangedDraft(@"Draft",nil,nil,true));
        // A successful Select All alone never authorizes a paste.
        auto readSelected=^NSString *{return copySelection(board,focused,^bool{return put(@"Draft");});};
        assert(!selectTeamsText(focused,^NSString *{return @"Other";},focused));
        __block int focusChecks=0;
        assert(!selectTeamsText(focused,readSelected,^bool{return ++focusChecks==1;}));
        assert(!copied && selectionRange==caretRange);
        assert(selectTeamsText(focused,readSelected,focused));
        assert(copied && !selectionRange);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        __block int drafts=0;
        auto draft=^NSString *{ drafts++; return @"first line\nsecond line"; };
        auto fresh=^NSString *(bool *){ return @"second"; };
        auto none=^NSString *(bool *empty){ *empty=true; return nil; };
        auto failed=^NSString *(bool *){ return nil; };
        clearTarget();
        assert([captureText(@"first",nil,true,fresh,draft) isEqual:@"second"]);
        assert(copied && !whole && drafts==0);
        clearTarget();
        assert([captureText(@"first",selection,true,failed,draft) isEqual:@"first"]);
        assert(copied && !whole && drafts==0);
        clearTarget();
        assert([captureText(@"first",selection,false,fresh,draft) isEqual:@"first"]);
        assert(!copied && !whole && drafts==0);
        clearTarget();
        assert([captureText(nil,caretRange,true,fresh,draft) isEqual:@"second"]);
        assert(copied && !whole && drafts==0);
        clearTarget();
        assert(!captureText(nil,selection,true,none,draft));
        assert(!captureText(nil,nil,true,failed,draft));
        assert(drafts==0);
        for(id range in @[caretRange,NSNull.null]){
            for(bool inTeams : {true,false}){
                clearTarget();
                assert([captureText(@"",range==NSNull.null?nil:range,inTeams,none,draft)
                        isEqual:@"first line\nsecond line"]);
                assert(whole && !copied);
            }
        }
        assert(drafts==4);
        // A delayed WebView copy must still win over the full draft.
        clearTarget();
        auto delayedCopy=^NSString *(bool *empty){
            return copySelection(board,focused,^bool{
                [NSTimer scheduledTimerWithTimeInterval:0.30 repeats:NO block:^(NSTimer *){
                    put(@"only this phrase");
                }];
                return true;
            },empty,initialCopyPolls);
        };
        assert([captureText(nil,caretRange,true,delayedCopy,draft) isEqual:@"only this phrase"]);
        assert(copied && !whole && drafts==4);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        clearTarget();
        assert(markerOnly(@"\u200B\uFEFF"));
        assert(!markerOnly(@"a\u200B"));
        assert([captureText(@"\u200B",caretRange,true,none,draft) isEqual:@"first line\nsecond line"]);
        assert(whole && drafts==5);
        clearTarget();
        assert([captureText(@"\u200B",selection,true,none,draft) isEqual:@"\u200B"]);
        assert(!whole && drafts==5);
        clearTarget();
        assert(!captureText(nil,caretRange,false,none,^NSString *{return nil;}));
        assert(!whole);
        // A Teams WebView that only supports keyboard access. Exercise the
        // actual fallback with a private editor. No key is posted to an app.
        [NSApplication sharedApplication];
        NSTextView *editor=[[NSTextView alloc] initWithFrame:NSMakeRect(0,0,400,180)];
        editor.string=@"Здраво 👋\nCan we meet tomorrow?";
        auto move=^bool(CGKeyCode arrow,CGEventFlags flags){
            if(flags==kCGEventFlagMaskShift && arrow==kVK_LeftArrow)
                [editor moveLeftAndModifySelection:nil];
            else if(flags==kCGEventFlagMaskShift && arrow==kVK_RightArrow)
                [editor moveRightAndModifySelection:nil];
            else if(flags==kCGEventFlagMaskCommand && arrow==kVK_UpArrow)
                [editor moveToBeginningOfDocument:nil];
            else if(flags==(kCGEventFlagMaskCommand|kCGEventFlagMaskShift) && arrow==kVK_DownArrow)
                [editor moveToEndOfDocumentAndModifySelection:nil];
            else return false;
            return true;
        };
        auto read=^NSString *(bool *empty){
            return copySelection(board,focused,^bool{
                if(!editor.selectedRange.length) return true;
                return put([editor.string substringWithRange:editor.selectedRange]);
            },empty,1);
        };
        for(NSUInteger offset : {0UL,5UL,editor.string.length}){
            editor.selectedRange=NSMakeRange(offset,0);
            clearTarget();
            NSString *captured=captureText(nil,nil,true,read,^NSString *{return keyboardDraft(move,read);});
            assert(whole && [captured isEqual:editor.string]);
            assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        }
        editor.selectedRange=NSMakeRange(0,6);
        clearTarget();
        assert([captureText(nil,nil,true,read,^NSString *{assert(false);return nil;}) isEqual:@"Здраво"]);
        assert(!whole && copied);
        // A Teams selection with a valid AX range must also go through the
        // verified paste path. Exercise a substring between two untouched spans.
        clearTarget();
        editor.string=@"Before · Sastanak je sutra. · After";
        NSRange middle=[editor.string rangeOfString:@"Sastanak je sutra."];
        editor.selectedRange=middle;
        CFRange axMiddle=CFRangeMake(middle.location,middle.length);
        selectionRange=CFBridgingRelease(AXValueCreate(kAXValueTypeCFRange,&axMiddle));
        original=captureText(@"Sastanak je sutra.\u200B",selectionRange,true,read,draft);
        assert(copied && !whole && [original isEqual:@"Sastanak je sutra."]);
        auto verifyMiddle=^bool{ return [original isEqual:read(nullptr)]; };
        auto replaceMiddle=^bool{
            [editor insertText:[board stringForType:NSPasteboardTypeString] replacementRange:editor.selectedRange];
            return true;
        };
        editor.selectedRange=NSMakeRange(0,6);
        assert(!paste(board,@"The meeting is tomorrow.",verifyMiddle,focused,replaceMiddle));
        editor.selectedRange=middle;
        assert(paste(board,@"The meeting is tomorrow.",verifyMiddle,focused,replaceMiddle));
        assert([editor.string isEqual:@"Before · The meeting is tomorrow. · After"]);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        editor.selectedRange=NSMakeRange(0,6);
        assert(!keyboardDraft(^bool(CGKeyCode,CGEventFlags){return false;},read));
        assert(!keyboardDraft(move,fresh)); // More than one character fails the caret check.
        editor.string=@"";
        assert(!keyboardDraft(move,read));
        clearTarget();
        // No response to Copy must never import whatever was already there.
        assert(!copySelection(board,focused,^bool{ return true; }));
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);
        assert(!copySelection(board,^bool{ return false; },copy));
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Prior text"]);

        // A subsequent clipboard writer has priority over our saved snapshot.
        NSArray *saved=snapshot(board);
        assert(copy());
        NSInteger owned=board.changeCount;
        assert(put(@"New content"));
        restore(board,owned,saved);
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"New content"]);

        [board clearContents];
        assert([copySelection(board,focused,copy) isEqual:@"Možeš li da proveriš MR?"]);
        assert(!board.types.count);
        assert(put(@"Concealed"));
        assert([board setString:@"" forType:@"org.nspasteboard.ConcealedType"]);
        assert(!copySelection(board,focused,copy));
        assert([[board stringForType:NSPasteboardTypeString] isEqual:@"Concealed"]);
        [board releaseGlobally];
        puts("Private pasteboard tests passed");
    }
    return 0;
}
