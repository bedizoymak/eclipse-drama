import CarPlay
import UIKit

/// Coordinates the Eclipse Stream CarPlay interface for one CarPlay connection:
/// sign-in state, the tab bar (Home, Categories), navigation, alerts and the
/// vehicle capabilities reported by CarPlay.
@available(iOS 15.0, *)
@MainActor
final class CarPlayManager: NSObject {
  let interfaceController: CPInterfaceController
  private(set) var strings = CarPlayStrings()
  private(set) var catalog: CarPlayCatalog
  private var session: CarPlaySession?
  private var sessionConfiguration: CPSessionConfiguration?

  private(set) lazy var episodes = CarPlayEpisodeController(manager: self)
  private lazy var home = CarPlayHomeController(manager: self)
  private lazy var categories = CarPlayCategoryController(manager: self)
  private var tabBar: CPTabBarTemplate?
  private var lastRefresh = Date.distantPast

  init(interfaceController: CPInterfaceController) {
    self.interfaceController = interfaceController
    let session = CarPlaySession.load()
    self.session = session
    catalog = CarPlayCatalog(
      api: CarPlayAPI(
        session: session
          ?? CarPlaySession(serverURL: CarPlayConfiguration.fallbackServerURL, token: "")))
    super.init()
    interfaceController.delegate = self
    sessionConfiguration = CPSessionConfiguration(delegate: self)
  }

  /// The car can show video (CarPlay "video in car"). The value stays the same
  /// for the whole connection; while driving the system plays audio only.
  var videoPlaybackSupported: Bool {
    if #available(iOS 26.4, *) { return sessionConfiguration?.supportsVideoPlayback ?? false }
    return false
  }

  /// Image scale of the car display, so thumbnails stay sharp on every screen.
  var displayScale: CGFloat { max(1, interfaceController.carTraitCollection.displayScale) }

  // MARK: Lifecycle

  func connect() {
    CarPlayPlaybackManager.shared.attach(catalog: catalog)
    CarPlayPlaybackManager.shared.onError = { [weak self] message in self?.showAlert(message) }
    configureNowPlaying()
    CarPlayLog.event("SESSION", ["signedIn": session != nil])
    if session == nil {
      showSignedOut()
      return
    }
    showTabs()
    Task { await reload() }
  }

  func disconnect() {
    CarPlayPlaybackManager.shared.stopForDisconnect()
    CarPlayPlaybackManager.shared.onError = nil
    episodes.invalidate()
  }

  /// Re-reads the session (the user may have signed in/out on the iPhone) and
  /// the catalog, then rebuilds the visible tabs.
  func reload() async {
    let current = CarPlaySession.load()
    if current != session {
      session = current
      if let current { catalog.replaceSession(current) }
    }
    guard session != nil else {
      showSignedOut()
      return
    }
    if tabBar == nil || interfaceController.rootTemplate !== tabBar { showTabs() }
    do {
      try await catalog.refresh()
      lastRefresh = Date()
      await home.rebuild()
      await categories.rebuild()
    } catch CarPlayAPIError.unauthorized {
      CarPlayLog.event("HOME_ERROR", ["reason": "unauthorized"])
      session = nil
      showSignedOut()
    } catch {
      CarPlayLog.event("HOME_ERROR", ["reason": "\(error)"])
      home.showError()
      showAlert(strings.errorTitle)
    }
  }

  /// Library refresh when returning to Home (history may have changed on the iPhone).
  func refreshLibraryIfStale() {
    guard session != nil, Date().timeIntervalSince(lastRefresh) > 20 else { return }
    lastRefresh = Date()
    Task {
      await catalog.refreshLibrary()
      await home.rebuild()
    }
  }

  // MARK: Root templates

  private func showTabs() {
    strings = CarPlayStrings()
    let tabs = CPTabBarTemplate(templates: [home.template, categories.template])
    tabBar = tabs
    interfaceController.setRootTemplate(tabs, animated: false, completion: nil)
  }

  private func showSignedOut() {
    CarPlayLog.event("SIGNED_OUT_SHOWN")
    tabBar = nil
    strings = CarPlayStrings()
    let retry = CPListItem(
      text: strings.retry, detailText: nil, image: CarPlayImageLoader.symbol("arrow.clockwise"))
    retry.handler = { [weak self] _, completion in
      Task {
        await self?.reload()
        completion()
      }
    }
    let template = CPListTemplate(
      title: "Eclipse Stream", sections: [CPListSection(items: [retry])])
    template.emptyViewTitleVariants = [strings.signInTitle]
    template.emptyViewSubtitleVariants = [strings.signInDetail]
    let info = CPListItem(text: strings.signInTitle, detailText: strings.signInDetail)
    info.isEnabled = false
    template.updateSections([CPListSection(items: [info, retry])])
    interfaceController.setRootTemplate(template, animated: false, completion: nil)
  }

  // MARK: Navigation

  func push(_ template: CPTemplate) {
    interfaceController.pushTemplate(template, animated: true, completion: nil)
  }

  func showDrama(_ drama: CPDrama) {
    CarPlayDramaDetailController(manager: self, drama: drama).show()
  }

  func pushNowPlaying() {
    let nowPlaying = CPNowPlayingTemplate.shared
    if interfaceController.topTemplate === nowPlaying { return }
    CarPlayLog.event("NOWPLAYING_SHOWN")
    interfaceController.pushTemplate(nowPlaying, animated: true, completion: nil)
  }

  func showAlert(_ message: String) {
    if interfaceController.presentedTemplate != nil { return }
    let ok = CPAlertAction(title: strings.ok, style: .cancel) { [weak self] _ in
      self?.interfaceController.dismissTemplate(animated: true, completion: nil)
    }
    let alert = CPAlertTemplate(titleVariants: [message], actions: [ok])
    interfaceController.presentTemplate(alert, animated: true, completion: nil)
  }

  private func configureNowPlaying() {
    let template = CPNowPlayingTemplate.shared
    template.isUpNextButtonEnabled = false
    template.isAlbumArtistButtonEnabled = false
  }
}

// MARK: - CarPlay callbacks

@available(iOS 15.0, *)
extension CarPlayManager: CPInterfaceControllerDelegate, CPSessionConfigurationDelegate {
  nonisolated func templateWillAppear(_ aTemplate: CPTemplate, animated: Bool) {
    MainActor.assumeIsolated {
      if aTemplate === home.template { refreshLibraryIfStale() }
    }
  }

  nonisolated func sessionConfiguration(
    _ sessionConfiguration: CPSessionConfiguration,
    limitedUserInterfacesChanged limitedUserInterfaces: CPLimitableUserInterface
  ) {
    // Keyboard and long lists are limited while driving; the templates adapt
    // on their own. Video vs. audio-only is decided by the system player.
  }

  nonisolated func sessionConfiguration(
    _ sessionConfiguration: CPSessionConfiguration, contentStyleChanged contentStyle: CPContentStyle
  ) {}
}
