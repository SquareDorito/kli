import AppKit
import Foundation
import UniformTypeIdentifiers

@MainActor
enum KliMediaPaste {
    private static let mediaDir = URL(fileURLWithPath: "/tmp/kli-media", isDirectory: true)

    private static func ensureMediaDir() throws -> URL {
        try FileManager.default.createDirectory(at: mediaDir, withIntermediateDirectories: true)
        return mediaDir
    }

    static func shellEscapePath(_ path: String) -> String {
        let safe = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "/._-~:@+"))
        if path.unicodeScalars.allSatisfy({ safe.contains($0) }) {
            return path
        }
        return "'" + path.replacingOccurrences(of: "'", with: "'\\''") + "'"
    }

    static func saveImage(_ image: NSImage, prefix: String = "kli-paste") -> URL? {
        guard let tiff = image.tiffRepresentation,
              let rep = NSBitmapImageRep(data: tiff),
              let png = rep.representation(using: .png, properties: [:])
        else { return nil }
        return savePNGData(png, prefix: prefix)
    }

    static func savePNGData(_ data: Data, prefix: String = "kli-paste") -> URL? {
        guard let dir = try? ensureMediaDir() else { return nil }
        let stamp = Int(Date().timeIntervalSince1970)
        let shortId = String(UUID().uuidString.prefix(6)).lowercased()
        let url = dir.appendingPathComponent("\(prefix)-\(stamp)-\(shortId).png")
        do {
            try data.write(to: url, options: .atomic)
            return url
        } catch {
            return nil
        }
    }

    /// Reads an image from NSPasteboard. When `allowWhenStringPresent` is false (default for Cmd+V in terminal),
    /// skips if plain text is also on the pasteboard so normal text pastes are unaffected.
    static func saveClipboardImage(allowWhenStringPresent: Bool = false) -> URL? {
        let pb = NSPasteboard.general
        if !allowWhenStringPresent {
            if let str = pb.string(forType: .string), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                // Only override string if it's purely a Finder file URL or no real text
                if !str.hasPrefix("file://") {
                    return nil
                }
            }
        }
        if let pngData = pb.data(forType: .png) {
            return savePNGData(pngData)
        }
        if let tiffData = pb.data(forType: .tiff),
           let rep = NSBitmapImageRep(data: tiffData),
           let pngData = rep.representation(using: .png, properties: [:])
        {
            return savePNGData(pngData)
        }
        if let img = NSImage(pasteboard: pb) {
            return saveImage(img)
        }
        return nil
    }

    /// Returns Finder file URLs on the clipboard if no plain-text string is present.
    static func clipboardFileURLs() -> [URL] {
        let pb = NSPasteboard.general
        if let str = pb.string(forType: .string), !str.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return []
        }
        guard let urls = pb.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL] else {
            return []
        }
        return urls
    }

    /// Returns a space-separated string of escaped file paths if the clipboard holds media (screenshot/image or copied Finder files).
    static func pasteableMediaFromClipboard() -> (text: String, summary: String)? {
        let files = clipboardFileURLs()
        if !files.isEmpty {
            let escaped = files.map { shellEscapePath($0.path) }.joined(separator: " ")
            let label = files.count == 1 ? files[0].lastPathComponent : "\(files.count) files"
            return (escaped + " ", "Pasted \(label)")
        }
        if let imgURL = saveClipboardImage(allowWhenStringPresent: false) {
            return (shellEscapePath(imgURL.path) + " ", "Pasted screenshot → \(imgURL.lastPathComponent)")
        }
        return nil
    }

    private final class PathCollector: @unchecked Sendable {
        private let lock = NSLock()
        private var items: [String] = []

        func append(_ path: String) {
            lock.lock()
            items.append(path)
            lock.unlock()
        }

        func snapshot() -> [String] {
            lock.lock()
            defer { lock.unlock() }
            return items
        }
    }

    /// Resolves dropped NSItemProviders (file URLs or images) into escaped file paths.
    static func extractDroppedPaths(providers: [NSItemProvider], completion: @escaping @MainActor ([String]) -> Void) {
        let group = DispatchGroup()
        let collector = PathCollector()

        for provider in providers {
            if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
                group.enter()
                provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
                    defer { group.leave() }
                    var url: URL?
                    if let data = item as? Data {
                        url = URL(dataRepresentation: data, relativeTo: nil)
                    } else if let direct = item as? URL {
                        url = direct
                    } else if let str = item as? String {
                        url = URL(string: str)
                    }
                    if let path = url?.path, !path.isEmpty {
                        collector.append(path)
                    }
                }
            } else if provider.hasItemConformingToTypeIdentifier(UTType.image.identifier) {
                group.enter()
                provider.loadDataRepresentation(forTypeIdentifier: UTType.image.identifier) { data, _ in
                    defer { group.leave() }
                    guard let data else { return }
                    let savedPath: String? = if let rep = NSBitmapImageRep(data: data),
                                                let png = rep.representation(using: .png, properties: [:])
                    {
                        DispatchQueue.main.sync {
                            KliMediaPaste.savePNGData(png, prefix: "kli-drop")?.path
                        }
                    } else {
                        nil
                    }
                    if let savedPath {
                        collector.append(savedPath)
                    }
                }
            }
        }

        group.notify(queue: .main) {
            completion(collector.snapshot())
        }
    }
}
