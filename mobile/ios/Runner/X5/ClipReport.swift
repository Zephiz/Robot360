import UIKit

/// A plain list of every measurement. It survives a crash, because each line goes straight to the file.
enum ClipReport {
  private static let folder = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("X5", isDirectory: true)
  private static let lines = folder.appendingPathComponent("report.txt")
  /// What Insta360's kit writes about itself.
  static let kitLog = folder.appendingPathComponent("kit.txt")
  private static let closed = "---- Clip screen closed ----"
  private static let queue = DispatchQueue(label: "x5-report")

  static func start() {
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for file in [lines, kitLog] where size(file) > 500_000 { try? FileManager.default.removeItem(at: file) }
    let before = (try? String(contentsOf: lines, encoding: .utf8)) ?? ""
    let endedWell = before.isEmpty || before.hasSuffix("\(closed)\n")
    line("---- Clip screen opened ----")
    if !endedWell { line("The app stopped last time while this screen was open.") }
    var system = utsname()
    uname(&system)
    let model = withUnsafeBytes(of: &system.machine) { String(decoding: $0.prefix { $0 != 0 }, as: UTF8.self) }
    let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "?"
    line(
      "App \(version), \(model), iOS \(UIDevice.current.systemVersion), memory "
        + "\(ProcessInfo.processInfo.physicalMemory / 1_000_000) MB, Insta360 kit \(X5Kit.version)")
  }

  static func close() { line(closed) }

  static func line(_ text: String) {
    let stamp = ISO8601DateFormatter.string(
      from: Date(), timeZone: .current, formatOptions: [.withInternetDateTime, .withFractionalSeconds])
    queue.sync {
      if !FileManager.default.fileExists(atPath: lines.path) { try? Data().write(to: lines) }
      guard let file = try? FileHandle(forWritingTo: lines) else { return }
      defer { try? file.close() }
      _ = try? file.seekToEnd()
      try? file.write(contentsOf: Data("\(stamp)  \(text)\n".utf8))
    }
  }

  /// The report together with the end of the kit's own log, as one file to share.
  static func file() throws -> URL {
    let target = FileManager.default.temporaryDirectory.appendingPathComponent("robot360-x5-report.txt")
    let log = (try? Data(contentsOf: kitLog)) ?? Data("nothing".utf8)
    var all = try Data(contentsOf: lines)
    all.append(Data("\n==== Insta360’s own log ====\n".utf8))
    all.append(log.suffix(200_000))
    try all.write(to: target)
    return target
  }

  private static func size(_ file: URL) -> Int { (try? file.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0 }
}
