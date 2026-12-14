import AVFoundation
import CoreImage
import UIKit
import os

/// Machine-readable CarPlay checkpoints for the simulator verification
/// (ios/scripts/carplay_verify.sh). Every line starts with `CPV <EVENT>` and is
/// written to the unified log (subsystem `com.eclipsemuhendislik.drama`,
/// category `CarPlay`), so the CI can tell "the CarPlay scene really connected
/// and played video" apart from "the app compiled".
///
/// Release builds log only events and counts. Titles (used by the CI to find
/// what to tap) and the decoded-frame probe exist only in Debug builds.
enum CarPlayLog {
  private static let logger = Logger(subsystem: "com.eclipsemuhendislik.drama", category: "CarPlay")

  static func event(_ name: String, _ fields: KeyValuePairs<String, Any> = [:]) {
    var line = "CPV \(name)"
    for (key, value) in fields { line += " \(key)=\(sanitize("\(value)"))" }
    logger.notice("\(line, privacy: .public)")
  }

  /// Debug-only details such as titles; never logged in Release.
  static func debug(_ name: String, _ fields: KeyValuePairs<String, Any> = [:]) {
    #if DEBUG
      event(name, fields)
    #endif
  }

  /// One token per value: spaces become `_`, the `|` list separator is kept.
  private static func sanitize(_ value: String) -> String {
    String(value.map { $0 == " " || $0 == "\n" || $0 == "=" ? "_" : $0 }.prefix(400))
  }

  /// Debug builds started with ECLIPSE_CARPLAY_VERIFY=1 (CI only).
  static var verificationMode: Bool {
    #if DEBUG
      return ProcessInfo.processInfo.environment["ECLIPSE_CARPLAY_VERIFY"] == "1"
    #else
      return false
    #endif
  }
}

/// Proves that the episode's video is actually decoded: grabs a frame from the
/// AVPlayer item a few seconds into playback, measures it (a black or uniform
/// frame fails) and saves it as PNG in the app's tmp folder, where the CI
/// collects it. Used only in verification mode.
@available(iOS 15.0, *)
@MainActor
final class CarPlayFrameProbe {
  static let fileName = "carplay-verify-frame.png"

  private var output: AVPlayerItemVideoOutput?
  private weak var item: AVPlayerItem?
  private var task: Task<Void, Never>?

  func attach(to item: AVPlayerItem) {
    guard CarPlayLog.verificationMode else { return }
    task?.cancel()
    let output = AVPlayerItemVideoOutput(pixelBufferAttributes: [
      kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA
    ])
    item.add(output)
    self.output = output
    self.item = item
  }

  /// Call once playback is running. Tries for up to 10 s to get a frame.
  func capture(after delay: TimeInterval, player: AVPlayer) {
    guard CarPlayLog.verificationMode, let output else { return }
    task?.cancel()
    task = Task { @MainActor [weak self] in
      try? await Task.sleep(nanoseconds: UInt64(delay * 1_000_000_000))
      for attempt in 1...10 {
        guard let self, !Task.isCancelled else { return }
        let time = output.itemTime(forHostTime: CACurrentMediaTime())
        if let buffer = output.copyPixelBuffer(forItemTime: time, itemTimeForDisplay: nil) {
          self.report(buffer, at: player.currentTime().seconds, attempt: attempt)
          return
        }
        try? await Task.sleep(nanoseconds: 1_000_000_000)
      }
      CarPlayLog.event("VIDEO_FRAME", ["ok": false, "reason": "no_pixel_buffer"])
    }
  }

  private func report(_ buffer: CVPixelBuffer, at seconds: Double, attempt: Int) {
    let stats = Self.lumaStats(buffer)
    let width = CVPixelBufferGetWidth(buffer)
    let height = CVPixelBufferGetHeight(buffer)
    var saved = false
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(Self.fileName)
    let image = CIImage(cvPixelBuffer: buffer)
    if let cg = CIContext().createCGImage(image, from: image.extent),
      let png = UIImage(cgImage: cg).pngData()
    {
      saved = (try? png.write(to: url)) != nil
    }
    // A real picture has visible variation; black/blank output does not.
    let ok = width > 0 && height > 0 && stats.stddev >= 8 && stats.mean >= 4
    CarPlayLog.event(
      "VIDEO_FRAME",
      [
        "ok": ok, "width": width, "height": height,
        "mean": String(format: "%.1f", stats.mean), "stddev": String(format: "%.1f", stats.stddev),
        "time": String(format: "%.1f", seconds), "attempt": attempt, "saved": saved,
        "file": Self.fileName,
      ])
  }

  /// Mean and standard deviation of luma over a 48x48 sample grid (BGRA buffer).
  static func lumaStats(_ buffer: CVPixelBuffer) -> (mean: Double, stddev: Double) {
    CVPixelBufferLockBaseAddress(buffer, .readOnly)
    defer { CVPixelBufferUnlockBaseAddress(buffer, .readOnly) }
    guard let base = CVPixelBufferGetBaseAddress(buffer) else { return (0, 0) }
    let width = CVPixelBufferGetWidth(buffer)
    let height = CVPixelBufferGetHeight(buffer)
    let rowBytes = CVPixelBufferGetBytesPerRow(buffer)
    let pixels = base.assumingMemoryBound(to: UInt8.self)
    var values: [Double] = []
    let steps = 48
    for sy in 0..<steps {
      for sx in 0..<steps {
        let x = min(width - 1, sx * width / steps)
        let y = min(height - 1, sy * height / steps)
        let p = pixels + y * rowBytes + x * 4
        let b = Double(p[0]), g = Double(p[1]), r = Double(p[2])
        values.append(0.299 * r + 0.587 * g + 0.114 * b)
      }
    }
    guard !values.isEmpty else { return (0, 0) }
    let mean = values.reduce(0, +) / Double(values.count)
    let variance = values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(values.count)
    return (mean, variance.squareRoot())
  }
}
