import Foundation

public enum RunMode: Equatable, Sendable {
    /// Runs to its end.
    case wait
    /// Runs until the person stops it (logs).
    case follow
    /// Keeps running without the helper; its output is appended to a file.
    case detached(logFile: String, pidFile: String)
}

public struct CommandPlan: Equatable, Sendable {
    public var executable: String
    public var arguments: [String]
    /// Added to the inherited environment.
    public var environment: [String: String]
    public var workingDirectory: String?
    /// What the person reads as the command.
    public var display: String
    public var mode: RunMode
    /// Run after this one, each only when the one before succeeded.
    public var next: [CommandPlan]

    public init(
        executable: String, arguments: [String], environment: [String: String] = [:],
        workingDirectory: String? = nil, display: String, mode: RunMode = .wait, next: [CommandPlan] = []
    ) {
        self.executable = executable
        self.arguments = arguments
        self.environment = environment
        self.workingDirectory = workingDirectory
        self.display = display
        self.mode = mode
        self.next = next
    }

    public var steps: [CommandPlan] { [self] + next.flatMap(\.steps) }
    public var follows: Bool { steps.contains { $0.mode == .follow } }
}

public enum Plans {
    public static let devPrefix = #"export NVM_DIR="$HOME/.nvm"; . "$NVM_DIR/nvm.sh"; nvm use 24 >/dev/null;"#
    public static let sshOptions = ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10"]
    public static let searchPath = "/usr/local/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"

    /// The environment of every child process: a GUI app has no shell PATH.
    public static func childEnvironment(
        inherited: [String: String], adding extra: [String: String]
    ) -> [String: String] {
        var result = inherited
        let old = inherited["PATH"] ?? ""
        result["PATH"] = old.isEmpty ? searchPath : searchPath + ":" + old
        result.merge(extra) { _, new in new }
        return result
    }

    public static func plan(
        for action: MarieAction, in environment: MarieEnvironment, settings: HelperSettings,
        paths: HelperPaths = .standard, texts: L10n = L10n(), fileManager: FileManager = .default
    ) throws(PlanError) -> CommandPlan {
        guard action.isAvailable(in: environment) else { throw .unavailableAction }
        if let problem = settings.problem(in: environment, fileManager: fileManager) { throw problem }
        switch environment {
        case .development:
            return try development(action, settings: settings, paths: paths, texts: texts)
        case .localProduction:
            return try production(action) { local($0, settings: settings) }
        case .remoteProduction:
            if action == .ship { return try ship(settings: settings, fileManager: fileManager) }
            return try production(action) { remote($0, settings: settings) }
        }
    }

    // MARK: Development

    private static func development(
        _ action: MarieAction, settings: HelperSettings, paths: HelperPaths, texts: L10n
    ) throws(PlanError) -> CommandPlan {
        let url = settings.urlString(for: .development)
        guard let port = Validation.port(of: url) else { throw .devURLInvalid }
        let repo = settings.expandedRepoPath

        // Only the port, a number, is ever written into a script; texts and paths travel as environment values.
        func bash(
            _ script: String, display: String, values: [String: String] = [:], mode: RunMode = .wait,
            next: [CommandPlan] = []
        ) -> CommandPlan {
            var environment = values
            environment["MARIE_REPO"] = repo
            environment["COREPACK_ENABLE_DOWNLOAD_PROMPT"] = "0"
            return CommandPlan(
                executable: "/bin/bash", arguments: ["-c", devPrefix + " " + script], environment: environment,
                workingDirectory: repo, display: display, mode: mode, next: next)
        }

        let listeners = "/usr/sbin/lsof -nP -tiTCP:\(port) -sTCP:LISTEN"

        func database(next: [CommandPlan]) -> CommandPlan {
            bash("pnpm db:up", display: "pnpm db:up", next: next)
        }
        let server = bash(
            "MARIE_WEB_DIR=packages/web/dist exec pnpm server",
            display: "MARIE_WEB_DIR=packages/web/dist pnpm server",
            mode: .detached(logFile: paths.devServerLog, pidFile: paths.devServerPid))

        func stop(next: [CommandPlan]) -> CommandPlan {
            bash(
                """
                pids=$(\(listeners))
                if [ -z "$pids" ]; then echo "$MARIE_MSG_NONE"; exit 0; fi
                for p in $pids; do
                  case "$(ps -o comm= -p "$p")" in *[Dd]ocker*) echo "$MARIE_MSG_DOCKER"; exit 1 ;; esac
                done
                echo "kill -TERM" $pids
                kill -TERM $pids || exit 1
                i=0
                while [ -n "$(\(listeners))" ]; do
                  i=$((i + 1))
                  if [ "$i" -gt 60 ]; then echo "$MARIE_MSG_BUSY"; exit 1; fi
                  sleep 0.25
                done
                echo "$MARIE_MSG_STOPPED"
                """,
                display: "SIGTERM → TCP \(port)",
                values: [
                    "MARIE_MSG_NONE": texts.nothingListens(port),
                    "MARIE_MSG_DOCKER": texts.dockerListens(port),
                    "MARIE_MSG_BUSY": texts.portStillBusy(port),
                    "MARIE_MSG_STOPPED": texts.serverStopped,
                ],
                next: next)
        }

        switch action {
        case .migrate:
            return bash("pnpm db:up && pnpm db:migrate", display: "pnpm db:up && pnpm db:migrate")
        case .start:
            return bash(
                """
                pids=$(\(listeners))
                if [ -n "$pids" ]; then echo "$MARIE_MSG_TAKEN (PID" $pids")"; exit 1; fi
                """,
                display: "lsof TCP \(port)",
                values: ["MARIE_MSG_TAKEN": texts.alreadyListening(port)],
                next: [database(next: [server])])
        case .stop:
            return stop(next: [])
        case .restart:
            return stop(next: [database(next: [server])])
        case .buildWeb:
            return bash("pnpm web:build", display: "pnpm web:build")
        case .status:
            return bash(
                """
                code=$(/usr/bin/curl -s -o /dev/null -w '%{http_code}' --max-time 4 "$MARIE_HEALTH_URL")
                echo "GET $MARIE_HEALTH_URL → $code"
                pids=$(\(listeners))
                if [ -n "$pids" ]; then echo "TCP \(port): PID" $pids; else echo "$MARIE_MSG_NONE"; fi
                docker ps --filter name=marie-postgres-dev --format '{{.Names}}: {{.Status}}'
                """,
                display: "status",
                values: [
                    "MARIE_HEALTH_URL": Validation.healthURL(url)?.absoluteString ?? "",
                    "MARIE_MSG_NONE": texts.nothingListens(port),
                ])
        case .logs:
            return bash(
                """
                pids=$(\(listeners))
                if [ -n "$pids" ]; then
                  saved=$(cat "$MARIE_PID_FILE" 2>/dev/null)
                  ours=
                  for p in $pids; do
                    [ "$(ps -o pgid= -p "$p" | tr -d ' ')" = "$saved" ] && ours=1
                  done
                  [ -n "$ours" ] || echo "$MARIE_MSG_FOREIGN"
                fi
                mkdir -p "$(dirname "$MARIE_LOG")" && touch "$MARIE_LOG" && exec tail -n 500 -F "$MARIE_LOG"
                """,
                display: "tail -F \(paths.devServerLog)",
                values: [
                    "MARIE_LOG": paths.devServerLog,
                    "MARIE_PID_FILE": paths.devServerPid,
                    "MARIE_MSG_FOREIGN": texts.startedElsewhere,
                ],
                mode: .follow)
        case .update, .ship:
            throw .unavailableAction
        }
    }

    // MARK: Production

    /// Local and remote map the actions to the same commands of `deploy/marie`.
    private static func production(
        _ action: MarieAction, command: (String) -> CommandPlan
    ) throws(PlanError) -> CommandPlan {
        switch action {
        case .start, .migrate: return command("up")
        case .stop: return command("down")
        case .restart:
            var plan = command("down")
            plan.next = [command("up")]
            return plan
        case .update: return command("update")
        case .status: return command("status")
        case .logs:
            var plan = command("logs")
            plan.mode = .follow
            return plan
        case .buildWeb, .ship: throw .unavailableAction
        }
    }

    private static func local(_ command: String, settings: HelperSettings) -> CommandPlan {
        let dir = settings.effectiveDeployDir
        var environment: [String: String] = [:]
        let project = settings.prodProject.trimmingCharacters(in: .whitespacesAndNewlines)
        if !project.isEmpty { environment["MARIE_PROJECT"] = project }
        let envFile = HelperSettings.expand(settings.prodEnvFile)
        if !envFile.isEmpty { environment["MARIE_ENV_FILE"] = envFile }
        return CommandPlan(
            executable: "/bin/bash", arguments: [dir + "/marie", command], environment: environment,
            workingDirectory: dir, display: "marie \(command)")
    }

    private static func remote(_ command: String, settings: HelperSettings) -> CommandPlan {
        let host = settings.trimmedRemoteHost
        let line = "\(settings.effectiveRemoteDir)/current/deploy/marie \(command)"
        return CommandPlan(
            executable: "/usr/bin/ssh", arguments: sshOptions + ["--", host, line],
            display: "ssh \(host) \(line)")
    }

    private static func ship(settings: HelperSettings, fileManager: FileManager) throws(PlanError) -> CommandPlan {
        let repo = settings.expandedRepoPath
        guard Validation.isRepository(repo, fileManager: fileManager) else { throw .repositoryMissing }
        let host = settings.trimmedRemoteHost
        let dir = settings.effectiveRemoteDir
        return CommandPlan(
            executable: "/bin/bash", arguments: [repo + "/deploy/proxmox/ship.sh", host],
            environment: [
                "MARIE_TARGET_DIR": dir,
                // No password prompt: there is no terminal to answer it.
                "MARIE_SSH": (["/usr/bin/ssh"] + sshOptions).joined(separator: " "),
            ],
            workingDirectory: repo, display: "MARIE_TARGET_DIR=\(dir) deploy/proxmox/ship.sh \(host)")
    }
}
