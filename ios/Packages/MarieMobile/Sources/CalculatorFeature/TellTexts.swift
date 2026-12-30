import MobileCore

extension Texts {
    public var tellProject: String { t("Projekt ansagen", "Tell a project") }
    public var tellProjectAbout: String { t("Daraus wird eine Kalkulation", "It becomes a calculation") }
    public var tellProjectBegun: String { t("Angefangener Text", "A text you began") }

    // MARK: Telling

    var project: String { t("Ihr Projekt", "Your project") }
    var projectExample: String {
        t("Zum Beispiel: sechs Türen abschleifen und lackieren, zwei Tage zu acht Stunden, den Lack kaufe ich um 100 Euro.",
          "For example: sand and paint six doors, two days of eight hours, I buy the paint for 100 euros.")
    }
    var projectHint: String {
        t("Lesen Sie nach, vor allem die Zahlen. Haben Sie sich beim Ansagen verbessert, streichen Sie die falsche Stelle.",
          "Read it through, above all the numbers. If you corrected yourself while telling, delete the wrong part.")
    }
    var tell: String { t("Ansagen", "Tell") }
    var tellMore: String { t("Weiter ansagen", "Tell more") }
    var staysHere: String { t("Ihre Sprache wird auf diesem Gerät zu Text. MARIE speichert keine Aufnahme.", "Your speech becomes text on this device. MARIE stores no recording.") }
    var useKeyboard: String {
        t("Dieses Gerät kann nicht für MARIE mitschreiben. Tippen Sie in das Feld und diktieren Sie mit der Mikrofontaste der Tastatur.",
          "This device cannot write along for MARIE. Tap the field and dictate with the microphone key of the keyboard.")
    }
    var preparing: String { t("Einen Moment …", "One moment …") }
    var downloading: String { t("Die Spracherkennung wird geladen …", "Loading the speech recognition …") }
    var listening: String { t("Ich höre zu …", "Listening …") }
    var clearText: String { t("Text löschen", "Delete text") }
    var clearTextAsk: String { t("Text und Titel von diesem Gerät löschen?", "Delete the text and the title from this device?") }
    func tooLong(_ by: Int) -> String { t("Der Text ist um \(by) Zeichen zu lang.", "The text is too long by \(by) characters.") }
    var title: String { t("Titel (freiwillig)", "Title (optional)") }

    func title(_ alert: TellFlow.Alert) -> String {
        switch alert {
        case .mayDownload: t("Spracherkennung laden?", "Load the speech recognition?")
        case .noMicrophone: t("Kein Zugriff auf das Mikrofon", "No access to the microphone")
        case .noDownload: t("Nicht geladen", "Not loaded")
        case .failed: t("Nicht aufgenommen", "Not recorded")
        case .nothingHeard: t("Nichts verstanden", "Nothing understood")
        }
    }

    func text(_ alert: TellFlow.Alert) -> String {
        switch alert {
        case .mayDownload:
            t("Damit Ihre Sprache auf dem Gerät bleibt, lädt es die Spracherkennung einmal von Apple. Im WLAN geht das am besten.",
              "So that your speech stays on the device, it loads the speech recognition from Apple once. Best done over Wi-Fi.")
        case .noMicrophone: t("Erlauben Sie MARIE in den Einstellungen das Mikrofon, um ein Projekt anzusagen.", "Allow MARIE to use the microphone in Settings to tell a project.")
        case .noDownload: t("Die Spracherkennung konnte nicht geladen werden. Sie können auch tippen.", "The speech recognition could not be loaded. You can type as well.")
        case .failed: t("Das Mikrofon oder die Spracherkennung hat aufgehört. Was schon im Text steht, bleibt.", "The microphone or the speech recognition stopped. What is in the text already stays.")
        case .nothingHeard: t("Es kam kein Wort an. Sprechen Sie etwas näher am Gerät.", "No word arrived. Speak a little closer to the device.")
        }
    }
    var load: String { t("Laden", "Load") }

    // MARK: Where it goes: the same words as in the web app (packages/web/src/i18n/messages-calculator-*.ts)

    var calculate: String { t("Kalkulieren", "Calculate") }
    var createByHand: String { t("Ohne Modell anlegen", "Create without a model") }
    var yourCalculations: String { t("Ihre Kalkulationen", "Your calculations") }

    func whereItGoes(_ setting: CalculatorSetting) -> String {
        let model = setting.model ?? ""
        if setting.publicHost {
            return t("Der Text geht an \(setting.host). Nennt er Personen oder Adressen, gehen sie mit.", "The text goes to \(setting.host). If it names people or addresses, they go along.")
        }
        if setting.onThisMachine {
            return t("Das Modell \(model) läuft auf dem Rechner, auf dem auch MARIE läuft. Der Text verlässt ihn nicht.",
                     "The model \(model) runs on the machine MARIE runs on. The text does not leave it.")
        }
        return t("Der Text geht an das Modell \(model) in Ihrem eigenen Netz.", "The text goes to the model \(model) in your own network.")
    }

    func whatItSees(_ setting: CalculatorSetting) -> String {
        let kinds = setting.send.map(kind).joined(separator: ", ")
        return kinds.isEmpty ? t("Sonst sieht das Modell nichts.", "The model sees nothing else.") : t("Dazu sieht das Modell: \(kinds).", "The model also sees: \(kinds).")
    }

    /// Kinds a newer server adds are shown by their name rather than kept quiet.
    private func kind(_ code: String) -> String {
        switch code {
        case "item_names": t("Namen und Einheiten der Artikel", "names and units of the items")
        case "item_descriptions": t("Beschreibungen der Artikel", "descriptions of the items")
        case "item_prices": t("Verkaufspreise der Artikel", "selling prices of the items")
        case "rules": t("Ihre Regeln in Worten", "your rules in words")
        case "percentages": t("Aufschlag und Reserve", "surcharge and reserve")
        default: code
        }
    }

    func measured(_ setting: CalculatorSetting) -> String? {
        switch setting.measured {
        case "not_passed":
            t("Dieses Modell hat die Messung von MARIE mit diesen Haken nicht bestanden und ist dafür nicht empfohlen. Prüfen Sie jede Menge genau.",
              "This model did not pass MARIE’s measurement with these ticks and is not recommended for it. Check every quantity closely.")
        case "not_measured":
            t("Dieses Modell wurde mit diesen Haken nicht gemessen. Prüfen Sie jede Menge genau.", "This model was not measured with these ticks. Check every quantity closely.")
        default: nil
        }
    }

    func notAsked(_ reason: String) -> String {
        switch reason {
        case "calculator_off": t("Es ist kein Modell eingeschaltet. Sie können die Zeilen von Hand ausfüllen.", "No model is turned on. You can fill in the lines by hand.")
        case "calculator_provider_changed":
            t("Der Anbieter der Belegerkennung ist inzwischen ein anderer. Bis der Kalkulator neu eingestellt ist, wird kein Modell gefragt.",
              "The provider of the receipt recognition is another one now. Until the calculator is set up again, no model is asked.")
        case "calculation_consent_needed":
            t("Für den externen Anbieter fehlt die Zustimmung, ihm Projekttexte zu senden. Bis dahin wird kein Modell gefragt.",
              "The consent to send project texts to the external provider is missing. Until then no model is asked.")
        default: t("Dieser Server kann gerade kein Modell fragen.", "This server cannot ask a model right now.")
        }
    }
}
