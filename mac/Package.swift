// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "DSTranslate",
    platforms: [.macOS(.v13)],
    targets: [
        .target(name: "DSCore"),
        .executableTarget(name: "DSTranslate", dependencies: ["DSCore"]),
        .testTarget(name: "DSCoreTests", dependencies: ["DSCore"]),
    ]
)
