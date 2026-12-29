import MobileCore
import PhotosUI
import SwiftUI

extension View {
    /// Everything the way of a receipt shows over a screen: scanner, pages, photos, errors.
    public func scanFlow(_ flow: ScanFlow) -> some View { modifier(ScanFlowScreens(flow: flow)) }
}

private struct ScanFlowScreens: ViewModifier {
    @Bindable var flow: ScanFlow

    func body(content: Content) -> some View {
        // Over the pages a cover of its own takes photos and alerts, else the screen below.
        let covered = flow.step != nil
        content
            .modifier(Dialogs(flow: flow, isActive: !covered))
            .fullScreenCover(isPresented: Binding(get: { covered }, set: { if !$0 { flow.step = nil } })) {
                Group {
                    switch flow.step {
                    case .scanner: DocumentScanner(done: flow.scanned).ignoresSafeArea()
                    case .review: ReviewView(flow: flow)
                    case nil: Theme.bg
                    }
                }
                .modifier(Dialogs(flow: flow, isActive: covered))
            }
    }
}

private struct Dialogs: ViewModifier {
    @Bindable var flow: ScanFlow
    let isActive: Bool
    @State private var picked: [PhotosPickerItem] = []
    @Environment(\.openURL) private var openURL

    private let texts = Texts.current

    func body(content: Content) -> some View {
        content
            .photosPicker(
                isPresented: Binding(get: { isActive && flow.choosesPhotos }, set: { if isActive { flow.choosesPhotos = $0 } }),
                selection: $picked, maxSelectionCount: 20, selectionBehavior: .ordered, matching: .images)
            .onChange(of: picked) { _, items in
                flow.picked(items)
                picked = []
            }
            .alert(
                flow.alert.map(texts.title) ?? "",
                isPresented: Binding(get: { isActive && flow.alert != nil }, set: { if isActive, !$0 { flow.alert = nil } }),
                presenting: flow.alert
            ) { alert in
                if alert == .noCamera {
                    Button(texts.openSettings) { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                    Button(texts.cancel, role: .cancel) {}
                } else {
                    Button(texts.ok) {}
                }
            } message: { Text(texts.text($0)) }
    }
}

/// The two ways to a receipt, for the first screen.
public struct ScanButtons: View {
    let flow: ScanFlow
    private let texts = Texts.current

    public init(flow: ScanFlow) { self.flow = flow }

    public var body: some View {
        VStack(spacing: 12) {
            if DocumentScanner.isAvailable {
                Button { flow.scan() } label: { Label(texts.scanReceipt, systemImage: "doc.viewfinder") }
                    .buttonStyle(ProminentButtonStyle())
                Button { flow.choosesPhotos = true } label: { Label(texts.choosePhotos, systemImage: "photo.on.rectangle") }
                    .buttonStyle(SecondaryButtonStyle())
            } else {
                Button { flow.choosesPhotos = true } label: { Label(texts.choosePhotos, systemImage: "photo.on.rectangle") }
                    .buttonStyle(ProminentButtonStyle())
                Text(texts.noScanner).font(.footnote).foregroundStyle(Theme.muted)
            }
        }
        .disabled(flow.isWorking)
    }
}

/// A receipt on its way, with what the person can do about it.
public struct SentRow: View {
    let entry: Sender.Entry
    let sender: Sender
    let host: String
    let signIn: () -> Void
    let open: (String) -> Void
    @State private var asksToDiscard = false

    private let texts = Texts.current

    public init(entry: Sender.Entry, sender: Sender, host: String, signIn: @escaping () -> Void, open: @escaping (String) -> Void) {
        self.entry = entry
        self.sender = sender
        self.host = host
        self.signIn = signIn
        self.open = open
    }

    public var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                symbol.frame(width: 22)
                VStack(alignment: .leading, spacing: 2) {
                    Text(entry.name.isEmpty ? texts.receipt : (entry.name as NSString).deletingPathExtension).font(.body)
                    Text(texts.text(entry.state, host)).font(.subheadline).foregroundStyle(Theme.muted)
                }
            }
            .accessibilityElement(children: .combine)
            actions
        }
        .padding(.vertical, 4)
        .confirmationDialog(texts.discardOnlyCopy, isPresented: $asksToDiscard, titleVisibility: .visible) {
            Button(texts.discardScan, role: .destructive) { sender.discard(entry.id) }
        }
    }

    @ViewBuilder private var symbol: some View {
        switch entry.state {
        case .sending: ProgressView()
        case .waits: Image(systemName: "clock").foregroundStyle(Theme.warn)
        case .refused: Image(systemName: "exclamationmark.triangle").foregroundStyle(Theme.danger)
        case .stored: Image(systemName: "checkmark.circle").foregroundStyle(Theme.ok)
        }
    }

    @ViewBuilder private var actions: some View {
        HStack(spacing: 18) {
            switch entry.state {
            case .sending: EmptyView()
            case .stored(let receipt, _): Button(texts.openReceipt) { open(receipt) }
            case .waits(.signedOut): Button(texts.signIn, action: signIn)
            case .waits(.installationGone): Button(texts.sendTo(host)) { sender.sendHere(entry.id) }
            case .waits, .refused: Button(texts.retry) { sender.tryAgain(entry.id) }
            }
            if let file = entry.file, entry.state != .sending {
                ShareLink(item: file) { Text(texts.share) }
                Button(texts.discard, role: .destructive) { asksToDiscard = true }
            }
        }
        .font(.subheadline.weight(.medium))
        .buttonStyle(.borderless)
        .padding(.leading, 32)
    }
}
