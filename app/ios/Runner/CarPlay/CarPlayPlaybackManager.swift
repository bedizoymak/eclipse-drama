import AVFoundation
import MediaPlayer
import UIKit

extension Notification.Name {
  /// CarPlay started playing; the iPhone player should stop its own playback.
  static let eclipseCarPlayPlaybackStarted = Notification.Name("eclipse.carplay.playbackStarted")
  /// CarPlay wrote watch progress; the iPhone app should reload its library.
  static let eclipseCarPlayHistoryChanged = Notification.Name("eclipse.carplay.historyChanged")
}

/// What is playing in CarPlay right now.
struct CarPlayNowPlaying: Equatable {
  let drama: CPDrama
  let episode: CPEpisode
  var positionSec: Double
  var durationSec: Double
  var isPlaying: Bool
}

/// Owns CarPlay playback: episode queue, previous/next, resume, the signed media
/// URL lifecycle, watch-history sync with the server (shared with the iPhone),
/// the Now Playing info and the car's hardware/steering-wheel commands.
@available(iOS 15.0, *)
@MainActor
final class CarPlayPlaybackManager {
  static let shared = CarPlayPlaybackManager()

  private let video = CarPlayVideoPlayer()
  private var catalog: CarPlayCatalog?
  private var strings = CarPlayStrings()

  private(set) var nowPlaying: CarPlayNowPlaying?
  private var queue: [CPEpisode] = []
  private var authorization: CPPlayAuthorization?
  private var historyTimer: Timer?
  private var lastSavedMs: Int = -1
  private var recoveringFromFailure = false
  private var loadGeneration = 0
  private var artwork: UIImage?
  private var commandsInstalled = false
  private var lastLoggedSecond = -1

  private var observers: [UUID: (CarPlayNowPlaying?) -> Void] = [:]

  /// The drama/episode shown in the last details header. The system's play
  /// command starts it when nothing is loaded yet.
  private var prepared: (drama: CPDrama, episode: CPEpisode)?

  /// Shown on the car when an episode can't be played.
  var onError: ((String) -> Void)?

  private init() {
    video.onTime = { [weak self] position, duration in
      self?.timeChanged(position: position, duration: duration)
    }
    video.onPlayingChanged = { [weak self] playing in self?.playingChanged(playing) }
    video.onEnded = { [weak self] in self?.episodeEnded() }
    video.onFailed = { [weak self] position in self?.playbackFailed(at: position) }
    video.onReady = { [weak self] duration in
      guard let self, var np = self.nowPlaying, duration.isFinite, duration > 0 else { return }
      np.durationSec = duration
      self.nowPlaying = np
      self.publish()
    }
  }

  func attach(catalog: CarPlayCatalog) {
    self.catalog = catalog
    strings = CarPlayStrings()
    installRemoteCommands()
  }

  // MARK: Observers (lists refresh their progress/now-playing marks)

  @discardableResult
  func addObserver(_ block: @escaping (CarPlayNowPlaying?) -> Void) -> UUID {
    let id = UUID()
    observers[id] = block
    return id
  }

  func removeObserver(_ id: UUID) { observers[id] = nil }

  private func publish() {
    updateNowPlayingInfo()
    for block in observers.values { block(nowPlaying) }
  }

  // MARK: Commands

  func prepare(drama: CPDrama, episode: CPEpisode) { prepared = (drama, episode) }

  /// Starts `episode` of `drama`. `startAtMs` nil means "resume where the
  /// account left off" (shared with the iPhone through /history).
  func play(drama requestedDrama: CPDrama, episode requested: CPEpisode, startAtMs: Int? = nil)
    async
  {
    guard let catalog else { return }
    if nowPlaying?.episode.id == requested.id, startAtMs == nil, video.currentURL != nil {
      resume()
      return
    }
    saveHistoryNow()
    loadGeneration += 1
    let generation = loadGeneration

    let detail = try? await catalog.detail(for: requestedDrama.id)
    guard generation == loadGeneration else { return }
    // Rows built from history only know the episode id; use the full record.
    let episode = detail?.episodes.first { $0.id == requested.id } ?? requested
    let drama = detail?.drama ?? requestedDrama
    queue = detail?.playableEpisodes ?? [episode]
    let start = startAtMs ?? resumePosition(dramaId: drama.id, episode: episode)
    lastLoggedSecond = -1
    CarPlayLog.event(
      "PLAYBACK_REQUESTED", ["drama": drama.id, "episode": episode.id, "startMs": start])

    nowPlaying = CarPlayNowPlaying(
      drama: drama, episode: episode,
      positionSec: Double(start) / 1000, durationSec: Double(episode.durationSec),
      isPlaying: true)
    artwork = nil
    publish()
    NotificationCenter.default.post(name: .eclipseCarPlayPlaybackStarted, object: nil)

    do {
      let auth = try await authorize(dramaId: drama.id, episodeId: episode.id)
      guard generation == loadGeneration else { return }
      authorization = auth
      recoveringFromFailure = false
      lastSavedMs = -1
      CarPlayLog.event("PLAYBACK_AUTHORIZED", ["kind": auth.kind])
      video.load(url: auth.playerURL, startAt: Double(start) / 1000, autoplay: true)
      catalog.noteProgress(drama: drama, episode: episode, positionMs: start)
      startHistoryTimer()
      loadArtwork(for: drama, episode: episode, generation: generation)
    } catch {
      guard generation == loadGeneration else { return }
      CarPlayLog.event("PLAYBACK_FAILED", ["reason": "\(error)"])
      nowPlaying = nil
      publish()
      onError?(strings.playbackFailed)
    }
  }

  func resume() {
    video.play()
    startHistoryTimer()
  }

  func pause() {
    video.pause()
    saveHistoryNow()
  }

  func togglePlayPause() { video.isPlaying ? pause() : resume() }

  func seek(to seconds: Double) {
    video.seek(to: seconds) { [weak self] in self?.saveHistoryNow() }
  }

  func skip(by delta: Double) { seek(to: video.position + delta) }

  var hasNext: Bool { nextEpisode != nil }
  var hasPrevious: Bool { previousEpisode != nil }

  func playNext() {
    guard let np = nowPlaying, let next = nextEpisode else { return }
    Task { await play(drama: np.drama, episode: next, startAtMs: 0) }
  }

  /// Like a media player: restart the episode when past 5 s, otherwise go back one.
  func playPrevious() {
    guard let np = nowPlaying else { return }
    if video.position > 5 || previousEpisode == nil {
      seek(to: 0)
      return
    }
    if let prev = previousEpisode {
      Task { await play(drama: np.drama, episode: prev, startAtMs: 0) }
    }
  }

  /// Called when CarPlay disconnects: keep the position, stop the stream.
  func stopForDisconnect() {
    saveHistoryNow()
    historyTimer?.invalidate()
    historyTimer = nil
    video.stop()
    nowPlaying = nil
    authorization = nil
    publish()
    MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
  }

  // MARK: Queue

  private var currentIndex: Int? {
    guard let id = nowPlaying?.episode.id else { return nil }
    return queue.firstIndex { $0.id == id }
  }

  private var nextEpisode: CPEpisode? {
    guard let i = currentIndex, i + 1 < queue.count else { return nil }
    return queue[i + 1]
  }

  private var previousEpisode: CPEpisode? {
    guard let i = currentIndex, i > 0 else { return nil }
    return queue[i - 1]
  }

  /// Same rule as the iPhone player: resume only the remembered episode, and
  /// only when it is not at the very start or end.
  func resumePosition(dramaId: String, episode: CPEpisode) -> Int {
    guard let entry = catalog?.historyEntry(for: dramaId), entry.episodeId == episode.id
    else { return 0 }
    let durationMs = episode.durationSec * 1000
    let tailOK =
      durationMs <= 0 || entry.positionMs < durationMs - CarPlayConfiguration.resumeTailMarginMs
    return entry.positionMs > CarPlayConfiguration.resumeMinimumMs && tailOK ? entry.positionMs : 0
  }

  // MARK: Player events

  private func timeChanged(position: Double, duration: Double) {
    guard var np = nowPlaying, position.isFinite else { return }
    np.positionSec = position
    if duration.isFinite, duration > 0 { np.durationSec = duration }
    nowPlaying = np
    // Verification: one line per second for the first 15 s of each episode.
    let second = Int(position)
    if CarPlayLog.verificationMode, second != lastLoggedSecond, second <= 15, np.isPlaying {
      lastLoggedSecond = second
      CarPlayLog.event(
        "PLAYER_TIME", ["t": String(format: "%.1f", position), "episode": np.episode.id])
    }
    updateNowPlayingInfo()
    // Lists only need coarse progress; refresh them every 10 s.
    if Int(position) % 10 == 0 { for block in observers.values { block(nowPlaying) } }
  }

  private func playingChanged(_ playing: Bool) {
    guard var np = nowPlaying, np.isPlaying != playing else { return }
    np.isPlaying = playing
    nowPlaying = np
    if !playing { saveHistoryNow() }
    publish()
  }

  private func episodeEnded() {
    saveHistoryNow()
    if hasNext {
      playNext()
    } else {
      historyTimer?.invalidate()
      publish()
    }
  }

  /// A signed media URL can expire while paused; re-authorize once and continue
  /// from the same position.
  private func playbackFailed(at position: Double) {
    guard let np = nowPlaying, !recoveringFromFailure else {
      onError?(strings.playbackFailed)
      return
    }
    recoveringFromFailure = true
    let generation = loadGeneration
    Task {
      do {
        let auth = try await self.api?.authorizePlayback(
          dramaId: np.drama.id, episodeId: np.episode.id)
        guard let auth, generation == self.loadGeneration else { return }
        self.authorization = auth
        self.video.load(url: auth.playerURL, startAt: position, autoplay: np.isPlaying)
      } catch {
        self.onError?(self.strings.playbackFailed)
      }
    }
  }

  private var api: CarPlayAPI? { catalog?.api }

  private func authorize(dramaId: String, episodeId: String) async throws -> CPPlayAuthorization {
    guard let api else { throw CarPlayAPIError.unauthorized }
    var auth = try await api.authorizePlayback(dramaId: dramaId, episodeId: episodeId)
    if auth.needsRefresh() {
      auth = try await api.authorizePlayback(dramaId: dramaId, episodeId: episodeId)
    }
    return auth
  }

  // MARK: History sync (same /history endpoint and cadence as the iPhone)

  private func startHistoryTimer() {
    historyTimer?.invalidate()
    historyTimer = Timer.scheduledTimer(
      withTimeInterval: CarPlayConfiguration.historySaveInterval, repeats: true
    ) { [weak self] _ in
      Task { @MainActor in
        guard let self, self.video.isPlaying else { return }
        self.saveHistoryNow()
      }
    }
  }

  func saveHistoryNow() {
    guard let np = nowPlaying, let api, video.currentURL != nil else { return }
    let ms = CarPlayEpisodeController.ms(video.position)
    guard ms != lastSavedMs else { return }
    lastSavedMs = ms
    catalog?.noteProgress(drama: np.drama, episode: np.episode, positionMs: ms)
    let dramaId = np.drama.id
    let episodeId = np.episode.id
    Task {
      try? await api.saveHistory(dramaId: dramaId, episodeId: episodeId, positionMs: ms)
      NotificationCenter.default.post(name: .eclipseCarPlayHistoryChanged, object: nil)
    }
  }

  // MARK: Now Playing + car controls

  private func loadArtwork(for drama: CPDrama, episode: CPEpisode, generation: Int) {
    Task {
      let url = episode.thumbnailURL ?? drama.posterURL
      let image = await CarPlayImageLoader.shared.image(
        for: url, maxSize: CGSize(width: 600, height: 600), scale: 2)
      guard generation == self.loadGeneration else { return }
      self.artwork = image
      self.updateNowPlayingInfo()
    }
  }

  private func updateNowPlayingInfo() {
    guard let np = nowPlaying else {
      MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
      return
    }
    var info: [String: Any] = [
      MPMediaItemPropertyTitle: np.episode.title.isEmpty
        ? strings.episode(np.episode.number) : np.episode.title,
      MPMediaItemPropertyAlbumTitle: np.drama.title,
      MPMediaItemPropertyArtist: strings.episodeShort(
        season: np.episode.season, episode: np.episode.number),
      MPNowPlayingInfoPropertyMediaType: MPNowPlayingInfoMediaType.video.rawValue,
      MPNowPlayingInfoPropertyElapsedPlaybackTime: np.positionSec,
      MPNowPlayingInfoPropertyPlaybackRate: np.isPlaying ? 1.0 : 0.0,
      MPNowPlayingInfoPropertyDefaultPlaybackRate: 1.0,
    ]
    if np.durationSec > 0 { info[MPMediaItemPropertyPlaybackDuration] = np.durationSec }
    if let i = currentIndex {
      info[MPNowPlayingInfoPropertyPlaybackQueueIndex] = i
      info[MPNowPlayingInfoPropertyPlaybackQueueCount] = queue.count
    }
    if let artwork {
      info[MPMediaItemPropertyArtwork] = Self.makeArtwork(artwork)
    }
    MPNowPlayingInfoCenter.default().nowPlayingInfo = info
    MPNowPlayingInfoCenter.default().playbackState = np.isPlaying ? .playing : .paused

    let center = MPRemoteCommandCenter.shared()
    center.nextTrackCommand.isEnabled = hasNext
    center.previousTrackCommand.isEnabled = true
  }

  /// Built outside the main actor: MediaPlayer asks for the image on its own queue.
  private nonisolated static func makeArtwork(_ image: UIImage) -> MPMediaItemArtwork {
    MPMediaItemArtwork(boundsSize: image.size) { _ in image }
  }

  /// Steering-wheel buttons, the car's knob/touch controls and the system video
  /// player all arrive through the remote command center.
  private func installRemoteCommands() {
    guard !commandsInstalled else { return }
    commandsInstalled = true
    let c = MPRemoteCommandCenter.shared()
    c.playCommand.addTarget(handler: onMain { m, _ in
      if m.nowPlaying == nil, let p = m.prepared {
        Task { await m.play(drama: p.drama, episode: p.episode) }
        return .success
      }
      guard m.nowPlaying != nil else { return .noActionableNowPlayingItem }
      m.resume()
      return .success
    })
    c.pauseCommand.addTarget(handler: onMain { m, _ in
      m.pause()
      return .success
    })
    c.togglePlayPauseCommand.addTarget(handler: onMain { m, _ in
      guard m.nowPlaying != nil else { return .noActionableNowPlayingItem }
      m.togglePlayPause()
      return .success
    })
    c.changePlaybackPositionCommand.addTarget(handler: onMain { m, event in
      guard let e = event as? MPChangePlaybackPositionCommandEvent else { return .commandFailed }
      m.seek(to: e.positionTime)
      return .success
    })
    c.skipForwardCommand.preferredIntervals = [NSNumber(value: CarPlayConfiguration.skipInterval)]
    c.skipBackwardCommand.preferredIntervals = [NSNumber(value: CarPlayConfiguration.skipInterval)]
    c.skipForwardCommand.addTarget(handler: onMain { m, _ in
      m.skip(by: CarPlayConfiguration.skipInterval)
      return .success
    })
    c.skipBackwardCommand.addTarget(handler: onMain { m, _ in
      m.skip(by: -CarPlayConfiguration.skipInterval)
      return .success
    })
    c.nextTrackCommand.addTarget(handler: onMain { m, _ in
      guard m.hasNext else { return .noSuchContent }
      m.playNext()
      return .success
    })
    c.previousTrackCommand.addTarget(handler: onMain { m, _ in
      guard m.nowPlaying != nil else { return .noActionableNowPlayingItem }
      m.playPrevious()
      return .success
    })
  }

  /// Remote commands arrive on the main thread; run them on the main actor.
  private func onMain(
    _ body: @escaping @MainActor (CarPlayPlaybackManager, MPRemoteCommandEvent) ->
      MPRemoteCommandHandlerStatus
  ) -> (MPRemoteCommandEvent) -> MPRemoteCommandHandlerStatus {
    { event in
      MainActor.assumeIsolated { body(CarPlayPlaybackManager.shared, event) }
    }
  }
}
