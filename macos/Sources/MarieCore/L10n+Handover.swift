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
        case .installationGone:
            t("Wartet: Die Installation, für die er war, gibt es nicht mehr.",
              "Waiting: the installation it was meant for no longer exists.")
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

    // MARK: Many files at once

    public func sendManyTitle(_ count: Int) -> String {
        t("\(count) Dateien an MARIE übergeben?", "Hand \(count) files to MARIE?")
    }
    public var sendManyText: String { t("Jede Datei wird ein eigener Beleg.", "Each file becomes a receipt of its own.") }
    public var sendMany: String { t("Übergeben", "Hand over") }

    // MARK: Scanning

    public var scan: String { t("Scannen", "Scan") }
    public var scanFromPhone: String { t("Mit dem iPhone scannen", "Scan with the iPhone") }
    public var importFromPhone: String { t("Vom iPhone oder iPad importieren", "Import from iPhone or iPad") }
    public func scanGoesTo(_ installation: String) -> String {
        t("Geht in den Eingang von „\(installation)“", "Goes to the inbox of “\(installation)”")
    }
    public var scanConditions: String {
        t("iPhone in der Nähe, derselbe Apple Account, WLAN und Bluetooth an",
          "iPhone nearby, the same Apple Account, Wi-Fi and Bluetooth on")
    }
    public var scanLostTitle: String { t("Der Scan wurde nicht gespeichert", "The scan was not saved") }
    public var scanLostText: String {
        t("Bitte scannen Sie noch einmal. Der Mac konnte die Datei nicht lesen oder nicht ablegen.",
          "Please scan again. The Mac could not read the file or store it.")
    }
    public var scanShortcut: String { t("Kürzel", "Shortcut") }
    public var scanShortcutChoose: String { t("Festlegen …", "Choose …") }
    public var scanShortcutPress: String { t("Tasten drücken, etwa ⌃⌥⌘S …", "Press the keys, such as ⌃⌥⌘S …") }
    public var scanShortcutRemove: String { t("Kürzel entfernen", "Remove shortcut") }
    public var scanShortcutHelp: String {
        t("Öffnet in jedem Programm die Auswahl des iPhones am Mauszeiger. Der Scan geht in die Standard-Installation.",
          "Opens the choice of the iPhone at the pointer, in any program. The scan goes to the standard installation.")
    }
    public var scanShortcutTaken: String {
        t("Das Kürzel ist nicht verfügbar. Vielleicht verwendet es ein anderes Programm.",
          "The shortcut is not available. Another program may be using it.")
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
