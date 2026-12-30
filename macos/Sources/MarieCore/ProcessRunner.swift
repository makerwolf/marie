import Darwin
import Foundation

public enum ProcessEvent: Sendable {
    case output(Data)
    case exit(Int32)
}

public struct SpawnError: Error, LocalizedError, Sendable {
    public let code: Int32
    public var errorDescription: String? { String(cString: strerror(code)) }
}

/// A child in a process group of its own, so that stopping it also stops what it started
/// (`bash marie logs` runs `docker compose` as a child). Foundation's `Process` does not offer that.
public final class RunningProcess: @unchecked Sendable {
    public let pid: pid_t
    private let lock = NSLock()
    private var status: Int32?

    init(pid: pid_t) { self.pid = pid }

    /// Nil while the process runs; 128 + signal when a signal ended it.
    public var exitCode: Int32? {
        lock.withLock { status }
    }

    /// True once the process has ended and was reaped.
    func reap() -> Bool {
        lock.withLock {
            if status != nil { return true }
            var raw: Int32 = 0
            let result = waitpid(pid, &raw, WNOHANG)
            if result == pid {
                status = raw & 0x7f == 0 ? (raw >> 8) & 0xff : 128 + (raw & 0x7f)
            } else if result == -1 && errno != EINTR {
                status = -1
            }
            return status != nil
        }
    }

    public func terminate() {
        signal(SIGTERM)
        DispatchQueue.global().asyncAfter(deadline: .now() + 5) { [self] in signal(SIGKILL) }
    }

    private func signal(_ number: Int32) {
        // Under the lock: after the reap the number could belong to another process.
        lock.withLock {
            if status == nil { _ = killpg(pid, number) }
        }
    }
}

public enum ProcessRunner {
    public enum Output: Sendable {
        /// stdout and stderr arrive as events.
        case events
        /// stdout and stderr are appended to the file itself, so the process survives the app.
        case appendTo(String)
    }

    /// A log only the person may read: a command may print what others should not see. One that is there keeps its content.
    public static func createLog(_ path: String) throws {
        let file = open(path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0o600)
        guard file >= 0 else { throw SpawnError(code: errno) }
        defer { close(file) }
        guard fchmod(file, 0o600) == 0 else { throw SpawnError(code: errno) }
    }

    public static func start(
        executable: String, arguments: [String], environment: [String: String], workingDirectory: String?,
        output: Output
    ) throws -> (process: RunningProcess, events: AsyncStream<ProcessEvent>) {
        var pipeEnds: [Int32] = [-1, -1]
        var file: Int32 = -1
        switch output {
        case .events:
            guard pipe(&pipeEnds) == 0 else { throw SpawnError(code: errno) }
            _ = fcntl(pipeEnds[0], F_SETFD, FD_CLOEXEC)
            _ = fcntl(pipeEnds[1], F_SETFD, FD_CLOEXEC)
        case .appendTo(let path):
            file = open(path, O_WRONLY | O_APPEND | O_CREAT | O_CLOEXEC, 0o600)
            guard file >= 0 else { throw SpawnError(code: errno) }
        }
        let sink = file >= 0 ? file : pipeEnds[1]
        defer {
            if file >= 0 { close(file) }
            if pipeEnds[1] >= 0 { close(pipeEnds[1]) }
        }

        var actions: posix_spawn_file_actions_t?
        posix_spawn_file_actions_init(&actions)
        defer { posix_spawn_file_actions_destroy(&actions) }
        posix_spawn_file_actions_addopen(&actions, 0, "/dev/null", O_RDONLY, 0)
        posix_spawn_file_actions_adddup2(&actions, sink, 1)
        posix_spawn_file_actions_adddup2(&actions, sink, 2)
        if let workingDirectory { posix_spawn_file_actions_addchdir_np(&actions, workingDirectory) }

        var attributes: posix_spawnattr_t?
        posix_spawnattr_init(&attributes)
        defer { posix_spawnattr_destroy(&attributes) }
        posix_spawnattr_setflags(
            &attributes,
            Int16(POSIX_SPAWN_SETPGROUP | POSIX_SPAWN_CLOEXEC_DEFAULT | POSIX_SPAWN_SETSIGMASK | POSIX_SPAWN_SETSIGDEF))
        posix_spawnattr_setpgroup(&attributes, 0)
        // The threads of a Swift program block signals; a child that inherited that could not be stopped.
        var none = sigset_t()
        sigemptyset(&none)
        posix_spawnattr_setsigmask(&attributes, &none)
        var defaults = sigset_t()
        sigfillset(&defaults)
        sigdelset(&defaults, SIGKILL)
        sigdelset(&defaults, SIGSTOP)
        posix_spawnattr_setsigdefault(&attributes, &defaults)

        let argv: [UnsafeMutablePointer<CChar>?] = ([executable] + arguments).map { strdup($0) } + [nil]
        let envp: [UnsafeMutablePointer<CChar>?] = environment.map { strdup("\($0.key)=\($0.value)") } + [nil]
        defer { (argv + envp).forEach { free($0) } }

        var pid: pid_t = 0
        let result = posix_spawn(&pid, executable, &actions, &attributes, argv, envp)
        guard result == 0 else {
            if pipeEnds[0] >= 0 { close(pipeEnds[0]) }
            throw SpawnError(code: result)
        }

        let process = RunningProcess(pid: pid)
        let (events, continuation) = AsyncStream.makeStream(of: ProcessEvent.self)
        let readEnd = pipeEnds[0]
        Thread.detachNewThread { watch(process, readEnd: readEnd, continuation: continuation) }
        return (process, events)
    }

    private static func watch(
        _ process: RunningProcess, readEnd: Int32, continuation: AsyncStream<ProcessEvent>.Continuation
    ) {
        var buffer = [UInt8](repeating: 0, count: 32_768)
        var open = readEnd >= 0
        var exitedAt: Date?
        while true {
            var gotData = false
            if open {
                var descriptor = pollfd(fd: readEnd, events: Int16(POLLIN), revents: 0)
                if poll(&descriptor, 1, 200) > 0 {
                    let count = read(readEnd, &buffer, buffer.count)
                    if count > 0 {
                        continuation.yield(.output(Data(buffer[0..<count])))
                        gotData = true
                    } else if count == 0 || errno != EINTR {
                        open = false
                    }
                }
            } else {
                usleep(200_000)
            }
            if process.reap() {
                let since = exitedAt ?? Date()
                exitedAt = since
                // A grandchild may hold the pipe open: give up once it is quiet, or after two seconds.
                if !open || !gotData || Date().timeIntervalSince(since) > 2 { break }
            }
        }
        if readEnd >= 0 { close(readEnd) }
        continuation.yield(.exit(process.exitCode ?? -1))
        continuation.finish()
    }
}
