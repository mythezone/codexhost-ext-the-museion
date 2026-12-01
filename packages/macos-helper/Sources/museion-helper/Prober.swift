import AppKit
import Foundation
import AVFoundation
import CoreGraphics
import MuseionCore
import ScreenCaptureKit
import Speech

enum Prober {
    static let helperVersion = "0.1.2"

    static func probe() async -> ProbeReport {
        let screenAuth = CGPreflightScreenCaptureAccess()
        let micStatus = AVCaptureDevice.authorizationStatus(for: .audio)
        let speechStatus = SFSpeechRecognizer.authorizationStatus()

        let discovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.microphone, .external],
            mediaType: .audio,
            position: .unspecified
        )
        let defaultAudioId = AVCaptureDevice.default(for: .audio)?.uniqueID
        let inputs = discovery.devices.map {
            AudioInputDeviceInfo(
                id: $0.uniqueID,
                name: $0.localizedName,
                isDefault: $0.uniqueID == defaultAudioId
            )
        }

        var supportedLocales: [String] = []
        var installedLocales: [String] = []
        var speechAnalyzerSupported = false

        if #available(macOS 26.0, *) {
            speechAnalyzerSupported = SpeechTranscriber.isAvailable
            let supported = await SpeechTranscriber.supportedLocales
            let installed = await SpeechTranscriber.installedLocales
            supportedLocales = supported.map(\.identifier).sorted()
            installedLocales = installed.map(\.identifier).sorted()
        } else {
            supportedLocales = SFSpeechRecognizer.supportedLocales().map(\.identifier).sorted()
        }

        let os = ProcessInfo.processInfo.operatingSystemVersion
        let osStr = "\(os.majorVersion).\(os.minorVersion).\(os.patchVersion)"
        let exePath = CommandLine.arguments.first ?? ""

        return ProbeReport(
            platform: "darwin",
            osVersion: osStr,
            helperVersion: helperVersion,
            screenRecordingAuthorized: screenAuth,
            microphoneAuthorized: micStatus == .authorized,
            speechAuthorized: speechStatus == .authorized,
            speechAnalyzerSupported: speechAnalyzerSupported,
            supportedLocales: supportedLocales,
            installedLocales: installedLocales,
            audioInputs: inputs,
            executablePath: exePath
        )
    }

    struct SourcesSnapshot: Codable {
        let windows: [SourceWindowInfo]
        let audioInputs: [AudioInputDeviceInfo]
        let screenRecordingAuthorized: Bool
    }

    static func listSources() async throws -> SourcesSnapshot {
        let screenAuth = CGPreflightScreenCaptureAccess()
        var windows: [SourceWindowInfo] = []
        let myPid = ProcessInfo.processInfo.processIdentifier

        if screenAuth {
            let content = try? await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            if let scWindows = content?.windows {
                windows = scWindows.compactMap { win -> SourceWindowInfo? in
                    guard let app = win.owningApplication else { return nil }
                    if app.processID == myPid { return nil }
                    let width = Int(win.frame.width)
                    let height = Int(win.frame.height)
                    let bundleId = app.bundleIdentifier
                    let title = win.title ?? ""
                    let owner = app.applicationName
                    if WindowCatalog.isExcludedSystemChrome(
                        bundleId: bundleId,
                        title: title,
                        ownerName: owner,
                        width: width,
                        height: height
                    ) {
                        return nil
                    }
                    return WindowCatalog.buildWindowInfo(
                        windowId: win.windowID,
                        rawTitle: title,
                        ownerName: owner,
                        bundleId: bundleId,
                        width: width,
                        height: height
                    )
                }
            }
        }

        if windows.isEmpty {
            let options: CGWindowListOption = [.optionOnScreenOnly, .excludeDesktopElements]
            if let rawList = CGWindowListCopyWindowInfo(options, kCGNullWindowID) as? [[String: Any]] {
                windows = rawList.compactMap { entry -> SourceWindowInfo? in
                    guard let pidNum = entry[kCGWindowOwnerPID as String] as? NSNumber else { return nil }
                    let pid = pid_t(pidNum.int32Value)
                    if pid == myPid { return nil }
                    guard let widNum = entry[kCGWindowNumber as String] as? NSNumber else { return nil }
                    let layer = (entry[kCGWindowLayer as String] as? NSNumber)?.intValue ?? 0
                    guard let boundsDict = entry[kCGWindowBounds as String] as? NSDictionary,
                          let bounds = CGRect(dictionaryRepresentation: boundsDict)
                    else { return nil }
                    let width = Int(bounds.width)
                    let height = Int(bounds.height)
                    let app = NSRunningApplication(processIdentifier: pid)
                    let bundleId = app?.bundleIdentifier ?? ""
                    let owner = (entry[kCGWindowOwnerName as String] as? String)
                        ?? app?.localizedName
                        ?? ""
                    let rawTitle = entry[kCGWindowName as String] as? String
                    if WindowCatalog.isExcludedSystemChrome(
                        bundleId: bundleId,
                        title: rawTitle ?? "",
                        ownerName: owner,
                        width: width,
                        height: height,
                        layer: layer
                    ) {
                        return nil
                    }
                    return WindowCatalog.buildWindowInfo(
                        windowId: widNum.uint32Value,
                        rawTitle: rawTitle,
                        ownerName: owner,
                        bundleId: bundleId,
                        width: width,
                        height: height
                    )
                }
            }
        }

        windows = WindowCatalog.sortWindows(windows)

        let discovery = AVCaptureDevice.DiscoverySession(
            deviceTypes: [.microphone, .external],
            mediaType: .audio,
            position: .unspecified
        )
        let defaultAudioId = AVCaptureDevice.default(for: .audio)?.uniqueID
        let inputs = discovery.devices.map {
            AudioInputDeviceInfo(
                id: $0.uniqueID,
                name: $0.localizedName,
                isDefault: $0.uniqueID == defaultAudioId
            )
        }

        return SourcesSnapshot(
            windows: windows,
            audioInputs: inputs,
            screenRecordingAuthorized: screenAuth
        )
    }

    static func requestPermissions(
        includeMic: Bool,
        includeSpeech: Bool,
        openScreenSettings: Bool = false
    ) async -> [String: Bool] {
        var screen = CGPreflightScreenCaptureAccess()
        if !screen {
            screen = CGRequestScreenCaptureAccess()
        }
        if !screen && openScreenSettings {
            if let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture") {
                NSWorkspace.shared.open(url)
            }
        }
        var mic = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        if includeMic && !mic {
            mic = await AVCaptureDevice.requestAccess(for: .audio)
        }
        var speech = SFSpeechRecognizer.authorizationStatus() == .authorized
        if includeSpeech && !speech {
            speech = await withCheckedContinuation { cont in
                let lock = NSLock()
                var finished = false
                let finish: (Bool) -> Void = { granted in
                    lock.lock()
                    let shouldResume = !finished
                    if shouldResume { finished = true }
                    lock.unlock()
                    if shouldResume {
                        cont.resume(returning: granted)
                    }
                }
                DispatchQueue.global().asyncAfter(deadline: .now() + 2.0) {
                    finish(SFSpeechRecognizer.authorizationStatus() == .authorized)
                }
                SFSpeechRecognizer.requestAuthorization { status in
                    finish(status == .authorized)
                }
            }
        }
        return [
            "screenRecordingAuthorized": screen,
            "microphoneAuthorized": mic,
            "speechAuthorized": speech
        ]
    }
}
