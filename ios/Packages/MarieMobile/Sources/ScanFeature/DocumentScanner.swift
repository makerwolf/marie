import SwiftUI
import VisionKit

/// Apple's scanner: finds the edges, straightens, takes one page after the other. A simulator and some iPads have none.
struct DocumentScanner: UIViewControllerRepresentable {
    enum Result {
        case pages([UIImage])
        case cancelled
        case failed
    }

    let done: (Result) -> Void

    static var isAvailable: Bool { VNDocumentCameraViewController.isSupported }

    func makeUIViewController(context: Context) -> VNDocumentCameraViewController {
        let scanner = VNDocumentCameraViewController()
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: VNDocumentCameraViewController, context: Context) {}
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }

    final class Coordinator: NSObject, VNDocumentCameraViewControllerDelegate {
        let done: (Result) -> Void
        init(done: @escaping (Result) -> Void) { self.done = done }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFinishWith scan: VNDocumentCameraScan) {
            done(.pages((0..<scan.pageCount).map(scan.imageOfPage)))
        }

        func documentCameraViewControllerDidCancel(_ controller: VNDocumentCameraViewController) { done(.cancelled) }

        func documentCameraViewController(_ controller: VNDocumentCameraViewController, didFailWithError error: any Error) {
            done(.failed)
        }
    }
}
