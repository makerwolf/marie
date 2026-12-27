import Foundation
import MarieCore
import Testing

@Suite struct BuildNumberTests {
    @Test func everyReleaseHasAGreaterNumberThanTheOneBefore() throws {
        let versions = [
            "2026.12.0-alpha.7", "2026.12.0-alpha.8", "2026.12.0-alpha.299", "2026.12.0-beta.1", "2026.12.0-beta.698",
            "2026.12.0", "2026.12.1-alpha.1", "2026.12.1", "2026.12.10", "2027.1.0-alpha.1", "2027.1.0", "2027.10.0",
        ]
        let numbers = try versions.map { try #require(BuildNumber.of($0)) }
        #expect(numbers.first == "2026.12.7")
        for (earlier, later) in zip(numbers, numbers.dropFirst()) {
            #expect(earlier.compare(later, options: .numeric) == .orderedAscending, "\(earlier) < \(later)")
        }
    }

    @Test(arguments: [
        "", "2026.12", "2026.13.0", "2026.0.1", "2026.01.0", "2026.12.0-rc.1", "2026.12.0-alpha", "2026.12.0-alpha.0",
        "2026.12.0-alpha.300", "2026.12.0-beta.699", "2026.12.0-alpha.1.2", "2026.12.x", "v2026.12.0", "2026.12.0-",
    ])
    func aVersionWithoutAPlaceInTheOrderHasNone(version: String) {
        #expect(BuildNumber.of(version) == nil)
    }
}
