import Foundation

/// The texts of the app: German first, English for everyone whose first language is not German (as on the Mac).
/// An area adds its own in an extension.
public struct Texts: Sendable {
    public let german: Bool

    public init(preferredLanguages: [String] = Locale.preferredLanguages) {
        german = preferredLanguages.first.map { $0.lowercased().hasPrefix("de") } ?? true
    }

    public static let current = Texts()

    public func t(_ de: String, _ en: String) -> String { german ? de : en }

    public var cancel: String { t("Abbrechen", "Cancel") }
    public var done: String { t("Fertig", "Done") }
    public var ok: String { "OK" }
    public var retry: String { t("Erneut versuchen", "Try again") }
    public var discard: String { t("Verwerfen", "Discard") }
    public var signIn: String { t("Anmelden", "Sign in") }
    public var settings: String { t("Einstellungen", "Settings") }
    public var openSettings: String { t("Einstellungen öffnen", "Open Settings") }
    public var bookkeeping: String { t("Buchhaltung", "Bookkeeping") }

    // MARK: Connecting

    public var connectTitle: String { t("Mit MARIE verbinden", "Connect to MARIE") }
    public var connectText: String { t("Unter welcher Adresse läuft Ihr MARIE?", "At which address does your MARIE run?") }
    public var address: String { t("Adresse", "Address") }
    public var connect: String { t("Verbinden", "Connect") }
    public var connectAnyway: String { t("Trotzdem speichern", "Save anyway") }

    public func text(_ problem: Connection.Problem) -> String {
        switch problem {
        case .address(.empty): t("Bitte geben Sie eine Adresse ein.", "Please enter an address.")
        case .address(.userInfo):
            t("Die Adresse darf keinen Benutzernamen und kein Passwort enthalten.", "The address must not contain a user name or a password.")
        case .address(.insecure):
            t("Ohne https geht es nur in privaten Netzen: Sonst wäre Ihr Passwort unterwegs lesbar.",
              "Without https it works only in private networks: your password could be read on the way.")
        case .address: t("Das ist keine gültige Adresse.", "This is not a valid address.")
        case .noAnswer:
            t("Unter dieser Adresse antwortet niemand. Ist das iPhone im richtigen Netz, und darf MARIE auf das lokale Netzwerk zugreifen?",
              "Nothing answers at this address. Is the iPhone in the right network, and may MARIE use the local network?")
        case .notMarie:
            t("Unter dieser Adresse antwortet ein Server, aber kein MARIE.", "A server answers at this address, but it is not MARIE.")
        case .untrusted:
            t("Dieses iPhone vertraut dem Zertifikat des Servers nicht. Es muss ihm zuerst vertrauen.",
              "This iPhone does not trust the server's certificate. It has to trust it first.")
        }
    }

    public func text(_ account: Connection.Account, host: String) -> String {
        switch account {
        case .unknown: host
        case .signedOut: t("Nicht angemeldet · \(host)", "Not signed in · \(host)")
        case .unreachable: t("Nicht erreichbar · \(host)", "Not reachable · \(host)")
        case .signedIn(let organization, _): organization
        }
    }

    public func text(_ problem: CommandProblem, host: String) -> String {
        switch problem {
        case .signedOut: t("Sie sind nicht angemeldet.", "You are not signed in.")
        case .unreachable: t("\(host) antwortet nicht.", "\(host) does not answer.")
        case .certificate: t("Das iPhone vertraut dem Zertifikat von \(host) nicht.", "The iPhone does not trust the certificate of \(host).")
        case .serverProblem: t("\(host) hat ein Problem gemeldet.", "\(host) reported a problem.")
        case .notAllowed: t("Ihr Konto darf das nicht.", "Your account may not do this.")
        case .unknownCommand:
            t("Ihr MARIE-Server kann das noch nicht. Er braucht eine neuere Version.", "Your MARIE server cannot do this yet. It needs a newer version.")
        case .refused(let message): t("Nicht angenommen: \(message)", "Not taken: \(message)")
        }
    }

    // MARK: Changing the server

    public var changeServerFooter: String {
        t("Ein anderer Server hat eine eigene Anmeldung. Belege, die noch auf den alten warten, bleiben auf diesem iPhone.",
          "Another server has a sign-in of its own. Receipts that still wait for the old one stay on this iPhone.")
    }
}
