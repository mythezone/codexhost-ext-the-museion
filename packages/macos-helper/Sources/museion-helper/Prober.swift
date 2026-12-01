import Foundation
import AVFoundation
import CoreGraphics
import MuseionCore
import ScreenCaptureKit
import Speech

enum Prober {
    static let helperVersion = "0.1.0"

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
            let content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
            windows = content.windows.compactMap { win -> SourceWindowInfo? in
                guard let app = win.owningApplication else { return nil }
                if app.processID == myPid { return nil }
                let width = Int(win.frame.width)
                let height = Int(win.frame.height)
                if width < 160 || height < 120 { return nil }
                let bundleId = app.bundleIdentifier
                // Skip system chrome windows unless named
                let title = (win.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
                let owner = app.applicationName.trimmingCharacters(in: .whitespacesAndNewlines)
                if bundleId == "com.apple.WindowManager" || bundleId == "com.apple.controlcenter" {
                    return nil
                }
                if title.isEmpty && owner.isEmpty { return nil }
                return SourceWindowInfo(
                    windowId: win.windowID,
                    title: title.isEmpty ? owner : title,
                    ownerName: owner,
                    bundleId: bundleId,
                    width: width,
                    height: height
                )
            }
        }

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

    static func requestPermissions(includeMic: Bool, includeSpeech: Bool) async -> [String: Bool] {
        var screen = CGPreflightScreenCaptureAccess()
        if !screen {
            screen = CGRequestScreenCaptureAccess()
        }
        var mic = AVCaptureDevice.authorizationStatus(for: .audio) == .authorized
        if includeMic && !mic {
            mic = await AVCaptureDevice.requestAccess(for: .audio)
        }
        var speech = SFSpeechRecognizer.authorizationStatus() == .authorized
        if includeSpeech && !speech {
            speech = await withCheckedContinuation { cont in
                SFSpeechRecognizer.requestAuthorization { status in
                    cont.resume(returning: status == .authorized)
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
