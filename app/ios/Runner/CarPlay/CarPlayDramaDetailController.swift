import CarPlay
import UIKit

/// A drama page: details header (poster, summary, Play/Resume) and one section
/// per season with its episodes. Every ready episode plays straight into the
/// CarPlay video player.
@available(iOS 15.0, *)
@MainActor
final class CarPlayDramaDetailController {
  private unowned let manager: CarPlayManager
  private let drama: CPDrama

  init(manager: CarPlayManager, drama: CPDrama) {
    self.manager = manager
    self.drama = drama
  }

  func show() {
    CarPlayLog.event("DRAMA_OPENED", ["drama": drama.id])
    let template = CPListTemplate(title: drama.title, sections: [])
    template.setLoading(true)
    manager.push(template)
    Task { await load(into: template) }
  }

  private func load(into template: CPListTemplate) async {
    let s = manager.strings
    let detail: CPDramaDetail
    do {
      detail = try await manager.catalog.detail(for: drama.id, forceReload: true)
    } catch {
      CarPlayLog.event("DRAMA_ERROR", ["drama": drama.id, "reason": "\(error)"])
      template.setLoading(false)
      template.emptyViewTitleVariants = [s.errorTitle]
      template.updateSections([])
      return
    }

    let scale = manager.displayScale
    let seasons = detail.seasons
    let allEpisodes = seasons.flatMap { $0.episodes }
    // Episode thumbnails, falling back to the poster when an episode has none.
    let thumbs = await CarPlayImageLoader.shared.images(
      for: allEpisodes.map { $0.thumbnailURL ?? detail.drama.posterURL },
      maxSize: CPListItem.maximumImageSize, scale: scale)
    var thumbById: [String: UIImage] = [:]
    for (episode, image) in zip(allEpisodes, thumbs) { thumbById[episode.id] = image }

    var sections: [CPListSection] = []

    if #available(iOS 26.4, *) {
      // The size query exists from iOS 27; before that, a 2:3 poster the
      // header scales down on its own.
      let posterSize: CGSize
      if #available(iOS 27.0, *) {
        posterSize = CPThumbnailImage.maximumImageSize(forAspectRatio: 2.0 / 3.0)
      } else {
        posterSize = CGSize(width: 240, height: 360)
      }
      let poster = await CarPlayImageLoader.shared.image(
        for: detail.drama.posterURL, maxSize: posterSize, scale: scale)
      template.listHeader = manager.episodes.detailsHeader(detail: detail, poster: poster)
    } else if case let (episode, resumeMs)? = manager.episodes.headerEpisode(for: detail) {
      // Older systems: a first row that resumes or starts the drama.
      let label = resumeMs > 0 ? s.resume : s.play
      let item = manager.episodes.episodeItem(
        drama: detail.drama, episode: episode, image: thumbById[episode.id])
      item.setText("\(label): \(s.episodeShort(season: episode.season, episode: episode.number))")
      sections.append(CPListSection(items: [item]))
    }

    let multipleSeasons = seasons.count > 1
    let perSection = max(1, CPListTemplate.maximumItemCount / max(1, seasons.count))
    for (season, episodes) in seasons {
      let items = episodes.prefix(perSection).map { episode in
        manager.episodes.episodeItem(
          drama: detail.drama, episode: episode, image: thumbById[episode.id])
      }
      let header = multipleSeasons ? s.season(season) : s.episodes
      sections.append(CPListSection(items: Array(items), header: header, sectionIndexTitle: nil))
    }

    template.setLoading(false)
    template.emptyViewTitleVariants = [s.emptyTitle]
    template.updateSections(CarPlayPosterRow.clamp(sections))
    let firstReady = sections.flatMap { $0.items }.compactMap { $0 as? CPListItem }
      .first { $0.isEnabled && $0.userInfo != nil }
    CarPlayLog.event(
      "DRAMA_SHOWN",
      [
        "drama": detail.drama.id, "episodes": allEpisodes.count,
        "ready": detail.playableEpisodes.count, "seasons": seasons.count,
      ])
    // The visible text of the first playable episode row: the CI taps it.
    CarPlayLog.debug("DRAMA_EPISODE_ROW", ["text": firstReady?.text ?? ""])
  }
}
