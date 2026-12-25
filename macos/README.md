# MARIE for the Mac

A menu bar app for macOS (14 or newer) that grows into the desktop app of [ADR-0072](../docs/adr/0072-desktop-app-for-macos.md).
It keeps a list of MARIE installations (name, address, development mark, one of them the standard) and shows their state.
With "Server-Steuerung" switched on in the settings it also operates up to three of them: the development server of the
source folder, a production installation on this Mac (Docker, `deploy/marie`) and one on a server reached through
SSH. For each: migrate, start, stop, restart, status and logs. German, or English when the Mac's first language is
not German.

## Build

```bash
cd macos
swift test
./build-app.sh      # -> macos/build/MARIE.app
```

The app is signed ad hoc: build it on the Mac that runs it. Move it to `/Applications` if it should stay.
Then open "Einstellungen…" in its panel. The settings are stored in the preferences of the Mac, not in the
repository.

The app replaces "MARIE Helper": at its first start it reads that app's preferences once, without changing them, and
enters its three installations with server control on. Quit and delete the old app by hand. A development server that the
old app started counts as started elsewhere; its log stays in `~/Library/Logs/MARIE Helper`.

## What each action runs

Development commands run with `/bin/bash -c` in the source folder, after `nvm use 24`. `marie` is the script of the
installation folder; remote commands run as
`ssh -o BatchMode=yes -o ConnectTimeout=10 <host> "<folder>/current/deploy/marie <command>"`.

| Action | Development | Production (local) | Production (remote) |
|---|---|---|---|
| Migration | `pnpm db:up && pnpm db:migrate` | `marie up` | (none: "ship" brings the migrations) |
| Start | port check, `pnpm db:up`, `MARIE_WEB_DIR=packages/web/dist pnpm server` | `marie up` | `marie up` |
| Stop | SIGTERM to the process listening on the port of the URL | `marie down` | `marie down` |
| Restart | stop, wait for the port (15 s), start | `marie down`, `marie up` | `marie down`, `marie up` |
| Status | health check, listening process, state of `marie-postgres-dev` | `marie status` | `marie status` |
| Logs | `tail -F` of the server log | `marie logs` | `marie logs` |
| Web-App bauen | `pnpm web:build` | | |
| Aktualisieren | | `marie update` | `marie update` |
| Ship | | | `deploy/proxmox/ship.sh <host>` with `MARIE_TARGET_DIR=<folder>` |

"Ship" is the prominent button of the remote installation, which has no "Migration". The row shows the one of start and stop
that fits the status; the other one is in the "…" menu, with "Web-App bauen" and "Aktualisieren".
Stop, restart, update and ship of a production installation ask first. "Status" in the panel is
`GET <url>/api/health`, every 10 seconds.

The development server is started detached and keeps running when the app quits. Its output is appended to
`~/Library/Logs/MARIE/dev-server.log`.

## Look

The panel uses MARIE's own colours (`packages/shared-ui/tokens.css`, copied into `Sources/Marie/Theme.swift`), light and dark, and MARIE's mark
(`packages/web/public/mark.svg`); the menu bar symbol is the mark without its square, with three dots under the M while a command runs.
`Marie --snapshot <folder>` writes pictures of the panel, the output window, the settings window and the menu bar symbol with invented states and ends; it runs
nothing. After a change of the look:

```bash
swift build && "$(swift build --show-bin-path)/Marie" --snapshot /tmp/marie-app
```

The app icon is the mark too. `build-app.sh` lets the program draw it (`Marie --iconset <folder.iconset>`, `AppIcon.swift`), so no picture
lies in the repository. Menu bar managers such as Thaw show the app icon for a hidden symbol they have no picture of.

## The symbol in the menu bar

A click opens the panel, a right click a short menu (open, settings, quit). The symbol is an `NSStatusItem` of its own (`StatusItem.swift`), not
SwiftUI's `MenuBarExtra`: that one does nothing when it is pressed through the accessibility interface, which is how menu bar managers such as Thaw
open a symbol they hide. While the symbol is hidden, the panel opens at the pointer. Its identifier "MARIE Helper" (the old name) must not change: the managers
sort it by that.

While a window is open (settings, or the output of a command, also minimized) the app stands in the Dock too; the panel alone does not bring it
there.

## Limits

- SSH must work with a key (`BatchMode`): no password is asked. A host that is not yet known is refused; connect
  once in a terminal first.
- "Stop" of the development server ends whatever listens on the port, also a server started elsewhere. The log of
  such a server is not available to the app.
- An address with a certificate the Mac does not trust (Caddy's internal authority, not yet installed) shows as
  "gestoppt".
- "ship" sends the committed `main`, not the working tree.
- Stopping the remote logs ends the SSH connection; `docker compose logs` on the server ends with its next line.
- One command per environment at a time; a followed log ends when another command of its environment starts.
- The log file of the development server is never shortened.
- Node 24 has to be installed with nvm under `~/.nvm`.
