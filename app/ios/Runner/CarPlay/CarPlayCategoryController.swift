import CarPlay
import UIKit

/// The Categories tab: one row per drama tag (the same tags the iPhone shows);
/// selecting a category opens its dramas as poster cards and a list.
@available(iOS 15.0, *)
@MainActor
final class CarPlayCategoryController {
  private unowned let manager: CarPlayManager
  let template: CPListTemplate

  init(manager: CarPlayManager) {
    self.manager = manager
    template = CPListTemplate(title: manager.strings.categories, sections: [])
    template.tabTitle = manager.strings.categories
    template.tabImage = CarPlayImageLoader.symbol("square.grid.2x2.fill")
    template.setLoading(true)
  }

  func rebuild() async {
    let s = manager.strings
    let catalog = manager.catalog
    var groups = catalog.categories
    let untagged = catalog.untaggedDramas
    if !untagged.isEmpty { groups.append((s.other, untagged)) }
    if groups.isEmpty, !catalog.dramas.isEmpty { groups = [(s.allDramas, catalog.dramas)] }

    let covers = await CarPlayImageLoader.shared.images(
      for: groups.map { $0.dramas.first?.posterURL }, maxSize: CPListItem.maximumImageSize,
      scale: manager.displayScale)
    let limit = max(1, CPListTemplate.maximumItemCount)
    let items: [CPListItem] = zip(groups, covers).prefix(limit).map { group, cover in
      let item = CPListItem(
        text: group.name, detailText: countText(group.dramas.count),
        image: cover, accessoryImage: nil, accessoryType: .disclosureIndicator)
      item.handler = { [weak self] _, completion in
        Task {
          await self?.openCategory(name: group.name, dramas: group.dramas)
          completion()
        }
      }
      return item
    }
    template.setLoading(false)
    template.emptyViewTitleVariants = [s.emptyTitle]
    template.updateSections([CPListSection(items: items)])
  }

  private func countText(_ n: Int) -> String {
    manager.strings.turkish ? "\(n) dizi" : (n == 1 ? "1 drama" : "\(n) dramas")
  }

  private func openCategory(name: String, dramas: [CPDrama]) async {
    var sections: [CPListSection] = []
    if dramas.count > 1 {
      sections.append(
        await CarPlayPosterRow.section(
          title: name, dramas: Array(dramas.prefix(CarPlayConfiguration.maxRowItems)),
          manager: manager))
    }
    sections.append(
      await CarPlayPosterRow.listSection(
        title: manager.strings.allDramas, dramas: dramas, manager: manager))
    let list = CPListTemplate(title: name, sections: CarPlayPosterRow.clamp(sections))
    manager.push(list)
  }
}
