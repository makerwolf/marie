// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "Marie",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "MarieCore"),
        .executableTarget(name: "Marie", dependencies: ["MarieCore"]),
        .testTarget(name: "MarieCoreTests", dependencies: ["MarieCore"]),
        .testTarget(name: "MarieTests", dependencies: ["Marie", "MarieCore"]),
    ],
    swiftLanguageModes: [.v6]
)
