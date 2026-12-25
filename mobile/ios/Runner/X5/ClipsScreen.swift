import SwiftUI
import UIKit

/// The clip screen on top of the app. Upright only, so that the controls stay under the picture.
final class ClipsController: UIHostingController<ClipsScreen> {
  let model: ClipsModel

  init(names: [String]) {
    model = ClipsModel(names: names)
    super.init(rootView: ClipsScreen(model: model))
    rootView.close = { [weak self] in
      self?.model.close()
      self?.dismiss(animated: true)
    }
    modalPresentationStyle = .fullScreen
    overrideUserInterfaceStyle = .dark
  }

  @available(*, unavailable)
  required init?(coder: NSCoder) { nil }

  override var supportedInterfaceOrientations: UIInterfaceOrientationMask { .portrait }
}

struct ClipsScreen: View {
  @ObservedObject var model: ClipsModel
  var close: () -> Void = {}
  @State private var picking = false

  private static let green = Color(red: 0x5C / 255, green: 0xC4 / 255, blue: 0xA8 / 255)
  private static let quiet = Color(red: 0xB9 / 255, green: 0xC7 / 255, blue: 0xC2 / 255)
  private static let ground = Color(red: 0x10 / 255, green: 0x16 / 255, blue: 0x14 / 255)

  var body: some View {
    VStack(spacing: 0) {
      ZStack {
        Text("X5 clips").font(.headline)
        HStack {
          Button("Close", action: close).disabled(model.exporting)
          Spacer()
        }
      }
      .frame(height: 44)
      .padding(.horizontal, 16)
      picture
      if model.clip != nil { timeline }
      Text(model.status)
        .font(.subheadline)
        .fixedSize(horizontal: false, vertical: true)
        .frame(maxWidth: .infinity, minHeight: 40, alignment: .topLeading)
        .padding(.horizontal, 16)
        .padding(.vertical, 8)
      controls
      ScrollView {
        Text(model.results.map { "\($0.name): \($0.value)" }.joined(separator: "\n"))
          .font(.footnote)
          .foregroundColor(Self.quiet)
          .textSelection(.enabled)
          .frame(maxWidth: .infinity, alignment: .leading)
          .padding(.horizontal, 16)
      }
      .frame(height: 96)
      Button("Share report") { model.shareReport() }.frame(height: 44)
    }
    .tint(Self.green)
    .background(Self.ground.ignoresSafeArea())
    .fileImporter(isPresented: $picking, allowedContentTypes: [.data], allowsMultipleSelection: true) {
      model.open($0)
    }
    .sheet(item: $model.sharing) { ShareSheet(file: $0.file) }
  }

  private var picture: some View {
    ZStack {
      Color.black
      if let player = model.player { PlayerPicture(picture: player.view).id(ObjectIdentifier(player.view)) }
      if let middle = model.middle {
        Button {
          model.leaveExport()
        } label: {
          Image(uiImage: middle).resizable().scaledToFit()
        }
        .accessibilityLabel(
          "Middle picture of the exported video. \(model.unsaved == nil ? "Look around again" : "Save it somewhere else")"
        )
        .disabled(model.exporting)
      }
    }
    .background(
      GeometryReader { place in
        Color.clear.onAppear { model.size = place.size }.onChange(of: place.size) { model.size = $0 }
      }
    )
    .clipped()
  }

  /// The name stands above its switch, because three names and switches do not fit next to each other.
  private func choice(_ name: String, _ isOn: Binding<Bool>) -> some View {
    VStack(spacing: 4) {
      Text(name).font(.footnote).accessibilityHidden(true)
      Toggle(name, isOn: isOn).labelsHidden()
    }
    .frame(maxWidth: .infinity)
  }

  private var timeline: some View {
    VStack(alignment: .leading, spacing: 0) {
      HStack(spacing: 8) {
        Button {
          model.playOrPause()
        } label: {
          Image(systemName: model.playing ? "pause.fill" : "play.fill").font(.title2).frame(width: 44, height: 44)
        }
        .accessibilityLabel(model.playing ? "Pause" : "Play")
        .disabled(!model.canPlay)
        Slider(
          value: Binding {
            min(model.positionMs, model.lengthMs)
          } set: {
            model.scrub(to: $0)
          },
          in: 0...model.lengthMs, onEditingChanged: model.drag
        )
        .accessibilityLabel("Timeline")
        .accessibilityValue(time)
        .disabled(!model.ready)
        Text(time).font(.footnote.monospacedDigit())
      }
      Text(model.name).font(.footnote).foregroundColor(Self.quiet).padding(.leading, 8)
    }
    .padding(.leading, 8)
    .padding(.trailing, 16)
  }

  private var time: String { "\(clock(model.positionMs)) / \(clock(model.lengthMs))" }

  private var controls: some View {
    VStack(spacing: 4) {
      Button {
        picking = true
      } label: {
        Text("Pick X5 clip").frame(maxWidth: .infinity)
      }
      .buttonStyle(.bordered)
      .disabled(!model.canPick)
      HStack {
        choice("Seam fix", $model.seamFix)
        choice("Steady", $model.steady)
        if model.preview != nil { choice("Use .lrv", $model.usePreview) }
      }
      .frame(height: 56)
      .disabled(!model.canChange)
      HStack {
        Picker("Export size", selection: $model.width) {
          ForEach(model.widths, id: \.self) { Text(model.size($0)).tag($0) }
        }
        .pickerStyle(.menu)
        .frame(maxWidth: .infinity)
        .disabled(!model.canChange)
        Button {
          model.exportOrStop()
        } label: {
          Text(model.exporting ? "Stop export" : "Stitch and export").frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .disabled(!model.canExportOrStop)
      }
    }
    .padding(.horizontal, 16)
    .padding(.bottom, 8)
  }
}

/// Insta360's own view. It draws from its first moment, so it never gets a size of nothing.
private struct PlayerPicture: UIViewRepresentable {
  final class Frame: UIView {
    override func layoutSubviews() {
      super.layoutSubviews()
      if bounds.width > 0, bounds.height > 0 { subviews.first?.frame = bounds }
    }
  }
  let picture: UIView

  func makeUIView(context: Context) -> Frame {
    let frame = Frame()
    frame.addSubview(picture)
    return frame
  }

  func updateUIView(_ frame: Frame, context: Context) {}
}

private struct ShareSheet: UIViewControllerRepresentable {
  let file: URL

  func makeUIViewController(context: Context) -> UIActivityViewController {
    UIActivityViewController(activityItems: [file], applicationActivities: nil)
  }

  func updateUIViewController(_ controller: UIActivityViewController, context: Context) {}
}
