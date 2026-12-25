import AppKit
import MarieCore
import Observation
import SwiftUI

/// The area "Server" of one tab: whether it lies over the page, and the installation whose output it shows.
/// Nothing of it is kept: tabs start in the bookkeeping.
@MainActor
@Observable
final class ServerArea {
    fileprivate(set) var isShown = false
    private var picked: MarieEnvironment?
    @ObservationIgnored weak var tab: BrowserTab?
    @ObservationIgnored weak var output: NSTextView?

    /// The one picked; else the one of this window if it is operated, else the first.
    func chosen(in settings: AppSettings) -> MarieEnvironment? {
        let operated = settings.operated
        if let picked, operated.contains(where: { $0.operation == picked }) { return picked }
        return (operated.first { $0.id == tab?.installationID } ?? operated.first)?.operation
    }

    func pick(_ environment: MarieEnvironment) { picked = environment }

    /// Whether the person sees it: a tab behind another one, a minimized or a closed one do not count.
    var isOnScreen: Bool {
        guard isShown, let window = tab?.window, !window.isMiniaturized else { return false }
        return (window.tabGroup?.selectedWindow ?? window) === window
    }

    /// The page stays loaded underneath; only the keyboard goes away from it and comes back.
    func show(_ shown: Bool) {
        guard let tab, shown != isShown, !shown || tab.browser?.hasServerArea == true else { return }
        isShown = shown
        // Here and not only by SwiftUI's next pass: a hidden view does not take the keyboard.
        tab.page.webView.isHidden = shown || tab.page.problem != nil
        if shown {
            tab.window.makeFirstResponder(nil)
        } else if tab.page.problem == nil {
            tab.window.makeFirstResponder(tab.page.webView)
        }
        tab.update()
    }

    func close() { isShown = false }

    func find(_ action: NSTextFinder.Action) {
        guard let output else { return }
        if action == .showFindInterface { output.window?.makeFirstResponder(output) }
        let item = NSMenuItem()
        item.tag = action.rawValue
        output.performTextFinderAction(item)
    }
}

/// The cards of the panel, and beside them (in a narrow window below them) the output of the chosen one.
struct ServerView: View {
    let model: AppModel
    let area: ServerArea
    @State private var cardsHeight: CGFloat = 0
    @FocusState private var cardsFocused: Bool

    var body: some View {
        let operated = model.settings.operated
        let chosen = area.chosen(in: model.settings)
        GeometryReader { proxy in
            let wide = proxy.size.width >= 760
            let layout = wide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
            layout {
                ScrollViewReader { scroller in
                    ScrollView {
                        VStack(spacing: 8) {
                            ForEach(operated) { installation in
                                if let environment = installation.operation {
                                    EnvironmentCard(
                                        model: model, installation: installation, environment: environment,
                                        area: area, isChosen: environment == chosen
                                    )
                                    .id(environment)
                                }
                            }
                        }
                        .padding(12)
                        .onGeometryChange(for: CGFloat.self, of: \.size.height) { cardsHeight = $0 }
                    }
                    // Where the cards do not all fit, the chosen one is in view.
                    .onChange(of: [chosen.map(\.rawValue) ?? "", "\(cardsHeight)"], initial: true) {
                        if let chosen { scroller.scrollTo(chosen) }
                    }
                }
                // The panel's width; above the output as high as the cards, but never more than a little over half.
                .frame(width: wide ? 348 : nil, height: wide ? nil : min(cardsHeight, proxy.size.height * 0.55))
                .focusable()
                .focusEffectDisabled()
                .focused($cardsFocused)
                .onMoveCommand { move($0, from: chosen, in: operated) }
                Rectangle().fill(Theme.line).frame(width: wide ? 1 : nil, height: wide ? nil : 1)
                if let chosen {
                    OutputView(model: model, environment: chosen, area: area)
                }
            }
        }
        .background(Theme.bg)
        .onAppear { cardsFocused = true }
    }

    private func move(_ direction: MoveCommandDirection, from chosen: MarieEnvironment?, in operated: [Installation]) {
        let all = operated.compactMap(\.operation)
        guard let index = all.firstIndex(where: { $0 == chosen }), direction == .up || direction == .down else { return }
        area.pick(all[min(max(index + (direction == .up ? -1 : 1), 0), all.count - 1)])
    }
}
