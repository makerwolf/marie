import AppKit
import MarieHelperCore
import SwiftUI

struct PanelView: View {
    let model: AppModel
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(MarieEnvironment.allCases, id: \.self) { environment in
                EnvironmentSection(model: model, environment: environment)
                Divider()
            }
            HStack {
                Button(model.texts.settingsMenu) { model.showSettings() }
                Spacer()
                Button(model.texts.quit) { NSApp.terminate(nil) }
            }
        }
        .padding(12)
        .frame(width: 340)
        .onAppear {
            model.openWindow = openWindow
            model.refreshHealth()
        }
    }
}

private struct EnvironmentSection: View {
    let model: AppModel
    let environment: MarieEnvironment

    private var texts: L10n { model.texts }

    var body: some View {
        let problem = model.settings.problem(in: environment)
        let busy = model.isBusy(environment)
        let url = model.settings.urlString(for: environment)

        VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Text(texts.name(environment)).font(.headline)
                Spacer()
                statusLabel(problem: problem, busy: busy)
            }
            if !url.isEmpty {
                Text(url).font(.caption).foregroundStyle(.secondary).textSelection(.enabled)
            }
            if let problem {
                Text(texts.problem(problem)).font(.caption).foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                Button(texts.openSettings) { model.showSettings() }.controlSize(.small)
            }
            HStack(spacing: 6) {
                iconButton(.start, symbol: "play.fill")
                iconButton(.stop, symbol: "stop.fill")
                iconButton(.restart, symbol: "arrow.clockwise")
                Spacer()
                moreMenu(problem: problem)
            }
            .disabled(problem != nil || busy)
            HStack(spacing: 6) {
                if environment == .remoteProduction {
                    textButton(.ship, title: texts.shipShort)
                        .buttonStyle(.borderedProminent)
                        .disabled(!Validation.isRepository(model.settings.expandedRepoPath))
                } else {
                    textButton(.migrate, title: texts.name(.migrate, in: .development))
                }
                textButton(.status)
                textButton(.logs)
            }
            .disabled(problem != nil || busy)
            progress(busy: busy)
        }
    }

    private func statusLabel(problem: PlanError?, busy: Bool) -> some View {
        let (color, word): (Color, String) =
            if busy {
                (.orange, texts.busy)
            } else if problem != nil {
                (Color.secondary.opacity(0.4), texts.notConfigured)
            } else {
                switch model.health[environment] ?? .unknown {
                case .running: (.green, texts.running)
                case .stopped: (.gray, texts.stopped)
                case .unknown: (Color.secondary.opacity(0.4), texts.unknown)
                }
            }
        return HStack(spacing: 4) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(word).font(.caption)
        }
        .accessibilityElement(children: .combine)
    }

    private func iconButton(_ action: MarieAction, symbol: String) -> some View {
        let name = texts.name(action, in: environment)
        return Button {
            model.perform(action, in: environment)
        } label: {
            Image(systemName: symbol).frame(width: 22)
        }
        .help(name)
        .accessibilityLabel("\(name), \(texts.name(environment))")
    }

    private func textButton(_ action: MarieAction, title: String? = nil) -> some View {
        Button(title ?? texts.name(action, in: environment)) {
            model.perform(action, in: environment)
        }
        .controlSize(.small)
        .help(texts.name(action, in: environment))
    }

    private func moreMenu(problem: PlanError?) -> some View {
        Menu {
            ForEach([MarieAction.buildWeb, .update].filter { $0.isAvailable(in: environment) }, id: \.self) { action in
                Button(texts.name(action, in: environment)) { model.perform(action, in: environment) }
            }
            Button(texts.openInBrowser) { model.openInBrowser(environment) }
                .disabled(Validation.webURL(model.settings.urlString(for: environment)) == nil)
        } label: {
            Image(systemName: "ellipsis.circle")
        }
        .menuStyle(.button)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(texts.more)
        .accessibilityLabel("\(texts.more), \(texts.name(environment))")
    }

    @ViewBuilder
    private func progress(busy: Bool) -> some View {
        if let run = model.runs[environment] {
            HStack(spacing: 6) {
                if run.isRunning && !run.follows {
                    ProgressView().controlSize(.small)
                    Text(run.title).font(.caption)
                } else if !run.isRunning, !run.cancelled, let code = run.exitCode, code != 0 {
                    Image(systemName: "exclamationmark.triangle.fill").foregroundStyle(.orange)
                    Text(texts.failed(run.title)).font(.caption)
                }
                Spacer()
                if busy {
                    Button(texts.cancel) { model.stopRun(environment) }.buttonStyle(.link).font(.caption)
                }
                Button(texts.showOutput) { model.showOutput(environment) }.buttonStyle(.link).font(.caption)
            }
        }
    }
}
