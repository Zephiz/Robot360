import AVFoundation
import Foundation
import Testing
import UIKit

@testable import Runner

struct ClipNameTests {
  private let clip = "VID_20260102_030405_00_001.insv"

  @Test func aChangedDownloadNameGoesBackToTheCamerasName() {
    for name in [
      clip, "\(clip).3gp", "VID_20260102_030405_00_001 (1).insv", "VID_20260102_030405_00_001 2.insv",
      "VID_20260102_030405_00_001.3gp", "VID_20260102_030405_00_001.INSV",
    ] { #expect(ClipName.onCard(name) == clip) }
    #expect(ClipName.onCard("LRV_20260102_030405_01_001.lrv.3gp") == "LRV_20260102_030405_01_001.lrv")
  }

  @Test func otherFilesKeepTheirName() {
    for name in ["VID_20260102_030405_00_001.mp4", "walk.insv", "VID_20260102_030405.mp4", "photo.jpg"] {
      #expect(ClipName.onCard(name) == name)
    }
    #expect(!ClipName.isClip("VID_20260102_030405_00_001.mp4"))
  }

  @Test func theCamerasDateComesFromTheName() {
    #expect(ClipName.recordedAt(clip) == "2 Jan 2026, 03:04")
    #expect(ClipName.recordedAt("VID_20261302_030405_00_001.insv") == nil)
    #expect(ClipName.recordedAt("walk.insv") == nil)
  }

  @Test func aTimeInTheClipIsShortToRead() {
    #expect([999, 7_400, 750_000, 3_723_000].map(clock) == ["0:00", "0:07", "12:30", "1:02:03"])
  }
}

/// The clip screen with the pretend kit, which tool/check_iphone.mjs puts into the app.
@MainActor
@Suite(.serialized, .enabled(if: X5Kit.isInside))
struct ClipsTests {
  private let name = "VID_20260102_030405_00_001.insv"
  private let length = 6

  @Test func aClipOpensPlaysAndIsExported() async throws {
    let picked = try await pick()
    let screen = ClipsController(names: [name])
    let model = screen.model
    try #require(root).present(screen, animated: false)
    #expect(model.status == "Pick \(name) from the X5 card.")
    try await shot("10-clips")

    model.open(.success(picked))
    try await wait("the first picture") { model.status == "Drag to look around, pinch to zoom." && model.ready }
    #expect(model.name == "\(name)\nCamera date: 2 Jan 2026, 03:04 (its clock can be wrong)")
    #expect(model.widths == [1440, 1920, 2880, 3840])
    #expect(model.preview != nil)
    try await wait("playing") { model.positionMs > 1200 }
    try await shot("11-clip-playing")

    model.playOrPause()
    model.drag(true)
    model.scrub(to: 4000)
    model.drag(false)
    #expect(model.playing == false)
    for change in [\ClipsModel.seamFix, \.steady, \.usePreview] {
      model[keyPath: change].toggle()
      #expect(!model.ready)
      try await wait("the clip again") { model.ready && model.status.hasPrefix("Drag to look around") }
      #expect(model.positionMs == 4000 && !model.playing, "The place in the clip was lost")
    }

    model.width = 1920
    model.exportOrStop()
    try await wait("the export", seconds: 150) { !model.exporting && model.canChange }
    #expect(model.status == "Saved in Photos. This is its middle picture. Tap it to look around again.")
    #expect(model.results.contains { $0.name == "Exported video" && $0.value.hasPrefix("1920×960") })
    try await shot("12-clip-exported")

    model.exportOrStop()
    try await wait("the second export") { model.status.hasPrefix("Stitching") }
    #expect(model.player == nil)
    model.exportOrStop()
    #expect(model.status == "Export stopped." && !model.exporting)
    model.playOrPause()
    try await wait("playing after a stopped export") { model.ready && model.playing && model.positionMs > 4200 }

    screen.rootView.close()
    #expect(!FileManager.default.fileExists(atPath: ClipFiles.folder.path))
    #expect(FileManager.default.fileExists(atPath: picked[0].path))
    let report = try String(contentsOf: ClipReport.file(), encoding: .utf8)
    #expect(report.contains("RESULT Export 1920×960") && report.contains("The pretend kit started"))
    try await wait("the screen to close") { root?.presentedViewController == nil }
  }

  @Test func anotherFileIsNotMistakenForTheClip() async throws {
    let picked = try await pick()
    let model = ClipsModel(names: ["VID_20260101_000000_00_009.insv"])
    model.open(.success([URL(fileURLWithPath: "/nowhere/photo.jpg")]))
    try await wait("the answer") { !model.opening }
    #expect(model.status.hasPrefix("Could not open the clip. This is not an X5 clip."))
    model.open(.success([picked[0]]))
    try await wait("the first picture") { model.status.hasPrefix("Drag to look around") }
    #expect(model.status.hasSuffix("This is not the clip from the run, which is VID_20260101_000000_00_009.insv."))
    model.close()
  }

  @Test func theSmallPreviewOnItsOwnIsTheClip() async throws {
    let model = ClipsModel(names: [name])
    model.open(.success([try await pick()[1]]))
    try await wait("the first picture") { model.status == "Drag to look around, pinch to zoom." }
    #expect(model.preview == nil)
    model.close()
  }

  @Test func nothingOpensAfterTheScreenIsClosed() async throws {
    let model = ClipsModel(names: [name])
    model.open(.success(try await pick()))
    model.close()
    try await Task.sleep(nanoseconds: 3_000_000_000)
    #expect(model.player == nil && model.results.isEmpty)
  }

  private var root: UIViewController? {
    UIApplication.shared.connectedScenes.compactMap { ($0 as? UIWindowScene)?.windows.first?.rootViewController }.first
  }

  private func wait(_ what: String, seconds: Double = 30, until done: () -> Bool) async throws {
    let end = Date().addingTimeInterval(seconds)
    while !done() {
      try #require(Date() < end, "Waited too long for \(what)")
      try await Task.sleep(nanoseconds: 50_000_000)
    }
  }

  /// Asks the program that started this test for a picture of the whole screen.
  private func shot(_ name: String) async throws {
    guard let folder = ProcessInfo.processInfo.environment["PICTURES"] else { return }
    try await Task.sleep(nanoseconds: 1_000_000_000)
    let wish = URL(fileURLWithPath: folder).appendingPathComponent("\(name).wanted")
    try Data().write(to: wish)
    try await wait("the picture", seconds: 90) { !FileManager.default.fileExists(atPath: wish.path) }
  }

  /// A recording as a download may name it, and its small preview. An ordinary video with two round pictures.
  private func pick() async throws -> [URL] {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("picked", isDirectory: true)
    let files = ["VID_20260102_030405_00_001 (1).insv", "LRV_20260102_030405_01_001.lrv"]
      .map { folder.appendingPathComponent($0) }
    if FileManager.default.fileExists(atPath: files[1].path) { return files }
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    try await draw(files[0], width: 3840)
    try await draw(files[1], width: 960)
    return files
  }

  private func draw(_ target: URL, width: Int) async throws {
    let height = width / 2
    let rate = 5
    let writer = try AVAssetWriter(outputURL: target, fileType: .mp4)
    let input = AVAssetWriterInput(
      mediaType: .video,
      outputSettings: [
        AVVideoCodecKey: AVVideoCodecType.h264, AVVideoWidthKey: width, AVVideoHeightKey: height,
      ])
    let frames = AVAssetWriterInputPixelBufferAdaptor(
      assetWriterInput: input,
      sourcePixelBufferAttributes: [
        kCVPixelBufferPixelFormatTypeKey as String: kCVPixelFormatType_32BGRA,
        kCVPixelBufferWidthKey as String: width, kCVPixelBufferHeightKey as String: height,
      ])
    writer.add(input)
    try #require(writer.startWriting())
    writer.startSession(atSourceTime: .zero)
    for index in 0..<(length * rate) {
      while !input.isReadyForMoreMediaData { try await Task.sleep(nanoseconds: 10_000_000) }
      var made: CVPixelBuffer?
      CVPixelBufferPoolCreatePixelBuffer(nil, try #require(frames.pixelBufferPool), &made)
      let buffer = try #require(made)
      CVPixelBufferLockBaseAddress(buffer, [])
      let context = try #require(
        CGContext(
          data: CVPixelBufferGetBaseAddress(buffer), width: width, height: height, bitsPerComponent: 8,
          bytesPerRow: CVPixelBufferGetBytesPerRow(buffer), space: CGColorSpaceCreateDeviceRGB(),
          bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue))
      context.setFillColor(UIColor.black.cgColor)
      context.fill(CGRect(x: 0, y: 0, width: width, height: height))
      let part = CGFloat(index) / CGFloat(length * rate)
      for lens in 0...1 {
        let circle = CGRect(x: lens * height, y: 0, width: height, height: height)
        context.setFillColor(UIColor(hue: lens == 0 ? 0.45 : 0.1, saturation: 0.5, brightness: 0.8, alpha: 1).cgColor)
        context.fillEllipse(in: circle)
        // A bar that grows shows how far the clip is.
        context.setFillColor(UIColor.white.cgColor)
        context.fill(CGRect(x: circle.minX, y: circle.midY - 20, width: circle.width * part, height: 40))
      }
      CVPixelBufferUnlockBaseAddress(buffer, [])
      try #require(
        frames.append(buffer, withPresentationTime: CMTime(value: CMTimeValue(index), timescale: CMTimeScale(rate))))
    }
    input.markAsFinished()
    writer.endSession(atSourceTime: CMTime(value: CMTimeValue(length), timescale: 1))
    await writer.finishWriting()
    try #require(writer.status == .completed)
  }
}
