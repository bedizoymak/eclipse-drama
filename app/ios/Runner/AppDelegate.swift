import Flutter
import UIKit

@main
@objc class AppDelegate: FlutterAppDelegate, FlutterImplicitEngineDelegate {
  /// Tells the Flutter app about CarPlay events (see lib/core/carplay/carplay_bridge.dart).
  private var carPlayChannel: FlutterMethodChannel?
  private var carPlayObservers: [NSObjectProtocol] = []

  override func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?
  ) -> Bool {
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  func didInitializeImplicitFlutterEngine(_ engineBridge: FlutterImplicitEngineBridge) {
    GeneratedPluginRegistrant.register(with: engineBridge.pluginRegistry)
    if let messenger = engineBridge.pluginRegistry.registrar(forPlugin: "EclipseCarPlayBridge")?
      .messenger()
    {
      connectCarPlay(messenger: messenger)
    }
  }

  private func connectCarPlay(messenger: FlutterBinaryMessenger) {
    let channel = FlutterMethodChannel(name: "eclipse_drama/carplay", binaryMessenger: messenger)
    carPlayChannel = channel
    carPlayObservers.forEach(NotificationCenter.default.removeObserver)
    let forward: [(Notification.Name, String)] = [
      (.eclipseCarPlayPlaybackStarted, "playbackStarted"),
      (.eclipseCarPlayHistoryChanged, "historyChanged"),
    ]
    carPlayObservers = forward.map { name, method in
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) {
        [weak self] _ in
        self?.carPlayChannel?.invokeMethod(method, arguments: nil)
      }
    }
  }
}
