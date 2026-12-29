// The web view of emoji-macos.ts: FOLDER STYLE_SHEET SCRIPT. It writes what the script returns.
import AppKit
import WebKit

let folder = URL(fileURLWithPath: CommandLine.arguments[1])
let sheet = CommandLine.arguments[2]
let script = try String(contentsOfFile: CommandLine.arguments[3], encoding: .utf8)

func stop(_ reason: String) -> Never {
  FileHandle.standardError.write(Data("\(reason)\n".utf8))
  exit(1)
}

/// The files of the app, under the address that they have in it.
final class Files: NSObject, WKURLSchemeHandler {
  func webView(_ view: WKWebView, start task: WKURLSchemeTask) {
    let url = task.request.url!
    let page = "<!doctype html><meta charset=utf-8><link rel=stylesheet href=/assets/\(sheet)>"
    let isPage = url.path == "/"
    let types = ["css": "text/css", "ttf": "font/ttf", "woff2": "font/woff2"]
    let file = folder.appendingPathComponent(url.lastPathComponent)
    let data = isPage ? Data(page.utf8) : (try? Data(contentsOf: file)) ?? Data()
    let type = isPage ? "text/html" : types[url.pathExtension] ?? "application/octet-stream"
    task.didReceive(
      HTTPURLResponse(
        url: url, statusCode: data.isEmpty ? 404 : 200, httpVersion: "HTTP/1.1",
        headerFields: ["Content-Type": type])!)
    task.didReceive(data)
    task.didFinish()
  }
  func webView(_ view: WKWebView, stop task: WKURLSchemeTask) {}
}

final class Loaded: NSObject, WKNavigationDelegate {
  func webView(_ view: WKWebView, didFinish navigation: WKNavigation!) {
    view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
      switch result {
      case .success(let answer):
        print(answer as? String ?? "null")
        exit(0)
      case .failure(let error): stop("\(error)")
      }
    }
  }
  func webView(
    _ view: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) { stop("\(error)") }
}

// No icon in the Dock and no window: nothing of this is seen.
NSApplication.shared.setActivationPolicy(.prohibited)
let configuration = WKWebViewConfiguration()
configuration.websiteDataStore = .nonPersistent()
let files = Files()
configuration.setURLSchemeHandler(files, forURLScheme: "tauri")
let view = WKWebView(
  frame: NSRect(x: 0, y: 0, width: 800, height: 600), configuration: configuration)
let loaded = Loaded()
view.navigationDelegate = loaded
view.load(URLRequest(url: URL(string: "tauri://localhost/")!))
DispatchQueue.main.asyncAfter(deadline: .now() + 60) { stop("It took more than a minute.") }
NSApplication.shared.run()
