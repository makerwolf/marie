import Foundation
import Testing

@testable import MarieCore

@Suite struct Buffer {
    @Test func keepsTheLastLines() {
        var buffer = OutputBuffer(limit: 3)
        buffer.append(Data("1\n2\n3\n4\n5\n".utf8))
        #expect(buffer.text == "3\n4\n5")
    }

    @Test func joinsChunksAndDropsColours() {
        var buffer = OutputBuffer()
        let bytes = Array("\u{1B}[32mgrün\u{1B}[0m\r\n10 %\r50 %\nrest".utf8)
        for byte in bytes { buffer.append(Data([byte])) }
        #expect(buffer.text == "grün\n50 %\nrest")
        buffer.appendLine("end")
        #expect(buffer.text == "grün\n50 %\nrest\nend")
    }
}

@Suite struct Log {
    @Test func onlyThePersonMayReadItAndItKeepsItsContent() throws {
        let path = NSTemporaryDirectory() + "marie-log-\(UUID().uuidString)"
        defer { try? FileManager.default.removeItem(atPath: path) }
        func rights() throws -> Int? { try FileManager.default.attributesOfItem(atPath: path)[.posixPermissions] as? Int }
        try ProcessRunner.createLog(path)
        #expect(try rights() == 0o600)
        // As older versions left it.
        try Data("before\n".utf8).write(to: URL(filePath: path))
        try FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: path)
        try ProcessRunner.createLog(path)
        #expect(try rights() == 0o600)
        #expect(try String(contentsOfFile: path, encoding: .utf8) == "before\n")
        #expect(throws: SpawnError.self) { try ProcessRunner.createLog("/dev/null/x") }
    }
}

/// The runner itself, with commands that only print or sleep.
@Suite struct Runner {
    private func collect(_ events: AsyncStream<ProcessEvent>) async -> (String, Int32) {
        var data = Data()
        var code: Int32 = -99
        for await event in events {
            switch event {
            case .output(let chunk): data.append(chunk)
            case .exit(let status): code = status
            }
        }
        return (String(decoding: data, as: UTF8.self), code)
    }

    @Test func outputExitStatusDirectoryAndValues() async throws {
        let (_, events) = try ProcessRunner.start(
            executable: "/bin/sh", arguments: ["-c", #"pwd; echo "$A" >&2; exit 3"#], environment: ["A": "x y"],
            workingDirectory: "/usr", output: .events)
        let (text, code) = await collect(events)
        #expect(text == "/usr\nx y\n")
        #expect(code == 3)
    }

    @Test func terminateStopsTheWholeGroup() async throws {
        let (process, events) = try ProcessRunner.start(
            executable: "/bin/sh", arguments: ["-c", "sleep 30 & echo $!; wait"], environment: [:],
            workingDirectory: nil, output: .events)
        var child: pid_t = 0
        var code: Int32 = 0
        for await event in events {
            switch event {
            case .output(let data):
                child = pid_t(String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)) ?? 0
                process.terminate()
            case .exit(let status):
                code = status
            }
        }
        #expect(code == 128 + SIGTERM)
        #expect(child > 0)
        try await Task.sleep(for: .milliseconds(200))
        #expect(kill(child, 0) == -1)
    }

    @Test func appendsToAFile() async throws {
        let path = FileManager.default.temporaryDirectory.path + "/marie-" + UUID().uuidString
        defer { try? FileManager.default.removeItem(atPath: path) }
        for word in ["one", "two"] {
            let (_, events) = try ProcessRunner.start(
                executable: "/bin/echo", arguments: [word], environment: [:], workingDirectory: nil,
                output: .appendTo(path))
            #expect(await collect(events).1 == 0)
        }
        #expect(try String(contentsOfFile: path, encoding: .utf8) == "one\ntwo\n")
    }

    @Test func aMissingProgramThrows() {
        #expect(throws: SpawnError.self) {
            try ProcessRunner.start(
                executable: "/no/such", arguments: [], environment: [:], workingDirectory: nil, output: .events)
        }
    }
}
