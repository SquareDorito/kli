#!/usr/bin/env swift
import AppKit
import CoreGraphics
import Foundation

guard CommandLine.arguments.count >= 2 else {
    fputs("Usage: generate-mac-icon.swift <output-dir-for-iconset>\n", stderr)
    exit(1)
}

let iconsetPath = CommandLine.arguments[1]
let fm = FileManager.default
try fm.createDirectory(atPath: iconsetPath, withIntermediateDirectories: true)

func renderIcon(size: Int) -> Data? {
    let s = CGFloat(size)
    let colorSpace = CGColorSpaceCreateDeviceRGB()
    guard let ctx = CGContext(
        data: nil,
        width: size,
        height: size,
        bitsPerComponent: 8,
        bytesPerRow: size * 4,
        space: colorSpace,
        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
    ) else { return nil }

    ctx.setAllowsAntialiasing(true)
    ctx.setShouldAntialias(true)

    // macOS squircle-like rounded rect inset slightly for standard icon canvas
    let inset = s * 0.08
    let rect = CGRect(x: inset, y: inset, width: s - inset * 2, height: s - inset * 2)
    let radius = rect.width * 0.225
    let path = CGPath(roundedRect: rect, cornerWidth: radius, cornerHeight: radius, transform: nil)

    // Deep charcoal gradient background matching KLI dark surface (#1a1c20 -> #262a30)
    ctx.saveGState()
    ctx.addPath(path)
    ctx.clip()
    let bgColors = [
        CGColor(red: 0.10, green: 0.11, blue: 0.13, alpha: 1.0),
        CGColor(red: 0.16, green: 0.17, blue: 0.20, alpha: 1.0),
    ] as CFArray
    if let grad = CGGradient(colorsSpace: colorSpace, colors: bgColors, locations: [0.0, 1.0]) {
        ctx.drawLinearGradient(
            grad,
            start: CGPoint(x: 0, y: 0),
            end: CGPoint(x: s, y: s),
            options: []
        )
    }

    // Subtle cyan top-left ambient glow
    let glowColors = [
        CGColor(red: 0.0, green: 0.95, blue: 1.0, alpha: 0.16),
        CGColor(red: 0.0, green: 0.95, blue: 1.0, alpha: 0.0),
    ] as CFArray
    if let radial = CGGradient(colorsSpace: colorSpace, colors: glowColors, locations: [0.0, 1.0]) {
        ctx.drawRadialGradient(
            radial,
            startCenter: CGPoint(x: s * 0.30, y: s * 0.72),
            startRadius: 0,
            endCenter: CGPoint(x: s * 0.30, y: s * 0.72),
            endRadius: s * 0.55,
            options: []
        )
    }
    ctx.restoreGState()

    // Crisp subtle inner cyan rim
    ctx.saveGState()
    ctx.addPath(path)
    ctx.setStrokeColor(CGColor(red: 0.0, green: 0.92, blue: 1.0, alpha: 0.38))
    ctx.setLineWidth(max(1.0, s * 0.014))
    ctx.strokePath()
    ctx.restoreGState()

    // Terminal chevron ">" in bright cyan (#00ffff)
    let strokeW = max(1.5, s * 0.072)
    ctx.saveGState()
    ctx.setStrokeColor(CGColor(red: 0.0, green: 0.96, blue: 1.0, alpha: 1.0))
    ctx.setLineWidth(strokeW)
    ctx.setLineCap(.round)
    ctx.setLineJoin(.round)
    ctx.move(to: CGPoint(x: s * 0.27, y: s * 0.65))
    ctx.addLine(to: CGPoint(x: s * 0.48, y: s * 0.50))
    ctx.addLine(to: CGPoint(x: s * 0.27, y: s * 0.35))
    ctx.strokePath()

    // Cursor underscore "_" in emerald green (#5fd787)
    ctx.setStrokeColor(CGColor(red: 0.37, green: 0.84, blue: 0.53, alpha: 1.0))
    ctx.move(to: CGPoint(x: s * 0.54, y: s * 0.35))
    ctx.addLine(to: CGPoint(x: s * 0.74, y: s * 0.35))
    ctx.strokePath()
    ctx.restoreGState()

    // Subtle status dot accent in top-right
    let dotR = s * 0.042
    let dotRect = CGRect(x: s * 0.73 - dotR, y: s * 0.73 - dotR, width: dotR * 2, height: dotR * 2)
    ctx.setFillColor(CGColor(red: 0.37, green: 0.84, blue: 0.53, alpha: 0.95))
    ctx.fillEllipse(in: dotRect)

    guard let cgImage = ctx.makeImage() else { return nil }
    let rep = NSBitmapImageRep(cgImage: cgImage)
    return rep.representation(using: .png, properties: [:])
}

let specs: [(String, Int)] = [
    ("icon_16x16.png", 16),
    ("icon_16x16@2x.png", 32),
    ("icon_32x32.png", 32),
    ("icon_32x32@2x.png", 64),
    ("icon_128x128.png", 128),
    ("icon_128x128@2x.png", 256),
    ("icon_256x256.png", 256),
    ("icon_256x256@2x.png", 512),
    ("icon_512x512.png", 512),
    ("icon_512x512@2x.png", 1024),
]

for (name, px) in specs {
    guard let png = renderIcon(size: px) else {
        fputs("Failed to render \(name)\n", stderr)
        exit(1)
    }
    try png.write(to: URL(fileURLWithPath: "\(iconsetPath)/\(name)"))
}
