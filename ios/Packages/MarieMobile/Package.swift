// swift-tools-version: 6.0
import PackageDescription

/// The areas of the app for the iPhone (ADR-0078). An area is a target of its own that knows MobileCore and no other area;
/// only the app (ios/App) knows them all.
let package = Package(
    name: "MarieMobile",
    platforms: [.iOS(.v18)],
    products: [.library(name: "MarieMobile", targets: ["MobileCore", "ScanFeature", "CalculatorFeature", "WebFeature"])],
    dependencies: [.package(path: "../../../apple/MarieKit")],
    targets: [
        .target(name: "MobileCore", dependencies: ["MarieKit"]),
        .target(name: "ScanFeature", dependencies: ["MobileCore"]),
        .target(name: "CalculatorFeature", dependencies: ["MobileCore"]),
        .target(name: "WebFeature", dependencies: ["MobileCore"]),
        .testTarget(name: "MarieMobileTests", dependencies: ["MobileCore", "ScanFeature", "CalculatorFeature", "WebFeature"]),
    ],
    swiftLanguageModes: [.v6]
)
