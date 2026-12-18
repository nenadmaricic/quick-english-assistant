#include <initializer_list>
#import <Cocoa/Cocoa.h>
#import <ApplicationServices/ApplicationServices.h>
#import <Carbon/Carbon.h>

static NSRunningApplication *app;
static id field, windowRef, selectionRange;
static NSString *original;
static NSDictionary *error(NSString *reason){return @{@"error":reason};}
static id attribute(id element, CFStringRef key){
    if(!element) return nil;
    CFTypeRef value=nullptr;
    if(AXUIElementCopyAttributeValue((__bridge AXUIElementRef)element,key,&value)!=kAXErrorSuccess) return nil;
    return CFBridgingRelease(value);
}
static void pauseFor(double seconds){
    [[NSRunLoop currentRunLoop] runUntilDate:[NSDate dateWithTimeIntervalSinceNow:seconds]];
}
static id focused(){
    if(!app || app.terminated || ![app isEqual:NSWorkspace.sharedWorkspace.frontmostApplication] || IsSecureEventInputEnabled()) return nil;
    id root=CFBridgingRelease(AXUIElementCreateApplication(app.processIdentifier));
    id element=attribute(root,kAXFocusedUIElementAttribute);
    if(!attribute(element,kAXRoleAttribute)||[attribute(element,kAXSubroleAttribute) isEqual:@"AXSecureTextField"]) return nil;
    return element;
}
static NSString *selectedText(id element){
    id value=attribute(element,kAXSelectedTextAttribute);
    if([value isKindOfClass:NSString.class] && [value length]) return value;
    if(!element || !selectionRange) return nil;
    CFTypeRef result=nullptr;
    auto status=AXUIElementCopyParameterizedAttributeValue((__bridge AXUIElementRef)element,
        kAXStringForRangeParameterizedAttribute,(__bridge CFTypeRef)selectionRange,&result);
    if(status!=kAXErrorSuccess)return nil;
    id text=CFBridgingRelease(result);
    return [text isKindOfClass:NSString.class]?text:nil;
}
static bool same(){
    id current=focused();
    return [current isEqual:field] && [windowRef isEqual:attribute(current,kAXWindowAttribute)] &&
        [selectionRange isEqual:attribute(current,kAXSelectedTextRangeAttribute)] &&
        [original isEqual:selectedText(current)];
}
static bool paste(NSString *text){
    NSPasteboard *board=NSPasteboard.generalPasteboard;
    NSInteger before=board.changeCount;
    NSMutableArray *backup=[NSMutableArray array];
    for(NSPasteboardItem *item in board.pasteboardItems){
        NSPasteboardItem *copy=[NSPasteboardItem new];
        for(NSString *type in item.types){
            NSData *bytes=[item dataForType:type];
            if(!bytes || ![copy setData:bytes forType:type]) return false;
        }
        [backup addObject:copy];
    }
    if(before!=board.changeCount || !same()) return false;
    NSInteger owned=[board clearContents];
    bool sent=false;
    if([board setString:text forType:NSPasteboardTypeString]){
        owned=board.changeCount;
        auto flags=kCGEventFlagMaskAlternate|kCGEventFlagMaskShift|kCGEventFlagMaskControl|kCGEventFlagMaskCommand;
        CGEventRef down=CGEventCreateKeyboardEvent(nullptr,kVK_ANSI_V,true);
        CGEventRef up=CGEventCreateKeyboardEvent(nullptr,kVK_ANSI_V,false);
        if(down && up && same() && !(CGEventSourceFlagsState(kCGEventSourceStateCombinedSessionState)&flags)
           && owned==board.changeCount){
            for(auto event : {down,up}){
                CGEventSetFlags(event,kCGEventFlagMaskCommand);
                CGEventPostToPid(app.processIdentifier,event);
            }
            sent=true;
            pauseFor(0.65);
        }
        if(down) CFRelease(down);
        if(up) CFRelease(up);
    }
    if(owned==board.changeCount){
        [board clearContents];
        if(backup.count) [board writeObjects:backup];
    }
    return sent;
}
static void clearTarget(){app=nil;field=nil;windowRef=nil;selectionRange=nil;original=nil;}
static NSDictionary *execute(NSDictionary *request){
    NSString *op=request[@"op"];
    if([op isEqual:@"clear"]){clearTarget();return @{};}
    if([op isEqual:@"permission"]){
        AXIsProcessTrustedWithOptions((__bridge CFDictionaryRef)@{(__bridge NSString*)kAXTrustedCheckOptionPrompt:@YES});
        return @{};
    }
    if(!AXIsProcessTrusted())return error(@"Enable Accessibility in Settings or paste your text here.");
    if([op isEqual:@"capture"]){
        clearTarget();
        app=NSWorkspace.sharedWorkspace.frontmostApplication;
        field=focused();
        if(!field) return error(@"Cannot access the focused field. Paste your text here.");
        windowRef=attribute(field,kAXWindowAttribute);
        selectionRange=attribute(field,kAXSelectedTextRangeAttribute);
        original=selectedText(field);
        if(![original isKindOfClass:NSString.class]||!original.length) return error(@"No accessible selection. Paste your text here.");
        return @{@"text":original,@"source":app.localizedName?:@"Mac", @"replace":@(same())};
    }
    NSString *text=request[@"text"];
    if(![op isEqual:@"replace"]|| !text.length || !original || app.terminated) return error(@"No active selection.");
    [app activateWithOptions:0];
    for(int i=0;i<40 && !app.active;i++) pauseFor(0.025);
    pauseFor(0.12);
    if(!same()) return error(@"Selection changed. Use Copy or select the message again.");
    AXUIElementRef element=(__bridge AXUIElementRef)field;
    Boolean writable=false;
    if(AXUIElementIsAttributeSettable(element,kAXSelectedTextAttribute,&writable)==kAXErrorSuccess && writable){
        if(AXUIElementSetAttributeValue(element,kAXSelectedTextAttribute,(__bridge CFStringRef)text)!=kAXErrorSuccess)
            return error(@"Write unconfirmed. Check the source before using Copy.");
    }else if(!paste(text)) return error(@"Cannot safely paste. Use Copy.");
    clearTarget();
    return @{};
}
int main(){
    @autoreleasepool{
        char *line=nullptr;
        size_t size=0;
        while(getline(&line,&size,stdin)>0){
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
        }
        free(line);
    }
}
