import MarieCore
import Observation
import SwiftUI

/// The first installation: a name and an address, checked before it is stored.
@MainActor
@Observable
final class FirstStart {
    enum State: Equatable {
        case idle
        case checking
        case refused(String, maySave: Bool)
    }

    let texts: L10n
    var name = "MARIE"
    var address = "" { didSet { if address != oldValue { state = .idle } } }
    var state = State.idle
    @ObservationIgnored var store: (_ name: String, _ address: Origin) -> Void = { _, _ in }
    @ObservationIgnored var probe: (Origin) async -> ServerProbe = { await HealthCheck.probe($0) }

    init(texts: L10n) { self.texts = texts }

    func connect() async {
        guard state != .checking else { return }
        let typed = address
        let origin: Origin
        do {
            origin = try TypedAddress.origin(typed)
        } catch {
            state = .refused(texts.addressProblem(error), maySave: false)
            return
        }
        state = .checking
        let answer = await probe(origin)
        // Edited meanwhile.
        guard typed == address else { return }
        switch answer {
        case .marie: finish(origin)
        case .notMarie: state = .refused(texts.probeNotMarie, maySave: false)
        case .noAnswer: state = .refused(texts.probeNoAnswer, maySave: true)
        case .untrusted: state = .refused(texts.probeUntrusted, maySave: false)
        }
    }

    func saveAnyway() {
        if let origin = try? TypedAddress.origin(address) { finish(origin) }
    }

    private func finish(_ origin: Origin) {
        state = .idle
        let trimmed = name.trimmingCharacters(in: .whitespacesAndNewlines)
        store(trimmed.isEmpty ? "MARIE" : trimmed, origin)
    }
}

struct FirstStartView: View {
    @Bindable var first: FirstStart

    private var texts: L10n { first.texts }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 10) {
                MarieMark().frame(width: 28, height: 28)
                Text(texts.firstStartTitle).font(.system(size: 17, weight: .semibold)).foregroundStyle(Theme.text)
            }
            Text(texts.firstStartText).font(.system(size: 13)).foregroundStyle(Theme.muted)
            field(texts.nameLabel, $first.name, prompt: "MARIE")
            field(texts.addressLabel, $first.address, prompt: "https://marie.example")
            if case .refused(let reason, _) = first.state {
                Text(reason)
                    .font(.system(size: 12))
                    .foregroundStyle(Theme.danger)
                    .fixedSize(horizontal: false, vertical: true)
            }
            HStack(spacing: 8) {
                if first.state == .checking {
                    ProgressView().controlSize(.small)
                    Text(texts.checking).font(.system(size: 12)).foregroundStyle(Theme.muted)
                }
                Spacer()
                if case .refused(_, maySave: true) = first.state {
                    Button(texts.saveAnyway) { first.saveAnyway() }.buttonStyle(PanelButtonStyle(kind: .tinted))
                }
                Button(texts.connect) { Task { await first.connect() } }
                    .buttonStyle(PanelButtonStyle(kind: .prominent))
                    .keyboardShortcut(.defaultAction)
                    .disabled(first.address.isEmpty || first.state == .checking)
            }
        }
        .padding(20)
        .frame(width: 420)
        .background(Theme.bg)
    }

    private func field(_ label: String, _ value: Binding<String>, prompt: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(.system(size: 12, weight: .medium)).foregroundStyle(Theme.text)
            TextField("", text: value, prompt: Text(prompt))
                .textFieldStyle(.roundedBorder)
                .autocorrectionDisabled()
                .accessibilityLabel(label)
        }
    }
}
