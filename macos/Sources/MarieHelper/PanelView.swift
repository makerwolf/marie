import AppKit
import MarieHelperCore
import SwiftUI

struct PanelView: View {
    let model: AppModel
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            ForEach(MarieEnvironment.allCases, id: \.self) { environment in
                EnvironmentCard(model: model, environment: environment)
            }
        }
        .padding(12)
        .frame(width: 348)
        .background(Theme.bg)
        .onAppear {
            model.openWindow = openWindow
            model.refreshHealth()
        }
    }

    private var header: some View {
        HStack(spacing: 2) {
            MarieMark().frame(width: 18, height: 18).padding(.trailing, 6)
            Text("MARIE")
                .font(.system(size: 12, weight: .semibold))
                .kerning(1.6)
                .foregroundStyle(Theme.text)
            Spacer()
            Button { model.showSettings() } label: { Image(systemName: "gearshape") }
                .buttonStyle(PanelButtonStyle(square: true))
                .help(model.texts.settingsMenu)
                .accessibilityLabel(model.texts.settingsTitle)
            Button { NSApp.terminate(nil) } label: { Image(systemName: "power") }
                .buttonStyle(PanelButtonStyle(square: true))
                .help(model.texts.quit)
                .accessibilityLabel(model.texts.quit)
        }
        .padding(.leading, 2)
    }
}

private struct EnvironmentCard: View {
    let model: AppModel
    let environment: MarieEnvironment

    private var texts: L10n { model.texts }
    private var url: String { model.settings.urlString(for: environment) }
    private var health: HealthState { model.health[environment] ?? .unknown }

    var body: some View {
        let problem = model.settings.problem(in: environment)
        let busy = model.isBusy(environment)

        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(texts.name(environment))
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(Theme.text)
                    if problem == nil, let address { addressLink(address) }
                }
                Spacer()
                status(problem: problem, busy: busy)
            }
            if let problem {
                HStack(alignment: .center, spacing: 8) {
                    Text(texts.problem(problem))
                        .font(.system(size: 11))
                        .foregroundStyle(Theme.muted)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 0)
                    Button(texts.openSettings) { model.showSettings() }
                        .buttonStyle(PanelButtonStyle(kind: .tinted))
                }
            } else {
                actions.disabled(busy)
                progress(busy: busy)
            }
        }
        .padding(12)
        .background(Theme.surface, in: RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous).strokeBorder(Theme.line))
    }

    /// Host and port, without the scheme.
    private var address: String? {
        guard let parsed = Validation.webURL(url), let host = parsed.host() else { return nil }
        return parsed.port.map { "\(host):\($0)" } ?? host
    }

    private func addressLink(_ address: String) -> some View {
        Button { model.openInBrowser(environment) } label: {
            HStack(spacing: 3) {
                Text(address).font(.system(size: 11)).lineLimit(1).truncationMode(.middle)
                Image(systemName: "arrow.up.right").font(.system(size: 8, weight: .semibold))
            }
            .foregroundStyle(Theme.muted)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(texts.openInBrowser)
        .accessibilityLabel("\(texts.openInBrowser), \(texts.name(environment))")
    }

    private func status(problem: PlanError?, busy: Bool) -> StatusPill {
        if busy { return StatusPill(kind: .working, word: texts.busy) }
        if problem != nil { return StatusPill(kind: .idle, word: texts.notConfigured) }
        switch health {
        case .running: return StatusPill(kind: .running, word: texts.running)
        case .stopped: return StatusPill(kind: .stopped, word: texts.stopped)
        case .unknown: return StatusPill(kind: .idle, word: texts.unknown)
        }
    }

    // MARK: Actions

    /// What the installation needs most stands first: start while it is down, stop while it runs.
    private var actions: some View {
        HStack(spacing: 2) {
            if health == .running {
                symbolButton(.stop, symbol: "stop.fill")
            } else {
                symbolButton(.start, symbol: "play.fill")
            }
            symbolButton(.restart, symbol: "arrow.clockwise")
            Rectangle().fill(Theme.line).frame(width: 1, height: 14).padding(.horizontal, 5)
            if environment != .remoteProduction {
                textButton(.migrate, title: texts.name(.migrate, in: .development))
            }
            textButton(.status)
            textButton(.logs)
            Spacer(minLength: 4)
            if environment == .remoteProduction {
                textButton(.ship, kind: .prominent)
                    .disabled(!Validation.isRepository(model.settings.expandedRepoPath))
            }
            moreMenu
        }
    }

    private func symbolButton(_ action: MarieAction, symbol: String) -> some View {
        let name = texts.name(action, in: environment)
        return Button { model.perform(action, in: environment) } label: {
            Image(systemName: symbol).font(.system(size: 11, weight: .semibold))
        }
        .buttonStyle(PanelButtonStyle(square: true))
        .help(name)
        .accessibilityLabel("\(name), \(texts.name(environment))")
    }

    private func textButton(
        _ action: MarieAction, title: String? = nil, kind: PanelButtonStyle.Kind = .quiet
    ) -> some View {
        Button(title ?? texts.name(action, in: environment)) { model.perform(action, in: environment) }
            .buttonStyle(PanelButtonStyle(kind: kind))
            .help(texts.name(action, in: environment))
    }

    /// Everything else, and the one of start and stop the row does not show (the status can be wrong).
    private var moreMenu: some View {
        let hidden: MarieAction = health == .running ? .start : .stop
        return Menu {
            ForEach([hidden, .buildWeb, .update].filter { $0.isAvailable(in: environment) }, id: \.self) { action in
                Button(texts.name(action, in: environment)) { model.perform(action, in: environment) }
            }
            Divider()
            Button(texts.openInBrowser) { model.openInBrowser(environment) }
                .disabled(Validation.webURL(url) == nil)
            Button(texts.showOutput) { model.showOutput(environment) }
        } label: {
            Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.text)
                .frame(width: 28, height: 26)
                .contentShape(Rectangle())
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(texts.more)
        .accessibilityLabel("\(texts.more), \(texts.name(environment))")
    }

    // MARK: Running and failed commands

    @ViewBuilder
    private func progress(busy: Bool) -> some View {
        if let run = model.runs[environment] {
            let failed = !run.isRunning && !run.cancelled && (run.exitCode ?? 0) != 0
            if busy || failed {
                HStack(spacing: 6) {
                    if busy {
                        ProgressView().controlSize(.small).scaleEffect(0.7).frame(width: 12, height: 12)
                        Text(run.title)
                    } else {
                        Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 10))
                        Text(texts.failed(run.title))
                    }
                    Spacer(minLength: 4)
                    if busy { link(texts.cancel) { model.stopRun(environment) } }
                    link(texts.output) { model.showOutput(environment) }
                }
                .font(.system(size: 11, weight: .medium))
                .lineLimit(1)
                .foregroundStyle(failed ? Theme.danger : Theme.muted)
                .padding(.horizontal, 9)
                .frame(height: 26)
                .background(
                    failed ? Theme.dangerSoft : Theme.sunken,
                    in: RoundedRectangle(cornerRadius: Theme.radius, style: .continuous))
            }
        }
    }

    private func link(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action)
            .buttonStyle(.plain)
            .underline()
            .font(.system(size: 11))
    }
}
