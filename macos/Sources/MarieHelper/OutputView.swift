import AppKit
import MarieHelperCore
import SwiftUI

struct OutputView: View {
    let model: AppModel
    let environment: MarieEnvironment

    var body: some View {
        let run = model.runs[environment]
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text(run?.title ?? model.texts.noOutput).font(.headline)
                Spacer()
                if let run {
                    if run.isRunning {
                        ProgressView().controlSize(.small)
                        Text(model.texts.stillRunning).foregroundStyle(.secondary)
                        Button(model.texts.stopFollowing) { model.stopRun(environment) }
                    } else if run.cancelled {
                        Text(model.texts.aborted).foregroundStyle(.secondary)
                    } else if let code = run.exitCode {
                        Text(model.texts.finished(code)).foregroundStyle(code == 0 ? Color.secondary : Color.red)
                    }
                }
            }
            .padding(10)
            Divider()
            LogTextView(text: run?.buffer.text ?? "")
        }
        .frame(minWidth: 480, minHeight: 280)
        .navigationTitle(model.texts.outputTitle(environment))
    }
}

/// An AppKit text view: SwiftUI's `Text` is too slow for thousands of lines.
private struct LogTextView: NSViewRepresentable {
    let text: String

    func makeNSView(context: Context) -> NSScrollView {
        let scroll = NSTextView.scrollableTextView()
        if let view = scroll.documentView as? NSTextView {
            view.isEditable = false
            view.isSelectable = true
            view.usesFindBar = true
            view.font = .monospacedSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
            view.textColor = .textColor
            view.textContainerInset = NSSize(width: 6, height: 6)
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
