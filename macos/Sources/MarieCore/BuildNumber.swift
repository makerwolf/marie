/// The number macOS and the updates compare (`CFBundleVersion`), made from MARIE's version. It grows with every release,
/// also from one pre-release to the next: `2026.12.<N × 1000 + step>`, the step being k for `alpha.k`, 300 + k for `beta.k`
/// and 999 for the release itself.
public enum BuildNumber {
    /// Nil for a version that has no place in this order.
    public static func of(_ version: String) -> String? {
        let halves = version.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)
        let numbers = halves[0].split(separator: ".", omittingEmptySubsequences: false).map(number)
        guard numbers.count == 3, let year = numbers[0], let month = numbers[1], let count = numbers[2] else { return nil }
        guard (1...12).contains(month) else { return nil }
        guard halves.count == 2 else { return "\(year).\(month).\(count * 1000 + 999)" }

        let parts = halves[1].split(separator: ".", omittingEmptySubsequences: false)
        guard parts.count == 2, let k = number(parts[1]), k > 0 else { return nil }
        let step: Int
        switch parts[0] {
        case "alpha" where k < 300: step = k
        case "beta" where k < 699: step = 300 + k
        default: return nil
        }
        return "\(year).\(month).\(count * 1000 + step)"
    }

    /// Digits only, without a leading zero.
    private static func number(_ text: Substring) -> Int? {
        guard !text.isEmpty, text.count < 7, text.allSatisfy({ ("0"..."9").contains($0) }) else { return nil }
        return text.count > 1 && text.first == "0" ? nil : Int(text)
    }
}
