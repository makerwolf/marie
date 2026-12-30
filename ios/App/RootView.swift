import CalculatorFeature
import MobileCore
import ScanFeature
import SwiftUI
import WebFeature

struct RootView: View {
    @Bindable var model: AppModel

    var body: some View {
        if model.connection.server == nil {
            ConnectView(connection: model.connection) { model.serverChanged() }
        } else {
            NavigationStack(path: $model.path) {
                HomeView(model: model)
                    .navigationDestination(for: Area.self) { area in
                        switch area {
                        case .bookkeeping: if let page = model.page { WebScreen(page: page).modifier(HomeButton(path: $model.path)) }
                        case .calculator:
                            TellView(flow: model.tell, signIn: { model.path = [.bookkeeping] }, showAll: { model.open("/calculator") })
                        }
                    }
            }
            .scanFlow(model.scan)
        }
    }
}

/// Instead of the back button, whose swipe belongs to the pages of the web app.
private struct HomeButton: ViewModifier {
    @Binding var path: [Area]

    func body(content: Content) -> some View {
        content
            .navigationBarBackButtonHidden()
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button(Texts.current.home, systemImage: "house") { path = [] }
                }
            }
    }
}

/// The first screen: scanning first, then what became of the last receipts, telling a project, and the rest of MARIE.
struct HomeView: View {
    let model: AppModel
    @State private var showsSettings = false
    private let texts = Texts.current

    private var host: String { model.connection.server?.host ?? "" }

    var body: some View {
        List {
            Section {
                ScanButtons(flow: model.scan)
                    .listRowInsets(EdgeInsets())
                    .listRowBackground(Color.clear)
            }
            if !model.sender.entries.isEmpty {
                Section(texts.receiptsOnTheirWay) {
                    ForEach(model.sender.entries.reversed()) { entry in
                        SentRow(entry: entry, sender: model.sender, host: host, signIn: { model.path = [.bookkeeping] }, open: { model.open("/receipts/\($0.lowercased())") })
                    }
                }
            }
            Section {
                if model.connection.account.may("estimates:write") {
                    AreaLink(
                        area: .calculator, title: texts.tellProject, symbol: "mic",
                        about: model.tell.draft.isEmpty ? texts.tellProjectAbout : texts.tellProjectBegun)
                }
                AreaLink(
                    area: .bookkeeping, title: model.connection.account == .signedOut ? texts.signIn : texts.bookkeeping,
                    symbol: "book.closed", about: texts.text(model.connection.account, host: host))
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle("MARIE")
        .toolbar { Button(texts.settings, systemImage: "gearshape") { showsSettings = true } }
        .sheet(isPresented: $showsSettings) {
            NavigationStack {
                ConnectView(connection: model.connection, isChange: true) {
                    showsSettings = false
                    model.serverChanged()
                }
            }
        }
    }
}

private struct AreaLink: View {
    let area: Area
    let title: String
    let symbol: String
    let about: String

    var body: some View {
        NavigationLink(value: area) {
            Label {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title)
                    Text(about).font(.subheadline).foregroundStyle(Theme.muted)
                }
            } icon: {
                Image(systemName: symbol)
            }
        }
    }
}

/// The address of the server, at the first start and later in the settings.
struct ConnectView: View {
    let connection: Connection
    var isChange = false
    let connected: () -> Void

    @State private var address = ""
    @State private var problem: Connection.Problem?
    @State private var isChecking = false
    @Environment(\.dismiss) private var dismiss
    private let texts = Texts.current

    var body: some View {
        Form {
            Section {
                TextField(texts.address, text: $address, prompt: Text(verbatim: "https://marie.example"))
                    .keyboardType(.URL)
                    .textContentType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit { connect() }
                    .onChange(of: address) { problem = nil }
            } header: {
                if !isChange {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(texts.connectTitle).font(.largeTitle.bold()).foregroundStyle(Theme.text)
                        Text(texts.connectText).font(.body).foregroundStyle(Theme.muted)
                    }
                    .textCase(nil)
                    .padding(.top, 48)
                    .padding(.bottom, 12)
                    .listRowInsets(EdgeInsets())
                }
            } footer: {
                if let problem {
                    Text(texts.text(problem)).foregroundStyle(Theme.danger)
                } else if isChange {
                    Text(texts.changeServerFooter)
                }
            }
            Section {
                VStack(spacing: 12) {
                    Button { connect() } label: { if isChecking { ProgressView().tint(Theme.onAccent) } else { Text(texts.connect) } }
                        .buttonStyle(ProminentButtonStyle())
                    if problem == .noAnswer {
                        Button(texts.connectAnyway) { connect(anyway: true) }.buttonStyle(SecondaryButtonStyle())
                    }
                }
                .disabled(isChecking)
                .listRowInsets(EdgeInsets())
                .listRowBackground(Color.clear)
            }
        }
        .scrollContentBackground(.hidden)
        .background(Theme.bg)
        .navigationTitle(isChange ? texts.settings : "")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if isChange { ToolbarItem(placement: .cancellationAction) { Button(texts.cancel) { dismiss() } } }
        }
        .onAppear { if address.isEmpty { address = connection.server?.address ?? "" } }
    }

    private func connect(anyway: Bool = false) {
        guard !isChecking else { return }
        isChecking = true
        Task {
            defer { isChecking = false }
            do throws(Connection.Problem) {
                try await connection.connect(address, anyway: anyway)
                connected()
            } catch {
                problem = error
            }
        }
    }
}

extension Texts {
    var home: String { t("Start", "Home") }
}
