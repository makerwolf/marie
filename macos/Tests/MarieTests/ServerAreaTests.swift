import AppKit
import MarieCore
import Testing
import WebKit

@testable import Marie

extension Stage {
    /// Server control on, both installations operated; nothing is ever run.
    fileprivate func operate() {
        settings.serverControl = true
        var first = settings.installations[0], second = settings.installations[1]
        first.operation = .remoteProduction
        second.operation = .development
        settings[first.id] = first
        settings[second.id] = second
        model = AppModel(settings: settings, health: [:], runs: [:])
    }
}

@MainActor
private func hasSwitch(_ tab: BrowserTab) -> Bool {
    tab.window.toolbar?.items.filter { $0.itemIdentifier.rawValue == "area" }.count == 1
}

extension Windows {
    @Test func theSwitchExistsOnlyWithServerControlAndAnOperatedInstallation() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        browser.show(stage.office)
        browser.newTab(after: browser.tabs[0])
        let tabs = browser.tabs
        #expect(!tabs.contains(where: hasSwitch))
        tabs[0].area.show(true)
        #expect(!tabs[0].area.isShown)

        stage.operate()
        browser.settingsChanged()
        #expect(tabs.allSatisfy(hasSwitch))
        tabs[0].area.show(true)
        #expect(tabs[0].area.isShown && !tabs[1].area.isShown)
        browser.newTab(after: tabs[1])
        #expect(hasSwitch(browser.tabs[2]) && !browser.tabs[2].area.isShown)

        stage.settings.serverControl = false
        browser.settingsChanged()
        #expect(!tabs[0].area.isShown && !tabs[0].page.webView.isHidden)
        #expect(!browser.tabs.contains { $0.window.toolbar?.items.contains { $0.itemIdentifier.rawValue == "area" } == true })
        await stage.end()
    }

    @Test func theCardOfTheWindowComesFirst() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        stage.operate()
        browser.show(stage.test)
        let area = browser.tabs[0].area
        #expect(area.chosen(in: stage.settings) == .development)
        area.pick(.remoteProduction)
        #expect(area.chosen(in: stage.settings) == .remoteProduction)
        var office = try #require(stage.settings[stage.office])
        office.operation = nil
        stage.settings[office.id] = office
        #expect(area.chosen(in: stage.settings) == .development)
        // A window whose installation is not operated: the first that is.
        #expect(ServerArea().chosen(in: stage.settings) == .development)
        await stage.end()
    }

    @Test func thePageStaysAsItIsUnderTheArea() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        stage.operate()
        browser.show(stage.office)
        let tab = browser.tabs[0]
        #expect(await stage.loaded([tab]))
        let web = tab.page.webView
        _ = try await script(tab.page, "document.body.innerHTML = '<input id=i>'; i.value = 'Miete'; i.focus(); dirty = true")

        tab.area.show(true)
        try await Task.sleep(for: .milliseconds(300))
        #expect(web.isHidden && web.window === tab.window)
        #expect((tab.window.firstResponder as? NSView)?.isDescendant(of: web) != true)
        // The area is drawn, its output can be found in.
        #expect(await wait(until: { tab.area.output?.window === tab.window }))
        tab.area.find(.showFindInterface)
        #expect(tab.area.output?.enclosingScrollView?.isFindBarVisible == true)

        tab.area.show(false)
        #expect(!web.isHidden && tab.window.firstResponder === web && tab.page.webView === web)
        #expect(try await script(tab.page, "return i.value + ' ' + document.activeElement.id") == "Miete i")

        // Closing asks, over the page that holds the input.
        tab.area.show(true)
        tab.closeWindow()
        #expect(await wait(until: { !stage.asked.isEmpty }))
        #expect(!tab.area.isShown && !web.isHidden)
        #expect(browser.tabs.count == 1)
        await stage.end()
    }

    @Test func outputGoesWhereItCanBeSeen() async throws {
        let stage = try Stage()
        let browser: Browser = stage.browser
        stage.operate()
        let model = try #require(stage.model)
        var windows: [MarieEnvironment] = []
        model.openOutputWindow = { windows.append($0) }
        browser.show(stage.office)
        let tab = browser.tabs[0]

        // From the panel, as before.
        model.finish(model.begin(.start, in: .development), in: .development, code: 1)
        #expect(windows == [.development])
        model.begin(.status, in: .development)
        #expect(windows == [.development, .development])
        windows = []

        tab.area.show(true)
        let first = model.begin(.status, in: .development, from: tab.area)
        #expect(tab.area.chosen(in: stage.settings) == .development)
        model.finish(first, in: .development, code: 1)
        #expect(windows.isEmpty)

        let switched = model.begin(.ship, in: .remoteProduction, from: tab.area)
        tab.area.show(false)
        model.finish(switched, in: .remoteProduction, code: 1)
        #expect(windows == [.remoteProduction])
        windows = []

        tab.area.show(true)
        let behind = model.begin(.status, in: .development, from: tab.area)
        browser.newTab(after: tab)
        model.finish(behind, in: .development, code: 1)
        #expect(windows == [.development])
        windows = []

        tab.window.tabGroup?.selectedWindow = tab.window
        let closed = model.begin(.status, in: .development, from: tab.area)
        tab.closeWindow()
        #expect(await wait(until: { browser.tabs.isEmpty }))
        model.finish(closed, in: .development, code: 1)
        #expect(windows == [.development])
        // Success opens nothing.
        model.finish(model.begin(.start, in: .development), in: .development, code: 0)
        #expect(windows == [.development])
        await stage.end()
    }
}

extension Windows {
    @Test func atTheSmallestWidthEverythingStaysInTheToolbar() async throws {
        let stage = try Stage()
        stage.operate()
        stage.browser.show(stage.office)
        let window = stage.browser.tabs[0].window
        window.setContentSize(window.contentMinSize)
        #expect(await wait(until: { window.toolbar?.visibleItems?.count == window.toolbar?.items.count }))
        await stage.end()
    }
}

extension Windows {
    @Test func theArrowKeysChooseACard() async throws {
        let stage = try Stage()
        stage.operate()
        stage.browser.show(stage.office)
        let tab = stage.browser.tabs[0]
        tab.area.show(true)
        // The cards take the keyboard when they appear, which is when their output is there too.
        #expect(await wait(until: { tab.area.output?.window === tab.window }))
        try await Task.sleep(for: .milliseconds(300))
        func press(_ key: UInt16, _ character: String) throws {
            tab.window.sendEvent(try #require(NSEvent.keyEvent(
                with: .keyDown, location: .zero, modifierFlags: [.numericPad, .function], timestamp: 0,
                windowNumber: tab.window.windowNumber, context: nil, characters: character,
                charactersIgnoringModifiers: character, isARepeat: false, keyCode: key)))
        }
        #expect(tab.area.chosen(in: stage.settings) == .remoteProduction)
        try press(125, "\u{F701}")
        #expect(await wait(until: { tab.area.chosen(in: stage.settings) == .development }))
        try press(126, "\u{F700}")
        #expect(await wait(until: { tab.area.chosen(in: stage.settings) == .remoteProduction }))
        await stage.end()
    }
}
