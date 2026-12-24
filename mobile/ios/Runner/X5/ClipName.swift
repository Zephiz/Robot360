import Foundation

/// What the names of X5 files say. The Android app follows the same rules in ClipNames.kt.
enum ClipName {
  /// The name the X5 gave a file. A download can change it, such as by adding (1) for a second copy.
  static func onCard(_ name: String) -> String {
    guard let parts = parts(name),
      parts.rest.range(of: #"\.(insv|lrv|3gpp?)\b"#, options: [.regularExpression, .caseInsensitive]) != nil
    else { return name }
    return parts.kind == "LRV" ? "LRV_\(parts.id).lrv" : "VID_\(parts.id).insv"
  }

  /// False for files such as photos, so they are not copied for nothing.
  static func isClip(_ name: String) -> Bool { ["insv", "lrv"].contains(ending(name)) }

  static func isPreview(_ name: String) -> Bool { ending(name) == "lrv" }

  /// The same for every file of one recording: each lens and the preview.
  static func shot(_ name: String) -> String { parts(name).map { "\($0.id.prefix(15))\($0.id.suffix(4))" } ?? name }

  /// When the camera's own clock says the clip was recorded. Nil when the name has no date.
  static func recordedAt(_ name: String) -> String? {
    guard let parts = parts(name) else { return nil }
    let date = DateFormatter()
    date.locale = Locale(identifier: "en_US_POSIX")
    // Read and written in the same zone, so the time stays as the camera wrote it.
    date.timeZone = TimeZone(secondsFromGMT: 0)
    date.dateFormat = "yyyyMMdd_HHmmss"
    guard let recorded = date.date(from: String(parts.id.prefix(15))) else { return nil }
    date.dateFormat = "d MMM yyyy, HH:mm"
    return date.string(from: recorded)
  }

  private static func ending(_ name: String) -> String { (name as NSString).pathExtension.lowercased() }

  private static func parts(_ name: String) -> (kind: String, id: String, rest: String)? {
    let form = #"^(VID|LRV)_(\d{8}_\d{6}_\d{2}_\d{3})(\D.*)$"#
    guard
      let match = try? NSRegularExpression(pattern: form, options: .caseInsensitive)
        .firstMatch(in: name, range: NSRange(name.startIndex..., in: name))
    else { return nil }
    let found = (1...3).compactMap { Range(match.range(at: $0), in: name) }.map { String(name[$0]) }
    return found.count == 3 ? (found[0].uppercased(), found[1], found[2]) : nil
  }
}

/// A time in a clip, such as 0:07, 12:30 or 1:02:03.
func clock(_ milliseconds: Double) -> String {
  let seconds = Int(max(0, milliseconds) / 1000)
  let tail = String(format: "%02d", seconds % 60)
  return seconds < 3600
    ? "\(seconds / 60):\(tail)" : "\(seconds / 3600):\(String(format: "%02d", seconds / 60 % 60)):\(tail)"
}
