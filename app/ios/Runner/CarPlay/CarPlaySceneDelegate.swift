import CarPlay
import UIKit

/// Entry point of the CarPlay scene (`CPTemplateApplicationSceneSessionRoleApplication`
/// in Info.plist). CarPlay creates this scene when Eclipse Stream is opened from
/// the car's home screen; it runs next to the iPhone scene and does not touch it.
///
/// CarPlay only offers the app when it is signed with the CarPlay video app
/// entitlement (`com.apple.developer.carplay-video`) and the car supports video.
final class CarPlaySceneDelegate: UIResponder, CPTemplateApplicationSceneDelegate {
  /// `CarPlayManager` (iOS 15+); typed loosely so the class loads on every iOS version.
  private var manager: AnyObject?

  func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didConnect interfaceController: CPInterfaceController
  ) {
    guard #available(iOS 15.0, *) else { return }
    MainActor.assumeIsolated {
      let manager = CarPlayManager(interfaceController: interfaceController)
      self.manager = manager
      CarPlayLog.event(
        "SCENE_CONNECTED",
        [
          "videoSupported": manager.videoPlaybackSupported,
          "scale": interfaceController.carTraitCollection.displayScale,
        ])
      manager.connect()
    }
  }

  func templateApplicationScene(
    _ templateApplicationScene: CPTemplateApplicationScene,
    didDisconnectInterfaceController interfaceController: CPInterfaceController
  ) {
    guard #available(iOS 15.0, *) else { return }
    MainActor.assumeIsolated {
      (manager as? CarPlayManager)?.disconnect()
      manager = nil
      CarPlayLog.event("SCENE_DISCONNECTED")
    }
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    guard #available(iOS 15.0, *) else { return }
    MainActor.assumeIsolated {
      (manager as? CarPlayManager)?.refreshLibraryIfStale()
    }
  }
}
