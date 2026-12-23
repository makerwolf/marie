// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "MarieHelper",
    platforms: [.macOS(.v14)],
    targets: [
        .target(name: "MarieHelperCore"),
        .executableTarget(name: "MarieHelper", dependencies: ["MarieHelperCore"]),
        .testTarget(name: "MarieHelperCoreTests", dependencies: ["MarieHelperCore"]),
    ],
    swiftLanguageModes: [.v6]
)
