import CoreText
import SwiftUI

struct KliAppTypography: Equatable, Sendable {
    static let systemFamilyTag = "__system__"
    static let defaultSize: Double = 13

    let family: String
    let baseSize: Double

    static let `default` = KliAppTypography(
        family: KliTerminalTheme.resolvePreferredAppFontFamily(),
        baseSize: defaultSize
    )

    static func resolve(familyRaw: String, size: Double) -> KliAppTypography {
        let clampedSize = min(18, max(10, size > 0 ? size : defaultSize))
        if familyRaw == systemFamilyTag {
            return KliAppTypography(family: systemFamilyTag, baseSize: clampedSize)
        }
        let resolved = KliTerminalTheme.resolvePreferredAppFontFamily(familyRaw)
        return KliAppTypography(family: resolved, baseSize: clampedSize)
    }

    func font(delta: Double = 0, weight: Font.Weight = .regular) -> Font {
        let size = max(8, baseSize + delta)
        if family == Self.systemFamilyTag {
            return .system(size: size, weight: weight)
        }
        let ctWeight = Self.coreTextWeight(for: weight)
        let traits: [CFString: Any] = [kCTFontWeightTrait: ctWeight]
        let attributes: [CFString: Any] = [
            kCTFontFamilyNameAttribute: family,
            kCTFontTraitsAttribute: traits,
        ]
        let descriptor = CTFontDescriptorCreateWithAttributes(attributes as CFDictionary)
        let ctFont = CTFontCreateWithFontDescriptor(descriptor, CGFloat(size), nil)
        return Font(ctFont)
    }

    func mono(delta: Double = 0, weight: Font.Weight = .regular) -> Font {
        let size = max(8, baseSize + delta)
        if family == Self.systemFamilyTag {
            return .system(size: size, weight: weight, design: .monospaced)
        }
        return font(delta: delta, weight: weight)
    }

    // Semantic scale relative to baseSize (default 13pt)
    var headline: Font { font(delta: 1.5, weight: .semibold) }
    var title: Font { font(delta: 1, weight: .semibold) }
    var body: Font { font(delta: 0, weight: .regular) }
    var bodyMedium: Font { font(delta: 0, weight: .medium) }
    var bodySemibold: Font { font(delta: 0, weight: .semibold) }
    var subheadline: Font { font(delta: -0.5, weight: .regular) }
    var sectionHeader: Font { font(delta: -1.0, weight: .semibold) }
    var caption: Font { font(delta: -1.5, weight: .regular) }
    var captionMedium: Font { font(delta: -1.5, weight: .medium) }
    var badge: Font { mono(delta: -2.5, weight: .semibold) }
    var micro: Font { mono(delta: -3.0, weight: .semibold) }

    private static func coreTextWeight(for weight: Font.Weight) -> Double {
        switch weight {
        case .ultraLight: -0.8
        case .thin: -0.6
        case .light: -0.4
        case .regular: 0.0
        case .medium: 0.23
        case .semibold: 0.3
        case .bold: 0.4
        case .heavy: 0.56
        case .black: 0.62
        default: 0.0
        }
    }
}

private struct KliTypographyEnvironmentKey: EnvironmentKey {
    static let defaultValue: KliAppTypography = .default
}

extension EnvironmentValues {
    var kliTypography: KliAppTypography {
        get { self[KliTypographyEnvironmentKey.self] }
        set { self[KliTypographyEnvironmentKey.self] = newValue }
    }
}

private struct KliAppTypographyModifier: ViewModifier {
    @AppStorage("kli-app-font-family") private var appFontFamily: String = ""
    @AppStorage("kli-app-font-size") private var appFontSize: Double = KliAppTypography.defaultSize

    func body(content: Content) -> some View {
        let typo = KliAppTypography.resolve(familyRaw: appFontFamily, size: appFontSize)
        content
            .environment(\.kliTypography, typo)
            .font(typo.body)
    }
}

extension View {
    func kliAppTypography() -> some View {
        modifier(KliAppTypographyModifier())
    }
}
