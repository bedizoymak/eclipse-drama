import Foundation

// MARK: - Models (same JSON as the Flutter models in lib/core/api/models.dart)

struct CPDrama: Hashable {
  let id: String
  let title: String
  let summary: String
  let posterURL: URL?
  let episodeCount: Int
  let readyEpisodeCount: Int
  let tags: [String]
  let addedAt: String
}

struct CPEpisode: Hashable {
  let id: String
  let number: Int
  let season: Int?
  let title: String
  let ready: Bool
  let durationSec: Int
  let thumbnailURL: URL?
}

struct CPDramaDetail {
  let drama: CPDrama
  let episodes: [CPEpisode]

  /// Episodes grouped by season, in order. Episodes without a season are season 1.
  var seasons: [(season: Int, episodes: [CPEpisode])] {
    let grouped = Dictionary(grouping: episodes) { $0.season ?? 1 }
    return grouped.keys.sorted().map { key in
      (key, grouped[key]!.sorted { $0.number < $1.number })
    }
  }

  /// Ready episodes in playback order (season, then number).
  var playableEpisodes: [CPEpisode] {
    seasons.flatMap { $0.episodes }.filter { $0.ready }
  }
}

struct CPHistoryEntry: Hashable {
  let dramaId: String
  let dramaTitle: String
  let episodeId: String
  let episodeTitle: String
  let episodeNumber: Int?
  let positionMs: Int
  let updatedAt: String
}

struct CPPlayAuthorization {
  let playerURL: URL
  let expiresAt: Date?
  let kind: String

  func needsRefresh(now: Date = Date()) -> Bool {
    guard let expiresAt else { return true }
    return expiresAt.timeIntervalSince(now) <= CarPlayConfiguration.playbackTokenRefreshWindow
  }
}

enum CarPlayAPIError: Error {
  case unauthorized
  case network(Error)
  case server(status: Int, code: String, message: String)
  case badResponse
}

// MARK: - API client (mirrors EclipseApiClient in lib/core/api/api_client.dart)

@available(iOS 15.0, *)
final class CarPlayAPI {
  let session: CarPlaySession
  private let urlSession: URLSession

  init(session: CarPlaySession) {
    self.session = session
    let config = URLSessionConfiguration.default
    config.timeoutIntervalForRequest = 20
    config.waitsForConnectivity = false
    urlSession = URLSession(configuration: config)
  }

  /// Resolves server-relative media URLs against the server base.
  func resolve(_ raw: String?) -> URL? {
    guard let raw, !raw.isEmpty else { return nil }
    if let url = URL(string: raw), url.scheme != nil { return url }
    var base = session.serverURL.absoluteString
    while base.hasSuffix("/") { base.removeLast() }
    return URL(string: raw.hasPrefix("/") ? base + raw : base + "/" + raw)
  }

  func fetchCatalog() async throws -> [CPDrama] {
    let json = try await send("GET", "/catalog")
    return (json["items"] as? [[String: Any]] ?? []).compactMap(drama)
  }

  func fetchFavorites() async throws -> [CPDrama] {
    let json = try await send("GET", "/favorites")
    return (json["items"] as? [[String: Any]] ?? []).compactMap(drama)
  }

  func fetchHistory() async throws -> [CPHistoryEntry] {
    let json = try await send("GET", "/history")
    return (json["items"] as? [[String: Any]] ?? []).compactMap { h in
      guard let dramaId = h["dramaId"] as? String, let episodeId = h["episodeId"] as? String
      else { return nil }
      return CPHistoryEntry(
        dramaId: dramaId,
        dramaTitle: h["dramaTitle"] as? String ?? "",
        episodeId: episodeId,
        episodeTitle: h["episodeTitle"] as? String ?? "",
        episodeNumber: Self.int(h["episodeNumber"]),
        positionMs: Self.int(h["positionMs"]) ?? 0,
        updatedAt: h["updatedAt"] as? String ?? "")
    }
  }

  func fetchDrama(_ id: String) async throws -> CPDramaDetail {
    let json = try await send("GET", "/dramas/\(Self.encode(id))")
    guard let raw = json["drama"] as? [String: Any], let drama = drama(raw) else {
      throw CarPlayAPIError.badResponse
    }
    let episodes = (raw["episodes"] as? [[String: Any]] ?? []).compactMap { e -> CPEpisode? in
      guard let id = e["episodeId"] as? String else { return nil }
      let number = Self.int(e["episodeNumber"]) ?? 0
      return CPEpisode(
        id: id,
        number: number,
        season: Self.int(e["season"]),
        title: e["title"] as? String ?? "Episode \(number)",
        ready: (e["ready"] as? Bool) != false,
        durationSec: Self.int(e["durationSec"]) ?? 0,
        thumbnailURL: resolve(e["thumbnailUrl"] as? String))
    }
    return CPDramaDetail(drama: drama, episodes: episodes)
  }

  func authorizePlayback(dramaId: String, episodeId: String) async throws -> CPPlayAuthorization {
    let json = try await send("POST", "/play", body: ["dramaId": dramaId, "episodeId": episodeId])
    guard let playback = json["playback"] as? [String: Any],
      let url = resolve(playback["playerUrl"] as? String)
    else { throw CarPlayAPIError.badResponse }
    return CPPlayAuthorization(
      playerURL: url,
      expiresAt: Self.parseDate(playback["tokenExpiresAt"] as? String),
      kind: playback["kind"] as? String ?? "mp4")
  }

  func saveHistory(dramaId: String, episodeId: String, positionMs: Int) async throws {
    _ = try await send(
      "PUT", "/history",
      body: ["dramaId": dramaId, "episodeId": episodeId, "positionMs": max(0, positionMs)])
  }

  // MARK: Transport

  private func send(_ method: String, _ path: String, body: [String: Any]? = nil) async throws
    -> [String: Any]
  {
    var base = session.serverURL.absoluteString
    while base.hasSuffix("/") { base.removeLast() }
    guard let url = URL(string: base + path) else { throw CarPlayAPIError.badResponse }
    var request = URLRequest(url: url)
    request.httpMethod = method
    request.setValue("application/json; charset=utf-8", forHTTPHeaderField: "content-type")
    request.setValue("Bearer \(session.token)", forHTTPHeaderField: "authorization")
    if let body { request.httpBody = try JSONSerialization.data(withJSONObject: body) }

    let data: Data
    let response: URLResponse
    do {
      (data, response) = try await urlSession.data(for: request)
    } catch {
      throw CarPlayAPIError.network(error)
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 0
    let json = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    if status == 401 { throw CarPlayAPIError.unauthorized }
    if status >= 400 {
      let error = json["error"] as? [String: Any] ?? [:]
      throw CarPlayAPIError.server(
        status: status,
        code: error["code"] as? String ?? "HTTP_\(status)",
        message: error["message"] as? String ?? "Request failed.")
    }
    return json
  }

  private func drama(_ json: [String: Any]) -> CPDrama? {
    guard let id = json["dramaId"] as? String else { return nil }
    return CPDrama(
      id: id,
      title: json["title"] as? String ?? "",
      summary: json["summary"] as? String ?? "",
      posterURL: resolve(json["posterUrl"] as? String),
      episodeCount: Self.int(json["episodeCount"]) ?? 0,
      readyEpisodeCount: Self.int(json["readyEpisodeCount"]) ?? 0,
      tags: (json["tags"] as? [Any] ?? []).compactMap { $0 as? String },
      addedAt: json["addedAt"] as? String ?? "")
  }

  static func int(_ value: Any?) -> Int? {
    switch value {
    case let v as Int: return v
    case let v as Double: return Int(v)
    case let v as NSNumber: return v.intValue
    case let v as String: return Int(v)
    default: return nil
    }
  }

  static func encode(_ s: String) -> String {
    s.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(["/"])) ?? s
  }

  static func parseDate(_ s: String?) -> Date? {
    guard let s else { return nil }
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f.date(from: s) { return d }
    f.formatOptions = [.withInternetDateTime]
    return f.date(from: s)
  }
}

// MARK: - Catalog store

/// Holds what the CarPlay screens show and keeps it in sync with the server.
@available(iOS 15.0, *)
@MainActor
final class CarPlayCatalog {
  private(set) var api: CarPlayAPI
  private(set) var dramas: [CPDrama] = []
  private(set) var favorites: [CPDrama] = []
  private(set) var history: [CPHistoryEntry] = []
  private var details: [String: CPDramaDetail] = [:]

  init(api: CarPlayAPI) { self.api = api }

  func replaceSession(_ session: CarPlaySession) {
    api = CarPlayAPI(session: session)
    dramas = []
    favorites = []
    history = []
    details = [:]
  }

  /// Loads catalog, favorites and watch history. Favorites/history are best effort,
  /// like `AppRuntime._loadLibrary` on the iPhone.
  func refresh() async throws {
    dramas = try await api.fetchCatalog()
    await refreshLibrary()
  }

  func refreshLibrary() async {
    if let favs = try? await api.fetchFavorites() { favorites = favs }
    if let hist = try? await api.fetchHistory() { history = hist }
  }

  func drama(id: String) -> CPDrama? {
    dramas.first { $0.id == id } ?? favorites.first { $0.id == id } ?? details[id]?.drama
  }

  func detail(for dramaId: String, forceReload: Bool = false) async throws -> CPDramaDetail {
    if !forceReload, let cached = details[dramaId] { return cached }
    let detail = try await api.fetchDrama(dramaId)
    details[dramaId] = detail
    return detail
  }

  func cachedDetail(for dramaId: String) -> CPDramaDetail? { details[dramaId] }

  func historyEntry(for dramaId: String) -> CPHistoryEntry? {
    history.first { $0.dramaId == dramaId }
  }

  /// Records progress locally right away so the lists update before the server round trip.
  func noteProgress(drama: CPDrama, episode: CPEpisode, positionMs: Int) {
    let entry = CPHistoryEntry(
      dramaId: drama.id,
      dramaTitle: drama.title,
      episodeId: episode.id,
      episodeTitle: episode.title,
      episodeNumber: episode.number,
      positionMs: positionMs,
      updatedAt: ISO8601DateFormatter().string(from: Date()))
    history = [entry] + history.filter { $0.dramaId != drama.id }
  }

  /// Newest first by `addedAt`, falling back to the server order.
  var newestDramas: [CPDrama] {
    dramas.enumerated().sorted { a, b in
      if a.element.addedAt != b.element.addedAt { return a.element.addedAt > b.element.addedAt }
      return a.offset < b.offset
    }.map { $0.element }
  }

  /// Category name -> dramas, from the drama tags (the same tags the iPhone shows).
  var categories: [(name: String, dramas: [CPDrama])] {
    var order: [String] = []
    var map: [String: [CPDrama]] = [:]
    for drama in dramas {
      for tag in drama.tags {
        let name = tag.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !name.isEmpty else { continue }
        let key = name.lowercased()
        if map[key] == nil {
          order.append(name)
          map[key] = []
        }
        map[key]!.append(drama)
      }
    }
    return order.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
      .map { ($0, map[$0.lowercased()] ?? []) }
  }

  var untaggedDramas: [CPDrama] {
    dramas.filter { $0.tags.allSatisfy { $0.trimmingCharacters(in: .whitespaces).isEmpty } }
  }
}
