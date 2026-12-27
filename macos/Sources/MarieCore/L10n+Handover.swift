import Foundation

/// The texts of files on their way to MARIE.
extension L10n {
    public var handoverTitle: String { t("Belege an MARIE", "Receipts for MARIE") }
    public var sending: String { t("Wird übertragen …", "Uploading …") }
    public func storedIn(_ installation: String) -> String {
        t("Im Eingang von „\(installation)“", "In the inbox of “\(installation)”")
    }
    public func knownIn(_ installation: String) -> String {
        t("War schon da: „\(installation)“", "Was there already: “\(installation)”")
    }
    public var openReceipt: String { t("Beleg öffnen", "Open receipt") }
    public var signIn: String { t("Anmelden", "Sign in") }
    public var discardCopy: String { t("Verwerfen", "Discard") }
    public var unnamedFile: String { t("Geteilte Datei", "Shared file") }

    public func text(_ reason: WaitReason, _ installation: String) -> String {
        switch reason {
        case .noInstallation:
            t("Wartet: Es ist keine Standard-Installation mit Adresse eingetragen.",
              "Waiting: there is no standard installation with an address.")
        case .signedOut:
            t("Wartet: Sie sind bei „\(installation)“ nicht angemeldet.", "Waiting: you are not signed in to “\(installation)”.")
        case .unreachable:
            t("Wartet: „\(installation)“ antwortet nicht.", "Waiting: “\(installation)” does not answer.")
        case .certificate:
            t("Wartet: Dieser Mac vertraut dem Zertifikat von „\(installation)“ nicht.",
              "Waiting: this Mac does not trust the certificate of “\(installation)”.")
        case .serverProblem:
            t("Wartet: „\(installation)“ hat ein Problem gemeldet.", "Waiting: “\(installation)” reported a problem.")
        }
    }

    public func text(_ refusal: UploadRefusal) -> String {
        switch refusal {
        case .unreadable: t("Die Datei konnte nicht gelesen werden.", "The file could not be read.")
        case .kind: t("Nicht angenommen: nur PDF, Bilder und XML.", "Not taken: only PDF, pictures and XML.")
        case .size: t("Nicht angenommen: Die Datei ist zu groß.", "Not taken: the file is too large.")
        case .severalPages:
            t("Nicht angenommen: ein TIFF mit mehreren Seiten. Speichern Sie es als PDF.",
              "Not taken: a TIFF with several pages. Save it as a PDF.")
        case .notAllowed: t("Ihr Konto darf keine Belege hochladen.", "Your account may not upload receipts.")
        case .other(let message): t("Nicht angenommen: \(message)", "Not taken: \(message)")
        }
    }

    // MARK: Notifications. No file name: they may show on a locked screen.

    public func storedNotice(_ count: Int) -> String {
        count == 1 ? t("Beleg an MARIE übergeben", "Receipt handed to MARIE")
            : t("\(count) Belege an MARIE übergeben", "\(count) receipts handed to MARIE")
    }
    public func knownNotice(_ count: Int) -> String {
        count == 1 ? t("Der Beleg war schon da", "The receipt was there already")
            : t("\(count) Belege waren schon da", "\(count) receipts were there already")
    }
    public func waitingNotice(_ count: Int) -> String {
        count == 1 ? t("Ein Beleg wartet", "A receipt is waiting") : t("\(count) Belege warten", "\(count) receipts are waiting")
    }
    public func refusedNotice(_ count: Int) -> String {
        count == 1 ? t("Ein Beleg wurde nicht angenommen", "A receipt was not taken")
            : t("\(count) Belege wurden nicht angenommen", "\(count) receipts were not taken")
    }
}
