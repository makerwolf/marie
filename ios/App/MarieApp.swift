import MobileCore
import ScanFeature
import SwiftUI
import WebFeature

@main
struct MarieApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var phase

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .tint(Theme.accent)
                .onChange(of: phase, initial: true) { _, phase in if phase == .active { model.becameActive() } }
        }
    }
}
