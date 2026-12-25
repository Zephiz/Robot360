import Flutter
import UIKit
import UniformTypeIdentifiers

/// The few things the app needs from the iPhone itself. Android answers the same calls in MainActivity.kt.
final class RobotDevice: NSObject, FlutterPlugin, UIDocumentPickerDelegate {
  private let registrar: FlutterPluginRegistrar
  private let wifi: RobotWifi
  private var picking: FlutterResult?

  static func register(with registrar: FlutterPluginRegistrar) {
    let channel = FlutterMethodChannel(name: "robot360/device", binaryMessenger: registrar.messenger())
    let wifi = RobotWifi { channel.invokeMethod("wifiLost", arguments: nil) }
    registrar.addMethodCallDelegate(RobotDevice(registrar, wifi), channel: channel)
  }

  private init(_ registrar: FlutterPluginRegistrar, _ wifi: RobotWifi) {
    self.registrar = registrar
    self.wifi = wifi
  }

  func handle(_ call: FlutterMethodCall, result: @escaping FlutterResult) {
    switch call.method {
    case "useWifi":
      let robot = call.arguments as? [String: Any]
      guard let address = robot?["address"] as? String, let port = robot?["port"] as? Int else {
        return result(FlutterError(code: "no_address", message: "The robot’s address is missing.", details: nil))
      }
      wifi.use(address: address, port: port) { answer in
        switch answer {
        case .ready(let name): result(name)
        case .noWifi: result(false)
        case .notAllowed:
          result(
            FlutterError(
              code: "local_network",
              message: "The iPhone does not let this app reach the robot. Open Settings > Privacy & Security > "
                + "Local Network, turn on Robot360 Field and sign in again. If it is already on, restart the iPhone.",
              details: nil))
        }
      }
    case "releaseWifi":
      wifi.release()
      result(nil)
    case "pickCertificate":
      pickCertificate(result)
    case "canOpenClips":
      result(X5Kit.isInside)
    case "openClips":
      let names = (call.arguments as? [String: Any])?["names"] as? [String] ?? []
      registrar.viewController?.present(ClipsController(names: names), animated: true)
      result(nil)
    default:
      result(FlutterMethodNotImplemented)
    }
  }

  private func pickCertificate(_ result: @escaping FlutterResult) {
    picking?(nil)
    picking = nil
    guard let screen = registrar.viewController else {
      return result(FlutterError(code: "no_picker", message: "The file picker could not open.", details: nil))
    }
    picking = result
    // As a copy, so a file in iCloud or Google Drive is downloaded first.
    let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.data], asCopy: true)
    picker.delegate = self
    screen.present(picker, animated: true)
  }

  func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
    let result = picking
    picking = nil
    guard let copy = urls.first else { result?(nil); return }
    if let bytes = CertificateFile.read(copy) {
      result?(FlutterStandardTypedData(bytes: bytes))
    } else {
      result?(FlutterError(code: "not_certificate", message: "That file is not a certificate.", details: nil))
    }
    try? FileManager.default.removeItem(at: copy)
  }

  func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
    picking?(nil)
    picking = nil
  }
}

enum CertificateFile {
  /// A certificate is a few kilobytes. Anything larger is the wrong file.
  static let most = 64 * 1024

  static func read(_ url: URL) -> Data? {
    guard let file = try? FileHandle(forReadingFrom: url) else { return nil }
    defer { try? file.close() }
    guard let bytes = try? file.read(upToCount: most + 1), bytes.count <= most else { return nil }
    return bytes
  }
}
