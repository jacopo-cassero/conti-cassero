// Crea l'icona del Mac: il logo con lo sfondo nero esterno tolto, su una piastra arancione arrotondata.
// Uso: swift mac/icona.swift icone/icona-512.png icone/icona-mac-1024.png
import AppKit

let args = CommandLine.arguments
guard args.count == 3, let src = NSImage(contentsOfFile: args[1])?.cgImage(forProposedRect: nil, context: nil, hints: nil) else {
    print("uso: icona.swift <logo.png> <uscita.png>"); exit(1)
}
let w = src.width, h = src.height
var px = [UInt8](repeating: 0, count: w * h * 4)
let cs = CGColorSpaceCreateDeviceRGB()
let ctx = CGContext(data: &px, width: w, height: h, bitsPerComponent: 8, bytesPerRow: w * 4, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
ctx.draw(src, in: CGRect(x: 0, y: 0, width: w, height: h))

// il nero vicino alle parti colorate (entro lo spessore di un contorno) resta: sono i contorni del logo;
// il nero più lontano, cioè lo sfondo, diventa trasparente
let scuro = { (i: Int) in px[i * 4] < 40 && px[i * 4 + 1] < 40 && px[i * 4 + 2] < 40 }
let spessore = 12
var dist = [Int](repeating: Int.max, count: w * h)
var fronte: [Int] = []
for i in 0..<(w * h) where !scuro(i) { dist[i] = 0; fronte.append(i) }
for d in 1...spessore {
    var nuovo: [Int] = []
    for i in fronte {
        let x = i % w, y = i / w
        for j in [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1] where j >= 0 && dist[j] == Int.max {
            dist[j] = d; nuovo.append(j)
        }
    }
    fronte = nuovo
}
for i in 0..<(w * h) where dist[i] == Int.max { px[i * 4] = 0; px[i * 4 + 1] = 0; px[i * 4 + 2] = 0; px[i * 4 + 3] = 0 }
let logo = ctx.makeImage()!

// piastra arancione con le misure delle icone del Mac (824 su 1024, angoli 185)
let S = 1024
let out = CGContext(data: nil, width: S, height: S, bitsPerComponent: 8, bytesPerRow: 0, space: cs, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
let piastra = CGRect(x: 100, y: 100, width: 824, height: 824)
out.setShadow(offset: CGSize(width: 0, height: -10), blur: 24, color: CGColor(gray: 0, alpha: 0.3))
out.addPath(CGPath(roundedRect: piastra, cornerWidth: 185, cornerHeight: 185, transform: nil))
// arancione scuro: si stacca dall'arancione chiaro delle tapparelle del logo
out.setFillColor(CGColor(red: 0xA8 / 255, green: 0x48 / 255, blue: 0x08 / 255, alpha: 1))
out.fillPath()
out.setShadow(offset: .zero, blur: 0, color: nil)
out.interpolationQuality = .high
out.draw(logo, in: piastra.insetBy(dx: 92, dy: 92))

let rep = NSBitmapImageRep(cgImage: out.makeImage()!)
try! rep.representation(using: .png, properties: [:])!.write(to: URL(fileURLWithPath: args[2]))
print("Creata: \(args[2])")
