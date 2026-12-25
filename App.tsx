/**
 * Arvelli - Jewelry E-Commerce App
 * @format
 */

import React, {useRef, useState, useCallback} from 'react';
import {
  StatusBar,
  StyleSheet,
  View,
  Text,
  TouchableOpacity,
  BackHandler,
  Platform,
  Linking,
  NativeModules,
  NativeEventEmitter,
  PermissionsAndroid,
  Alert,
} from 'react-native';
import {
  SafeAreaProvider,
  SafeAreaView,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';
import {WebView} from 'react-native-webview';
import type {
  WebViewMessageEvent,
  WebViewNavigation,
} from 'react-native-webview';
import type {WebViewErrorEvent} from 'react-native-webview/lib/WebViewTypes';
import Icon from 'react-native-vector-icons/Feather';
import BootSplash from 'react-native-bootsplash';

const BASE_URL = 'https://arvelli.in';

const {ArvelliNative} = NativeModules;

const WHATSAPP_URL_RE =
  /^(whatsapp:|https?:\/\/(wa\.me|api\.whatsapp\.com)\/)/i;

// Android: opens WhatsApp links via a chooser so the user can pick between
// WhatsApp and WhatsApp Business instead of the OS silently picking one.
function openExternalUrl(url: string) {
  if (
    Platform.OS === 'android' &&
    ArvelliNative?.openWhatsApp &&
    WHATSAPP_URL_RE.test(url)
  ) {
    ArvelliNative.openWhatsApp(url, 'Share via')
      .then((opened: boolean) => {
        if (!opened) {
          Linking.openURL(url).catch(() => {});
        }
      })
      .catch(() => Linking.openURL(url).catch(() => {}));
    return;
  }
  Linking.openURL(url).catch(() => {});
}

// Notifies the app when the site requests an OTP (so Android can start the
// SMS User Consent listener before the SMS arrives), and makes sure OTP inputs
// carry autocomplete="one-time-code" so iOS offers the code from Messages.
const OTP_BRIDGE_JS = `
  (function() {
    if (window.__arvelliOtpBridge) { return; }
    window.__arvelliOtpBridge = true;
    var OTP_SEND_RE = /\\/user\\/(check-user|signup-user|resent-otp)/i;
    function notify() {
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({type: 'OTP_REQUESTED'}));
      } catch (e) {}
    }
    var origFetch = window.fetch;
    if (origFetch) {
      window.fetch = function(input, init) {
        try {
          var url = typeof input === 'string' ? input : (input && input.url) || '';
          if (OTP_SEND_RE.test(url)) { notify(); }
        } catch (e) {}
        return origFetch.apply(this, arguments);
      };
    }
    var origOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url) {
      try { if (OTP_SEND_RE.test(String(url))) { notify(); } } catch (e) {}
      return origOpen.apply(this, arguments);
    };
    function tagOtpInputs() {
      var inputs = document.querySelectorAll('input[autocomplete="one-time-code"], .mantine-PinInput-input, input[data-otp]');
      for (var i = 0; i < inputs.length; i++) {
        if (inputs[i].getAttribute('autocomplete') !== 'one-time-code') {
          inputs[i].setAttribute('autocomplete', 'one-time-code');
        }
        if (inputs[i].getAttribute('inputmode') !== 'numeric') {
          inputs[i].setAttribute('inputmode', 'numeric');
        }
      }
      reportAuthScreen(inputs);
    }
    // Titles of the site's login / signup / OTP popup steps.
    var AUTH_TITLE_RE = /^(Login or Sign Up|Verify with OTP|Create new account|Sign Up)$/i;
    var lastAuthVisible = null;
    // Tells the app whether the login/signup/OTP screen is showing, so it can
    // hide the bottom tab bar (the popup has its own close button).
    function reportAuthScreen(inputs) {
      var visible = false;
      for (var i = 0; i < inputs.length; i++) {
        if (inputs[i].getClientRects().length > 0) { visible = true; break; }
      }
      if (!visible) {
        var titles = document.querySelectorAll('h1');
        for (var j = 0; j < titles.length; j++) {
          if (AUTH_TITLE_RE.test((titles[j].textContent || '').trim()) &&
              titles[j].getClientRects().length > 0) { visible = true; break; }
        }
      }
      if (visible === lastAuthVisible) { return; }
      lastAuthVisible = visible;
      try {
        window.ReactNativeWebView.postMessage(JSON.stringify({type: 'AUTH_SCREEN', visible: visible}));
      } catch (e) {}
    }
    // Coalesce DOM mutations: run the check at most once per animation frame.
    var scheduled = false;
    function scheduleCheck() {
      if (scheduled) { return; }
      scheduled = true;
      requestAnimationFrame(function() { scheduled = false; tagOtpInputs(); });
    }
    new MutationObserver(scheduleCheck).observe(document.documentElement, {childList: true, subtree: true});
    tagOtpInputs();
  })();
  true;
`;

const TABS = [
  {key: 'home', label: 'Home', path: '/', icon: 'home'},
  {key: 'categories', label: 'Categories', path: '/categories', icon: 'grid'},
  {key: 'wishlist', label: 'Wishlist', path: '/wishlist', icon: 'heart'},
  {key: 'cart', label: 'Cart', path: '/checkout/cart', icon: 'shopping-bag'},
  {key: 'account', label: 'Account', path: '/account', icon: 'user'},
] as const;

type TabKey = (typeof TABS)[number]['key'];

// Invoice / file downloads. The site downloads SIP invoices as blob: URLs
// (createObjectURL + <a download>.click()) and e-commerce invoices as
// <a href download> links; a WebView handles neither. This catches those
// clicks, reads the file in the page and hands it to the app to save.
const DOWNLOAD_BRIDGE_JS = `
  (function() {
    if (window.__arvelliDownloadBridge) { return; }
    window.__arvelliDownloadBridge = true;
    function post(msg) {
      try { window.ReactNativeWebView.postMessage(JSON.stringify(msg)); } catch (e) {}
    }
    // Keep blobs reachable by URL; the site revokes the URL right after click().
    var blobs = {};
    var origCreate = URL.createObjectURL;
    URL.createObjectURL = function(obj) {
      var url = origCreate.apply(URL, arguments);
      try { if (obj instanceof Blob) { blobs[url] = obj; } } catch (e) {}
      return url;
    };
    var origRevoke = URL.revokeObjectURL;
    URL.revokeObjectURL = function(url) {
      setTimeout(function() {
        delete blobs[url];
        try { origRevoke.call(URL, url); } catch (e) {}
      }, 60000);
    };
    function fileName(a, href, mime) {
      var n = a.getAttribute('download');
      if (n) { return n; }
      try {
        var last = new URL(href, location.href).pathname.split('/').pop();
        if (last && /\\.[a-z0-9]{2,5}$/i.test(last)) { return decodeURIComponent(last); }
      } catch (e) {}
      return 'invoice-' + Date.now() + (mime === 'application/pdf' ? '.pdf' : '');
    }
    function sendBlob(blob, name) {
      var reader = new FileReader();
      reader.onload = function() {
        var s = String(reader.result);
        post({type: 'DOWNLOAD_FILE', filename: name, mimeType: blob.type || 'application/pdf',
              base64: s.slice(s.indexOf(',') + 1)});
      };
      reader.onerror = function() { post({type: 'DOWNLOAD_FAILED'}); };
      reader.readAsDataURL(blob);
    }
    function isDownload(a, href) {
      return a.hasAttribute('download') || /^blob:/i.test(href) ||
        /^data:application\\/pdf/i.test(href) || /\\.pdf([?#]|$)/i.test(href);
    }
    document.addEventListener('click', function(e) {
      var a = e.target && e.target.closest ? e.target.closest('a[href]') : null;
      if (!a) { return; }
      var href = a.href;
      if (!href || !isDownload(a, href)) { return; }
      e.preventDefault();
      if (/^blob:/i.test(href)) {
        var blob = blobs[href];
        var name = fileName(a, href, blob && blob.type);
        if (blob) { sendBlob(blob, name); return; }
        fetch(href).then(function(r) { return r.blob(); })
          .then(function(b) { sendBlob(b, name); })
          .catch(function() { post({type: 'DOWNLOAD_FAILED'}); });
        return;
      }
      if (/^data:/i.test(href)) {
        var comma = href.indexOf(',');
        var meta = href.slice(5, comma);
        var mime = meta.split(';')[0] || 'application/pdf';
        var data = href.slice(comma + 1);
        var b64 = /;base64/i.test(meta) ? data : btoa(unescape(encodeURIComponent(decodeURIComponent(data))));
        post({type: 'DOWNLOAD_FILE', filename: fileName(a, href, mime), mimeType: mime, base64: b64});
        return;
      }
      // Regular URL: try in-page (sends the site's session); if CORS blocks it,
      // let the app download it natively.
      var guessed = fileName(a, href, 'application/pdf');
      fetch(href, {credentials: 'include'})
        .then(function(r) { if (!r.ok) { throw new Error('HTTP ' + r.status); } return r.blob(); })
        .then(function(b) { sendBlob(b, guessed); })
        .catch(function() { post({type: 'DOWNLOAD_FILE', url: href, filename: guessed, mimeType: 'application/pdf'}); });
    }, true);
  })();
`;

// Android only: workaround for SIP payments stuck on "Confirming your payment".
// Android WebViews send the app's package name to Cashfree, which then may move
// the whole page to its own checkout instead of using the popup. checkout()
// returns {redirect: true} for that, and the site's SIP page wrongly treats it
// as "payment finished" and opens the success page, cancelling the redirect.
// This drops that result so the redirect can go ahead; real results and errors
// pass through. Remove once the site ignores `redirect` itself.
const CASHFREE_REDIRECT_FIX_JS = `
  (function() {
    if (window.__arvelliCashfreeFix) { return; }
    window.__arvelliCashfreeFix = true;
    function wrap(Original) {
      if (typeof Original !== 'function') { return Original; }
      return function() {
        var cashfree = Original.apply(this, arguments);
        if (cashfree && typeof cashfree.checkout === 'function') {
          var checkout = cashfree.checkout;
          cashfree.checkout = function() {
            return Promise.resolve(checkout.apply(cashfree, arguments)).then(function(result) {
              var redirectOnly = result && result.redirect && !result.paymentDetails && !result.error;
              return redirectOnly ? {} : result;
            });
          };
        }
        return cashfree;
      };
    }
    // The SDK may load before or after this script.
    var current = wrap(window.Cashfree);
    try {
      Object.defineProperty(window, 'Cashfree', {
        configurable: true,
        enumerable: true,
        get: function() { return current; },
        set: function(value) { current = wrap(value); }
      });
    } catch (e) {}
  })();
`;

// Navigates inside the page with the site's own Next.js router (client-side,
// no full reload), like tapping one of the site's links. Falls back to a full
// page load if the router isn't available. Already on that page: scroll to top.
function tabNavigationJs(path: string): string {
  const p = JSON.stringify(path);
  return `
    (function() {
      var path = ${p};
      if (window.location.pathname === path) {
        window.scrollTo({top: 0, behavior: 'smooth'});
        return;
      }
      var router = window.next && window.next.router;
      if (router && typeof router.push === 'function') {
        router.push(path);
      } else {
        window.location.href = path;
      }
    })();
    true;
  `;
}

// Prefetches the tab pages in the background so switching tabs is fast.
// Home and Categories are prefetched in full (switching is near-instant).
// Wishlist, Cart and Account hold per-user data, so they get the default
// light prefetch and always load fresh content.
const FULL_PREFETCH_PATHS = ['/', '/categories'];
const PREFETCH_TABS_JS = `
  (function() {
    var paths = ${JSON.stringify(TABS.map(t => t.path))};
    var fullPaths = ${JSON.stringify(FULL_PREFETCH_PATHS)};
    function prefetch() {
      var router = window.next && window.next.router;
      if (!router || typeof router.prefetch !== 'function') { return false; }
      for (var i = 0; i < paths.length; i++) {
        try {
          if (fullPaths.indexOf(paths[i]) !== -1) {
            router.prefetch(paths[i], {kind: 'full'});
          } else {
            router.prefetch(paths[i]);
          }
        } catch (e) {}
      }
      return true;
    }
    var tries = 0;
    (function retry() {
      if (prefetch() || ++tries > 10) { return; }
      setTimeout(retry, 1000);
    })();
  })();
`;

const DISABLE_ZOOM_JS = `
  var meta = document.querySelector('meta[name="viewport"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'viewport';
    document.head.appendChild(meta);
  }
  meta.content = 'width=device-width, initial-scale=1, maximum-scale=1, user-scalable=no, viewport-fit=cover';
  document.addEventListener('gesturestart', function(e) { e.preventDefault(); });
  ${OTP_BRIDGE_JS}
  ${PREFETCH_TABS_JS}
  ${DOWNLOAD_BRIDGE_JS}
  ${Platform.OS === 'android' ? CASHFREE_REDIRECT_FIX_JS : ''}

  document.addEventListener('click', function(e) {
    var el = e.target;
    while (el && el.tagName !== 'A') { el = el.parentElement; }
    if (el && el.href && (el.href.startsWith('mailto:') || el.href.startsWith('tel:'))) {
      e.preventDefault();
      e.stopPropagation();
      window.ReactNativeWebView.postMessage(JSON.stringify({type: 'openURL', url: el.href}));
    }
  }, true);
  true;
`;

// Stable references so re-renders of AppContent don't push new props to the
// native WebView.
const WEB_SOURCE = {uri: `${BASE_URL}/`};
const ORIGIN_WHITELIST = ['http://*', 'https://*', 'mailto:*', 'tel:*', 'sms:*'];
const EXTERNAL_URL_RE =
  /^(mailto:|tel:|sms:|whatsapp:|intent:|https?:\/\/(wa\.me|api\.whatsapp\.com|web\.whatsapp\.com|t\.me|telegram\.me)\/)/;
const renderWebViewError = () => <View />;

type DownloadMessage = {
  filename?: string;
  mimeType?: string;
  base64?: string;
  url?: string;
};

// Saves a file sent by the page. Android: Downloads folder + notification;
// iOS: app's Files folder + notification (opens the PDF viewer when tapped).
async function saveDownloadedFile(msg: DownloadMessage) {
  if (!ArvelliNative?.saveFile) {
    if (msg.url) {
      Linking.openURL(msg.url).catch(() => {});
    }
    return;
  }
  try {
    if (Platform.OS === 'android' && Number(Platform.Version) >= 33) {
      await PermissionsAndroid.request(
        PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS,
      ).catch(() => null);
    }
    await ArvelliNative.saveFile({
      filename: msg.filename,
      mimeType: msg.mimeType || 'application/pdf',
      base64: msg.base64,
      url: msg.url,
      notificationTitle: 'Invoice downloaded',
    });
  } catch {
    Alert.alert('Download failed', 'Could not download the file. Please try again.');
  }
}

function onShouldStartLoadWithRequest(request: {url: string}) {
  if (EXTERNAL_URL_RE.test(request.url)) {
    openExternalUrl(request.url);
    return false;
  }
  return true;
}

function onOpenWindow(e: {nativeEvent: {targetUrl: string}}) {
  openExternalUrl(e.nativeEvent.targetUrl);
}

function getActiveTab(url: string): TabKey {
  if (!url) {return 'home';}
  const path = url.replace(BASE_URL, '');
  if (path.startsWith('/wishlist')) {return 'wishlist';}
  if (path.startsWith('/checkout/cart')) {return 'cart';}
  if (path.startsWith('/account') || path.startsWith('/my-account') || path.startsWith('/profile')) {return 'account';}
  if (path.startsWith('/categories') || path.startsWith('/jewellery') || path.startsWith('/gold') || path.startsWith('/diamond') || path.startsWith('/silver')) {return 'categories';}
  if (path === '/' || path === '') {return 'home';}
  return 'home';
}

function App() {
  return (
    <SafeAreaProvider>
      <StatusBar
        barStyle="dark-content"
        backgroundColor="#ffffff"
        translucent={false}
      />
      <AppContent />
    </SafeAreaProvider>
  );
}

function AppContent() {
  const webViewRef = useRef<WebView>(null);
  const insets = useSafeAreaInsets();
  const [canGoBack, setCanGoBack] = useState(false);
  const [isOffline, setIsOffline] = useState(false);
  const [activeTab, setActiveTab] = useState<TabKey>('home');
  // Hides the bottom tab bar while the website's login/signup/OTP screen is open.
  const [isAuthScreen, setIsAuthScreen] = useState(false);
  const tabBarSafeAreaStyle = React.useMemo(
    () =>
      StyleSheet.create({
        tabBarSafeArea: {
          paddingBottom: Math.max(insets.bottom, 6),
        },
      }).tabBarSafeArea,
    [insets.bottom],
  );
  const onNavigationStateChange = useCallback(
    (navState: WebViewNavigation) => {
      setCanGoBack(navState.canGoBack);
      if (navState.url) {
        setActiveTab(getActiveTab(navState.url));
      }
    },
    [],
  );

  const onTabPress = useCallback(
    (tab: (typeof TABS)[number]) => {
      if (tab.key === 'account') {
        const checkLoginAndNavigate = `
          (function() {
            var btns = document.querySelectorAll('button');
            var loginBtn = null;
            for (var i = 0; i < btns.length; i++) {
              if (btns[i].textContent.trim().includes('Sign in')) {
                loginBtn = btns[i];
                break;
              }
            }
            if (loginBtn) {
              loginBtn.click();
              return true;
            }
            return false;
          })() || (function() { ${tabNavigationJs(tab.path)} })();
          true;
        `;
        webViewRef.current?.injectJavaScript(checkLoginAndNavigate);
        setActiveTab('account');
        return;
      }
      webViewRef.current?.injectJavaScript(tabNavigationJs(tab.path));
      setActiveTab(tab.key);
    },
    [],
  );

  const onError = useCallback((event: WebViewErrorEvent) => {
    const {nativeEvent} = event;
    const offlineErrors = [
      'net::ERR_NAME_NOT_RESOLVED',
      'net::ERR_INTERNET_DISCONNECTED',
      'net::ERR_CONNECTION_REFUSED',
      'net::ERR_CONNECTION_TIMED_OUT',
      'net::ERR_ADDRESS_UNREACHABLE',
      'NSURLErrorNotConnectedToInternet',
      'NSURLErrorCannotFindHost',
      'NSURLErrorTimedOut',
      'NSURLErrorNetworkConnectionLost',
    ];
    if (offlineErrors.some(e => nativeEvent.description?.includes(e))) {
      setIsOffline(true);
    }
  }, []);

  const handleRetry = useCallback(() => {
    setIsOffline(false);
    webViewRef.current?.reload();
  }, []);

  const onLoadStart = useCallback(() => setIsAuthScreen(false), []);

  const onLoadEnd = useCallback(() => {
    setIsOffline(false);
    BootSplash.hide({fade: true});
  }, []);

  const onMessage = useCallback((event: WebViewMessageEvent) => {
    try {
      const data = JSON.parse(event.nativeEvent.data);
      if ((data.type === 'openURL' || data.type === 'OPEN_URL') && data.url) {
        openExternalUrl(data.url);
      } else if (data.type === 'DOWNLOAD_FILE') {
        saveDownloadedFile(data);
      } else if (data.type === 'DOWNLOAD_FAILED') {
        Alert.alert('Download failed', 'Could not download the file. Please try again.');
      } else if (data.type === 'AUTH_SCREEN') {
        setIsAuthScreen(!!data.visible);
      } else if (data.type === 'OTP_REQUESTED' && Platform.OS === 'android') {
        ArvelliNative?.startOtpListener?.().catch(() => {});
      }
    } catch {}
  }, []);

  // Android: OTP read via SMS User Consent API, pushed into the page as the
  // OTP_AUTOFILL message the website already listens for.
  React.useEffect(() => {
    if (Platform.OS !== 'android' || !ArvelliNative) {
      return;
    }
    const emitter = new NativeEventEmitter(ArvelliNative);
    const sub = emitter.addListener('onOtpReceived', (e: {code?: string}) => {
      const code = String(e?.code ?? '').replace(/\D/g, '');
      if (!code) {
        return;
      }
      const payload = JSON.stringify(JSON.stringify({type: 'OTP_AUTOFILL', code}));
      webViewRef.current?.injectJavaScript(`
        (function() {
          var data = ${payload};
          window.dispatchEvent(new MessageEvent('message', {data: data}));
        })();
        true;
      `);
    });
    return () => {
      sub.remove();
      ArvelliNative.stopOtpListener?.();
    };
  }, []);

  React.useEffect(() => {
    if (Platform.OS !== 'android') {
      return;
    }
    const backHandler = BackHandler.addEventListener(
      'hardwareBackPress',
      () => {
        if (canGoBack && webViewRef.current) {
          webViewRef.current.goBack();
          return true;
        }
        return false;
      },
    );
    return () => backHandler.remove();
  }, [canGoBack]);

  return (
    <SafeAreaView style={styles.safeArea} edges={['top', 'left', 'right']}>
      <View style={styles.container}>
        <WebView
          ref={webViewRef}
          source={WEB_SOURCE}
          style={isOffline ? styles.hidden : styles.webview}
          onNavigationStateChange={onNavigationStateChange}
          onError={onError}
          onLoadStart={onLoadStart}
          onLoadEnd={onLoadEnd}
          renderError={renderWebViewError}
          sharedCookiesEnabled={true}
          thirdPartyCookiesEnabled={true}
          allowsBackForwardNavigationGestures={true}
          allowsInlineMediaPlayback={true}
          mediaPlaybackRequiresUserAction={false}
          javaScriptEnabled={true}
          domStorageEnabled={true}
          startInLoadingState={false}
          scalesPageToFit={false}
          injectedJavaScript={DISABLE_ZOOM_JS}
          automaticallyAdjustContentInsets={false}
          contentInsetAdjustmentBehavior="never"
          cacheEnabled={true}
          cacheMode="LOAD_DEFAULT"
          pullToRefreshEnabled={true}
          allowFileAccess={true}
          setSupportMultipleWindows={false}
          onOpenWindow={onOpenWindow}
          bounces={true}
          // iOS: the library leaves scroll momentum at 0 on the new
          // architecture, which kills momentum scrolling. Use the system default.
          // iOS only: Android passes this prop to native unconverted and
          // crashes on the string value.
          decelerationRate={Platform.OS === 'ios' ? 'normal' : undefined}
          overScrollMode="always"
          applicationNameForUserAgent="ArvelliApp/1.0"
          originWhitelist={ORIGIN_WHITELIST}
          onMessage={onMessage}
          onShouldStartLoadWithRequest={onShouldStartLoadWithRequest}
        />
        {isOffline && (
          <View style={styles.offlineContainer}>
            <Text style={styles.offlineIcon}>📡</Text>
            <Text style={styles.offlineTitle}>No Internet Connection</Text>
            <Text style={styles.offlineMessage}>
              Please check your Wi-Fi or mobile data and try again.
            </Text>
            <TouchableOpacity
              style={styles.retryButton}
              onPress={handleRetry}
              activeOpacity={0.8}>
              <Text style={styles.retryText}>Try Again</Text>
            </TouchableOpacity>
          </View>
        )}

        {/* Bottom Tab Bar (hidden on the login/signup/OTP screen) */}
        {isAuthScreen ? (
          <View style={[styles.tabBarHiddenSpacer, {height: insets.bottom}]} />
        ) : (
          <View
            style={[
              styles.tabBar,
              tabBarSafeAreaStyle,
            ]}>
            {TABS.map(tab => {
              const isActive = activeTab === tab.key;
              return (
                <TouchableOpacity
                  key={tab.key}
                  style={styles.tabItem}
                  onPress={() => onTabPress(tab)}
                  activeOpacity={0.7}>
                  <Icon
                    name={tab.icon}
                    size={22}
                    color={isActive ? ACCENT : '#999999'}
                  />
                  <Text
                    style={[
                      styles.tabLabel,
                      isActive && styles.tabLabelActive,
                    ]}>
                    {tab.label}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </View>
        )}
      </View>
    </SafeAreaView>
  );
}

const ACCENT = '#b8860b';
const ACCENT_LIGHT = '#d4a84b';

const styles = StyleSheet.create({
  safeArea: {
    flex: 1,
    backgroundColor: '#ffffff',
  },
  container: {
    flex: 1,
  },
  webview: {
    flex: 1,
  },
  hidden: {
    height: 0,
    opacity: 0,
  },
  offlineContainer: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    paddingHorizontal: 40,
  },
  offlineIcon: {
    fontSize: 64,
    marginBottom: 24,
  },
  offlineTitle: {
    fontSize: 22,
    fontWeight: '700',
    color: '#1a1a1a',
    marginBottom: 12,
    textAlign: 'center',
  },
  offlineMessage: {
    fontSize: 15,
    color: '#666666',
    textAlign: 'center',
    lineHeight: 22,
    marginBottom: 32,
  },
  retryButton: {
    backgroundColor: ACCENT,
    paddingHorizontal: 48,
    paddingVertical: 14,
    borderRadius: 30,
    elevation: 2,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: 2},
    shadowOpacity: 0.15,
    shadowRadius: 4,
  },
  retryText: {
    color: '#ffffff',
    fontSize: 16,
    fontWeight: '600',
    letterSpacing: 0.5,
  },
  tabBar: {
    flexDirection: 'row',
    backgroundColor: '#ffffff',
    borderTopWidth: 1,
    borderTopColor: '#f0e6d3',
    paddingTop: 8,
    elevation: 10,
    shadowColor: '#000',
    shadowOffset: {width: 0, height: -3},
    shadowOpacity: 0.08,
    shadowRadius: 6,
  },
  tabBarHiddenSpacer: {
    backgroundColor: '#ffffff',
  },
  tabItem: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  tabLabel: {
    fontSize: 10,
    fontWeight: '500',
    color: '#999999',
    marginTop: 1,
  },
  tabLabelActive: {
    color: ACCENT_LIGHT,
    fontWeight: '700',
  },
});

export default App;
