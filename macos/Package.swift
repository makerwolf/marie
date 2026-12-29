// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Marie",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(path: "../apple/MarieKit"),
        // Updates of the published app (ADR-0072, slice 2). Exact: it can replace the app, so a new version is read first.
        .package(url: "https://github.com/sparkle-project/Sparkle", exact: "2.11.1")
    ],
    targets: [
        .target(name: "MarieCore", dependencies: ["MarieKit"]),
        .executableTarget(
            name: "Marie", dependencies: ["MarieCore", .product(name: "Sparkle", package: "Sparkle")],
            // Where the bundle keeps the framework; `swift run` and the tests find it beside the program.
            linkerSettings: [.unsafeFlags(["-Xlinker", "-rpath", "-Xlinker", "@executable_path/../Frameworks"])]),
        .testTarget(name: "MarieCoreTests", dependencies: ["MarieCore"]),
        .testTarget(name: "MarieTests", dependencies: ["Marie", "MarieCore"]),
    ],
    swiftLanguageModes: [.v6]
)
