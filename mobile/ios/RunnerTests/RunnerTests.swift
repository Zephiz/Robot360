import Foundation
import Testing

@testable import Runner

struct LocalNetworkWaitTests {
  /// Repeats one situation for a number of seconds and gives the first answer.
  private func answer(
    _ wait: inout LocalNetworkWait, for seconds: Double, blocked: Bool, asking: Bool = false
  ) -> RobotWifi.Answer? {
    for _ in 0..<Int(seconds / LocalNetworkWait.step) {
      if let answer = wait.next(over: false, blocked: blocked, asking: asking) { return answer }
    }
    return nil
  }

  @Test func aConnectionEndsTheWait() {
    var wait = LocalNetworkWait()
    #expect(wait.next(over: true, blocked: false, asking: false) == .ready)
  }

  @Test func theQuestionMayStayOpenForAnyTime() {
    var wait = LocalNetworkWait()
    #expect(answer(&wait, for: 1, blocked: true) == nil)
    #expect(answer(&wait, for: 120, blocked: true, asking: true) == nil)
    #expect(wait.next(over: true, blocked: false, asking: false) == .ready)
  }

  @Test func aNoIsReported() {
    var wait = LocalNetworkWait()
    #expect(answer(&wait, for: 5, blocked: true, asking: true) == nil)
    #expect(answer(&wait, for: 3, blocked: true) == .notAllowed)
  }

  @Test func aRobotThatDoesNotAnswerIsLeftToTheSignIn() {
    var wait = LocalNetworkWait()
    #expect(answer(&wait, for: 4, blocked: false) == .ready)
  }
}

struct CertificateFileTests {
  private func file(_ size: Int) throws -> URL {
    let url = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
    try Data(repeating: 7, count: size).write(to: url)
    return url
  }

  @Test func aSmallFileIsReadWhole() throws {
    #expect(CertificateFile.read(try file(464))?.count == 464)
    #expect(CertificateFile.read(try file(CertificateFile.most))?.count == CertificateFile.most)
  }

  @Test func aLargeOrMissingFileIsRefused() throws {
    #expect(CertificateFile.read(try file(CertificateFile.most + 1)) == nil)
    #expect(CertificateFile.read(URL(fileURLWithPath: "/nowhere/robot.cer")) == nil)
  }
}
