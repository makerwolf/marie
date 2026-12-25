import Foundation
import Testing

@testable import MarieCore

/// A source folder with the files the app looks for; nothing in it is ever run.
private struct Fixture {
    let repo: String
    var settings = CommandSettings()
    let paths = AppPaths(logDirectory: "/tmp/logs dir")
    let german = L10n(preferredLanguages: ["de-AT"])

    init() throws {
        repo = FileManager.default.temporaryDirectory.path + "/marie app $(x) " + UUID().uuidString
        let files = FileManager.default
        try files.createDirectory(atPath: repo + "/deploy", withIntermediateDirectories: true)
        for name in ["package.json", "deploy/marie", "deploy/compose.yaml"] {
            files.createFile(atPath: repo + "/" + name, contents: Data())
        }
        settings.repoPath = repo
        settings.remoteHost = "root@vm.example"
    }

    func plan(_ action: MarieAction, _ environment: MarieEnvironment) throws -> CommandPlan {
        try Plans.plan(for: action, in: environment, settings: settings, paths: paths, texts: german)
    }

    func remove() { try? FileManager.default.removeItem(atPath: repo) }
}

private func script(_ plan: CommandPlan) -> String { plan.arguments.last ?? "" }

@Suite struct DevelopmentPlans {
    @Test func everyStepIsBashWithThePrefixAndKeepsPathsOutOfTheScript() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        for action in MarieAction.allCases where action.isAvailable(in: .development) {
            for step in try fixture.plan(action, .development).steps {
                #expect(step.executable == "/bin/bash")
                #expect(step.arguments.first == "-c")
                #expect(script(step).hasPrefix(#"export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24 >/dev/null; "#))
                #expect(step.workingDirectory == fixture.repo)
                #expect(step.environment["MARIE_REPO"] == fixture.repo)
                #expect(!script(step).contains(fixture.repo))
                #expect(!script(step).contains(fixture.paths.logDirectory))
            }
        }
    }

    @Test func migrateAndBuild() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        #expect(script(try fixture.plan(.migrate, .development)).hasSuffix("pnpm db:up && pnpm db:migrate"))
        #expect(script(try fixture.plan(.buildWeb, .development)).hasSuffix("pnpm web:build"))
    }

    @Test func startChecksThePortThenStartsDetached() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        let steps = try fixture.plan(.start, .development).steps
        #expect(steps.count == 3)
        #expect(script(steps[0]).contains("-tiTCP:3940 -sTCP:LISTEN"))
        #expect(script(steps[0]).contains("exit 1"))
        #expect(script(steps[1]).hasSuffix("pnpm db:up"))
        #expect(script(steps[2]).hasSuffix("MARIE_WEB_DIR=packages/web/dist exec pnpm server"))
        #expect(steps[2].mode == .detached(logFile: "/tmp/logs dir/dev-server.log", pidFile: "/tmp/logs dir/dev-server.pid"))
    }

    @Test func stopAndRestart() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        let stop = try fixture.plan(.stop, .development)
        #expect(stop.steps.count == 1)
        #expect(script(stop).contains("/usr/sbin/lsof -nP -tiTCP:3940 -sTCP:LISTEN"))
        #expect(script(stop).contains("kill -TERM $pids"))
        #expect(stop.environment["MARIE_MSG_NONE"] == "Auf Port 3940 läuft nichts.")

        let restart = try fixture.plan(.restart, .development).steps
        #expect(restart.count == 3)
        #expect(script(restart[0]) == script(stop))
        #expect(script(restart[2]).hasSuffix("exec pnpm server"))
    }

    @Test func statusAndLogs() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        let status = try fixture.plan(.status, .development)
        #expect(status.environment["MARIE_HEALTH_URL"] == "http://127.0.0.1:3940/api/health")
        #expect(script(status).contains("docker ps --filter name=marie-postgres-dev"))
        let logs = try fixture.plan(.logs, .development)
        #expect(logs.mode == .follow)
        #expect(logs.follows)
        #expect(script(logs).contains(#"exec tail -n 500 -F "$MARIE_LOG""#))
        #expect(logs.environment["MARIE_LOG"] == "/tmp/logs dir/dev-server.log")
    }

    @Test func thePortComesFromTheURL() throws {
        var fixture = try Fixture()
        defer { fixture.remove() }
        fixture.settings.addresses[.development] = "http://localhost:4100"
        #expect(script(try fixture.plan(.stop, .development)).contains("-tiTCP:4100 "))
    }

    @Test func refusedWithoutSourceOrWithForeignURL() throws {
        var fixture = try Fixture()
        defer { fixture.remove() }
        fixture.settings.addresses[.development] = "http://vm.example:3940"
        #expect(throws: PlanError.devURLInvalid) { try fixture.plan(.stop, .development) }
        fixture.settings.repoPath = ""
        #expect(throws: PlanError.repositoryMissing) { try fixture.plan(.stop, .development) }
        #expect(throws: PlanError.unavailableAction) { try fixture.plan(.ship, .development) }
    }
}

@Suite struct ProductionPlans {
    private static let commands: [(MarieAction, [String])] = [
        (.start, ["up"]), (.migrate, ["up"]), (.stop, ["down"]), (.restart, ["down", "up"]),
        (.update, ["update"]), (.status, ["status"]), (.logs, ["logs"]),
    ]

    @Test func local() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        for (action, commands) in Self.commands {
            let steps = try fixture.plan(action, .localProduction).steps
            #expect(steps.map(\.arguments) == commands.map { [fixture.repo + "/deploy/marie", $0] })
            #expect(steps.allSatisfy { $0.executable == "/bin/bash" && $0.environment.isEmpty })
            #expect(steps.allSatisfy { $0.workingDirectory == fixture.repo + "/deploy" })
            #expect(steps.allSatisfy { $0.mode == (action == .logs ? .follow : .wait) })
        }
        #expect(throws: PlanError.unavailableAction) { try fixture.plan(.ship, .localProduction) }
        #expect(throws: PlanError.unavailableAction) { try fixture.plan(.buildWeb, .localProduction) }
    }

    @Test func localWithProjectAndEnvFileAndOwnFolder() throws {
        var fixture = try Fixture()
        defer { fixture.remove() }
        fixture.settings.prodDeployDir = fixture.repo + "/deploy"
        fixture.settings.repoPath = ""
        fixture.settings.prodProject = "other"
        fixture.settings.prodEnvFile = "~/marie.env"
        let plan = try fixture.plan(.start, .localProduction)
        #expect(plan.environment["MARIE_PROJECT"] == "other")
        #expect(plan.environment["MARIE_ENV_FILE"] == NSHomeDirectory() + "/marie.env")
        fixture.settings.prodDeployDir = "/nowhere"
        #expect(throws: PlanError.deployDirMissing) { try fixture.plan(.start, .localProduction) }
    }

    @Test func remote() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        let options = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "--", "root@vm.example"]
        for (action, commands) in Self.commands where action != .migrate {
            let steps = try fixture.plan(action, .remoteProduction).steps
            #expect(steps.map(\.arguments) == commands.map { options + ["/opt/marie/current/deploy/marie \($0)"] })
            #expect(steps.allSatisfy { $0.executable == "/usr/bin/ssh" })
            #expect(steps.allSatisfy { $0.mode == (action == .logs ? .follow : .wait) })
        }
    }

    @Test func remoteHasNoMigration() throws {
        let fixture = try Fixture()
        defer { fixture.remove() }
        #expect(throws: PlanError.unavailableAction) { try fixture.plan(.migrate, .remoteProduction) }
    }

    @Test func ship() throws {
        var fixture = try Fixture()
        defer { fixture.remove() }
        fixture.settings.remoteDir = "/srv/marie/"
        let plan = try fixture.plan(.ship, .remoteProduction)
        #expect(plan.executable == "/bin/bash")
        #expect(plan.arguments == [fixture.repo + "/deploy/proxmox/ship.sh", "root@vm.example"])
        #expect(plan.environment["MARIE_TARGET_DIR"] == "/srv/marie")
        #expect(plan.environment["MARIE_SSH"] == "/usr/bin/ssh -o BatchMode=yes -o ConnectTimeout=10")
        #expect(plan.workingDirectory == fixture.repo)
        fixture.settings.repoPath = ""
        #expect(throws: PlanError.repositoryMissing) { try fixture.plan(.ship, .remoteProduction) }
    }

    @Test(arguments: [
        "", "-oProxyCommand=x", "-v", "root@-v", "host name", "host;rm -rf /", "host$(id)", "`id`", "a@b@c",
        "host\nid", "host|id", "root@host&",
    ])
    func refusesHosts(_ host: String) throws {
        var fixture = try Fixture()
        defer { fixture.remove() }
        #expect(!Validation.isValidHost(host))
        fixture.settings.remoteHost = host
        // Surrounding blanks are trimmed; what is left is still refused.
        #expect(throws: PlanError.remoteHostInvalid) { try fixture.plan(.status, .remoteProduction) }
        #expect(throws: PlanError.remoteHostInvalid) { try fixture.plan(.ship, .remoteProduction) }
    }

    @Test(arguments: [
        "opt/marie", "/", "/opt/../etc", "/opt/marie;id", "/opt/ma rie", "/opt/$(id)", "/opt/'x'", "/opt/a\nid",
    ])
    func refusesFolders(_ dir: String) throws {
        var fixture = try Fixture()
        defer { fixture.remove() }
        fixture.settings.remoteDir = dir
        #expect(throws: PlanError.remoteDirInvalid) { try fixture.plan(.status, .remoteProduction) }
    }

    @Test(arguments: ["host", "root@host", "root@10.0.0.5", "me@vm.tail-net.ts.net", "a_b@h-1"])
    func acceptsHosts(_ host: String) {
        #expect(Validation.isValidHost(host))
    }
}

@Suite struct CommandRules {
    @Test func confirmationOnlyForProduction() {
        for environment in MarieEnvironment.allCases {
            let asking = MarieAction.allCases.filter { $0.needsConfirmation(in: environment) }
            #expect(asking == (environment == .development ? [] : [.stop, .restart, .update, .ship]))
        }
    }

    @Test func portsFromURLs() {
        #expect(Validation.port(of: "http://127.0.0.1:3940") == 3940)
        #expect(Validation.port(of: "http://localhost:3950/") == 3950)
        #expect(Validation.port(of: "https://marie.example") == 443)
        #expect(Validation.port(of: "http://marie.example") == 80)
        #expect(Validation.port(of: "127.0.0.1:3940") == nil)
        #expect(Validation.port(of: "file:///etc/passwd") == nil)
        #expect(Validation.port(of: "") == nil)
        #expect(Validation.healthURL("http://localhost:3950/")?.absoluteString == "http://localhost:3950/api/health")
    }

    @Test func childrenGetASearchPath() {
        let result = Plans.childEnvironment(inherited: ["PATH": "/x", "HOME": "/h"], adding: ["A": "1"])
        #expect(result["PATH"] == "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin:/x")
        #expect(result["HOME"] == "/h")
        #expect(result["A"] == "1")
    }

    @Test func language() {
        #expect(L10n(preferredLanguages: ["de-AT", "en"]).german)
        #expect(!L10n(preferredLanguages: ["en-US", "de"]).german)
        #expect(L10n(preferredLanguages: []).german)
    }

    @Test func settingsSurviveUserDefaults() throws {
        let name = "marie-test-" + UUID().uuidString
        let defaults = try #require(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        #expect(CommandSettings.load(from: defaults) == CommandSettings())
        var settings = CommandSettings()
        settings.repoPath = "/a"
        settings.remoteDir = "/srv/b"
        settings.save(to: defaults)
        #expect(CommandSettings.load(from: defaults) == settings)
    }
}
