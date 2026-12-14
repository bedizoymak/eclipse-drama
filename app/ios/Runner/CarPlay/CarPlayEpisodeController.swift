import CarPlay
import CoreMedia
import UIKit

/// Builds playable rows (episodes, "continue watching", the details header) and
/// keeps their playback state in step with what is playing.
///
/// Every playable row carries a `CPPlaybackConfiguration` (iOS 26.4+). With
/// `preferredPresentation = .video`, selecting the row makes CarPlay open its
/// system video player full screen on the car display while the car allows
/// video, and fall back to audio while it does not. Below iOS 26.4 (only used
/// by the simulator test variant) the rows push the Now Playing template.
@available(iOS 15.0, *)
@MainActor
final class CarPlayEpisodeController {
  private unowned let manager: CarPlayManager
  private var strings: CarPlayStrings { manager.strings }

  /// episodeId -> rows showing it (weak, rows come and go with templates).
  private var rows: [String: [WeakBox<CPListItem>]] = [:]
  private var headers: [String: WeakBox<AnyObject>] = [:]
  private var observer: UUID?

  init(manager: CarPlayManager) {
    self.manager = manager
    observer = CarPlayPlaybackManager.shared.addObserver { [weak self] np in
      self?.playbackChanged(np)
    }
  }

  func invalidate() {
    if let observer { CarPlayPlaybackManager.shared.removeObserver(observer) }
    observer = nil
    rows.removeAll()
    headers.removeAll()
  }

  // MARK: Episode rows

  func episodeItem(drama: CPDrama, episode: CPEpisode, image: UIImage?) -> CPListItem {
    let title = episode.title.isEmpty ? strings.episode(episode.number) : episode.title
    let text = episode.title.isEmpty ? title : "\(episode.number). \(title)"
    var detail = episode.durationSec > 0 ? strings.minutes(max(1, episode.durationSec / 60)) : nil
    if !episode.ready { detail = strings.notReady }
    let item = CPListItem(text: text, detailText: detail, image: image)
    item.isEnabled = episode.ready
    item.userInfo = episode.id
    guard episode.ready else { return item }

    let elapsedMs = elapsedMs(dramaId: drama.id, episode: episode)
    applyPlayback(
      to: item, elapsedMs: elapsedMs, durationSec: episode.durationSec,
      isCurrent: isCurrent(episode))
    item.handler = { [weak self] _, completion in
      guard let self else { return completion() }
      self.startPlayback(drama: drama, episode: episode, startAtMs: nil, completion: completion)
    }
    register(item, episodeId: episode.id)
    return item
  }

  /// A "continue watching" row: one per drama, resumes the remembered episode.
  func continueItem(entry: CPHistoryEntry, drama: CPDrama, detail: CPDramaDetail?, image: UIImage?)
    -> CPListItem?
  {
    let episode =
      detail?.episodes.first { $0.id == entry.episodeId }
      ?? CPEpisode(
        id: entry.episodeId, number: entry.episodeNumber ?? 0, season: nil,
        title: entry.episodeTitle, ready: true, durationSec: 0, thumbnailURL: nil)
    guard episode.ready else { return nil }
    var detailText = strings.episodeShort(season: episode.season, episode: episode.number)
    if episode.durationSec > 0 {
      let leftMin = (episode.durationSec * 1000 - entry.positionMs) / 60_000
      detailText += " · " + strings.remaining(leftMin)
    }
    let title = drama.title.isEmpty ? entry.dramaTitle : drama.title
    let item = CPListItem(text: title, detailText: detailText, image: image)
    item.userInfo = episode.id
    applyPlayback(
      to: item, elapsedMs: entry.positionMs, durationSec: episode.durationSec,
      isCurrent: isCurrent(episode))
    item.handler = { [weak self] _, completion in
      guard let self else { return completion() }
      self.startPlayback(drama: drama, episode: episode, startAtMs: nil, completion: completion)
    }
    register(item, episodeId: episode.id)
    return item
  }

  /// The episode the details header plays: the remembered one, else the first ready one.
  func headerEpisode(for detail: CPDramaDetail) -> (episode: CPEpisode, resumeMs: Int)? {
    let playable = detail.playableEpisodes
    if let entry = manager.catalog.historyEntry(for: detail.drama.id),
      let episode = playable.first(where: { $0.id == entry.episodeId })
    {
      return (episode, CarPlayPlaybackManager.shared.resumePosition(
        dramaId: detail.drama.id, episode: episode))
    }
    return playable.first.map { ($0, 0) }
  }

  /// Details header for a drama (iOS 26.4+): poster, title, summary and a play
  /// configuration that resumes or starts the drama.
  @available(iOS 26.4, *)
  func detailsHeader(detail: CPDramaDetail, poster: UIImage) -> CPListTemplateDetailsHeader {
    let drama = detail.drama
    var subtitleParts = [strings.episodeCount(drama.readyEpisodeCount)]
    if !drama.tags.isEmpty { subtitleParts.append(drama.tags.prefix(3).joined(separator: ", ")) }
    let body = drama.summary.isEmpty ? [] : [NSAttributedString(string: drama.summary)]
    let target = headerEpisode(for: detail)
    var buttons: [CPButton] = []
    if case let (episode, resumeMs)? = target {
      // The header has no selection handler of its own: this button starts the
      // episode, and the system play command falls back to it (see `prepare`).
      let button = CPButton(image: CarPlayImageLoader.symbol("play.fill")) { [weak self] _ in
        self?.startPlayback(drama: drama, episode: episode, startAtMs: nil) {}
      }
      button.title = resumeMs > 0 ? strings.resume : strings.play
      buttons.append(button)
    }
    let header = CPListTemplateDetailsHeader(
      thumbnail: CPThumbnailImage(image: poster), title: drama.title,
      subtitle: subtitleParts.joined(separator: " · "), bodyVariants: body, actionButtons: buttons)
    header.wantsAdaptiveBackgroundStyle = true
    if case let (episode, resumeMs)? = target {
      let playing = isCurrent(episode) && CarPlayPlaybackManager.shared.nowPlaying?.isPlaying == true
      header.playbackConfiguration = configuration(
        elapsedMs: resumeMs, durationSec: episode.durationSec, action: playing ? .pause : .play)
      CarPlayPlaybackManager.shared.prepare(drama: drama, episode: episode)
      headers[drama.id] = WeakBox<AnyObject>(header)
    }
    return header
  }

  // MARK: Playback

  func startPlayback(
    drama: CPDrama, episode: CPEpisode, startAtMs: Int?, completion: @escaping () -> Void
  ) {
    let playback = CarPlayPlaybackManager.shared
    CarPlayLog.event("EPISODE_SELECTED", ["drama": drama.id, "episode": episode.id])
    if let np = playback.nowPlaying, np.episode.id == episode.id, np.isPlaying, startAtMs == nil {
      // Selecting the playing row again shows the player rather than restarting.
      completion()
      showPlayerIfNeeded()
      return
    }
    Task {
      await playback.play(drama: drama, episode: episode, startAtMs: startAtMs)
      completion()
      self.showPlayerIfNeeded()
    }
  }

  /// With a playback configuration the system opens its own player. Without one
  /// (below iOS 26.4) the app shows the Now Playing template itself.
  private func showPlayerIfNeeded() {
    if #available(iOS 26.4, *) { return }
    manager.pushNowPlaying()
  }

  // MARK: State

  private func isCurrent(_ episode: CPEpisode) -> Bool {
    CarPlayPlaybackManager.shared.nowPlaying?.episode.id == episode.id
  }

  private func elapsedMs(dramaId: String, episode: CPEpisode) -> Int {
    if let np = CarPlayPlaybackManager.shared.nowPlaying, np.episode.id == episode.id {
      return Self.ms(np.positionSec)
    }
    return CarPlayPlaybackManager.shared.resumePosition(dramaId: dramaId, episode: episode)
  }

  private func applyPlayback(to item: CPListItem, elapsedMs: Int, durationSec: Int, isCurrent: Bool)
  {
    let np = CarPlayPlaybackManager.shared.nowPlaying
    let current = Double(Self.ms(np?.durationSec ?? 0)) / 1000
    let duration = isCurrent && current > 0 ? current : Double(durationSec)
    item.isPlaying = isCurrent && np?.isPlaying == true
    item.playingIndicatorLocation = .trailing
    item.playbackProgress =
      duration > 0 ? CGFloat(min(1, max(0, Double(elapsedMs) / 1000 / duration))) : 0
    if #available(iOS 26.4, *) {
      item.playbackConfiguration = configuration(
        elapsedMs: elapsedMs, durationSec: Int(duration),
        action: item.isPlaying ? .pause : .play)
    }
  }

  @available(iOS 26.4, *)
  private func configuration(elapsedMs: Int, durationSec: Int, action: CPPlaybackConfiguration.Action)
    -> CPPlaybackConfiguration
  {
    CPPlaybackConfiguration(
      preferredPresentation: manager.videoPlaybackSupported ? .video : .audio,
      playbackAction: action,
      elapsedTime: CMTime(value: CMTimeValue(max(0, elapsedMs)), timescale: 1000),
      duration: durationSec > 0 ? CMTime(value: CMTimeValue(durationSec), timescale: 1) : CMTime.zero)
  }

  /// Seconds -> milliseconds, 0 for NaN/infinite times (live or unknown length).
  static func ms(_ seconds: Double) -> Int {
    guard seconds.isFinite, seconds > 0 else { return 0 }
    return Int(min(seconds, 1e9) * 1000)
  }

  private func register(_ item: CPListItem, episodeId: String) {
    var list = rows[episodeId, default: []].filter { $0.value != nil }
    list.append(WeakBox(item))
    rows[episodeId] = list
  }

  private var lastPlayingId: String?

  /// Updates the now-playing mark and progress on visible rows.
  private func playbackChanged(_ np: CarPlayNowPlaying?) {
    var touched = Set<String>()
    if let id = lastPlayingId { touched.insert(id) }
    if let id = np?.episode.id { touched.insert(id) }
    lastPlayingId = np?.episode.id
    for id in touched {
      for box in rows[id] ?? [] {
        guard let item = box.value else { continue }
        if let np, np.episode.id == id {
          applyPlayback(
            to: item, elapsedMs: Self.ms(np.positionSec), durationSec: Self.ms(np.durationSec) / 1000,
            isCurrent: true)
        } else {
          item.isPlaying = false
          if #available(iOS 26.4, *), let old = item.playbackConfiguration {
            item.playbackConfiguration = CPPlaybackConfiguration(
              preferredPresentation: old.preferredPresentation, playbackAction: .play,
              elapsedTime: old.elapsedTime, duration: old.duration)
          }
        }
      }
    }
    if #available(iOS 26.4, *), let np,
      let header = headers[np.drama.id]?.value as? CPListTemplateDetailsHeader,
      let old = header.playbackConfiguration
    {
      header.playbackConfiguration = CPPlaybackConfiguration(
        preferredPresentation: old.preferredPresentation,
        playbackAction: np.isPlaying ? .pause : .play,
        elapsedTime: CMTime(value: CMTimeValue(Self.ms(np.positionSec)), timescale: 1000),
        duration: np.durationSec.isFinite && np.durationSec > 0
          ? CMTime(value: CMTimeValue(Self.ms(np.durationSec)), timescale: 1000) : old.duration)
    }
  }
}

final class WeakBox<T: AnyObject> {
  weak var value: T?
  init(_ value: T) { self.value = value }
}
