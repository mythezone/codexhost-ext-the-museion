// swift-tools-version: 6.2
import PackageDescription

let package = Package(
    name: "MuseionHelper",
    platforms: [
        .macOS(.v26)
    ],
    products: [
        .library(name: "MuseionCore", targets: ["MuseionCore"]),
        .executable(name: "museion-helper", targets: ["museion-helper"])
    ],
    targets: [
        .target(
            name: "MuseionCore",
            swiftSettings: [
                .swiftLanguageMode(.v5)
            ]
        ),
        .executableTarget(
            name: "museion-helper",
            dependencies: ["MuseionCore"],
            swiftSettings: [
                .swiftLanguageMode(.v5)
            ],
            linkerSettings: [
                .linkedFramework("ScreenCaptureKit"),
                .linkedFramework("Speech"),
                .linkedFramework("AVFoundation"),
                .linkedFramework("CoreAudio"),
                .linkedFramework("CoreMedia"),
                .linkedFramework("CoreVideo"),
                .linkedFramework("CoreGraphics"),
                .linkedFramework("Vision"),
                .linkedFramework("AppKit"),
                .linkedFramework("Carbon")
            ]
        ),
        .testTarget(
            name: "MuseionCoreTests",
            dependencies: ["MuseionCore"],
            swiftSettings: [
                .swiftLanguageMode(.v5)
            ]
        )
    ]
)
