import UIKit

/// Downloads posters and episode thumbnails for CarPlay, scales them to the size
/// a template asks for (CarPlay rejects oversized images) and keeps them in memory.
@available(iOS 15.0, *)
final class CarPlayImageLoader {
  static let shared = CarPlayImageLoader()

  private let cache = NSCache<NSString, UIImage>()
  private let session: URLSession

  private init() {
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = CarPlayConfiguration.imageTimeout
    config.requestCachePolicy = .returnCacheDataElseLoad
    config.urlCache = URLCache(memoryCapacity: 8 << 20, diskCapacity: 64 << 20)
    session = URLSession(configuration: config)
    cache.countLimit = 300
  }

  /// Returns the image at `url` fitted inside `maxSize` (points), or the
  /// placeholder when the URL is missing or the download fails.
  func image(for url: URL?, maxSize: CGSize, scale: CGFloat) async -> UIImage {
    guard let url else { return Self.placeholder(size: maxSize) }
    // Signed URLs carry a changing query; the path identifies the file.
    let identity = (url.host ?? "") + url.path
    let key = "\(identity)|\(Int(maxSize.width))x\(Int(maxSize.height))@\(scale)" as NSString
    if let hit = cache.object(forKey: key) { return hit }
    do {
      let (data, response) = try await session.data(from: url)
      guard (response as? HTTPURLResponse).map({ $0.statusCode < 400 }) ?? true,
        let image = UIImage(data: data)
      else { return Self.placeholder(size: maxSize) }
      let fitted = Self.fit(image, into: maxSize, scale: scale)
      cache.setObject(fitted, forKey: key)
      return fitted
    } catch {
      return Self.placeholder(size: maxSize)
    }
  }

  /// Loads several images at once, keeping the input order.
  func images(for urls: [URL?], maxSize: CGSize, scale: CGFloat) async -> [UIImage] {
    await withTaskGroup(of: (Int, UIImage).self) { group in
      for (i, url) in urls.enumerated() {
        group.addTask { (i, await self.image(for: url, maxSize: maxSize, scale: scale)) }
      }
      var result = [UIImage](repeating: Self.placeholder(size: maxSize), count: urls.count)
      for await (i, image) in group { result[i] = image }
      return result
    }
  }

  static func fit(_ image: UIImage, into maxSize: CGSize, scale: CGFloat) -> UIImage {
    guard maxSize.width > 0, maxSize.height > 0, image.size.width > 0, image.size.height > 0
    else { return image }
    let ratio = min(maxSize.width / image.size.width, maxSize.height / image.size.height, 1)
    let target = CGSize(
      width: floor(image.size.width * ratio), height: floor(image.size.height * ratio))
    let format = UIGraphicsImageRendererFormat()
    format.scale = max(1, scale)
    format.opaque = false
    return UIGraphicsImageRenderer(size: target, format: format).image { _ in
      image.draw(in: CGRect(origin: .zero, size: target))
    }
  }

  static func placeholder(size: CGSize) -> UIImage {
    let side = max(24, min(size.width, size.height))
    let config = UIImage.SymbolConfiguration(pointSize: side * 0.45, weight: .regular)
    return UIImage(systemName: "film", withConfiguration: config)?
      .withTintColor(.systemGray, renderingMode: .alwaysOriginal) ?? UIImage()
  }

  static func symbol(_ name: String) -> UIImage {
    UIImage(systemName: name) ?? UIImage()
  }
}
