// Conti Cassero per Mac: una finestra che mostra l'app web contenuta nel pacchetto (cartella Resources/web).
// I file vengono serviti dall'indirizzo conti://app/ così il login resta salvato e i moduli JavaScript funzionano.
import Cocoa
import WebKit
import UniformTypeIdentifiers

final class Pacchetto: NSObject, WKURLSchemeHandler {
    let radice = Bundle.main.resourceURL!.appendingPathComponent("web")

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        guard let url = task.request.url else { return }
        var percorso = url.path
        if percorso.isEmpty || percorso == "/" { percorso = "/index.html" }
        let file = radice.appendingPathComponent(String(percorso.dropFirst())).standardizedFileURL
        guard file.path.hasPrefix(radice.standardizedFileURL.path), let dati = try? Data(contentsOf: file) else {
            task.didReceive(HTTPURLResponse(url: url, statusCode: 404, httpVersion: nil, headerFields: nil)!)
            task.didFinish()
            return
        }
        let tipo = UTType(filenameExtension: file.pathExtension)?.preferredMIMEType ?? "application/octet-stream"
        let risposta = HTTPURLResponse(url: url, statusCode: 200, httpVersion: nil, headerFields: ["Content-Type": tipo, "Content-Length": String(dati.count), "Cache-Control": "no-cache"])!
        task.didReceive(risposta)
        task.didReceive(dati)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}

final class App: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate {
    var finestra: NSWindow!
    var web: WKWebView!
    let pacchetto = Pacchetto()

    func applicationDidFinishLaunching(_ n: Notification) {
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(pacchetto, forURLScheme: "conti")
        cfg.websiteDataStore = .default()
        web = WKWebView(frame: .zero, configuration: cfg)
        web.uiDelegate = self
        web.navigationDelegate = self
        web.allowsBackForwardNavigationGestures = false

        finestra = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 820, height: 900), styleMask: [.titled, .closable, .miniaturizable, .resizable], backing: .buffered, defer: false)
        finestra.title = "Conti Cassero"
        finestra.minSize = NSSize(width: 380, height: 500)
        finestra.contentView = web
        finestra.setFrameAutosaveName("ContiCasseroFinestra")
        if !finestra.setFrameUsingName("ContiCasseroFinestra") { finestra.center() }
        finestra.makeKeyAndOrderFront(nil)

        creaMenu()
        web.load(URLRequest(url: URL(string: "conti://app/index.html")!))
        NSApp.activate(ignoringOtherApps: true)
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { true }

    func creaMenu() {
        let barra = NSMenu()
        let voceApp = NSMenuItem(); barra.addItem(voceApp)
        let menuApp = NSMenu()
        menuApp.addItem(withTitle: "Ricarica", action: #selector(ricarica), keyEquivalent: "r")
        menuApp.addItem(.separator())
        menuApp.addItem(withTitle: "Esci da Conti Cassero", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q")
        voceApp.submenu = menuApp
        // menu Modifica: senza questo copia e incolla non funzionano nei campi
        let voceMod = NSMenuItem(); barra.addItem(voceMod)
        let menuMod = NSMenu(title: "Modifica")
        menuMod.addItem(withTitle: "Annulla", action: Selector(("undo:")), keyEquivalent: "z")
        menuMod.addItem(withTitle: "Ripeti", action: Selector(("redo:")), keyEquivalent: "Z")
        menuMod.addItem(.separator())
        menuMod.addItem(withTitle: "Taglia", action: #selector(NSText.cut(_:)), keyEquivalent: "x")
        menuMod.addItem(withTitle: "Copia", action: #selector(NSText.copy(_:)), keyEquivalent: "c")
        menuMod.addItem(withTitle: "Incolla", action: #selector(NSText.paste(_:)), keyEquivalent: "v")
        menuMod.addItem(withTitle: "Seleziona tutto", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a")
        voceMod.submenu = menuMod
        NSApp.mainMenu = barra
    }

    @objc func ricarica() { web.reload() }

    // CONTI_PROVA=1: scrive cosa mostra la pagina e se raggiunge il database, poi chiude (serve solo per i controlli)
    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        guard ProcessInfo.processInfo.environment["CONTI_PROVA"] != nil else { return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) {
            let js = ProcessInfo.processInfo.environment["CONTI_PROVA_JS"] ?? "const r = await fetch(window.CONTI_CONFIG.supabaseUrl + '/auth/v1/settings', {headers:{apikey: window.CONTI_CONFIG.supabaseAnonKey}}).then(x => 'database ' + x.status).catch(e => 'database errore ' + e); return r + ' | supabase ' + (typeof window.supabase) + ' | ' + document.querySelector('main').innerText.slice(0, 600).split(String.fromCharCode(10)).join(' · ');"
            webView.callAsyncJavaScript(js, arguments: [:], in: nil, in: .page) { res in
                switch res {
                case .success(let v): print("PROVA:", v as? String ?? "")
                case .failure(let e): print("PROVA errore:", e)
                }
                exit(0)
            }
        }
    }

    // scelta di foto e video da caricare
    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = parameters.allowsMultipleSelection
        p.canChooseDirectories = false
        p.allowedContentTypes = [.image, .movie]
        p.beginSheetModal(for: finestra) { r in completionHandler(r == .OK ? p.urls : nil) }
    }

    // i link esterni (scarica file, siti) si aprono nel browser
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = action.request.url, u.scheme != "conti", u.scheme != "about", action.targetFrame?.isMainFrame == true {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
}

let app = NSApplication.shared
let delegato = App()
app.delegate = delegato
app.setActivationPolicy(.regular)
app.run()
