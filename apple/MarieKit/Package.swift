// swift-tools-version: 6.0
import PackageDescription

/// What the app for the Mac (macos/) and the app for the iPhone (ios/) have in common: rules without a screen.
let package = Package(
    name: "MarieKit",
    platforms: [.macOS(.v14), .iOS(.v18)],
    products: [.library(name: "MarieKit", targets: ["MarieKit"])],
    targets: [
        .target(name: "MarieKit"),
        .testTarget(name: "MarieKitTests", dependencies: ["MarieKit"]),
    ],
    swiftLanguageModes: [.v6]
)
