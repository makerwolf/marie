import Foundation

/// The texts of the windows.
extension L10n {
    // MARK: Menus and toolbar

    public var fileMenu: String { t("Ablage", "File") }
    public var viewMenu: String { t("Darstellung", "View") }
    public var historyMenu: String { t("Verlauf", "History") }
    public var hide: String { t("MARIE ausblenden", "Hide MARIE") }
    public var hideOthers: String { t("Andere ausblenden", "Hide Others") }
    public var showAll: String { t("Alle einblenden", "Show All") }
    public var newTab: String { t("Neuer Tab", "New Tab") }
    public var newWindow: String { t("Neues Fenster", "New Window") }
    public var printMenu: String { t("Drucken…", "Print…") }
    public var closeAllTabs: String { t("Fenster schließen", "Close Window") }
    public var findNext: String { t("Weitersuchen", "Find Next") }
    public var findPrevious: String { t("Rückwärts suchen", "Find Previous") }
    public var reload: String { t("Neu laden", "Reload") }
    public var zoomIn: String { t("Vergrößern", "Zoom In") }
    public var zoomOut: String { t("Verkleinern", "Zoom Out") }
    public var actualSize: String { t("Originalgröße", "Actual Size") }
    public var back: String { t("Zurück", "Back") }
    public var forward: String { t("Vorwärts", "Forward") }
    public var zoomWindow: String { t("Zoomen", "Zoom") }
    public var previousTab: String { t("Vorherigen Tab zeigen", "Show Previous Tab") }
    public var nextTab: String { t("Nächsten Tab zeigen", "Show Next Tab") }
    public var installationChoice: String { t("Installation", "Installation") }
    public var open: String { t("Öffnen", "Open") }

    // MARK: Areas

    public var areaChoice: String { t("Bereich", "Area") }
    public var bookkeeping: String { t("Buchhaltung", "Bookkeeping") }
    public var servers: String { t("Server", "Servers") }

    // MARK: Strips

    public func foreignPage(_ host: String) -> String { t("Fremde Seite: \(host)", "Another site: \(host)") }
    public var backToMarie: String { t("Zurück zu MARIE", "Back to MARIE") }
    public func downloaded(_ name: String) -> String {
        t("„\(name)“ liegt in „Downloads“.", "“\(name)” is in Downloads.")
    }
    public func downloadFailed(_ name: String) -> String {
        t("„\(name)“ konnte nicht geladen werden.", "“\(name)” could not be downloaded.")
    }
    public func downloadQuestion(_ host: String) -> String {
        t("Datei von \(host) laden?", "Download a file from \(host)?")
    }
    public func downloadQuestionText(_ name: String) -> String {
        t("„\(name)“ kommt nicht von Ihrem MARIE. Laden Sie nur, was Sie erwarten.",
          "“\(name)” does not come from your MARIE. Download only what you expect.")
    }
    public var download: String { t("Laden", "Download") }
    public func downloadRefused(_ host: String) -> String { t("Download gesperrt: \(host)", "Download blocked: \(host)") }
    /// Above a dialog of a frame that belongs to no site with a name.
    public var unnamedPage: String { t("Eingebettete fremde Seite", "Embedded page of another site") }
    public var showInFinder: String { t("Im Finder zeigen", "Show in Finder") }
    public var close: String { t("Schließen", "Close") }
    public var findPrompt: String { t("Auf dieser Seite suchen", "Find on this page") }
    public var notFound: String { t("Nicht gefunden", "Not found") }

    // MARK: Pages of the app's own

    public var unreachableTitle: String { t("Der Server antwortet nicht", "The server does not answer") }
    public func unreachableText(_ host: String) -> String {
        t("\(host) ist nicht erreichbar. MARIE lädt die Seite, sobald der Server wieder antwortet.",
          "\(host) cannot be reached. MARIE loads the page as soon as the server answers again.")
    }
    public func unreachableForeignText(_ host: String) -> String {
        t("\(host) ist nicht erreichbar.", "\(host) cannot be reached.")
    }
    public var certificateTitle: String { t("Zertifikat nicht vertrauenswürdig", "Certificate not trusted") }
    public func certificateText(_ host: String) -> String {
        t("Dieser Mac vertraut dem Zertifikat von \(host) nicht. Die Verbindung wird deshalb nicht aufgebaut. "
            + "Dem Zertifikat (oder der Stelle, die es ausgestellt hat) muss dieser Mac vertrauen: in der "
            + "Schlüsselbundverwaltung importieren und dort auf „Immer vertrauen“ stellen.",
          "This Mac does not trust the certificate of \(host), so no connection is made. "
            + "This Mac has to trust the certificate (or the authority that issued it): import it in Keychain Access "
            + "and set it to “Always Trust”.")
    }
    public var loadFailedTitle: String { t("Die Seite konnte nicht geladen werden", "The page could not be loaded") }
    public var crashedText: String {
        t("Die Seite wurde unerwartet beendet, auch nach dem erneuten Laden.",
          "The page ended unexpectedly, also after loading it again.")
    }
    public var retry: String { t("Erneut versuchen", "Try again") }
    public var startServer: String { t("Starten", "Start") }

    // MARK: Questions

    public var unsavedTitle: String { t("Ungespeicherte Eingaben", "Unsaved input") }
    public func unsavedText(_ page: String) -> String {
        t("„\(page)“ hat Eingaben, die noch nicht gespeichert sind. Sie gehen verloren.",
          "“\(page)” has input that is not saved yet. It will be lost.")
    }
    public var discard: String { t("Verwerfen", "Discard") }

    // MARK: First start

    public var firstStartTitle: String { t("Mit MARIE verbinden", "Connect to MARIE") }
    public var firstStartText: String {
        t("Unter welcher Adresse läuft Ihr MARIE?", "At which address does your MARIE run?")
    }
    public var connect: String { t("Verbinden", "Connect") }
    public var checking: String { t("Wird geprüft …", "Checking …") }
    public var saveAnyway: String { t("Trotzdem speichern", "Save anyway") }
    public var probeNoAnswer: String {
        t("Unter dieser Adresse antwortet niemand.", "Nothing answers at this address.")
    }
    public var probeNotMarie: String {
        t("Unter dieser Adresse antwortet ein Server, aber kein MARIE.",
          "A server answers at this address, but it is not MARIE.")
    }
    public var probeUntrusted: String {
        t("Dieser Mac vertraut dem Zertifikat des Servers nicht. Er muss ihm zuerst vertrauen.",
          "This Mac does not trust the server's certificate. It has to trust it first.")
    }
}
