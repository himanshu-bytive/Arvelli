import UIKit
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider
import RNBootSplash
import UserNotifications
import QuickLook

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
  var window: UIWindow?

  var reactNativeDelegate: ReactNativeDelegate?
  var reactNativeFactory: RCTReactNativeFactory?

  func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    let delegate = ReactNativeDelegate()
    let factory = RCTReactNativeFactory(delegate: delegate)
    delegate.dependencyProvider = RCTAppDependencyProvider()

    reactNativeDelegate = delegate
    reactNativeFactory = factory

    // Shows "Invoice downloaded" notifications while the app is open, and opens the
    // file when one is tapped (also after a cold start).
    UNUserNotificationCenter.current().delegate = ArvelliDownloadPresenter.shared

    window = UIWindow(frame: UIScreen.main.bounds)

    factory.startReactNative(
      withModuleName: "arvelli",
      in: window,
      launchOptions: launchOptions
    )

    return true
  }
}

class ReactNativeDelegate: RCTDefaultReactNativeFactoryDelegate {
  override func customize(_ rootView: RCTRootView) {
    super.customize(rootView)
    RNBootSplash.initWithStoryboard("BootSplash", rootView: rootView)
  }

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
#if DEBUG
    RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
#else
    Bundle.main.url(forResource: "main", withExtension: "jsbundle")
#endif
  }
}

/// Presents downloaded files (invoices) in a QuickLook preview. Used when a
/// "Download complete" notification is tapped, or directly by ArvelliNative.m
/// when notifications are not allowed.
@objc(ArvelliDownloadPresenter)
final class ArvelliDownloadPresenter: NSObject, UNUserNotificationCenterDelegate, QLPreviewControllerDataSource {
  static let shared = ArvelliDownloadPresenter()
  private var fileURL: URL?

  @objc static func presentFile(atPath path: String) {
    shared.present(URL(fileURLWithPath: path))
  }

  private func present(_ url: URL, attempt: Int = 0) {
    guard FileManager.default.fileExists(atPath: url.path) else { return }
    guard let top = Self.topViewController() else {
      // Cold start from a notification tap: the UI may not be ready yet.
      if attempt < 10 {
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self.present(url, attempt: attempt + 1) }
      }
      return
    }
    fileURL = url
    let preview = QLPreviewController()
    preview.dataSource = self
    top.present(preview, animated: true)
  }

  private static func topViewController() -> UIViewController? {
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap { $0.windows }
      .first { $0.isKeyWindow }
      ?? (UIApplication.shared.delegate as? AppDelegate)?.window
    var top = window?.rootViewController
    while let presented = top?.presentedViewController { top = presented }
    return top
  }

  // MARK: QLPreviewControllerDataSource
  func numberOfPreviewItems(in controller: QLPreviewController) -> Int { fileURL == nil ? 0 : 1 }

  func previewController(_ controller: QLPreviewController, previewItemAt index: Int) -> QLPreviewItem {
    (fileURL ?? URL(fileURLWithPath: "/")) as NSURL
  }

  // MARK: UNUserNotificationCenterDelegate
  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    willPresent notification: UNNotification,
    withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void
  ) {
    completionHandler([.banner, .list, .sound])
  }

  func userNotificationCenter(
    _ center: UNUserNotificationCenter,
    didReceive response: UNNotificationResponse,
    withCompletionHandler completionHandler: @escaping () -> Void
  ) {
    if let path = response.notification.request.content.userInfo["arvelliFilePath"] as? String {
      DispatchQueue.main.async { self.present(URL(fileURLWithPath: path)) }
    }
    completionHandler()
  }
}
