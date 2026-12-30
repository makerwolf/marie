import MobileCore
import SwiftUI

/// Tell, read, correct, send.
public struct TellView: View {
    @Bindable var flow: TellFlow
    @Bindable private var draft: ProjectDraft
    let signIn: () -> Void
    let showAll: () -> Void

    @State private var asksToClear = false
    @FocusState private var isTyping: Bool
    @Environment(\.scenePhase) private var phase
    @Environment(\.openURL) private var openURL
    private let texts = Texts.current

    public init(flow: TellFlow, signIn: @escaping () -> Void, showAll: @escaping () -> Void) {
        self.flow = flow
        draft = flow.draft
        self.signIn = signIn
        self.showAll = showAll
    }

    private var isQuiet: Bool { flow.phase == .quiet }

    public var body: some View {
        ScrollViewReader { scroll in
            Form {
                Section {
                    if isQuiet { field } else { heard }
                } header: {
                    Text(texts.project)
                } footer: {
                    if draft.excess > 0 {
                        Text(texts.tooLong(draft.excess)).foregroundStyle(Theme.danger)
                    } else if isQuiet, !draft.isEmpty {
                        Text(texts.projectHint)
                    }
                }
                if flow.canListen == false {
                    Section { Label(texts.useKeyboard, systemImage: "keyboard").font(.subheadline).foregroundStyle(Theme.muted) }
                } else {
                    Section {
                        listenButton.listRowInsets(EdgeInsets()).listRowBackground(Color.clear)
                    } footer: {
                        Text(texts.staysHere)
                    }
                    .id(Self.button)
                }
                if isQuiet {
                    if !draft.isEmpty { sending }
                    Section {
                        Button { showAll() } label: { Label(texts.yourCalculations, systemImage: "list.bullet.rectangle") }
                    }
                }
            }
            // The words grow above the button; it stays in reach.
            .onChange(of: flow.hearing) { scroll.scrollTo(Self.button, anchor: .bottom) }
        }
        .listSectionSpacing(.compact)
        .scrollDismissesKeyboard(.interactively)
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle(texts.tellProject)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if isQuiet, !(draft.text.isEmpty && draft.title.isEmpty) {
                ToolbarItem(placement: .primaryAction) {
                    Button(texts.clearText, systemImage: "trash") { asksToClear = true }.disabled(flow.isSending)
                }
            }
            ToolbarItemGroup(placement: .keyboard) {
                Spacer()
                Button(texts.done) { isTyping = false }
            }
        }
        .confirmationDialog(texts.clearTextAsk, isPresented: $asksToClear, titleVisibility: .visible) {
            Button(texts.clearText, role: .destructive) { draft.clear() }
        }
        .modifier(Alerts(flow: flow, openSettings: { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }))
        .task { await flow.appeared() }
        .onChange(of: phase) { _, phase in
            switch phase {
            // iOS takes the microphone from an app that is not seen.
            case .background: Task { await flow.stop() }
            // The setting may be another one by now.
            case .active: Task { await flow.loadSetting() }
            default: break
            }
        }
        .onChange(of: isQuiet) { _, isQuiet in UIApplication.shared.isIdleTimerDisabled = !isQuiet }
        .onDisappear {
            UIApplication.shared.isIdleTimerDisabled = false
            Task { await flow.stop() }
        }
    }

    private static let button = "listen"

    private var field: some View {
        TextField(texts.project, text: $draft.text, prompt: Text(texts.projectExample), axis: .vertical)
            .lineLimit(5...)
            .focused($isTyping)
            .disabled(flow.isSending)
    }

    /// While it listens: what is settled, and paler what may still change.
    private var heard: some View {
        let gap = draft.text.isEmpty || flow.hearing.isEmpty ? "" : " "
        return Text("\(Text(draft.text))\(Text(gap + flow.hearing.trimmingCharacters(in: .whitespaces)).foregroundStyle(Theme.muted))")
            .frame(maxWidth: .infinity, minHeight: 110, alignment: .topLeading)
    }

    @ViewBuilder private var listenButton: some View {
        switch flow.phase {
        case .quiet:
            let label = Label(draft.isEmpty ? texts.tell : texts.tellMore, systemImage: "mic.fill")
            let listen = {
                isTyping = false
                flow.listen()
            }
            Group {
                if draft.isEmpty {
                    Button(action: listen) { label }.buttonStyle(ProminentButtonStyle())
                } else {
                    Button(action: listen) { label }.buttonStyle(SecondaryButtonStyle())
                }
            }
            .disabled(flow.isSending)
        case .listening:
            VStack(spacing: 12) {
                Label(texts.listening, systemImage: "waveform")
                    .symbolEffect(.variableColor.iterative)
                    .foregroundStyle(Theme.accent)
                Button { Task { await flow.stop() } } label: { Label(texts.done, systemImage: "stop.fill") }.buttonStyle(ProminentButtonStyle())
            }
        case .preparing, .finishing: waiting(texts.preparing)
        case .downloading:
            VStack(spacing: 12) {
                waiting(texts.downloading)
                Button(texts.cancel) { Task { await flow.stop() } }.buttonStyle(SecondaryButtonStyle())
            }
        }
    }

    private func waiting(_ text: String) -> some View {
        HStack(spacing: 10) {
            ProgressView()
            Text(text).foregroundStyle(Theme.muted)
        }
        .frame(maxWidth: .infinity, minHeight: 52)
    }

    @ViewBuilder private var sending: some View {
        Section { TextField(texts.title, text: $draft.title).disabled(flow.isSending) }
        Section {
            if let problem = flow.problem {
                VStack(alignment: .leading, spacing: 10) {
                    Label(texts.text(problem, host: flow.host), systemImage: "exclamationmark.triangle").foregroundStyle(Theme.danger)
                    if problem == .signedOut {
                        Button(texts.signIn, action: signIn)
                    } else if flow.setting == nil {
                        Button(texts.retry) { Task { await flow.loadSetting() } }
                    }
                }
                .font(.subheadline)
                .buttonStyle(.borderless)
            }
            if let setting = flow.setting {
                VStack(alignment: .leading, spacing: 6) {
                    if let reason = setting.notAsked {
                        Text(texts.notAsked(reason))
                    } else {
                        Text(texts.whereItGoes(setting)).foregroundStyle(setting.publicHost ? Theme.warn : Theme.text)
                        Text(texts.whatItSees(setting)).foregroundStyle(Theme.muted)
                        if let measured = texts.measured(setting) { Text(measured).foregroundStyle(Theme.muted) }
                    }
                }
                .font(.subheadline)
            }
        }
        Section {
            Button { Task { await flow.send() } } label: {
                if flow.isSending {
                    ProgressView().tint(Theme.onAccent)
                } else {
                    Text(flow.setting?.notAsked == nil ? texts.calculate : texts.createByHand)
                }
            }
            .buttonStyle(ProminentButtonStyle())
            .disabled(!flow.canSend)
            .listRowInsets(EdgeInsets())
            .listRowBackground(Color.clear)
        }
    }
}

private struct Alerts: ViewModifier {
    @Bindable var flow: TellFlow
    let openSettings: () -> Void
    private let texts = Texts.current

    func body(content: Content) -> some View {
        content.alert(
            flow.alert.map(texts.title) ?? "", isPresented: Binding(get: { flow.alert != nil }, set: { if !$0 { flow.alert = nil } }),
            presenting: flow.alert
        ) { alert in
            switch alert {
            case .mayDownload:
                Button(texts.load) { flow.listen(mayDownload: true) }
                Button(texts.cancel, role: .cancel) {}
            case .noMicrophone:
                Button(texts.openSettings, action: openSettings)
                Button(texts.cancel, role: .cancel) {}
            default: Button(texts.ok) {}
            }
        } message: { Text(texts.text($0)) }
    }
}
