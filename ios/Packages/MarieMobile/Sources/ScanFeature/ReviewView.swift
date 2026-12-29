import MobileCore
import SwiftUI

/// The scanned receipt, page by page: save it, or add pages.
struct ReviewView: View {
    let flow: ScanFlow
    @State private var shown: UUID?
    @State private var asksToDiscard = false

    private let texts = Texts.current
    private var pages: [ScanDraft.Page] { flow.draft.pages }
    private var index: Int? { pages.firstIndex { $0.id == shown } }

    var body: some View {
        NavigationStack {
            TabView(selection: $shown) {
                ForEach(pages) { page in
                    PageView(file: page.file)
                        .accessibilityElement()
                        .accessibilityAddTraits(.isImage)
                        .accessibilityLabel(texts.page((pages.firstIndex(of: page) ?? 0) + 1, of: pages.count))
                        .tag(Optional(page.id))
                }
            }
            .tabViewStyle(.page(indexDisplayMode: .never))
            .background(Theme.sunken)
            .safeAreaInset(edge: .bottom, spacing: 0) { controls }
            .navigationTitle(index.map { texts.page($0 + 1, of: pages.count) } ?? texts.receipt)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(texts.discard, systemImage: "xmark") { asksToDiscard = true }
                        .confirmationDialog(texts.discardTitle, isPresented: $asksToDiscard, titleVisibility: .visible) {
                            Button(texts.discardScan, role: .destructive) { flow.discard() }
                        }
                }
                ToolbarItem(placement: .primaryAction) { pageMenu }
            }
        }
        .disabled(flow.isWorking)
        .overlay { if flow.isWorking { ProgressView().controlSize(.large) } }
        .onAppear { shown = shown ?? pages.first?.id }
        .onChange(of: pages) { old, new in
            // A new page is what the person wants to see; after a removed one, its neighbour.
            if let added = new.first(where: { !old.contains($0) }) {
                shown = added.id
            } else if index == nil, let gone = old.firstIndex(where: { $0.id == shown }) {
                shown = new.isEmpty ? nil : new[min(gone, new.count - 1)].id
            }
        }
        .interactiveDismissDisabled()
    }

    private var pageMenu: some View {
        Menu(texts.pageActions, systemImage: "ellipsis") {
            Button(texts.addPhoto, systemImage: "photo.badge.plus") { flow.choosesPhotos = true }
            if let shown, let index {
                Button(texts.moveEarlier, systemImage: "arrow.left") { flow.draft.move(shown, by: -1) }.disabled(index == 0)
                Button(texts.moveLater, systemImage: "arrow.right") { flow.draft.move(shown, by: 1) }.disabled(index == pages.count - 1)
                Button(texts.removePage, systemImage: "trash", role: .destructive) { flow.remove(shown) }
            }
        }
    }

    private var controls: some View {
        VStack(spacing: 12) {
            if pages.count > 1 { strip }
            HStack(spacing: 12) {
                Button { flow.scan() } label: { Label(texts.addPage, systemImage: "plus") }
                    .buttonStyle(SecondaryButtonStyle())
                Button { Task { await flow.save() } } label: { Text(texts.save) }
                    .buttonStyle(ProminentButtonStyle())
            }
            .frame(maxWidth: 560)
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .frame(maxWidth: .infinity)
        .background(Theme.bg)
        .overlay(alignment: .top) { Theme.line.frame(height: 1) }
    }

    private var strip: some View {
        ScrollViewReader { scroll in
            ScrollView(.horizontal) {
                HStack(spacing: 8) {
                    ForEach(Array(pages.enumerated()), id: \.element.id) { number, page in
                        Button { withAnimation { shown = page.id } } label: {
                            Thumbnail(file: page.file)
                                .overlay {
                                    RoundedRectangle(cornerRadius: 6)
                                        .strokeBorder(page.id == shown ? Theme.accent : Theme.line, lineWidth: page.id == shown ? 3 : 1)
                                }
                        }
                        .accessibilityLabel(texts.page(number + 1, of: pages.count))
                        .accessibilityAddTraits(page.id == shown ? .isSelected : [])
                        .id(page.id)
                    }
                }
                .frame(maxWidth: .infinity)
            }
            .scrollIndicators(.hidden)
            .onChange(of: shown) { _, new in withAnimation { scroll.scrollTo(new) } }
        }
    }
}

private struct Thumbnail: View {
    let file: URL
    @State private var image: UIImage?

    var body: some View {
        ZStack {
            Theme.surface
            if let image { Image(uiImage: image).resizable().scaledToFill() }
        }
        .frame(width: 44, height: 58)
        .clipShape(RoundedRectangle(cornerRadius: 6))
        .task(id: file) {
            image = await Task.detached { UIImage(contentsOfFile: file.path)?.preparingThumbnail(of: CGSize(width: 176, height: 232)) }.value
        }
    }
}

/// One page, to be enlarged with two fingers or a double tap: is everything readable?
private struct PageView: UIViewRepresentable {
    let file: URL

    func makeUIView(context: Context) -> ZoomView { ZoomView(UIImage(contentsOfFile: file.path)) }
    func updateUIView(_ view: ZoomView, context: Context) {}

    final class ZoomView: UIScrollView, UIScrollViewDelegate {
        private let picture: UIImageView

        init(_ image: UIImage?) {
            picture = UIImageView(image: image)
            super.init(frame: .zero)
            picture.contentMode = .scaleAspectFit
            addSubview(picture)
            delegate = self
            minimumZoomScale = 1
            maximumZoomScale = 6
            showsHorizontalScrollIndicator = false
            showsVerticalScrollIndicator = false
            contentInsetAdjustmentBehavior = .never
            let twice = UITapGestureRecognizer(target: self, action: #selector(toggle))
            twice.numberOfTapsRequired = 2
            addGestureRecognizer(twice)
        }

        required init?(coder: NSCoder) { nil }

        override func layoutSubviews() {
            super.layoutSubviews()
            guard zoomScale == 1, picture.frame.size != bounds.size else { return }
            picture.frame = CGRect(origin: .zero, size: bounds.size).insetBy(dx: 12, dy: 12)
            contentSize = bounds.size
        }

        func viewForZooming(in scrollView: UIScrollView) -> UIView? { picture }

        @objc private func toggle(_ tap: UITapGestureRecognizer) {
            if zoomScale > 1 { return setZoomScale(1, animated: true) }
            let point = tap.location(in: picture), size = CGSize(width: bounds.width / 3, height: bounds.height / 3)
            zoom(to: CGRect(x: point.x - size.width / 2, y: point.y - size.height / 2, width: size.width, height: size.height), animated: true)
        }
    }
}
