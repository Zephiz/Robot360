import SwiftUI

/// Opens an X5 clip, plays it in 360 and exports it. The Android app does the same in ClipsActivity.kt.
@MainActor
final class ClipsModel: NSObject, ObservableObject {
  struct Shared: Identifiable {
    let id = UUID()
    let file: URL
  }

  @Published private(set) var status =
    "Pick a clip from Files. Choose the .insv file, and the .lrv too if you have it."
  @Published private(set) var clip: X5Clip?
  @Published private(set) var name = ""
  @Published private(set) var preview: X5Clip?
  @Published private(set) var player: X5Player?
  @Published private(set) var middle: UIImage?
  /// A finished video that Photos did not take.
  @Published private(set) var unsaved: URL?
  @Published private(set) var results: [(name: String, value: String)] = []
  @Published private(set) var widths: [Int] = []
  /// True once the open player shows a picture, so it can jump and pause.
  @Published private(set) var ready = false
  @Published private(set) var playing = false
  @Published private(set) var opening = false
  /// From the question about Photos until the finished video is saved.
  @Published private(set) var exporting = false
  @Published private var export: X5Export?
  @Published private(set) var positionMs = 0.0
  @Published var width = 3840
  @Published var sharing: Shared?
  @Published var seamFix = true { didSet { play() } }
  @Published var steady = true { didSet { play() } }
  @Published var usePreview = false { didSet { play() } }

  /// How large the player's part of the screen is.
  var size = CGSize(width: 390, height: 300)

  private let wanted: [String]
  private let problem: String?
  private var ticks: Timer?
  /// Counts the players, because a slow answer can belong to one that is gone.
  private var turn = 0
  private var opened = Date()
  private var pictureSeen = false
  private var dragging = false
  /// What to know about the clip that is open, such as that it is not the clip from the run.
  private var note = ""
  /// Whether the open player really holds the picture steady.
  private var isSteady = false
  private var measureAt = Date.distantFuture

  /// The names are the clips of a run. Another clip still opens, but it should not be mistaken for the run's.
  init(names: [String]) {
    wanted = names
    ClipReport.start()
    problem = X5Kit.start(log: ClipReport.kitLog)
    super.init()
    if let problem {
      ClipReport.line("ERROR \(problem)")
      status = "\(problem) Tap Share report."
    } else if !names.isEmpty {
      let one = names.count == 1 ? names[0] : "one of these at a time: \(names.joined(separator: ", "))"
      status = "Pick \(one) from the X5 card."
    }
    UIApplication.shared.isIdleTimerDisabled = true
    let news = NotificationCenter.default
    news.addObserver(self, selector: #selector(leaving), name: UIApplication.willResignActiveNotification, object: nil)
    news.addObserver(self, selector: #selector(left), name: UIApplication.didEnterBackgroundNotification, object: nil)
    news.addObserver(self, selector: #selector(back), name: UIApplication.didBecomeActiveNotification, object: nil)
  }

  var canPick: Bool { problem == nil && !opening && !exporting }
  var canChange: Bool { clip != nil && !opening && !exporting }
  var canPlay: Bool { canChange && (ready || player == nil) }
  var canExportOrStop: Bool { exporting ? export != nil : canChange }
  var lengthMs: Double { max(clip?.durationMs ?? 0, 1) }

  // ---- Open and play ----

  func open(_ picked: Result<[URL], Error>) {
    guard canPick else { return }
    let files: [URL]
    switch picked {
    case .success(let urls): files = urls
    case .failure(let error): return fail("Could not open the clip", error)
    }
    closePlayer()
    (clip, preview, middle, name) = (nil, nil, nil, "")
    (positionMs, playing, opening) = (0, true, true)
    results = []
    status = "Copying the clip into the app… A long clip from a card can take minutes."
    // Closing the screen changes the turn. Nothing may open or be written down after that.
    let mine = turn
    Task {
      do {
        let start = Date()
        let copy = try await Task.detached { try ClipFiles.copy(files) }.value
        guard turn == mine else { return }
        record("Copy into the app", "\(seconds(since: start)) (not part of opening)")
        status = "Reading the clip…"
        let (clip, preview) = try await Task.detached { () -> (X5Clip, X5Clip?) in
          let clip = try X5Clip(files: copy.recording)
          // Without the small preview, the recording itself still opens.
          return (clip, copy.preview.isEmpty ? nil : try? X5Clip(files: copy.preview))
        }.value
        guard turn == mine else { return }
        opening = false
        show(clip, preview, copy)
      } catch {
        guard turn == mine else { return }
        opening = false
        fail("Could not open the clip", error)
      }
    }
  }

  private func show(_ clip: X5Clip, _ preview: X5Clip?, _ files: ClipFiles) {
    let name = files.name
    let length = String(format: "%.1f", clip.durationMs / 1000)
    record("Clip", "\(clip.width)×\(clip.width / 2), \(length) s, \(clip.bytes / 1_000_000) MB")
    ClipReport.line("Camera \(clip.camera), \(clip.frameRate) pictures per second")
    self.clip = clip
    self.preview = preview
    let date = ClipName.recordedAt(name).map { "\nCamera date: \($0) (its clock can be wrong)" } ?? ""
    self.name = name + date
    note = ""
    if !wanted.isEmpty, !wanted.contains(where: { ClipName.shot($0) == ClipName.shot(name) }) {
      note += " This is not the clip from the run, which is \(wanted.joined(separator: ", "))."
    }
    if !files.others.isEmpty {
      note += " Only \(name) is open. Pick \(files.others.joined(separator: ", ")) on its own."
      ClipReport.line("Not opened: \(files.others.joined(separator: ", "))")
    }
    // The kit saves H.264, which goes no wider on an iPhone.
    let all = [1440, 1920, 2880, 3840].filter { $0 <= clip.width }
    widths = all.isEmpty ? [1440] : all
    width = widths[widths.count - 1]
    if preview == nil, usePreview { usePreview = false } else { play() }
  }

  /// Opens the clip in a new player at the same moment, so that two settings can be compared.
  func play() {
    guard let clip, !exporting, !opening else { return }
    let source = usePreview ? preview ?? clip : clip
    let paused = player != nil && !playing
    closePlayer()
    middle = nil
    playing = !paused
    results.removeAll { $0.name == "Playback" }
    status = "Opening in 360…"
    let mine = turn
    let steady = self.steady
    let start = Date()
    opened = start
    Task {
      let steadied = steady ? await Task.detached { source.readMovement() }.value : false
      guard turn == mine, !exporting else { return }
      if steady {
        record(
          "Read the camera’s movement",
          steadied ? seconds(since: start) : "not possible, because the clip has none or the iPhone’s memory is full")
      }
      // iOS stops an app that draws while it is not on the screen.
      guard UIApplication.shared.applicationState != .background else {
        playing = false
        status = "Tap play to open the clip."
        return
      }
      isSteady = steadied
      let player = X5Player(clip: source, size: size, seamFix: seamFix, steady: steadied)
      player.delegate = self
      self.player = player
      player.open(at: positionMs, playing: playing)
      ticks = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { [weak self] _ in
        MainActor.assumeIsolated { self?.tick() }
      }
    }
  }

  private func tick() {
    guard let player else { return }
    if !pictureSeen, player.hasPicture {
      pictureSeen = true
      let small = preview == nil ? "" : ", small preview \(onOff(usePreview))"
      record(
        "Tap to first 360 picture",
        "\(seconds(since: opened)), seam fix \(onOff(seamFix)), steady \(onOff(isSteady))\(small)")
      status = "Drag to look around, pinch to zoom.\(note)"
    }
    guard ready, !dragging, !player.isSeeking else { return }
    if playing { positionMs = min(max(player.positionMs, 0), lengthMs) }
    if playing, Date() > measureAt {
      measureAt = Date().addingTimeInterval(5)
      let smoothness = player.smoothness
      if smoothness >= 0 {
        record("Playback", String(format: "%.2f out of 1 (the kit’s own measure of smoothness)", smoothness))
      }
    }
  }

  func playOrPause() {
    guard let player else { return play() }
    playing.toggle()
    playing ? player.play() : player.pause()
    measureAt = Date().addingTimeInterval(5)
  }

  /// One jump at a time while dragging. Letting go always jumps to the final place.
  func scrub(to position: Double) {
    positionMs = position
    guard ready, let player, !(dragging && player.isSeeking) else { return }
    player.seek(to: position)
  }

  func drag(_ started: Bool) {
    dragging = started
    guard ready, let player else { return }
    if started { return player.pause() }
    player.seek(to: positionMs)
    if playing { player.play() }
    measureAt = Date().addingTimeInterval(5)
  }

  private func closePlayer() {
    turn += 1
    ticks?.invalidate()
    ticks = nil
    player?.close()
    player = nil
    unsaved = nil
    (ready, dragging, pictureSeen, measureAt) = (false, false, false, .distantFuture)
  }

  // ---- Stitch and export ----

  func exportOrStop() {
    guard !exporting else { return stopExport("Export stopped.") }
    guard let clip, canChange else { return }
    exporting = true
    Task {
      guard await ExportedVideo.mayUsePhotos() else {
        exporting = false
        status =
          "The app may not add videos to Photos. Allow it in the iPhone’s Settings, under Robot360 Field, and try again."
        return
      }
      startExport(clip)
    }
  }

  private func startExport(_ clip: X5Clip) {
    // Playing and exporting together can be too much for the video chip.
    closePlayer()
    (playing, middle) = (false, nil)
    let seam = seamFix ? "" : " An export always has the seam fix."
    status = "Stitching on the iPhone… Keep the app open.\(seam)"
    let width = self.width
    let start = Date()
    let heat = self.heat()
    let bitrate = width <= 1920 ? 16_000_000 : 60_000_000
    let folder = ClipFiles.folder.appendingPathComponent("export", isDirectory: true)
    let target = folder.appendingPathComponent("x5-\(width)-\(Int(start.timeIntervalSince1970)).mp4")
    try? FileManager.default.removeItem(at: folder)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    ClipReport.line(
      "Export started: \(size(width)), \(bitrate) bit/s, seam fix on, steady \(onOff(steady)), heat \(heat)")
    let export = X5Export(clip: clip, target: target, width: Int32(width), bitrate: bitrate, steady: steady)
    self.export = export
    export.start(
      progress: { [weak self] share in
        guard let self, self.export === export else { return }
        status =
          "Stitching on the iPhone… \(Int(share * 100))% after \(seconds(since: start)). Keep the app open.\(seam)"
      },
      finished: { [weak self] error in
        guard let self, self.export === export else { return }
        self.export = nil
        if let error {
          exporting = false
          fail("The export failed", error)
        } else {
          let took = Date().timeIntervalSince(start)
          let clipSeconds = max(clip.durationMs / 1000, 0.001)
          record(
            "Export \(size(width))",
            String(
              format: "%.1f s for a %.1f s clip (%.1f× clip length), heat %d to %d",
              took, clipSeconds, took / clipSeconds, heat, self.heat()))
          check(target, width)
        }
      })
  }

  private func check(_ target: URL, _ width: Int) {
    status = "Checking the exported video…"
    Task {
      defer { exporting = false }
      let video: ExportedVideo
      do {
        video = try await ExportedVideo.read(target)
      } catch {
        return fail("The exported video could not be read back", error)
      }
      let bytes = (try? target.resourceValues(forKeys: [.fileSizeKey]).fileSize) ?? 0
      record(
        "Exported video",
        "\(video.width)×\(video.height), \(String(format: "%.1f", video.seconds)) s, \(bytes / 1_000_000) MB, "
          + (video.hasSound ? "with sound" : "no sound"))
      middle = video.middle
      do {
        try await ExportedVideo.saveToPhotos(target)
      } catch {
        ClipReport.line("ERROR Photos did not take the video: \(error)")
        status =
          "Photos did not take the video. \(error.localizedDescription) Tap the picture to save it somewhere else."
        (unsaved, sharing) = (target, Shared(file: target))
        return
      }
      try? FileManager.default.removeItem(at: target)
      status = "Saved in Photos. This is its middle picture. Tap it to look around again."
      if video.width != width { status += " It came out as \(video.width)×\(video.height), not \(size(width))." }
    }
  }

  /// The picture of a finished export leads back to the clip, or to the file while it is not saved yet.
  func leaveExport() {
    if let unsaved { sharing = Shared(file: unsaved) } else { play() }
  }

  private func stopExport(_ message: String) {
    // Before it has started, or while the finished video is being checked, there is nothing to stop.
    guard let export else { return }
    self.export = nil
    export.stop()
    exporting = false
    ClipReport.line(message)
    status = message
  }

  /// Apple's own scale: 0 is cool, 2 and above means that it is slowing the iPhone down.
  private func heat() -> Int { ProcessInfo.processInfo.thermalState.rawValue }

  // ---- Leaving the app and coming back ----

  @objc private func leaving() {
    player?.pause()
  }

  @objc private func left() {
    // iOS stops an app that draws or stitches while it is not on the screen.
    player?.setDrawing(false)
    stopExport(
      "The export stopped because the app was closed or the screen went off. Start it again and keep the app open.")
  }

  @objc private func back() {
    player?.setDrawing(true)
    // The kit also takes this before its first picture. It does not start by itself after a visit to another app.
    if playing, !dragging { player?.play() }
  }

  func close() {
    stopExport("Export stopped.")
    closePlayer()
    // The clip is a copy, and a long one takes gigabytes. The original stays where it was picked.
    ClipFiles.clear()
    UIApplication.shared.isIdleTimerDisabled = false
    ClipReport.close()
  }

  // ---- Results ----

  func shareReport() {
    do { sharing = Shared(file: try ClipReport.file()) } catch {
      status = "The report could not be made: \(error.localizedDescription)"
    }
  }

  private func record(_ name: String, _ value: String) {
    if let place = results.firstIndex(where: { $0.name == name }) {
      results[place].value = value
    } else {
      results.append((name, value))
    }
    ClipReport.line("RESULT \(name): \(value)")
  }

  private func fail(_ what: String, _ error: Error) {
    ClipReport.line("ERROR \(what): \(error)")
    status = "\(what). \(error.localizedDescription) Tap Share report."
  }

  func size(_ width: Int) -> String { "\(width)×\(width / 2)" }
  private func seconds(since start: Date) -> String { String(format: "%.2f s", Date().timeIntervalSince(start)) }
  private func onOff(_ on: Bool) -> String { on ? "on" : "off" }
}

extension ClipsModel: X5PlayerDelegate {
  func playerIsReady() {
    ready = true
    measureAt = Date().addingTimeInterval(5)
    ClipReport.line("Player ready after \(seconds(since: opened))")
  }

  func playerReachedTheEnd() {
    guard playing, !dragging else { return }
    player?.seek(to: 0)
    player?.play()
  }

  func playerFailed(_ error: Error) {
    closePlayer()
    playing = false
    fail("The player failed", error)
  }
}
