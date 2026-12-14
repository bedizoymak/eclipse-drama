import CarPlay
import UIKit

/// The Home tab: Continue Watching (resumes straight into the player),
/// Favorites and New as poster card rows, then every drama.
@available(iOS 15.0, *)
@MainActor
final class CarPlayHomeController {
  private unowned let manager: CarPlayManager
  let template: CPListTemplate

  init(manager: CarPlayManager) {
    self.manager = manager
    template = CPListTemplate(title: manager.strings.home, sections: [])
    template.tabTitle = manager.strings.home
    template.tabImage = CarPlayImageLoader.symbol("house.fill")
    template.setLoading(true)
  }

  func showError() {
    template.setLoading(false)
    template.emptyViewTitleVariants = [manager.strings.errorTitle]
    template.emptyViewSubtitleVariants = []
    template.updateSections([])
  }

  func rebuild() async {
    let s = manager.strings
    let catalog = manager.catalog
    var sections: [CPListSection] = []

    if let section = await continueWatchingSection() { sections.append(section) }

    if !catalog.favorites.isEmpty {
      sections.append(
        await CarPlayPosterRow.section(
          title: s.favorites, dramas: catalog.favorites, manager: manager))
    }
    let newest = Array(catalog.newestDramas.prefix(CarPlayConfiguration.maxRowItems))
    if !newest.isEmpty {
      sections.append(
        await CarPlayPosterRow.section(title: s.newReleases, dramas: newest, manager: manager))
    }
    if !catalog.dramas.isEmpty {
      sections.append(
        await CarPlayPosterRow.listSection(
          title: s.allDramas, dramas: catalog.dramas, manager: manager))
    }

    template.setLoading(false)
    template.emptyViewTitleVariants = [s.emptyTitle]
    template.updateSections(CarPlayPosterRow.clamp(sections))
    CarPlayLog.event(
      "HOME_READY",
      [
        "dramas": catalog.dramas.count, "favorites": catalog.favorites.count,
        "history": catalog.history.count, "sections": sections.count,
      ])
    // Titles shown on Home (cards and rows): the CI looks for one of these to tap.
    CarPlayLog.debug(
      "HOME_TITLES",
      [
        "titles": (catalog.favorites + catalog.newestDramas + catalog.dramas)
          .reduce(into: [String]()) { list, drama in
            if !list.contains(drama.title) { list.append(drama.title) }
          }
          .prefix(12).joined(separator: "|")
      ])
  }

  /// One row per drama with a remembered episode, newest first. Selecting a row
  /// plays the remembered episode from the saved position (shared with the iPhone).
  private func continueWatchingSection() async -> CPListSection? {
    let catalog = manager.catalog
    let entries = Array(catalog.history.prefix(CarPlayConfiguration.maxRowItems))
    guard !entries.isEmpty else { return nil }

    // Episode lengths/seasons come from the drama detail; load the missing ones together.
    await withTaskGroup(of: Void.self) { group in
      for entry in entries where catalog.cachedDetail(for: entry.dramaId) == nil {
        group.addTask { @MainActor in _ = try? await catalog.detail(for: entry.dramaId) }
      }
    }
    let dramas = entries.map { e in
      catalog.drama(id: e.dramaId)
        ?? CPDrama(
          id: e.dramaId, title: e.dramaTitle, summary: "", posterURL: nil, episodeCount: 0,
          readyEpisodeCount: 0, tags: [], addedAt: "")
    }
    let images = await CarPlayImageLoader.shared.images(
      for: dramas.map { $0.posterURL }, maxSize: CPListItem.maximumImageSize,
      scale: manager.displayScale)
    var items: [CPListItem] = []
    for (i, entry) in entries.enumerated() {
      if let item = manager.episodes.continueItem(
        entry: entry, drama: dramas[i], detail: catalog.cachedDetail(for: entry.dramaId),
        image: images[i])
      {
        items.append(item)
      }
    }
    guard !items.isEmpty else { return nil }
    return CPListSection(items: items, header: manager.strings.continueWatching, sectionIndexTitle: nil)
  }
}

/// Shared builders for drama posters: card rows (iOS 26+) or image rows, and
/// plain lists that open the drama page.
@available(iOS 15.0, *)
@MainActor
enum CarPlayPosterRow {
  static func section(title: String, dramas: [CPDrama], manager: CarPlayManager) async
    -> CPListSection
  {
    let shown = Array(dramas.prefix(CarPlayConfiguration.maxRowItems))
    let row: CPListImageRowItem
    if #available(iOS 26.0, *) {
      let size = CPListImageRowItemCardElement.maximumImageSize
      let images = await CarPlayImageLoader.shared.images(
        for: shown.map { $0.posterURL }, maxSize: size, scale: manager.displayScale)
      let cards = zip(shown, images).map { drama, image in
        CPListImageRowItemCardElement(
          image: image, showsImageFullHeight: true, title: drama.title,
          subtitle: manager.strings.episodeCount(drama.readyEpisodeCount), tintColor: nil)
      }
      row = CPListImageRowItem(text: title, cardElements: cards, allowsMultipleLines: false)
    } else {
      let images = await CarPlayImageLoader.shared.images(
        for: shown.map { $0.posterURL }, maxSize: CPListImageRowItem.maximumImageSize,
        scale: manager.displayScale)
      row = CPListImageRowItem(text: title, images: images)
    }
    row.listImageRowHandler = { [weak manager] _, index, completion in
      if index >= 0, index < shown.count { manager?.showDrama(shown[index]) }
      completion()
    }
    row.handler = { _, completion in completion() }
    return CPListSection(items: [row], header: nil, sectionIndexTitle: nil)
  }

  static func listSection(title: String, dramas: [CPDrama], manager: CarPlayManager) async
    -> CPListSection
  {
    let limit = max(1, CPListTemplate.maximumItemCount - 40)
    let shown = Array(dramas.prefix(limit))
    let images = await CarPlayImageLoader.shared.images(
      for: shown.map { $0.posterURL }, maxSize: CPListItem.maximumImageSize,
      scale: manager.displayScale)
    let items: [CPListItem] = zip(shown, images).map { drama, image in
      let item = CPListItem(
        text: drama.title, detailText: manager.strings.episodeCount(drama.readyEpisodeCount),
        image: image, accessoryImage: nil, accessoryType: .disclosureIndicator)
      item.handler = { [weak manager] _, completion in
        manager?.showDrama(drama)
        completion()
      }
      return item
    }
    return CPListSection(items: items, header: title, sectionIndexTitle: nil)
  }

  /// Keeps within the template limits CarPlay reports for this car.
  static func clamp(_ sections: [CPListSection]) -> [CPListSection] {
    Array(sections.prefix(max(1, CPListTemplate.maximumSectionCount)))
  }
}

extension CPListTemplate {
  /// Spinner while a list is still loading (newer CarPlay versions only).
  func setLoading(_ loading: Bool) {
    if #available(iOS 26.4, *) { showsSpinnerWhileEmpty = loading }
  }
}
