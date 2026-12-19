import Foundation
import Security
import UIKit

/// Static settings and the shared sign-in used by the CarPlay module.
///
/// The CarPlay scene runs in the same process as the iPhone app, so it reads the
/// session the Flutter app already stored: `flutter_secure_storage` keeps the
/// server URL and bearer token as generic-password Keychain items
/// (service `flutter_secure_storage_service`, account = key), and
/// `shared_preferences` keeps the language under `flutter.eclipse.locale`.
enum CarPlayConfiguration {
  /// Used only when the iPhone app has never stored a server URL.
  static let fallbackServerURL = URL(string: "https://stream.eclipsemuhendislik.com")!

  static let keychainService = "flutter_secure_storage_service"
  static let serverURLKey = "eclipse.serverUrl"
  static let tokenKey = "eclipse.token"
  static let localeDefaultsKey = "flutter.eclipse.locale"

  /// How often the position is written to `PUT /history` while playing
  /// (the iPhone player uses the same 5 s cadence).
  static let historySaveInterval: TimeInterval = 5

  /// A signed media URL is refreshed when it expires within this window.
  static let playbackTokenRefreshWindow: TimeInterval = 30

  /// Skip interval for the seek buttons (matches the iPhone +10 s button).
  static let skipInterval: Double = 10

  /// Resume only between these bounds (same rule as the iPhone player).
  static let resumeMinimumMs = 1_500
  static let resumeTailMarginMs = 3_000

  /// Most items shown in one card row / list section.
  static let maxRowItems = 12

  /// Timeout for each artwork download before a placeholder is used.
  static let imageTimeout: TimeInterval = 4

  /// Debug builds may take the session from the environment so CI can run the
  /// CarPlay simulator against a test server. Release builds never read these.
  static let debugServerEnv = "ECLIPSE_CARPLAY_SERVER"
  static let debugTokenEnv = "ECLIPSE_CARPLAY_TOKEN"
}

/// The signed-in session shared with the iPhone app.
struct CarPlaySession: Equatable {
  let serverURL: URL
  let token: String

  /// Reads the session the Flutter app wrote to the Keychain.
  /// Returns nil while nobody is signed in.
  static func load() -> CarPlaySession? {
    #if DEBUG
      let env = ProcessInfo.processInfo.environment
      if let server = env[CarPlayConfiguration.debugServerEnv].flatMap(URL.init(string:)),
        let token = env[CarPlayConfiguration.debugTokenEnv], !token.isEmpty
      {
        return CarPlaySession(serverURL: server, token: token)
      }
    #endif
    guard let token = KeychainReader.string(for: CarPlayConfiguration.tokenKey), !token.isEmpty
    else { return nil }
    let server =
      KeychainReader.string(for: CarPlayConfiguration.serverURLKey)
      .flatMap { URL(string: $0.trimmingCharacters(in: .whitespacesAndNewlines)) }
      ?? CarPlayConfiguration.fallbackServerURL
    return CarPlaySession(serverURL: server, token: token)
  }
}

/// Read-only access to the Flutter secure-storage Keychain items.
enum KeychainReader {
  static func string(for key: String) -> String? {
    // flutter_secure_storage first reads without the synchronizable flag,
    // then with it; mirror that so both kinds of item are found.
    for synchronizable in [nil, true] as [Bool?] {
      var query: [CFString: Any] = [
        kSecClass: kSecClassGenericPassword,
        kSecAttrService: CarPlayConfiguration.keychainService,
        kSecAttrAccount: key,
        kSecReturnData: true,
        kSecMatchLimit: kSecMatchLimitOne,
      ]
      if let synchronizable { query[kSecAttrSynchronizable] = synchronizable }
      var result: AnyObject?
      if SecItemCopyMatching(query as CFDictionary, &result) == errSecSuccess,
        let data = result as? Data, let value = String(data: data, encoding: .utf8)
      {
        return value
      }
    }
    return nil
  }
}

/// CarPlay strings in the two languages the iPhone app supports.
struct CarPlayStrings {
  let turkish: Bool

  init() {
    let stored = UserDefaults.standard.string(forKey: CarPlayConfiguration.localeDefaultsKey)
    let code = stored ?? Locale.preferredLanguages.first ?? "en"
    turkish = code.lowercased().hasPrefix("tr")
  }

  private func t(_ en: String, _ tr: String) -> String { turkish ? tr : en }

  var home: String { t("Home", "Ana Sayfa") }
  var categories: String { t("Categories", "Kategoriler") }
  var continueWatching: String { t("Continue Watching", "İzlemeye Devam Et") }
  var favorites: String { t("Favorites", "Favoriler") }
  var newReleases: String { t("New on Eclipse Stream", "Eclipse Stream'de Yeni") }
  var allDramas: String { t("All Dramas", "Tüm Diziler") }
  var other: String { t("Other", "Diğer") }
  var episodes: String { t("Episodes", "Bölümler") }
  var resume: String { t("Resume", "Devam Et") }
  var play: String { t("Play", "Oynat") }
  var startOver: String { t("Start Over", "Baştan Başla") }
  var notReady: String { t("Currently unavailable", "Şu anda izlenemiyor") }
  var loading: String { t("Loading…", "Yükleniyor…") }
  var signInTitle: String { t("Sign-in required", "Giriş gerekli") }
  var signInDetail: String {
    t(
      "Eclipse Stream is not signed in yet. Content appears here after sign-in.",
      "Eclipse Stream'de henüz oturum açılmadı. Giriş yapıldıktan sonra içerik burada görünür.")
  }
  var errorTitle: String { t("Can't reach Eclipse Stream", "Eclipse Stream'e ulaşılamıyor") }
  var retry: String { t("Try Again", "Tekrar Dene") }
  var ok: String { t("OK", "Tamam") }
  var emptyTitle: String { t("Nothing here yet", "Henüz bir şey yok") }
  var playbackFailed: String { t("This episode can't be played.", "Bu bölüm oynatılamıyor.") }

  func season(_ n: Int) -> String { t("Season \(n)", "\(n). Sezon") }
  func episode(_ n: Int) -> String { t("Episode \(n)", "\(n). Bölüm") }
  func episodeShort(season: Int?, episode: Int) -> String {
    if let season, season > 1 { return t("S\(season) E\(episode)", "S\(season) B\(episode)") }
    return t("E\(episode)", "B\(episode)")
  }
  func episodeCount(_ n: Int) -> String { t("\(n) episodes", "\(n) bölüm") }
  func minutes(_ n: Int) -> String { t("\(n) min", "\(n) dk") }
  func remaining(_ minutes: Int) -> String {
    minutes <= 0 ? t("Almost done", "Bitmek üzere") : t("\(minutes) min left", "\(minutes) dk kaldı")
  }
}
