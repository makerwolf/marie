import MobileCore

extension Texts {
    public var receiptsOnTheirWay: String { t("Belege an MARIE", "Receipts for MARIE") }
    var receipt: String { t("Beleg", "Receipt") }
    var scanReceipt: String { t("Beleg scannen", "Scan receipt") }
    var choosePhotos: String { t("Foto wählen", "Choose photo") }
    var noScanner: String { t("Dieses Gerät hat keinen Dokumentenscanner.", "This device has no document scanner.") }

    // MARK: Pages

    func page(_ number: Int, of count: Int) -> String { t("Seite \(number) von \(count)", "Page \(number) of \(count)") }
    var addPage: String { t("Weitere Seite", "Add page") }
    var addPhoto: String { t("Foto als Seite hinzufügen", "Add photo as page") }
    var save: String { t("Speichern", "Save") }
    var pageActions: String { t("Seite bearbeiten", "Edit page") }
    var moveEarlier: String { t("Nach vorne", "Move earlier") }
    var moveLater: String { t("Nach hinten", "Move later") }
    var removePage: String { t("Seite löschen", "Delete page") }
    var discardTitle: String { t("Diesen Scan verwerfen?", "Discard this scan?") }
    var discardScan: String { t("Scan verwerfen", "Discard scan") }
    var discardOnlyCopy: String {
        t("Der Scan ist noch nicht bei MARIE. Verwerfen löscht die einzige Kopie.",
          "The scan is not in MARIE yet. Discarding deletes the only copy.")
    }

    func title(_ alert: ScanFlow.Alert) -> String {
        switch alert {
        case .notRead: t("Nicht gelesen", "Not read")
        case .notStored: t("Nicht gespeichert", "Not saved")
        case .noCamera: t("Kein Zugriff auf die Kamera", "No access to the camera")
        }
    }

    func text(_ alert: ScanFlow.Alert) -> String {
        switch alert {
        case .notRead: t("Die Aufnahme konnte nicht gelesen werden. Bitte versuchen Sie es noch einmal.", "The pages could not be read. Please try again.")
        case .notStored:
            t("Der Beleg konnte nicht auf dem iPhone abgelegt werden. Ist genug Speicher frei?",
              "The receipt could not be stored on the iPhone. Is there enough free space?")
        case .noCamera: t("Erlauben Sie MARIE in den Einstellungen die Kamera, um Belege zu scannen.", "Allow MARIE to use the camera in Settings to scan receipts.")
        }
    }

    // MARK: On the way

    var openReceipt: String { t("Beleg öffnen", "Open receipt") }
    var share: String { t("Teilen", "Share") }
    func sendTo(_ host: String) -> String { t("An \(host) senden", "Send to \(host)") }

    func text(_ state: Sender.State, _ host: String) -> String {
        switch state {
        case .sending: t("Wird übertragen …", "Uploading …")
        case .stored(_, let known): known ? t("War schon da", "Was there already") : t("Im Eingang von MARIE", "In the inbox of MARIE")
        case .waits(let reason): text(reason, host)
        case .refused(let refusal): text(refusal)
        }
    }

    private func text(_ reason: WaitReason, _ host: String) -> String {
        switch reason {
        case .noInstallation: t("Wartet: Es ist kein Server eingetragen.", "Waiting: no server is set.")
        case .installationGone: t("Wartet: Der Scan war für einen anderen Server.", "Waiting: the scan was meant for another server.")
        case .signedOut: t("Wartet: Sie sind nicht angemeldet.", "Waiting: you are not signed in.")
        case .unreachable: t("Wartet: \(host) antwortet nicht.", "Waiting: \(host) does not answer.")
        case .certificate: t("Wartet: Das iPhone vertraut dem Zertifikat von \(host) nicht.", "Waiting: the iPhone does not trust the certificate of \(host).")
        case .serverProblem: t("Wartet: \(host) hat ein Problem gemeldet.", "Waiting: \(host) reported a problem.")
        }
    }

    private func text(_ refusal: UploadRefusal) -> String {
        switch refusal {
        case .unreadable: t("Die Datei konnte nicht gelesen werden.", "The file could not be read.")
        case .kind, .severalPages: t("Nicht angenommen: Diese Art von Datei nimmt MARIE nicht.", "Not taken: MARIE does not take this kind of file.")
        case .size: t("Nicht angenommen: Der Beleg ist zu groß.", "Not taken: the receipt is too large.")
        case .notAllowed: t("Ihr Konto darf keine Belege hochladen.", "Your account may not upload receipts.")
        case .other(let message): t("Nicht angenommen: \(message)", "Not taken: \(message)")
        }
    }
}
