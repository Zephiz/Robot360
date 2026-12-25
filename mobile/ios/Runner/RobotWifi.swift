import Network
import UIKit

/// Checks that the iPhone is on Wi-Fi and lets this app reach the robot, and says when the Wi-Fi drops.
/// It never joins or changes a Wi-Fi network. FieldClient keeps the connections themselves on the Wi-Fi.
final class RobotWifi {
  enum Answer {
    /// The name of the Wi-Fi, such as en0. It is not the same on every iPhone.
    case ready(String)
    case noWifi, notAllowed
  }

  private let onLost: () -> Void
  private var monitor: NWPathMonitor?
  private var probe: NWConnection?
  private var clock: Timer?
  private var pending: ((Answer) -> Void)?

  init(onLost: @escaping () -> Void) {
    self.onLost = onLost
  }

  func use(address: String, port: Int, answer: @escaping (Answer) -> Void) {
    release()
    pending = answer
    #if targetEnvironment(simulator)
      // A simulated iPhone uses the network of the Mac, which can be a cable.
      let monitor = NWPathMonitor()
    #else
      let monitor = NWPathMonitor(requiredInterfaceType: .wifi)
    #endif
    self.monitor = monitor
    var before: Bool?
    monitor.pathUpdateHandler = { [weak self] path in
      guard let self, self.monitor === monitor else { return }
      let now = path.status == .satisfied
      #if targetEnvironment(simulator)
        let name = path.availableInterfaces.first?.name
      #else
        let name = path.availableInterfaces.first { $0.type == .wifi }?.name
      #endif
      switch (before, now) {
      case (nil, true):
        if let name { self.reach(address, port, through: name) } else { self.finish(.noWifi) }
      case (nil, false): self.finish(.noWifi)
      case (true?, false): self.onLost()
      default: break
      }
      before = now
    }
    monitor.start(queue: .main)
  }

  func release() {
    monitor?.cancel()
    monitor = nil
    finish(.noWifi)
  }

  /// The first connection to a local address makes iOS ask whether the app may use the local network.
  /// Connections made by Flutter fail while that question is open, so this one waits for the answer.
  /// It only connects. It sends nothing.
  private func reach(_ address: String, _ port: Int, through wifi: String) {
    guard let port = NWEndpoint.Port(rawValue: UInt16(clamping: port)) else { return finish(.ready(wifi)) }
    let options = NWParameters.tcp
    #if !targetEnvironment(simulator)
      options.requiredInterfaceType = .wifi
    #endif
    let probe = NWConnection(host: NWEndpoint.Host(address), port: port, using: options)
    self.probe = probe
    probe.start(queue: .main)
    var wait = LocalNetworkWait()
    clock = Timer.scheduledTimer(withTimeInterval: LocalNetworkWait.step, repeats: true) { [weak self] _ in
      var over = false
      switch probe.state {
      case .ready, .failed, .cancelled: over = true
      default: break
      }
      let allowed = wait.next(
        over: over,
        blocked: probe.currentPath?.unsatisfiedReason == .localNetworkDenied,
        asking: UIApplication.shared.applicationState != .active)
      if let allowed { self?.finish(allowed ? .ready(wifi) : .notAllowed) }
    }
  }

  private func finish(_ answer: Answer) {
    clock?.invalidate()
    clock = nil
    probe?.cancel()
    probe = nil
    let waiting = pending
    pending = nil
    waiting?(answer)
  }
}

/// Decides when the first connection has waited long enough. iOS reports "not allowed" both while its
/// question is open and after a no. The app is not active while the question is on the screen.
struct LocalNetworkWait {
  static let step = 0.25
  /// How long to wait for a robot that does not answer. The sign-in then says so itself.
  static let noAnswer = 3.0
  /// How long "not allowed" has to last without a question on the screen.
  static let refused = 2.0

  private var waited = 0.0
  private var blockedFor = 0.0

  /// Whether the app may use the local network, or nil to keep waiting.
  mutating func next(over: Bool, blocked: Bool, asking: Bool) -> Bool? {
    if over { return true }
    if blocked {
      blockedFor = asking ? 0 : blockedFor + Self.step
      return blockedFor >= Self.refused ? false : nil
    }
    blockedFor = 0
    waited += Self.step
    return waited >= Self.noAnswer ? true : nil
  }
}
