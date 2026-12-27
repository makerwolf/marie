import Testing

@testable import Marie

@MainActor
@Suite struct UpdatesTests {
    @Test func aLoadedVersionIsInstalledOnlyWithoutARunningCommand() {
        var busy = true
        var installed = 0
        let updates = Updates(isBusy: { busy })
        updates.noticed("2026.12.1")
        updates.loaded("2026.12.1") { installed += 1 }
        #expect(updates.ready == "2026.12.1")
        #expect(updates.found == nil)

        #expect(!updates.mayAct)
        updates.check()
        #expect(installed == 0)

        busy = false
        #expect(updates.mayAct)
        updates.check()
        // A page kept the app from quitting: asked again, it tries again.
        updates.check()
        #expect(installed == 2)
    }

    @Test func aRestartWaitsForTheCommandAndHappensOnce() {
        var busy = true
        var restarted = 0
        let updates = Updates(isBusy: { busy })
        #expect(updates.postpones { restarted += 1 })
        // Another command still runs.
        updates.commandEnded()
        #expect(restarted == 0)
        busy = false
        updates.commandEnded()
        updates.commandEnded()
        #expect(restarted == 1)
        #expect(!updates.postpones { restarted += 1 })
    }

    @Test func aBuildOfOnesOwnHasNoFeed() {
        #expect(!Updates.hasFeed)
        #expect(Updates(isBusy: { false }).mayAct == false)
    }
}
