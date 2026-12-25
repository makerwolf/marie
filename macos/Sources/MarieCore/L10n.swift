import Foundation

/// The texts of the app: German first, English for everyone whose first language is not German.
public struct L10n: Sendable {
    public let german: Bool

    public init(preferredLanguages: [String] = Locale.preferredLanguages) {
        german = preferredLanguages.first.map { $0.lowercased().hasPrefix("de") } ?? true
    }

    private func t(_ de: String, _ en: String) -> String { german ? de : en }

    public func name(_ environment: MarieEnvironment) -> String {
        switch environment {
        case .development: t("Entwicklung", "Development")
        case .localProduction: t("Produktion (lokal)", "Production (local)")
        case .remoteProduction: t("Produktion (remote)", "Production (remote)")
        }
    }

    public func name(_ action: MarieAction, in environment: MarieEnvironment) -> String {
        switch action {
        case .migrate:
            environment == .development
                ? t("Migration", "Migrate") : t("Migrationen anwenden (up)", "Apply migrations (up)")
        case .start: t("Start", "Start")
        case .stop: t("Stopp", "Stop")
        case .restart: t("Neustart", "Restart")
        case .status: "Status"
        case .logs: "Logs"
        case .buildWeb: t("Web-App bauen", "Build web app")
        case .update: t("Aktualisieren", "Update")
        case .ship: "Ship"
        }
    }

    // MARK: Panel

    public var running: String { t("läuft", "running") }
    public var stopped: String { t("gestoppt", "stopped") }
    public var unknown: String { t("unbekannt", "unknown") }
    public var busy: String { t("arbeitet", "working") }
    public var notConfigured: String { t("nicht eingerichtet", "not set up") }
    public var more: String { t("Weitere Aktionen", "More actions") }
    public var openInBrowser: String { t("Im Browser öffnen", "Open in browser") }
    public var showOutput: String { t("Ausgabe anzeigen", "Show output") }
    public var output: String { t("Ausgabe", "Output") }
    public var cancel: String { t("Abbrechen", "Cancel") }
    public var settingsMenu: String { t("Einstellungen…", "Settings…") }
    public var settingsTitle: String { t("Einstellungen", "Settings") }
    public var quit: String { t("Beenden", "Quit") }
    public var openPanel: String { t("MARIE öffnen", "Open MARIE") }
    public var editMenu: String { t("Bearbeiten", "Edit") }
    public var undo: String { t("Widerrufen", "Undo") }
    public var redo: String { t("Wiederholen", "Redo") }
    public var cut: String { t("Ausschneiden", "Cut") }
    public var copy: String { t("Kopieren", "Copy") }
    public var paste: String { t("Einsetzen", "Paste") }
    public var selectAll: String { t("Alles auswählen", "Select All") }
    public var find: String { t("Suchen…", "Find…") }
    public var windowMenu: String { t("Fenster", "Window") }
    public var closeWindow: String { t("Schließen", "Close") }
    public var minimize: String { t("Im Dock ablegen", "Minimize") }
    public var openSettings: String { t("Einrichten…", "Set up…") }
    public func failed(_ action: String) -> String { t("\(action) fehlgeschlagen", "\(action) failed") }

    public func problem(_ error: PlanError) -> String {
        switch error {
        case .repositoryMissing:
            t("Ordner mit dem MARIE-Quellcode fehlt.", "The folder with the MARIE source is missing.")
        case .devURLInvalid:
            t("Die Entwicklungs-URL muss auf diesen Mac zeigen (127.0.0.1 oder localhost).",
              "The development URL must point to this Mac (127.0.0.1 or localhost).")
        case .deployDirMissing:
            t("Ordner mit „marie“ und „compose.yaml“ fehlt.", "The folder with “marie” and “compose.yaml” is missing.")
        case .remoteHostInvalid:
            t("Rechner fehlt oder ist ungültig (Benutzer@Rechner).", "Host missing or invalid (user@host).")
        case .remoteDirInvalid:
            t("Ordner auf dem Server ist ungültig.", "The folder on the server is invalid.")
        case .unavailableAction:
            t("Diese Aktion gibt es hier nicht.", "This action does not exist here.")
        }
    }

    // MARK: Confirmation

    public func confirmTitle(_ action: MarieAction, in environment: MarieEnvironment, of installation: String) -> String {
        "\(name(action, in: environment)): \(installation)?"
    }

    public func confirmText(_ action: MarieAction) -> String {
        switch action {
        case .stop:
            t("MARIE ist danach nicht erreichbar. Die Daten bleiben.",
              "MARIE will not be reachable afterwards. The data stays.")
        case .restart:
            t("MARIE ist währenddessen nicht erreichbar.", "MARIE will not be reachable meanwhile.")
        case .update:
            t("Backup, Neubau aus dem Quellcode, Migration und Neustart.",
              "Backup, rebuild from the source, migration and restart.")
        case .ship:
            t("Sendet den committeten Stand von main an den Server und aktualisiert ihn.",
              "Sends the committed state of main to the server and updates it.")
        default: ""
        }
    }

    public var quitTitle: String { t("Ein Befehl läuft noch", "A command is still running") }
    public var quitText: String {
        t("Beim Beenden wird er abgebrochen. Ein gestarteter Entwicklungsserver läuft weiter.",
          "Quitting aborts it. A development server that was started keeps running.")
    }
    public var quitAnyway: String { t("Trotzdem beenden", "Quit anyway") }

    // MARK: Output window

    public func outputTitle(_ installation: String) -> String {
        t("Ausgabe – \(installation)", "Output – \(installation)")
    }
    public var noOutput: String { t("Noch kein Befehl ausgeführt.", "No command run yet.") }
    public var stopFollowing: String { t("Stopp", "Stop") }
    public var stillRunning: String { t("läuft …", "running …") }
    public func finished(_ code: Int32) -> String { t("Beendet (Status \(code))", "Finished (status \(code))") }
    public var aborted: String { t("Abgebrochen.", "Aborted.") }
    public func couldNotStart(_ reason: String) -> String {
        t("Konnte nicht gestartet werden: \(reason)", "Could not be started: \(reason)")
    }
    public var serverComingUp: String {
        t("Server wird gestartet, warte auf Antwort …", "Starting the server, waiting for an answer …")
    }
    public var serverUp: String { t("Der Server läuft.", "The server is running.") }
    public var serverExited: String { t("Der Server hat sich beendet.", "The server has exited.") }
    public var serverSilent: String {
        t("Der Server antwortet noch nicht. Er läuft weiter; siehe Logs.",
          "The server does not answer yet. It keeps running; see the logs.")
    }

    // MARK: Messages of the development scripts

    public func nothingListens(_ port: Int) -> String {
        t("Auf Port \(port) läuft nichts.", "Nothing listens on port \(port).")
    }
    public func alreadyListening(_ port: Int) -> String {
        t("Auf Port \(port) läuft schon etwas; nicht gestartet.",
          "Something already listens on port \(port); not started.")
    }
    public func dockerListens(_ port: Int) -> String {
        t("Port \(port) gehört Docker; nichts beendet.", "Port \(port) belongs to Docker; nothing stopped.")
    }
    public func portStillBusy(_ port: Int) -> String {
        t("Port \(port) ist nach 15 s noch belegt.", "Port \(port) is still taken after 15 s.")
    }
    public var serverStopped: String { t("Server gestoppt.", "Server stopped.") }
    public var startedElsewhere: String {
        t("Hinweis: Der laufende Server wurde nicht von dieser App gestartet; seine Ausgabe steht nicht hier.",
          "Note: the running server was not started by this app; its output is not here.")
    }

    // MARK: Settings

    public var addressLabel: String { t("Adresse", "Address") }
    public var repoLabel: String { t("Quellcode-Ordner", "Source folder") }
    public var repoHelp: String {
        t("Der MARIE-Ordner, für die Entwicklung und für „ship“.", "The MARIE folder, for development and for “ship”.")
    }
    public var choose: String { t("Wählen…", "Choose…") }
    public var devURLHelp: String {
        t("Adresse des Entwicklungsservers auf diesem Mac.", "Address of the development server on this Mac.")
    }
    public var deployDirLabel: String { t("Installationsordner", "Installation folder") }
    public var deployDirHelp: String {
        t("Ordner mit „marie“ und „compose.yaml“; leer: „deploy“ im Quellcode.",
          "Folder with “marie” and “compose.yaml”; empty: “deploy” in the source.")
    }
    public var prodURLHelp: String {
        t("Adresse der lokalen Installation.", "Address of the local installation.")
    }
    public var projectLabel: String { t("Compose-Projekt", "Compose project") }
    public var projectHelp: String {
        t("Optional (MARIE_PROJECT); leer: „marie-app“.", "Optional (MARIE_PROJECT); empty: “marie-app”.")
    }
    public var envFileLabel: String { t("Env-Datei", "Env file") }
    public var envFileHelp: String {
        t("Optional (MARIE_ENV_FILE); leer: „.env“ im Installationsordner.",
          "Optional (MARIE_ENV_FILE); empty: “.env” in the installation folder.")
    }
    public var hostLabel: String { t("Rechner (SSH)", "Host (SSH)") }
    public var hostHelp: String {
        t("Zum Beispiel root@rechner; die Anmeldung muss mit Schlüssel gehen.",
          "For example root@host; sign-in must work with a key.")
    }
    public var remoteDirLabel: String { t("Ordner auf dem Server", "Folder on the server") }
    public var remoteDirHelp: String {
        t("Wo MARIE dort liegt, meist /opt/marie.", "Where MARIE lies there, usually /opt/marie.")
    }
    public var remoteURLHelp: String {
        t("Adresse, unter der MARIE erreichbar ist (für den Status).",
          "Address MARIE is reachable at (for the status).")
    }

    // MARK: Installations

    public var noInstallation: String {
        t("Noch keine Installation eingetragen.", "No installation entered yet.")
    }
    public var noAddress: String { t("keine Adresse", "no address") }
    public var unnamed: String { t("Ohne Namen", "Unnamed") }
    public var development: String { t("Entwicklung", "Development") }
    public var installationsTitle: String { t("Installationen", "Installations") }
    public var addInstallation: String { t("Installation hinzufügen", "Add installation") }
    public var nameLabel: String { "Name" }
    public var addressHelp: String {
        t("Adresse, unter der MARIE erreichbar ist.", "Address MARIE is reachable at.")
    }
    public func addressProblem(_ problem: AddressProblem) -> String {
        switch problem {
        case .empty, .invalid:
            t("Das ist keine gültige Adresse.", "This is not a valid address.")
        case .unsupportedScheme:
            t("Nur Adressen mit https:// oder http://.", "Only addresses with https:// or http://.")
        case .userInfo:
            t("Ohne Benutzername und Passwort eingeben.", "Enter it without user name and password.")
        case .insecure:
            t("Ohne https nur auf diesem Mac und in privaten Netzen.",
              "Without https only on this Mac and in private networks.")
        }
    }
    public var markDevelopment: String { t("Als Entwicklung kennzeichnen", "Mark as development") }
    public var standardLabel: String { t("Standard-Installation", "Standard installation") }
    public var remove: String { t("Entfernen", "Remove") }
    public var removeAsk: String { t("Entfernen…", "Remove…") }
    public func removeTitle(_ name: String) -> String { t("„\(name)“ entfernen?", "Remove “\(name)”?") }
    public var removeText: String {
        t("Der Eintrag wird aus der App entfernt. MARIE selbst und seine Daten bleiben.",
          "The entry is removed from the app. MARIE itself and its data stay.")
    }
    public var serverControl: String { t("Server-Steuerung", "Server control") }
    public var serverControlHelp: String {
        t("Starten, stoppen und aktualisieren von diesem Mac aus. Die Befehle laufen in einer Shell.",
          "Start, stop and update from this Mac. The commands run in a shell.")
    }
    public var operationLabel: String { t("Wird betrieben als", "Operated as") }
    public var notOperated: String { t("nicht von hier", "not from here") }
    public var listUnreadable: String {
        t("Die gespeicherte Liste der Installationen war nicht lesbar. Sie ist in den Einstellungen des Mac aufbewahrt.",
          "The stored list of installations could not be read. It is kept in the preferences of the Mac.")
    }
    public var oldAppTitle: String { t("„MARIE Helper“ läuft noch", "“MARIE Helper” is still running") }
    public var oldAppText: String {
        t("MARIE ersetzt ihn. Sie können ihn beenden und löschen; seine Einstellungen wurden übernommen.",
          "MARIE replaces it. You can quit and delete it; its settings were taken over.")
    }
    public var ok: String { "OK" }
}
