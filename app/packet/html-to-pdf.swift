// Renders a local HTML file to a paged A4 PDF with macOS's own WebKit, so a
// Doctor Packet can be downloaded as a real PDF without a browser or any
// third-party tool. Compiled on first use by app/packet/pdf.ts (needs the
// Xcode Command Line Tools), like the lab-PDF reader.
//
//   html-to-pdf <input.html> <output.pdf>
//
// Exit 0 on success; on failure, a message on stderr and exit 1.

import AppKit
import WebKit

final class Renderer: NSObject, WKNavigationDelegate {
  let input: URL
  let output: URL
  let window: NSWindow
  let webView: WKWebView

  init(input: URL, output: URL) {
    self.input = input
    self.output = output
    // A4 at 72 dpi; the window is never shown.
    let frame = NSRect(x: 0, y: 0, width: 595, height: 842)
    let config = WKWebViewConfiguration()
    // Colored tags, table headers and legend swatches are CSS backgrounds.
    config.preferences.shouldPrintBackgrounds = true
    webView = WKWebView(frame: frame, configuration: config)
    window = NSWindow(contentRect: frame, styleMask: [.borderless], backing: .buffered, defer: false)
    window.contentView = webView
    super.init()
    webView.navigationDelegate = self
  }

  func start() {
    webView.loadFileURL(input, allowingReadAccessTo: input.deletingLastPathComponent())
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    // Let layout and fonts settle before printing.
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { self.print() }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    fail("could not load the page: \(error.localizedDescription)")
  }

  func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
    fail("could not load the page: \(error.localizedDescription)")
  }

  func print() {
    let info = NSPrintInfo()
    info.paperSize = NSSize(width: 595.28, height: 841.89)
    info.topMargin = 36
    info.bottomMargin = 36
    info.leftMargin = 36
    info.rightMargin = 36
    info.horizontalPagination = .fit
    info.verticalPagination = .automatic
    info.isHorizontallyCentered = false
    info.isVerticallyCentered = false
    info.jobDisposition = .save
    info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = output
    let op = webView.printOperation(with: info)
    op.showsPrintPanel = false
    op.showsProgressPanel = false
    op.view?.frame = webView.bounds
    op.runModal(for: window, delegate: self, didRun: #selector(done(_:success:contextInfo:)), contextInfo: nil)
  }

  @objc func done(_ op: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?) {
    if success && FileManager.default.fileExists(atPath: output.path) {
      exit(0)
    }
    fail("printing to PDF did not finish")
  }
}

func fail(_ message: String) -> Never {
  FileHandle.standardError.write("html-to-pdf: \(message)\n".data(using: .utf8)!)
  exit(1)
}

let args = CommandLine.arguments
guard args.count == 3 else { fail("usage: html-to-pdf <input.html> <output.pdf>") }
let input = URL(fileURLWithPath: args[1])
let output = URL(fileURLWithPath: args[2])
guard FileManager.default.fileExists(atPath: input.path) else { fail("no such file: \(input.path)") }

let app = NSApplication.shared
app.setActivationPolicy(.prohibited)
let renderer = Renderer(input: input, output: output)
renderer.start()
// Give up rather than hang if WebKit never answers.
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { fail("timed out after 60 s") }
app.run()
