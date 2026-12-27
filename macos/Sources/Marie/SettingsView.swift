import AppKit
import MarieCore
import SwiftUI

struct SettingsView: View {
    let model: AppModel

    var body: some View {
        ScrollView { SettingsContent(model: model) }
            .frame(minWidth: 560, idealWidth: 560, minHeight: 320, idealHeight: 640)
            .background(Theme.bg)
    }
}

/// Apart from the scroll view, so that `--snapshot` draws it in full.
struct SettingsContent: View {
    @Bindable var model: AppModel

    private var texts: L10n { model.texts }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 9) {
                MarieMark().frame(width: 22, height: 22)
                Text(texts.settingsTitle)
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Theme.text)
            }
            .padding(.leading, 2)
            .padding(.bottom, 4)

            if model.settings.listWasUnreadable { note(texts.listUnreadable).foregroundStyle(Theme.danger) }
            card {
                Toggle(isOn: $model.settings.serverControl) { heading(texts.serverControl) }
                    .toggleStyle(.switch)
                    .disabled(model.anyRunning)
                note(texts.serverControlHelp).foregroundStyle(Theme.muted)
            }
            ForEach(model.settings.installations) { installationCard($0) }
            if model.settings.installations.isEmpty {
                note(texts.noInstallation).foregroundStyle(Theme.muted).padding(.leading, 2)
            }
            Button(texts.addInstallation) { model.addInstallation() }
                .buttonStyle(PanelButtonStyle(kind: .tinted))
            card {
                heading(texts.scanFromPhone)
                field(texts.scanShortcut) { ShortcutField(model: model) }
                note(texts.scanShortcutHelp).foregroundStyle(Theme.muted)
                if model.shortcutTaken { note(texts.scanShortcutTaken).foregroundStyle(Theme.danger) }
            }
            updatesCard
        }
        .padding(16)
        .frame(width: 560)
        .background(Theme.bg)
    }

    private var updatesCard: some View {
        card {
            heading(texts.updatesHeading)
            if let updates = model.updates {
                @Bindable var updates = updates
                Toggle(texts.updatesLook, isOn: $updates.looks).font(.system(size: 12))
                Toggle(texts.updatesInstall, isOn: $updates.installs).font(.system(size: 12)).disabled(!updates.looks)
                note(texts.updatesHelp).foregroundStyle(Theme.muted)
            } else {
                note(texts.updatesOwnBuild).foregroundStyle(Theme.muted)
            }
            note(texts.version(Updates.version)).foregroundStyle(Theme.muted)
        }
    }

    private func installationCard(_ installation: Installation) -> some View {
        let id = installation.id
        let operation = model.settings.serverControl ? installation.operation : nil
        let busy = installation.operation.map { model.runs[$0]?.isRunning == true } ?? false
        return card {
            heading(model.title(installation))
            field(texts.nameLabel) {
                ThemedField(label: texts.nameLabel, text: binding(id, \.name, default: ""), prompt: "")
            }
            row(
                texts.addressLabel, address(of: installation), help: addressHelp(operation), prompt: addressPrompt(operation),
                problem: model.addressProblems[id].map(texts.addressProblem))
            field("") {
                Toggle(texts.markDevelopment, isOn: binding(id, \.isDevelopment, default: false))
                Toggle(texts.standardLabel, isOn: standard(id))
            }
            if model.settings.serverControl {
                field(texts.operationLabel) {
                    Picker(texts.operationLabel, selection: operationBinding(id)) {
                        Text(texts.notOperated).tag(MarieEnvironment?.none)
                        ForEach(free(for: installation), id: \.self) { Text(texts.name($0)).tag(Optional($0)) }
                    }
                    .labelsHidden()
                    .fixedSize()
                    .disabled(busy)
                }
            }
            if let operation { commandFields(operation) }
            Button(texts.removeAsk) { model.confirmRemoval(of: id) }
                .buttonStyle(PanelButtonStyle(kind: .tinted))
                .disabled(busy)
        }
    }

    @ViewBuilder private func commandFields(_ environment: MarieEnvironment) -> some View {
        switch environment {
        case .development:
            repoRow
        case .localProduction:
            row(texts.deployDirLabel, $model.settings.fields.prodDeployDir, help: texts.deployDirHelp) {
                chooseFolder($model.settings.fields.prodDeployDir)
            }
            row(texts.projectLabel, $model.settings.fields.prodProject, help: texts.projectHelp, prompt: "marie-app")
            row(texts.envFileLabel, $model.settings.fields.prodEnvFile, help: texts.envFileHelp, prompt: ".env")
        case .remoteProduction:
            // "Ship" needs the source; without a development installation it is asked for here.
            if model.settings.installation(for: .development) == nil { repoRow }
            row(texts.hostLabel, $model.settings.fields.remoteHost, help: texts.hostHelp, prompt: "root@host")
            row(texts.remoteDirLabel, $model.settings.fields.remoteDir, help: texts.remoteDirHelp,
                prompt: CommandSettings.defaultRemoteDir)
        }
    }

    private var repoRow: some View {
        row(texts.repoLabel, $model.settings.fields.repoPath, help: texts.repoHelp) {
            chooseFolder($model.settings.fields.repoPath)
        }
    }

    // MARK: Bindings, by identifier: an entry can be removed while its card is still drawn

    private func binding<Value>(
        _ id: UUID, _ path: WritableKeyPath<Installation, Value>, default fallback: Value
    ) -> Binding<Value> {
        Binding(
            get: { model.settings[id]?[keyPath: path] ?? fallback },
            set: { value in
                guard var installation = model.settings[id] else { return }
                installation[keyPath: path] = value
                model.settings[id] = installation
            })
    }

    private func address(of installation: Installation) -> Binding<String> {
        let id = installation.id
        return Binding(
            get: { model.addressDrafts[id] ?? model.settings[id]?.address ?? "" },
            set: { model.addressDrafts[id] = $0 })
    }

    private func operationBinding(_ id: UUID) -> Binding<MarieEnvironment?> {
        Binding(
            get: { model.settings[id]?.operation },
            set: { operation in
                guard var installation = model.settings[id] else { return }
                installation.operation = operation
                if operation == .development { installation.isDevelopment = true }
                model.settings[id] = installation
                model.refreshHealth()
            })
    }

    private func standard(_ id: UUID) -> Binding<Bool> {
        Binding(
            get: { model.settings.standard?.id == id },
            set: { model.settings.standardID = $0 ? id : nil })
    }

    private func free(for installation: Installation) -> [MarieEnvironment] {
        MarieEnvironment.allCases.filter {
            model.settings.installation(for: $0).map { $0.id == installation.id } ?? true
        }
    }

    private func addressHelp(_ operation: MarieEnvironment?) -> String {
        switch operation {
        case .development: texts.devURLHelp
        case .localProduction: texts.prodURLHelp
        case .remoteProduction, nil: texts.addressHelp
        }
    }

    private func addressPrompt(_ operation: MarieEnvironment?) -> String {
        switch operation {
        case .development: CommandSettings.defaultDevURL
        case .localProduction: CommandSettings.defaultProdURL
        case .remoteProduction, nil: "https://marie.example"
        }
    }

    // MARK: Parts

    private func heading(_ text: String) -> some View {
        Text(text).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
    }

    private func note(_ text: String) -> some View {
        Text(text).font(.system(size: 11)).fixedSize(horizontal: false, vertical: true)
    }

    private func card(@ViewBuilder content: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12, content: content)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous).strokeBorder(Theme.line))
    }

    private func field(_ label: String, @ViewBuilder content: () -> some View) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.text)
                .frame(width: 138, height: label.isEmpty ? nil : 28, alignment: .leading)
            VStack(alignment: .leading, spacing: 4, content: content)
                .font(.system(size: 12))
            Spacer(minLength: 0)
        }
    }

    private func row(
        _ label: String, _ value: Binding<String>, help: String, prompt: String = "", problem: String? = nil,
        choose: (() -> Void)? = nil
    ) -> some View {
        field(label) {
            HStack(spacing: 6) {
                ThemedField(label: label, text: value, prompt: prompt, commit: { model.commitAddresses() })
                if let choose {
                    Button(texts.choose, action: choose).buttonStyle(PanelButtonStyle(kind: .tinted))
                }
            }
            if let problem { note(problem).foregroundStyle(Theme.danger) }
            note(help).foregroundStyle(Theme.muted)
        }
    }

    private func chooseFolder(_ value: Binding<String>) {
        let panel = NSOpenPanel()
        panel.canChooseDirectories = true
        panel.canChooseFiles = false
        panel.allowsMultipleSelection = false
        NSApp.activate(ignoringOtherApps: true)
        if panel.runModal() == .OK, let url = panel.url { value.wrappedValue = url.path }
    }
}

/// Shows the shortcut and takes a new one: the next keys pressed in this window. Escape keeps the old one.
private struct ShortcutField: View {
    let model: AppModel
    @State private var monitor: Any?

    var body: some View {
        let texts = model.texts
        HStack(spacing: 6) {
            Button(monitor != nil ? texts.scanShortcutPress : model.settings.scanShortcut?.label ?? texts.scanShortcutChoose) {
                if monitor == nil { listen() } else { stop() }
            }
            .buttonStyle(PanelButtonStyle(kind: .tinted))
            .accessibilityLabel("\(texts.scanShortcut), \(model.settings.scanShortcut?.label ?? texts.scanShortcutChoose)")
            if monitor == nil, model.settings.scanShortcut != nil {
                Button { model.settings.scanShortcut = nil } label: { Image(systemName: "xmark") }
                    .buttonStyle(PanelButtonStyle(square: true))
                    .help(texts.scanShortcutRemove)
                    .accessibilityLabel(texts.scanShortcutRemove)
            }
        }
        .padding(.leading, -9)
        .onDisappear(perform: stop)
        .onReceive(NotificationCenter.default.publisher(for: NSWindow.didResignKeyNotification)) { _ in stop() }
    }

    private func listen() {
        model.pauseShortcut(true)
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            MainActor.assumeIsolated { taken(event) } ? nil : event
        }
    }

    /// False for a key that is not ours: one that makes no shortcut goes on to the window, as Tab does.
    private func taken(_ event: NSEvent) -> Bool {
        if event.keyCode == 53 {
            stop()
            return true
        }
        let pairs: [(NSEvent.ModifierFlags, Shortcut.Modifiers)] = [
            (.control, .control), (.option, .option), (.shift, .shift), (.command, .command),
        ]
        let modifiers = Shortcut.Modifiers(pairs.filter { event.modifierFlags.contains($0.0) }.map(\.1))
        guard let shortcut = Shortcut(
            keyCode: UInt32(event.keyCode), modifiers: modifiers, characters: event.characters(byApplyingModifiers: []) ?? "")
        else { return false }
        model.settings.scanShortcut = shortcut
        stop()
        return true
    }

    private func stop() {
        guard let monitor else { return }
        NSEvent.removeMonitor(monitor)
        self.monitor = nil
        model.pauseShortcut(false)
    }
}

/// A text field as MARIE draws it: a quiet frame that turns to the accent colour while it has the focus.
private struct ThemedField: View {
    let label: String
    @Binding var text: String
    let prompt: String
    var commit: () -> Void = {}
    @FocusState private var focused: Bool

    var body: some View {
        TextField("", text: $text, prompt: prompt.isEmpty ? nil : Text(prompt))
            .textFieldStyle(.plain)
            .font(.system(size: 12))
            .foregroundStyle(Theme.text)
            .autocorrectionDisabled()
            .focused($focused)
            .onSubmit(commit)
            .onChange(of: focused) { if !focused { commit() } }
            .padding(.horizontal, 8)
            .frame(height: 28)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                    .strokeBorder(focused ? Theme.accent : Theme.line, lineWidth: focused ? 2 : 1))
            .accessibilityLabel(label)
    }
}
