import AVFoundation
import AVKit

/// The AVPlayer behind CarPlay playback.
///
/// CarPlay video apps must support AirPlay video streaming: the CarPlay system
/// video player shows this player's output on the car display while the car
/// allows video, and plays only its audio while it does not. Nothing here draws
/// on the car screen directly; there is no mirroring and no private API.
@available(iOS 15.0, *)
@MainActor
final class CarPlayVideoPlayer: NSObject {
  let player: AVPlayer

  var onTime: ((_ position: Double, _ duration: Double) -> Void)?
  var onPlayingChanged: ((_ playing: Bool) -> Void)?
  var onEnded: (() -> Void)?
  var onFailed: ((_ position: Double) -> Void)?
  var onReady: ((_ duration: Double) -> Void)?

  private var timeObserver: Any?
  private var itemObservations: [NSKeyValueObservation] = []
  private var playerObservation: NSKeyValueObservation?
  private var pendingStart: Double = 0
  private var playWhenReady = true
  private(set) var currentURL: URL?
  private let probe = CarPlayFrameProbe()

  override init() {
    player = AVPlayer()
    super.init()
    player.allowsExternalPlayback = true
    player.usesExternalPlaybackWhileExternalScreenIsActive = true
    player.automaticallyWaitsToMinimizeStalling = true
    player.actionAtItemEnd = .pause
    timeObserver = player.addPeriodicTimeObserver(
      forInterval: CMTime(seconds: 1, preferredTimescale: 600), queue: .main
    ) { [weak self] time in
      let seconds = time.seconds
      Task { @MainActor in
        guard let self else { return }
        self.onTime?(seconds, self.duration)
      }
    }
    playerObservation = player.observe(\.timeControlStatus, options: [.new]) {
      [weak self] player, _ in
      let playing = player.timeControlStatus != .paused
      Task { @MainActor in self?.onPlayingChanged?(playing) }
    }
  }

  var position: Double {
    let s = player.currentTime().seconds
    return s.isFinite ? max(0, s) : 0
  }

  var duration: Double {
    guard let d = player.currentItem?.duration.seconds, d.isFinite else { return 0 }
    return d
  }

  var isPlaying: Bool { player.timeControlStatus != .paused }

  /// Long-form video session so the system can route video over AirPlay to the car.
  static func activateAudioSession() {
    let session = AVAudioSession.sharedInstance()
    do {
      try session.setCategory(.playback, mode: .moviePlayback, policy: .longFormVideo, options: [])
      try session.setActive(true)
    } catch {
      try? session.setCategory(.playback, mode: .moviePlayback)
      try? session.setActive(true)
    }
  }

  func load(url: URL, startAt seconds: Double, autoplay: Bool) {
    Self.activateAudioSession()
    clearItemObservers()
    currentURL = url
    pendingStart = max(0, seconds)
    playWhenReady = autoplay
    let item = AVPlayerItem(asset: AVURLAsset(url: url))
    item.preferredForwardBufferDuration = 10
    probe.attach(to: item)
    itemObservations.append(
      item.observe(\.status, options: [.new]) { [weak self] item, _ in
        let status = item.status
        Task { @MainActor in self?.itemStatusChanged(status) }
      })
    NotificationCenter.default.addObserver(
      self, selector: #selector(itemEnded(_:)), name: .AVPlayerItemDidPlayToEndTime, object: item)
    NotificationCenter.default.addObserver(
      self, selector: #selector(itemFailed(_:)), name: .AVPlayerItemFailedToPlayToEndTime,
      object: item)
    player.replaceCurrentItem(with: item)
    // With a resume position, playback starts after the seek (itemStatusChanged)
    // so the episode never flashes its first seconds.
    if autoplay && pendingStart == 0 { player.play() }
  }

  func play() {
    Self.activateAudioSession()
    if let item = player.currentItem, duration > 0, position >= duration - 0.5 {
      item.seek(to: .zero, completionHandler: nil)
    }
    player.play()
  }

  func pause() { player.pause() }

  func seek(to seconds: Double, completion: (() -> Void)? = nil) {
    let upper = duration > 0 ? max(0, duration - 0.5) : seconds
    let target = CMTime(seconds: min(max(0, seconds), upper), preferredTimescale: 600)
    player.seek(to: target, toleranceBefore: .zero, toleranceAfter: .zero) { _ in
      Task { @MainActor in completion?() }
    }
  }

  func skip(by delta: Double) { seek(to: position + delta) }

  func stop() {
    player.pause()
    clearItemObservers()
    player.replaceCurrentItem(with: nil)
    currentURL = nil
  }

  private func itemStatusChanged(_ status: AVPlayerItem.Status) {
    switch status {
    case .readyToPlay:
      let start = pendingStart
      pendingStart = 0
      if start > 0 {
        seek(to: start) { [weak self] in
          guard let self else { return }
          if self.playWhenReady { self.player.play() }
        }
      } else if playWhenReady {
        player.play()
      }
      let size = player.currentItem?.presentationSize ?? .zero
      CarPlayLog.event(
        "PLAYER_READY",
        ["duration": String(format: "%.1f", duration), "width": Int(size.width), "height": Int(size.height)])
      probe.capture(after: 3, player: player)
      onReady?(duration)
    case .failed:
      CarPlayLog.event(
        "PLAYER_FAILED", ["reason": player.currentItem?.error?.localizedDescription ?? "unknown"])
      onFailed?(position)
    default:
      break
    }
  }

  @objc private func itemEnded(_ note: Notification) {
    Task { @MainActor in self.onEnded?() }
  }

  @objc private func itemFailed(_ note: Notification) {
    Task { @MainActor in self.onFailed?(self.position) }
  }

  private func clearItemObservers() {
    itemObservations.forEach { $0.invalidate() }
    itemObservations.removeAll()
    if let item = player.currentItem {
      NotificationCenter.default.removeObserver(
        self, name: .AVPlayerItemDidPlayToEndTime, object: item)
      NotificationCenter.default.removeObserver(
        self, name: .AVPlayerItemFailedToPlayToEndTime, object: item)
    }
  }
}
