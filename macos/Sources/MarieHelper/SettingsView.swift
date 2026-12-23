import AppKit
import MarieHelperCore
import SwiftUI

struct SettingsView: View {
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

            card(.development) {
                row(texts.repoLabel, $model.settings.repoPath, help: texts.repoHelp) {
                    chooseFolder($model.settings.repoPath)
                }
                row(texts.addressLabel, $model.settings.devURL, help: texts.devURLHelp, prompt: HelperSettings.defaultDevURL)
            }
            card(.localProduction) {
                row(texts.deployDirLabel, $model.settings.prodDeployDir, help: texts.deployDirHelp) {
                    chooseFolder($model.settings.prodDeployDir)
                }
                row(texts.addressLabel, $model.settings.prodURL, help: texts.prodURLHelp, prompt: HelperSettings.defaultProdURL)
                row(texts.projectLabel, $model.settings.prodProject, help: texts.projectHelp, prompt: "marie-app")
                row(texts.envFileLabel, $model.settings.prodEnvFile, help: texts.envFileHelp, prompt: ".env")
            }
            card(.remoteProduction) {
                row(texts.hostLabel, $model.settings.remoteHost, help: texts.hostHelp, prompt: "root@host")
                row(texts.remoteDirLabel, $model.settings.remoteDir, help: texts.remoteDirHelp, prompt: HelperSettings.defaultRemoteDir)
                row(texts.addressLabel, $model.settings.remoteURL, help: texts.remoteURLHelp, prompt: "https://")
            }
        }
        .padding(16)
        .frame(width: 560)
        .background(Theme.bg)
    }

    private func card(_ environment: MarieEnvironment, @ViewBuilder rows: () -> some View) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(texts.name(environment))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text)
            rows()
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous).strokeBorder(Theme.line))
    }

    private func row(
        _ label: String, _ value: Binding<String>, help: String, prompt: String = "", choose: (() -> Void)? = nil
    ) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Text(label)
                .font(.system(size: 12, weight: .medium))
                .foregroundStyle(Theme.text)
                .frame(width: 138, height: 28, alignment: .leading)
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    ThemedField(label: label, text: value, prompt: prompt)
                    if let choose {
                        Button(texts.choose, action: choose).buttonStyle(PanelButtonStyle(kind: .tinted))
                    }
                }
                Text(help)
                    .font(.system(size: 11))
                    .foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
            }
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

/// A text field as MARIE draws it: a quiet frame that turns to the accent colour while it has the focus.
private struct ThemedField: View {
    let label: String
    @Binding var text: String
    let prompt: String
    @FocusState private var focused: Bool

    var body: some View {
        TextField("", text: $text, prompt: prompt.isEmpty ? nil : Text(prompt))
            .textFieldStyle(.plain)
            .font(.system(size: 12))
            .foregroundStyle(Theme.text)
            .autocorrectionDisabled()
            .focused($focused)
            .padding(.horizontal, 8)
            .frame(height: 28)
            .background(Theme.bg, in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: Theme.radius, style: .continuous)
                    .strokeBorder(focused ? Theme.accent : Theme.line, lineWidth: focused ? 2 : 1))
            .accessibilityLabel(label)
    }
}
