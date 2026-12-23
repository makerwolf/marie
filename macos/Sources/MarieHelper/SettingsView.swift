import AppKit
import MarieHelperCore
import SwiftUI

struct SettingsView: View {
    @Bindable var model: AppModel

    private var texts: L10n { model.texts }

    var body: some View {
        Form {
            Section(texts.name(MarieEnvironment.development)) {
                field(texts.repoLabel, $model.settings.repoPath, help: texts.repoHelp) { chooseFolder($model.settings.repoPath) }
                field("URL", $model.settings.devURL, help: texts.devURLHelp, prompt: HelperSettings.defaultDevURL)
            }
            Section(texts.name(MarieEnvironment.localProduction)) {
                field(texts.deployDirLabel, $model.settings.prodDeployDir, help: texts.deployDirHelp) {
                    chooseFolder($model.settings.prodDeployDir)
                }
                field("URL", $model.settings.prodURL, help: texts.prodURLHelp, prompt: HelperSettings.defaultProdURL)
                field(texts.projectLabel, $model.settings.prodProject, help: texts.projectHelp)
                field(texts.envFileLabel, $model.settings.prodEnvFile, help: texts.envFileHelp)
            }
            Section(texts.name(MarieEnvironment.remoteProduction)) {
                field(texts.hostLabel, $model.settings.remoteHost, help: texts.hostHelp, prompt: "root@host")
                field(texts.remoteDirLabel, $model.settings.remoteDir, help: texts.remoteDirHelp, prompt: HelperSettings.defaultRemoteDir)
                field("URL", $model.settings.remoteURL, help: texts.remoteURLHelp, prompt: "https://")
            }
        }
        .formStyle(.grouped)
        .frame(width: 560, height: 640)
    }

    private func field(
        _ label: String, _ value: Binding<String>, help: String, prompt: String = "", choose: (() -> Void)? = nil
    ) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack {
                TextField(label, text: value, prompt: Text(prompt))
                    .autocorrectionDisabled()
                if let choose {
                    Button(texts.choose, action: choose)
                }
            }
            Text(help).font(.caption).foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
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
