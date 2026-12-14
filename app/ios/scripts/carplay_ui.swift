// macOS helper for the CarPlay simulator verification (runs on the CI Mac only).
// Build: swiftc -O -o build/carplay_ui ios/scripts/carplay_ui.swift
//
//   carplay_ui trusted                      AX_TRUSTED=true|false (exit 0)
//   carplay_ui windows                      JSON list of Simulator windows
//   carplay_ui menu I/O "External Displays" CarPlay
//                                           press a Simulator menu item
//   carplay_ui ocr <png>                    JSON list of recognized text
//   carplay_ui find <png> <text>...         first match (exit 4 if none)
//   carplay_ui tap <png> <text>...          tap the first match on the CarPlay window
//   carplay_ui stats <png>                  width, height, luma mean/stddev
//
// Exit codes: 0 ok, 2 usage, 3 no accessibility permission (UI input not
// allowed on this machine), 4 target not found, 5 CarPlay window not found,
// 6 image unreadable.

import AppKit
import ApplicationServices
import Foundation
import Vision

let simulatorBundle = "com.apple.iphonesimulator"

func fail(_ code: Int32, _ message: String) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(code)
}

func printJSON(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys])
  print(String(data: data, encoding: .utf8)!)
}

func fold(_ s: String) -> String {
  s.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: Locale(identifier: "en_US"))
    .replacingOccurrences(of: "\u{2026}", with: "")
    .trimmingCharacters(in: .whitespacesAndNewlines)
}

// MARK: Images and OCR

func loadImage(_ path: String) -> CGImage {
  guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
    let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
  else { fail(6, "cannot read image \(path)") }
  return image
}

struct TextBox {
  let text: String
  let x: Double, y: Double, w: Double, h: Double  // normalized, top-left origin
  var json: [String: Any] { ["text": text, "x": x, "y": y, "w": w, "h": h] }
}

func recognize(_ image: CGImage) -> [TextBox] {
  let request = VNRecognizeTextRequest()
  request.recognitionLevel = .accurate
  request.usesLanguageCorrection = false
  request.recognitionLanguages = ["tr-TR", "en-US"]
  try? VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
  return (request.results ?? []).compactMap { obs in
    guard let text = obs.topCandidates(1).first?.string else { return nil }
    let b = obs.boundingBox
    return TextBox(text: text, x: b.minX, y: 1 - b.maxY, w: b.width, h: b.height)
  }
}

/// A recognized line matches a target when one contains the other (long enough
/// to be meaningful), ignoring case, accents and the truncation ellipsis.
func match(_ boxes: [TextBox], _ targets: [String]) -> (TextBox, String)? {
  for target in targets {
    let t = fold(target)
    guard t.count >= 3 else { continue }
    for box in boxes {
      let s = fold(box.text)
      if s.contains(t) || (s.count >= 5 && t.contains(s)) { return (box, target) }
    }
  }
  return nil
}

func stats(_ image: CGImage) -> [String: Any] {
  let w = image.width, h = image.height
  var pixels = [UInt8](repeating: 0, count: w * h * 4)
  let ctx = CGContext(
    data: &pixels, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4,
    space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
  ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
  var values: [Double] = []
  let steps = 64
  for sy in 0..<steps {
    for sx in 0..<steps {
      let i = (min(h - 1, sy * h / steps) * w + min(w - 1, sx * w / steps)) * 4
      values.append(0.299 * Double(pixels[i]) + 0.587 * Double(pixels[i + 1]) + 0.114 * Double(pixels[i + 2]))
    }
  }
  let mean = values.reduce(0, +) / Double(values.count)
  let sd = (values.reduce(0) { $0 + ($1 - mean) * ($1 - mean) } / Double(values.count)).squareRoot()
  return ["width": w, "height": h, "mean": mean, "stddev": sd]
}

// MARK: Simulator windows and accessibility

func simulatorApp() -> NSRunningApplication? {
  NSRunningApplication.runningApplications(withBundleIdentifier: simulatorBundle).first
}

func simulatorWindows() -> [[String: Any]] {
  let info = CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []
  return info.compactMap { w in
    guard (w[kCGWindowOwnerName as String] as? String) == "Simulator",
      (w[kCGWindowLayer as String] as? Int) == 0,
      let b = w[kCGWindowBounds as String] as? [String: Double]
    else { return nil }
    return [
      "id": w[kCGWindowNumber as String] as? Int ?? 0,
      "name": w[kCGWindowName as String] as? String ?? "",
      "x": b["X"] ?? 0, "y": b["Y"] ?? 0, "w": b["Width"] ?? 0, "h": b["Height"] ?? 0,
    ]
  }
}

/// The CarPlay window: titled "CarPlay" when titles are readable, otherwise
/// the largest landscape Simulator window (iPhone windows are portrait).
func carPlayWindow() -> [String: Any]? {
  let windows = simulatorWindows()
  if let named = windows.first(where: { ($0["name"] as? String ?? "").contains("CarPlay") }) {
    return named
  }
  return windows.filter { ($0["w"] as! Double) > ($0["h"] as! Double) * 1.25 }
    .max { ($0["w"] as! Double) * ($0["h"] as! Double) < ($1["w"] as! Double) * ($1["h"] as! Double) }
}

func axTrusted() -> Bool { AXIsProcessTrusted() }

func attr(_ e: AXUIElement, _ name: String) -> AnyObject? {
  var value: AnyObject?
  return AXUIElementCopyAttributeValue(e, name as CFString, &value) == .success ? value : nil
}

func children(_ e: AXUIElement) -> [AXUIElement] {
  attr(e, kAXChildrenAttribute) as? [AXUIElement] ?? []
}

func label(_ e: AXUIElement) -> String {
  [kAXTitleAttribute, kAXDescriptionAttribute, kAXValueAttribute, "AXLabel"]
    .compactMap { attr(e, $0) as? String }.joined(separator: " ")
}

func press(_ e: AXUIElement) -> Bool {
  AXUIElementPerformAction(e, kAXPressAction as CFString) == .success
}

func pressMenu(_ path: [String]) -> Bool {
  guard let app = simulatorApp() else { return false }
  let root = AXUIElementCreateApplication(app.processIdentifier)
  guard let bar = attr(root, kAXMenuBarAttribute) else { return false }
  var current = bar as! AXUIElement
  for (index, title) in path.enumerated() {
    // Menu bar item / menu item, then its submenu for the next level.
    let candidates = children(current).flatMap { c -> [AXUIElement] in
      (attr(c, kAXRoleAttribute) as? String) == kAXMenuRole ? children(c) : [c]
    }
    guard let item = candidates.first(where: { fold(attr($0, kAXTitleAttribute) as? String ?? "") == fold(title) })
    else { return false }
    if index == path.count - 1 { return press(item) }
    _ = press(item)
    usleep(300_000)
    current = item
  }
  return false
}

/// Searches the CarPlay window's accessibility tree (exposed by Simulator) for
/// an element whose label matches; returns true when it was pressed/clicked.
func axTap(_ targets: [String]) -> Bool {
  guard let app = simulatorApp() else { return false }
  let root = AXUIElementCreateApplication(app.processIdentifier)
  let windows = attr(root, kAXWindowsAttribute) as? [AXUIElement] ?? []
  guard let window = windows.first(where: { (attr($0, kAXTitleAttribute) as? String ?? "").contains("CarPlay") })
  else { return false }
  var queue = [window]
  var seen = 0
  while !queue.isEmpty, seen < 5000 {
    let e = queue.removeFirst()
    seen += 1
    let text = fold(label(e))
    if !text.isEmpty, targets.contains(where: { let t = fold($0); return t.count >= 3 && text.contains(t) }) {
      if press(e) { return true }
      if let p = attr(e, kAXPositionAttribute), let s = attr(e, kAXSizeAttribute) {
        var point = CGPoint.zero, size = CGSize.zero
        AXValueGetValue(p as! AXValue, .cgPoint, &point)
        AXValueGetValue(s as! AXValue, .cgSize, &size)
        click(CGPoint(x: point.x + size.width / 2, y: point.y + size.height / 2))
        return true
      }
    }
    queue.append(contentsOf: children(e))
  }
  return false
}

func click(_ point: CGPoint) {
  simulatorApp()?.activate()
  usleep(300_000)
  for type in [CGEventType.mouseMoved, .leftMouseDown, .leftMouseUp] {
    CGEvent(mouseEventSource: nil, mouseType: type, mouseCursorPosition: point, mouseButton: .left)?
      .post(tap: .cghidEventTap)
    usleep(120_000)
  }
}

/// Maps a normalized point of the CarPlay display screenshot to screen
/// coordinates inside the CarPlay window (content below the title bar).
func screenPoint(window: [String: Any], image: CGImage, nx: Double, ny: Double) -> CGPoint {
  let x = window["x"] as! Double, y = window["y"] as! Double
  let w = window["w"] as! Double, h = window["h"] as! Double
  let contentH = w * Double(image.height) / Double(image.width)
  let titleBar = (h - contentH) > 0 && (h - contentH) < 80 ? h - contentH : 28
  return CGPoint(x: x + nx * w, y: y + titleBar + ny * (h - titleBar))
}

// MARK: Commands

let args = Array(CommandLine.arguments.dropFirst())
guard let command = args.first else { fail(2, "usage: carplay_ui <command> ...") }

switch command {
case "trusted":
  print("AX_TRUSTED=\(axTrusted())")
case "windows":
  printJSON(simulatorWindows())
case "menu":
  guard axTrusted() else { fail(3, "accessibility permission missing: cannot use the Simulator menu") }
  guard pressMenu(Array(args.dropFirst())) else { fail(4, "menu item not found: \(args.dropFirst())") }
  print("MENU_PRESSED")
case "ocr":
  guard args.count >= 2 else { fail(2, "usage: ocr <png>") }
  printJSON(recognize(loadImage(args[1])).map { $0.json })
case "find":
  guard args.count >= 3 else { fail(2, "usage: find <png> <text>...") }
  guard let found = match(recognize(loadImage(args[1])), Array(args.dropFirst(2))) else {
    fail(4, "text not found: \(args.dropFirst(2))")
  }
  let (box, target) = found
  printJSON(["target": target, "box": box.json])
case "tap":
  guard args.count >= 3 else { fail(2, "usage: tap <png> <text>...") }
  let targets = Array(args.dropFirst(2))
  guard axTrusted() else { fail(3, "accessibility permission missing: cannot send taps") }
  if axTap(targets) {
    printJSON(["method": "accessibility", "targets": targets])
    break
  }
  let image = loadImage(args[1])
  guard let found = match(recognize(image), targets) else { fail(4, "text not found: \(targets)") }
  let (box, target) = found
  guard let window = carPlayWindow() else { fail(5, "CarPlay window not found") }
  let point = screenPoint(window: window, image: image, nx: box.x + box.w / 2, ny: box.y + box.h / 2)
  click(point)
  printJSON(["method": "ocr-click", "target": target, "box": box.json, "x": point.x, "y": point.y])
case "stats":
  guard args.count >= 2 else { fail(2, "usage: stats <png>") }
  printJSON(stats(loadImage(args[1])))
default:
  fail(2, "unknown command \(command)")
}
