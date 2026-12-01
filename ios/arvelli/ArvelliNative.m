// Native helpers for the WebView shell (iOS).
//  - saveFile: saves a downloaded file (invoice) to the app's Documents folder (visible in the
//    Files app under "On My iPhone > Arvelli") and posts a local notification. Tapping the
//    notification opens the file in a preview (handled by ArvelliDownloadPresenter in
//    AppDelegate.swift). If notifications are not allowed, the preview opens right away.

#import <React/RCTBridgeModule.h>
#import <UserNotifications/UserNotifications.h>
#import <UIKit/UIKit.h>

@interface ArvelliNative : NSObject <RCTBridgeModule>
@end

@implementation ArvelliNative

RCT_EXPORT_MODULE();

+ (BOOL)requiresMainQueueSetup
{
  return NO;
}

static NSString *ArvelliSanitizeFileName(NSString *raw, NSString *mimeType)
{
  NSString *name = [[raw ?: @"" lastPathComponent] stringByTrimmingCharactersInSet:
                    [NSCharacterSet whitespaceAndNewlineCharacterSet]];
  NSCharacterSet *bad = [NSCharacterSet characterSetWithCharactersInString:@"/\\:*?\"<>|"];
  name = [[name componentsSeparatedByCharactersInSet:bad] componentsJoinedByString:@"_"];
  if (name.length == 0 || [name isEqualToString:@"."] || [name isEqualToString:@".."]) {
    name = [NSString stringWithFormat:@"download-%lld", (long long)([NSDate date].timeIntervalSince1970 * 1000)];
  }
  if ([mimeType isEqualToString:@"application/pdf"] && ![name.lowercaseString hasSuffix:@".pdf"]) {
    name = [name stringByAppendingString:@".pdf"];
  }
  if (name.length > 120) {
    name = [name substringFromIndex:name.length - 120];
  }
  return name;
}

static NSURL *ArvelliUniqueFileURL(NSURL *dir, NSString *name)
{
  NSFileManager *fm = [NSFileManager defaultManager];
  NSURL *url = [dir URLByAppendingPathComponent:name];
  NSString *base = [name stringByDeletingPathExtension];
  NSString *ext = [name pathExtension];
  NSInteger i = 1;
  while ([fm fileExistsAtPath:url.path]) {
    NSString *candidate = ext.length > 0
        ? [NSString stringWithFormat:@"%@ (%ld).%@", base, (long)i, ext]
        : [NSString stringWithFormat:@"%@ (%ld)", base, (long)i];
    url = [dir URLByAppendingPathComponent:candidate];
    i++;
  }
  return url;
}

static void ArvelliPresentFile(NSString *path)
{
  dispatch_async(dispatch_get_main_queue(), ^{
    Class presenter = NSClassFromString(@"ArvelliDownloadPresenter");
    SEL sel = NSSelectorFromString(@"presentFileAtPath:");
    if (presenter && [presenter respondsToSelector:sel]) {
      ((void (*)(id, SEL, NSString *))[presenter methodForSelector:sel])(presenter, sel, path);
    }
  });
}

RCT_EXPORT_METHOD(saveFile:(NSDictionary *)options
                  resolver:(RCTPromiseResolveBlock)resolve
                  rejecter:(RCTPromiseRejectBlock)reject)
{
  dispatch_async(dispatch_get_global_queue(QOS_CLASS_USER_INITIATED, 0), ^{
    NSString *mimeType = [options[@"mimeType"] isKindOfClass:[NSString class]] && [options[@"mimeType"] length] > 0
        ? options[@"mimeType"] : @"application/pdf";
    NSString *base64 = [options[@"base64"] isKindOfClass:[NSString class]] ? options[@"base64"] : nil;
    NSString *urlString = [options[@"url"] isKindOfClass:[NSString class]] ? options[@"url"] : nil;
    NSString *title = [options[@"notificationTitle"] isKindOfClass:[NSString class]]
        ? options[@"notificationTitle"] : @"Download complete";

    NSData *data = nil;
    if (base64.length > 0) {
      data = [[NSData alloc] initWithBase64EncodedString:base64
                                                 options:NSDataBase64DecodingIgnoreUnknownCharacters];
    } else if (urlString.length > 0) {
      NSURL *url = [NSURL URLWithString:urlString];
      if (url) {
        dispatch_semaphore_t sema = dispatch_semaphore_create(0);
        __block NSData *downloaded = nil;
        NSURLSessionDataTask *task = [[NSURLSession sharedSession]
            dataTaskWithURL:url
          completionHandler:^(NSData *d, NSURLResponse *response, NSError *error) {
            NSInteger status = [response isKindOfClass:[NSHTTPURLResponse class]]
                ? ((NSHTTPURLResponse *)response).statusCode : 200;
            if (!error && status >= 200 && status < 300) {
              downloaded = d;
            }
            dispatch_semaphore_signal(sema);
          }];
        [task resume];
        dispatch_semaphore_wait(sema, dispatch_time(DISPATCH_TIME_NOW, (int64_t)(60 * NSEC_PER_SEC)));
        data = downloaded;
      }
    }
    if (data.length == 0) {
      reject(@"E_DOWNLOAD", @"Download failed", nil);
      return;
    }

    NSString *name = ArvelliSanitizeFileName(options[@"filename"], mimeType);
    NSURL *docs = [[[NSFileManager defaultManager] URLsForDirectory:NSDocumentDirectory
                                                          inDomains:NSUserDomainMask] firstObject];
    NSURL *fileURL = ArvelliUniqueFileURL(docs, name);
    NSError *writeError = nil;
    if (![data writeToURL:fileURL options:NSDataWritingAtomic error:&writeError]) {
      reject(@"E_DOWNLOAD", writeError.localizedDescription ?: @"Could not save file", writeError);
      return;
    }
    NSString *path = fileURL.path;
    NSString *savedName = fileURL.lastPathComponent;

    UNUserNotificationCenter *center = [UNUserNotificationCenter currentNotificationCenter];
    [center requestAuthorizationWithOptions:(UNAuthorizationOptionAlert | UNAuthorizationOptionSound)
                          completionHandler:^(BOOL granted, NSError *error) {
      if (!granted) {
        ArvelliPresentFile(path);
        resolve(@{@"uri": fileURL.absoluteString, @"filename": savedName, @"notified": @NO});
        return;
      }
      UNMutableNotificationContent *content = [UNMutableNotificationContent new];
      content.title = title;
      content.body = [NSString stringWithFormat:@"%@ · Tap to open", savedName];
      content.sound = [UNNotificationSound defaultSound];
      content.userInfo = @{@"arvelliFilePath": path};
      UNNotificationRequest *request =
          [UNNotificationRequest requestWithIdentifier:[NSUUID UUID].UUIDString content:content trigger:nil];
      [center addNotificationRequest:request withCompletionHandler:^(NSError *addError) {
        if (addError) {
          ArvelliPresentFile(path);
        }
        resolve(@{@"uri": fileURL.absoluteString, @"filename": savedName, @"notified": @(addError == nil)});
      }];
    }];
  });
}

@end
