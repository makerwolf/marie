import CoreGraphics
import Foundation
import ImageIO
import Testing
import UniformTypeIdentifiers

@testable import MarieKit

private func scratch() throws -> URL {
    let url = FileManager.default.temporaryDirectory.appending(path: "marie-outbox-\(UUID().uuidString)", directoryHint: .isDirectory)
    try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    return url
}

private func picture(_ type: UTType, pages: Int = 1) -> Data {
    let context = CGContext(
        data: nil, width: 8, height: 4, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
        bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    let data = NSMutableData()
    let target = CGImageDestinationCreateWithData(data, type.identifier as CFString, pages, nil)!
    for _ in 0..<pages { CGImageDestinationAddImage(target, context.makeImage()!, nil) }
    #expect(CGImageDestinationFinalize(target))
    return data as Data
}

@Test func outboxKeepsNamesAndOrder() throws {
    let base = try scratch()
    defer { try? FileManager.default.removeItem(at: base) }
    let source = base.appending(path: "Rechnung März.pdf")
    try Data("%PDF-1".utf8).write(to: source)
    let outbox = Outbox(folder: base.appending(path: "Outbox"))
    #expect(outbox.items().isEmpty)
    try outbox.add(copyOf: source)
    Thread.sleep(forTimeInterval: 0.02)
    try outbox.add(copyOf: source)
    Thread.sleep(forTimeInterval: 0.02)
    try outbox.addUnreadable()
    // Half a file, as while one is being written.
    try FileManager.default.createDirectory(at: outbox.folder.appending(path: ".half"), withIntermediateDirectories: false)
    let items = outbox.items()
    #expect(items.map(\.name) == ["Rechnung März.pdf", "Rechnung März.pdf", ""])
    #expect(items[2].file == nil)
    #expect(try Data(contentsOf: #require(items[0].file)) == Data("%PDF-1".utf8))
    outbox.remove(items[0].id)
    outbox.remove("..")
    #expect(outbox.items().map(\.id) == items.dropFirst().map(\.id))
    #expect(FileManager.default.fileExists(atPath: source.path))
    try outbox.add(Data("x".utf8), name: "../a/Bild.tiff")
    #expect(outbox.items().last?.name == "Bild.tiff")
}

@Test func outboxRemembersWhereAFileWasMeantFor() throws {
    let base = try scratch()
    defer { try? FileManager.default.removeItem(at: base) }
    let outbox = Outbox(folder: base.appending(path: "Outbox")), old = Outbox(folder: base.appending(path: "Old"))
    let office = UUID()
    try old.add(Data("%PDF".utf8), name: "Scan.pdf", for: office)
    Thread.sleep(forTimeInterval: 0.02)
    try old.add(Data("%PDF".utf8), name: "Foto.jpg")
    // A build with a team takes over what a build without one still held.
    outbox.adopt(old)
    outbox.adopt(outbox)
    #expect(old.items().isEmpty)
    let items = outbox.items()
    #expect(items.map(\.name) == ["Scan.pdf", "Foto.jpg"])
    #expect(items.map(\.target) == [office, nil])
    let home = UUID()
    outbox.retarget(items[0].id, to: home)
    outbox.retarget("..", to: home)
    #expect(outbox.items().map(\.target) == [home, nil])
    outbox.remove(outbox.items()[0].id)
    outbox.remove("\(items[1].id)_")
    #expect(outbox.items().map(\.name) == ["Foto.jpg"])
}

@Test func outboxTakesNoFolderAndLeavesNothingHalf() throws {
    let base = try scratch()
    defer { try? FileManager.default.removeItem(at: base) }
    let outbox = Outbox(folder: base.appending(path: "Outbox"))
    try outbox.prepare()
    #expect(throws: (any Error).self) { try outbox.add(copyOf: base) }
    #expect(throws: (any Error).self) { try outbox.add(copyOf: base.appending(path: "missing.pdf")) }
    #expect(try FileManager.default.contentsOfDirectory(atPath: outbox.folder.path).isEmpty)
}

@Test func ofAFileThatIsTooLargeOnlyTheNameIsKept() async throws {
    let base = try scratch()
    defer { try? FileManager.default.removeItem(at: base) }
    let outbox = Outbox(folder: base.appending(path: "Outbox"))
    func file(_ name: String, _ size: Int) throws -> URL {
        let url = base.appending(path: name)
        #expect(FileManager.default.createFile(atPath: url.path, contents: nil))
        // Takes no room on the disk.
        try FileHandle(forWritingTo: url).truncate(atOffset: UInt64(size))
        return url
    }
    try outbox.add(copyOf: file("Handbuch.pdf", Outbox.most + 1))
    let item = try #require(outbox.items().first)
    #expect(item.isTooLarge && item.name == "Handbuch.pdf" && item.file == nil)
    let kept = try FileManager.default.subpathsOfDirectory(atPath: outbox.folder.path)
    #expect(kept.allSatisfy { !$0.hasSuffix(".pdf") })
    let origin = try TypedAddress.origin("https://marie.example")
    #expect(await ReceiptUpload.deliver(item, to: origin, cookies: []) == .refused(.size))
    outbox.remove(item.id)
    try outbox.add(copyOf: file("Gerade noch.pdf", Outbox.most))
    #expect(outbox.items().map(\.isTooLarge) == [false])
}

@Test func aCopyGetsASafeName() throws {
    let base = try scratch()
    defer { try? FileManager.default.removeItem(at: base) }
    let outbox = Outbox(folder: base.appending(path: "Outbox"))
    for name in ["Rechnung\u{202E}fdp.app", ".too-large"] {
        let source = base.appending(path: name)
        try Data("x".utf8).write(to: source)
        try outbox.add(copyOf: source)
        Thread.sleep(forTimeInterval: 0.02)
    }
    #expect(outbox.items().map(\.name) == ["Rechnungfdp.app", "too-large"])
    #expect(outbox.items().allSatisfy { !$0.isTooLarge && $0.file != nil })
}

@Test func picturesTheServerDoesNotTakeBecomeJPEG() throws {
    let png = picture(.png), jpeg = picture(.jpeg), xml = Data("<?xml version=\"1.0\"?><a/>".utf8)
    #expect(try UploadFile.prepare(name: "a.png", data: png) == UploadFile(name: "a.png", data: png))
    #expect(try UploadFile.prepare(name: "a.jpeg", data: jpeg) == UploadFile(name: "a.jpeg", data: jpeg))
    #expect(try UploadFile.prepare(name: "a.xml", data: xml) == UploadFile(name: "a.xml", data: xml))
    for type in [UTType.tiff, .heic, .gif] {
        let ready = try UploadFile.prepare(name: "Foto 1.x", data: picture(type))
        #expect(ready.name == "Foto 1.jpg")
        #expect(ready.data.starts(with: [0xFF, 0xD8, 0xFF]))
    }
    #expect(throws: UploadRefusalError(.severalPages)) { try UploadFile.prepare(name: "a.tif", data: picture(.tiff, pages: 2)) }
}

private func cookie(_ name: String, domain: String = "marie.example", path: String = "/", secure: Bool = true, expires: Date? = nil) -> HTTPCookie {
    var properties: [HTTPCookiePropertyKey: Any] = [.name: name, .value: "v-\(name)", .domain: domain, .path: path]
    if secure { properties[.secure] = "TRUE" }
    if let expires { properties[.expires] = expires }
    return HTTPCookie(properties: properties)!
}

@Test func onlyTheSessionOfThatServerIsSent() throws {
    let origin = try TypedAddress.origin("https://marie.example")
    let session = cookie("__Host-marie_session")
    let request = try #require(ReceiptUpload.request(
        name: "Büro/März & Co.pdf", to: origin,
        cookies: [session, cookie("other", domain: "bank.example"), cookie("deep", path: "/bank"), cookie("old", expires: .distantPast)]))
    #expect(request.url?.absoluteString == "https://marie.example/api/files/receipts")
    #expect(request.value(forHTTPHeaderField: "Cookie") == "__Host-marie_session=v-__Host-marie_session")
    #expect(request.value(forHTTPHeaderField: "Origin") == "https://marie.example")
    #expect(request.value(forHTTPHeaderField: "X-Marie-Request") == "1")
    #expect(request.value(forHTTPHeaderField: "X-Marie-File-Name") == "B%C3%BCro%2FM%C3%A4rz%20%26%20Co.pdf")
    // Letters with their accents apart, as the file system may give them.
    #expect(ReceiptUpload.encoded("u\u{308}") == "%C3%BC")

    #expect(ReceiptUpload.request(name: "a", to: origin, cookies: []) == nil)
    #expect(ReceiptUpload.request(name: "a", to: origin, cookies: [cookie("__Host-marie_session", domain: "other.example")]) == nil)
    #expect(ReceiptUpload.request(name: "a", to: origin, cookies: [cookie("marie_session", expires: .distantPast)]) == nil)
    let plain = try TypedAddress.origin("http://127.0.0.1:3000")
    #expect(ReceiptUpload.request(name: "a", to: plain, cookies: [cookie("marie_session", domain: "127.0.0.1")]) == nil)
    #expect(ReceiptUpload.request(name: "a", to: plain, cookies: [cookie("marie_session", domain: "127.0.0.1", secure: false)]) != nil)
}

@Test func theSessionIsThatOfTheServerUnderItsExactName() throws {
    let origin = try TypedAddress.origin("https://marie.example"), own = cookie("__Host-marie_session")
    #expect(SessionRequest.session(in: [cookie("x_marie_session"), cookie("marie_session", domain: "bank.example"), own], at: origin) == own.value)
    #expect(SessionRequest.session(in: [cookie("evil-marie_session"), cookie("marie_session", expires: .distantPast)], at: origin) == nil)
}

@Test func whatTheAnswerMeans() {
    func judge(_ status: Int, _ body: String) -> UploadOutcome { ReceiptUpload.judge(status: status, body: Data(body.utf8)) }
    #expect(judge(201, #"{"receipt":{"id":"a"},"created":true,"duplicateOf":null}"#) == .stored(receipt: "a", known: false))
    #expect(judge(200, #"{"receipt":{"id":"a"},"created":false,"duplicateOf":"b"}"#) == .stored(receipt: "b", known: true))
    // Not MARIE's answer: the file must not be taken for delivered.
    #expect(judge(200, "<html>") == .waits(.serverProblem))
    #expect(judge(302, "") == .waits(.serverProblem))
    #expect(judge(404, "<html>") == .waits(.serverProblem))
    #expect(judge(503, "") == .waits(.serverProblem))
    #expect(judge(429, #"{"error":{"reason":"rate_limited"}}"#) == .waits(.serverProblem))
    #expect(judge(401, #"{"error":{"reason":"unauthenticated"}}"#) == .waits(.signedOut))
    #expect(judge(403, #"{"error":{"reason":"forbidden"}}"#) == .refused(.notAllowed))
    #expect(judge(413, "") == .refused(.size))
    #expect(judge(422, #"{"error":{"reason":"domain_error","code":"unsupported_file_type"}}"#) == .refused(.kind))
    #expect(judge(400, #"{"error":{"reason":"empty_file","message":"The file is empty."}}"#) == .refused(.other("The file is empty.")))
    #expect(ReceiptUpload.judge(URLError(.serverCertificateUntrusted), size: 1) == .waits(.certificate))
    #expect(ReceiptUpload.judge(URLError(.networkConnectionLost), size: 1) == .waits(.unreachable))
    #expect(ReceiptUpload.judge(URLError(.networkConnectionLost), size: 21 << 20) == .refused(.size))
}
