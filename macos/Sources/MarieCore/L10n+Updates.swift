extension L10n {
    public var checkForUpdates: String { t("Nach Updates suchen …", "Check for Updates …") }
    public func installUpdate(_ version: String) -> String {
        t("Neu starten und Version \(version) installieren", "Restart and Install Version \(version)")
    }

    public func updateTitle(_ version: String) -> String {
        t("Neue Version \(version)", "New version \(version)")
    }
    public var updateReady: String {
        t("Geladen. Sie wird beim nächsten Beenden installiert.", "Loaded. It will be installed the next time you quit.")
    }
    public var updateWaits: String {
        t("Geladen. Der Neustart ist möglich, sobald der laufende Befehl fertig ist.",
          "Loaded. You can restart once the running command has finished.")
    }
    public var updateFound: String { t("Sie ist noch nicht geladen.", "It has not been loaded yet.") }
    public var restartNow: String { t("Jetzt neu starten", "Restart now") }
    public var showUpdate: String { t("Ansehen …", "Show …") }

    public var updatesHeading: String { t("Updates der App", "Updates of the app") }
    public var updatesLook: String { t("Einmal am Tag nach Updates suchen", "Look for updates once a day") }
    public var updatesInstall: String {
        t("Updates laden und beim Beenden installieren", "Load updates and install them when quitting")
    }
    public var updatesHelp: String {
        t("Dafür fragt die App makerwolf.github.io, ohne Angaben über Sie oder Ihre Installationen. Ihren Server aktualisiert sie nicht.",
          "The app asks makerwolf.github.io for this and tells it nothing about you or your installations. It does not update your server.")
    }
    public var updatesOwnBuild: String {
        t("Diese App ist selbst gebaut und aktualisiert sich nicht von allein.",
          "This app is a build of your own and does not update itself.")
    }
    public func version(_ version: String) -> String { t("Version \(version)", "Version \(version)") }
}
