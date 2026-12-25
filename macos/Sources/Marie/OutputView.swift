import AppKit
import MarieCore
import SwiftUI

struct OutputView: View {
    let model: AppModel
    let environment: MarieEnvironment
    /// Where it stands in a tab, which finds in it.
    var area: ServerArea?

    var body: some View {
        let run = model.runs[environment]
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 10) {
                Text(run?.title ?? model.texts.noOutput)
                    .font(.system(size: 13, weight: .semibold))
                    .foregroundStyle(Theme.text)
                if let run {
                    if run.isRunning {
                        StatusPill(kind: .working, word: model.texts.stillRunning)
                    } else if run.cancelled {
                        StatusPill(kind: .idle, word: model.texts.aborted)
                    } else if let code = run.exitCode {
                        StatusPill(kind: code == 0 ? .running : .stopped, word: model.texts.finished(code))
                    }
                }
                Spacer()
                if run?.isRunning == true {
                    Button(model.texts.stopFollowing) { model.stopRun(environment) }
                        .buttonStyle(PanelButtonStyle(kind: .tinted))
                }
            }
            .padding(.horizontal, 14)
            .frame(height: 44)
            .background(Theme.bg)
            Rectangle().fill(Theme.line).frame(height: 1)
            LogTextView(text: run?.buffer.text ?? "") { area?.output = $0 }
                .id(environment)
        }
    }
}

/// An AppKit text view: SwiftUI's `Text` is too slow for thousands of lines.
private struct LogTextView: NSViewRepresentable {
    let text: String
    let made: (NSTextView) -> Void

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        if let view = scroll.documentView as? NSTextView {
            view.isEditable = false
            view.isSelectable = true
            view.usesFindBar = true
            view.font = .monospacedSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
            view.textColor = NSColor(Theme.text)
            view.backgroundColor = NSColor(Theme.surface)
            view.textContainerInset = NSSize(width: 10, height: 10)
            made(view)
        }
        return scroll
    }

    func updateNSView(_ scroll: NSScrollView, context: Context) {
        guard let view = scroll.documentView as? NSTextView, view.string != text else { return }
        // Follow the end unless the person has scrolled up.
        let atEnd = scroll.contentView.bounds.maxY >= view.frame.height - 30
        view.string = text
        if atEnd { view.scrollToEndOfDocument(nil) }
    }
}
