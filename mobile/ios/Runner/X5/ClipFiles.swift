import Foundation

struct ClipProblem: LocalizedError {
  let errorDescription: String?
  init(_ text: String) { errorDescription = text }
}

/// The app's own copies of the files you picked, under the names that the camera gave them. The originals are only
/// read. A copy on the same iPhone takes no extra space, because iOS shares the data.
struct ClipFiles: Sendable {
  /// The recording. Two files when the camera kept its lenses apart.
  let recording: [URL]
  /// The small preview that the camera saves next to it.
  let preview: [URL]
  /// Clips that were picked at the same time and not opened.
  let others: [String]

  /// The name to show and to compare with the run.
  var name: String { recording[0].lastPathComponent }

  static let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
    .appendingPathComponent("X5", isDirectory: true)

  /// Slow for a long clip from a card or the cloud, so not on the main thread.
  static func copy(_ picked: [URL]) throws -> ClipFiles {
    let clips = Dictionary(
      picked.map { (ClipName.onCard($0.lastPathComponent), $0) }, uniquingKeysWith: { one, _ in one }
    )
    .filter { ClipName.isClip($0.key) }
    .sorted { $0.key < $1.key }
    guard let main = clips.first(where: { !ClipName.isPreview($0.key) }) ?? clips.first else {
      throw ClipProblem("This is not an X5 clip. Pick a file whose name starts with VID_ and ends in .insv.")
    }
    clear()
    let place = folder.appendingPathComponent("clip", isDirectory: true)
    try FileManager.default.createDirectory(at: place, withIntermediateDirectories: true)
    var recording = [URL]()
    var preview = [URL]()
    for (name, file) in clips where ClipName.shot(name) == ClipName.shot(main.key) {
      let target = place.appendingPathComponent(name)
      try copy(file, to: target)
      if ClipName.isPreview(name) { preview.append(target) } else { recording.append(target) }
    }
    let others = clips.map { $0.key }.filter { ClipName.shot($0) != ClipName.shot(main.key) }
    // A preview holds the same two pictures and lens data, so on its own it opens as the recording.
    return recording.isEmpty
      ? ClipFiles(recording: preview, preview: [], others: others)
      : ClipFiles(recording: recording, preview: preview, others: others)
  }

  static func clear() { try? FileManager.default.removeItem(at: folder) }

  private static func copy(_ picked: URL, to target: URL) throws {
    let allowed = picked.startAccessingSecurityScopedResource()
    defer { if allowed { picked.stopAccessingSecurityScopedResource() } }
    var refused: NSError?
    var copied: Result<Void, Error> = .success(())
    // This also downloads a file that is still in iCloud or Google Drive.
    NSFileCoordinator().coordinate(readingItemAt: picked, options: .withoutChanges, error: &refused) { file in
      copied = Result {
        try checkSpace(for: file)
        try FileManager.default.copyItem(at: file, to: target)
      }
    }
    if let refused { throw refused }
    try copied.get()
  }

  private static func checkSpace(for file: URL) throws {
    let from = try file.resourceValues(forKeys: [.fileSizeKey, .volumeIdentifierKey])
    let to = try folder.resourceValues(forKeys: [.volumeIdentifierKey, .volumeAvailableCapacityForImportantUsageKey])
    if let one = from.volumeIdentifier, let other = to.volumeIdentifier, one.isEqual(other) { return }
    let needed = Int64(from.fileSize ?? 0)
    let free = to.volumeAvailableCapacityForImportantUsage ?? 0
    if free < needed + 500_000_000 {
      throw ClipProblem(
        "Not enough space: the copy needs \(needed / 1_000_000) MB and \(free / 1_000_000) MB is free.")
    }
  }
}
