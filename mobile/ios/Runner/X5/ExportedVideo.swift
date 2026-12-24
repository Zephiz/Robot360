import AVFoundation
import Photos
import UIKit

/// What the iPhone itself reads back from an exported video, so "finished" means that the video really plays.
struct ExportedVideo {
  let width: Int
  let height: Int
  let middle: UIImage

  static func read(_ file: URL) async throws -> ExportedVideo {
    let video = AVURLAsset(url: file)
    guard let track = try await video.loadTracks(withMediaType: .video).first else {
      throw ClipProblem("It holds no picture.")
    }
    let size = try await track.load(.naturalSize)
    let length = try await video.load(.duration)
    let frames = AVAssetImageGenerator(asset: video)
    frames.maximumSize = CGSize(width: 1920, height: 960)
    let middle = try frames.copyCGImage(at: CMTimeMultiplyByFloat64(length, multiplier: 0.5), actualTime: nil)
    return ExportedVideo(width: Int(size.width), height: Int(size.height), middle: UIImage(cgImage: middle))
  }

  /// Asks for adding to Photos only. The app cannot see what is in there.
  static func mayUsePhotos() async -> Bool {
    let answer = await PHPhotoLibrary.requestAuthorization(for: .addOnly)
    return answer == .authorized || answer == .limited
  }

  static func saveToPhotos(_ file: URL) async throws {
    try await PHPhotoLibrary.shared().performChanges {
      PHAssetCreationRequest.forAsset().addResource(with: .video, fileURL: file, options: nil)
    }
  }
}
