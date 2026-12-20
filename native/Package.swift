// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "KliNative",
    platforms: [
        .macOS(.v14),
        .iOS(.v17),
    ],
    products: [
        .library(name: "KliCore", targets: ["KliCore"]),
        .executable(name: "KliMac", targets: ["KliMac"]),
    ],
    dependencies: [
        .package(url: "https://github.com/Lakr233/libghostty-spm.git", from: "2.2.2026121401"),
    ],
    targets: [
        .target(
            name: "KliCore",
            path: "Sources/KliCore"
        ),
        .executableTarget(
            name: "KliMac",
            dependencies: [
                "KliCore",
                .product(name: "GhosttyTerminal", package: "libghostty-spm"),
            ],
            path: "Sources/KliMac"
        ),
        .testTarget(
            name: "KliCoreTests",
            dependencies: ["KliCore"],
            path: "Tests/KliCoreTests"
        ),
    ],
    swiftLanguageModes: [.v6]
)
