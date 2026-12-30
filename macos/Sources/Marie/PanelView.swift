import AppKit
import MarieCore
import SwiftUI

struct PanelView: View {
    let model: AppModel

    var body: some View {
        let operated = model.settings.operated
        let others = model.settings.installations.filter { installation in !operated.contains { $0.id == installation.id } }
        VStack(alignment: .leading, spacing: 8) {
            header
            if let updates = model.updates, updates.ready ?? updates.found != nil { UpdateCard(model: model, updates: updates) }
            if let handover = model.handover, !handover.entries.isEmpty { HandoverCard(model: model, handover: handover) }
            ForEach(operated) { installation in
                if let environment = installation.operation {
                    EnvironmentCard(model: model, installation: installation, environment: environment)
                }
            }
            ForEach(others) { InstallationRow(model: model, installation: $0) }
            if model.settings.installations.isEmpty { empty }
        }
        .padding(12)
        .frame(width: 348)
        .background(Theme.bg)
    }

    private var empty: some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(model.texts.noInstallation)
                .font(.system(size: 12))
                .foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button(model.texts.openSettings) { model.showSettings() }
                .buttonStyle(PanelButtonStyle(kind: .prominent))
        }
        .panelCard()
    }

    private var header: some View {
        HStack(spacing: 2) {
            MarieMark().frame(width: 18, height: 18).padding(.trailing, 6)
            Text("MARIE")
                .font(.system(size: 12, weight: .semibold))
                .kerning(1.6)
                .foregroundStyle(Theme.text)
            Spacer()
            Button { model.scanFromPanel() } label: { Image(systemName: "doc.viewfinder") }
                .buttonStyle(PanelButtonStyle(square: true))
                .help(model.texts.scanFromPhone)
                .accessibilityLabel(model.texts.scanFromPhone)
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

/// A version that is loaded or can be: said here, because the app opens no window by itself for it.
private struct UpdateCard: View {
    let model: AppModel
    let updates: Updates

    var body: some View {
        let texts = model.texts
        VStack(alignment: .leading, spacing: 8) {
            Text(texts.updateTitle(updates.ready ?? updates.found ?? ""))
                .font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
            Text(updates.ready == nil ? texts.updateFound : model.anyBusy ? texts.updateWaits : texts.updateReady)
                .font(.system(size: 11)).foregroundStyle(Theme.muted)
                .fixedSize(horizontal: false, vertical: true)
            Button(updates.ready == nil ? texts.showUpdate : texts.restartNow) { model.checkForUpdates() }
                .buttonStyle(PanelButtonStyle(kind: .tinted))
                .disabled(updates.ready != nil && model.anyBusy)
                // The words stand below the text, not the edge of the button.
                .padding(.leading, -9)
        }
        .panelCard()
    }
}

/// What was shared with MARIE: on its way, waiting, not taken, or arrived.
private struct HandoverCard: View {
    let model: AppModel
    let handover: Handover

    private var texts: L10n { model.texts }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(texts.handoverTitle).font(.system(size: 13, weight: .semibold)).foregroundStyle(Theme.text)
                .accessibilityAddTraits(.isHeader)
            // Many at once would push the installations off the screen.
            ForEach(handover.entries.prefix(5)) { row($0) }
            if handover.entries.count > 5 {
                Text("+ \(handover.entries.count - 5)").font(.system(size: 11)).foregroundStyle(Theme.muted)
            }
        }
        .panelCard()
    }

    private func row(_ entry: Handover.Entry) -> some View {
        let name = entry.name.isEmpty ? texts.unnamedFile : entry.name
        let (symbol, color): (String, Color) = switch entry.state {
        case .sending: ("arrow.up.circle", Theme.muted)
        case .waits: ("clock", Theme.warn)
        case .refused: ("exclamationmark.triangle.fill", Theme.danger)
        case .stored: ("checkmark.circle.fill", Theme.ok)
        }
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: symbol).font(.system(size: 12)).foregroundStyle(color).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 3) {
                Text(name).font(.system(size: 12)).foregroundStyle(Theme.text).lineLimit(1).truncationMode(.middle)
                Text(handover.text(of: entry)).font(.system(size: 11)).foregroundStyle(Theme.muted)
                    .fixedSize(horizontal: false, vertical: true)
                actions(entry)
            }
            Spacer(minLength: 0)
            if case .stored = entry.state {
                Button { handover.discard(entry.id) } label: { Image(systemName: "xmark") }
                    .buttonStyle(PanelButtonStyle(square: true))
                    .accessibilityLabel("\(texts.close), \(name)")
            }
        }
    }

    @ViewBuilder
    private func actions(_ entry: Handover.Entry) -> some View {
        HStack(spacing: 6) {
            switch entry.state {
            case .sending: EmptyView()
            case .waits(let reason):
                if reason == .noInstallation || reason == .installationGone {
                    tinted(texts.openSettings) { model.showSettings() }
                } else if reason == .signedOut, let id = entry.installation, let installation = model.settings[id] {
                    tinted(texts.signIn) { model.openWindow(installation) }
                }
                discard(entry)
            case .refused:
                if entry.hasFile { tinted(texts.retry) { handover.retry(entry.id) } }
                discard(entry)
                if entry.hasFile {
                    Button { model.closePanel(); handover.showInFinder(entry.id) } label: { Image(systemName: "folder") }
                        .buttonStyle(PanelButtonStyle(square: true))
                        .help(texts.showInFinder)
                        .accessibilityLabel("\(texts.showInFinder), \(entry.name)")
                }
            case .stored(let receipt, _):
                if let id = entry.installation { tinted(texts.openReceipt) { model.openReceipt(receipt, in: id) } }
            }
        }
        // The words stand below the name, not the edge of the button.
        .padding(.leading, -9)
    }

    private func tinted(_ title: String, action: @escaping () -> Void) -> some View {
        Button(title, action: action).buttonStyle(PanelButtonStyle(kind: .tinted))
    }

    private func discard(_ entry: Handover.Entry) -> some View {
        Button(texts.discardCopy) { handover.discard(entry.id) }.buttonStyle(PanelButtonStyle(kind: .quiet))
    }
}

extension View {
    fileprivate func panelCard(chosen: Bool = false) -> some View {
        let shape = RoundedRectangle(cornerRadius: Theme.radiusLarge, style: .continuous)
        return frame(maxWidth: .infinity, alignment: .leading)
            .padding(12)
            .background(Theme.surface, in: shape)
            .overlay(shape.strokeBorder(chosen ? Theme.accent : Theme.line, lineWidth: chosen ? 2 : 1))
    }
}

/// An installation's name, marked if it is the development, and its address as a link.
private struct InstallationHeading: View {
    let model: AppModel
    let installation: Installation
    var showsAddress = true
    /// In the area "Server", where the name picks the card.
    var area: ServerArea?
    var isChosen = false

    var body: some View {
        VStack(alignment: .leading, spacing: 2) {
            if let area, let environment = installation.operation {
                Button { area.pick(environment) } label: { name.contentShape(Rectangle()) }
                    .buttonStyle(.plain)
                    .accessibilityHint(model.texts.showOutput)
                    .accessibilityAddTraits(isChosen ? .isSelected : [])
            } else {
                name
            }
            if showsAddress, let address { addressLink(address) }
        }
    }

    private var name: some View {
        HStack(spacing: 6) {
            Text(model.title(installation))
                .font(.system(size: 13, weight: .semibold))
                .foregroundStyle(Theme.text)
                .lineLimit(1)
            if installation.isDevelopment && model.title(installation) != model.texts.development {
                Text(model.texts.development)
                    .font(.system(size: 10, weight: .medium))
                    .foregroundStyle(Theme.warn)
                    .padding(.horizontal, 5)
                    .background(Theme.warnSoft, in: Capsule())
            }
        }
    }

    /// Host and port, without the scheme.
    private var address: String? {
        guard let parsed = Validation.webURL(model.address(of: installation)), let host = parsed.host() else { return nil }
        return parsed.port.map { "\(host):\($0)" } ?? host
    }

    private func addressLink(_ address: String) -> some View {
        Button { model.openWindow(installation) } label: {
            HStack(spacing: 3) {
                Text(address).font(.system(size: 11)).lineLimit(1).truncationMode(.middle)
                Image(systemName: "chevron.right").font(.system(size: 8, weight: .semibold))
            }
            .foregroundStyle(Theme.muted)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(model.texts.open)
        .accessibilityLabel("\(model.texts.open), \(model.title(installation))")
    }
}

private func healthPill(_ health: HealthState, _ texts: L10n) -> StatusPill {
    switch health {
    case .running: StatusPill(kind: .running, word: texts.running)
    case .stopped: StatusPill(kind: .stopped, word: texts.stopped)
    case .unknown: StatusPill(kind: .idle, word: texts.unknown)
    }
}

/// An installation without server control: name, state and address.
private struct InstallationRow: View {
    let model: AppModel
    let installation: Installation

    var body: some View {
        HStack(alignment: .firstTextBaseline) {
            InstallationHeading(model: model, installation: installation)
            Spacer()
            if Validation.webURL(model.address(of: installation)) == nil {
                StatusPill(kind: .idle, word: model.texts.noAddress)
            } else {
                healthPill(model.health(of: installation), model.texts)
                more
            }
        }
        .panelCard()
    }

    private var more: some View {
        Menu {
            Button(model.texts.openInBrowser) { model.openInBrowser(installation) }
        } label: {
            MoreLabel()
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(model.texts.more)
        .accessibilityLabel("\(model.texts.more), \(model.title(installation))")
    }
}

private struct MoreLabel: View {
    var body: some View {
        Image(systemName: "ellipsis").font(.system(size: 12, weight: .semibold)).foregroundStyle(Theme.text)
            .frame(width: 28, height: 26)
            .contentShape(Rectangle())
    }
}

struct EnvironmentCard: View {
    let model: AppModel
    let installation: Installation
    let environment: MarieEnvironment
    /// Nil in the panel.
    var area: ServerArea?
    var isChosen = false

    private var texts: L10n { model.texts }
    private var url: String { model.address(of: installation) }
    private var health: HealthState { model.health(of: installation) }

    var body: some View {
        let problem = model.settings.commands.problem(in: environment)
        let busy = model.isBusy(environment)

        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                InstallationHeading(
                    model: model, installation: installation, showsAddress: problem == nil, area: area, isChosen: isChosen)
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
        .panelCard(chosen: isChosen)
        .contentShape(Rectangle())
        .onTapGesture { area?.pick(environment) }
    }

    private func perform(_ action: MarieAction) { model.perform(action, in: environment, from: area) }

    private func showOutput() {
        if let area { area.pick(environment) } else { model.showOutput(environment) }
    }

    private func status(problem: PlanError?, busy: Bool) -> StatusPill {
        if busy { return StatusPill(kind: .working, word: texts.busy) }
        if problem != nil { return StatusPill(kind: .idle, word: texts.notConfigured) }
        return healthPill(health, texts)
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
                    .disabled(!Validation.isRepository(model.settings.commands.expandedRepoPath))
            }
            moreMenu
        }
    }

    private func symbolButton(_ action: MarieAction, symbol: String) -> some View {
        let name = texts.name(action, in: environment)
        return Button { perform(action) } label: {
            Image(systemName: symbol).font(.system(size: 11, weight: .semibold))
        }
        .buttonStyle(PanelButtonStyle(square: true))
        .help(name)
        .accessibilityLabel("\(name), \(model.title(installation))")
    }

    private func textButton(
        _ action: MarieAction, title: String? = nil, kind: PanelButtonStyle.Kind = .quiet
    ) -> some View {
        Button(title ?? texts.name(action, in: environment)) { perform(action) }
            .buttonStyle(PanelButtonStyle(kind: kind))
            .help(texts.name(action, in: environment))
    }

    /// Everything else, and the one of start and stop the row does not show (the status can be wrong).
    private var moreMenu: some View {
        let hidden: MarieAction = health == .running ? .start : .stop
        return Menu {
            ForEach([hidden, .buildWeb, .update].filter { $0.isAvailable(in: environment) }, id: \.self) { action in
                Button(texts.name(action, in: environment)) { perform(action) }
            }
            Divider()
            Button(texts.openInBrowser) { model.openInBrowser(installation) }
                .disabled(Validation.webURL(url) == nil)
            Button(texts.showOutput) { showOutput() }
        } label: {
            MoreLabel()
        }
        .menuStyle(.button)
        .buttonStyle(.plain)
        .menuIndicator(.hidden)
        .fixedSize()
        .help(texts.more)
        .accessibilityLabel("\(texts.more), \(model.title(installation))")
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
                    link(texts.output) { showOutput() }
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
