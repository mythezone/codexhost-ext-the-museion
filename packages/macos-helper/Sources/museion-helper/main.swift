import AppKit
import Foundation
import MuseionCore

@main
struct MuseionHelperApp {
    static func main() async {
        let args = Array(CommandLine.arguments.dropFirst())
        let command = args.first ?? "probe"

        switch command {
        case "probe":
            let report = await Prober.probe()
            printJson(report)
        case "request-permissions":
            let includeMic = args.contains("--mic")
            let includeSpeech = args.contains("--speech")
            let openSettings = args.contains("--open-settings")
            let result = await Prober.requestPermissions(
                includeMic: includeMic,
                includeSpeech: includeSpeech,
                openScreenSettings: openSettings
            )
            printJson(result)
        case "list-sources":
            do {
                let sources = try await Prober.listSources()
                printJson(sources)
            } catch {
                fputs("{\"error\":\(jsonString(error.localizedDescription))}\n", stderr)
                exit(1)
            }
        case "run":
            await runDaemon(args: Array(args.dropFirst()))
        default:
            fputs("Usage: museion-helper <probe|request-permissions|list-sources|run> [options]\n", stderr)
            exit(2)
        }
    }

    static func runDaemon(args: [String]) async {
        var meetingDirPath: String?
        var windowId: UInt32?
        var bundleId: String?
        var micEnabled = false
        var keepAudio = false
        var localeId = "zh-CN"

        var i = 0
        while i < args.count {
            let arg = args[i]
            switch arg {
            case "--meeting-dir":
                i += 1
                if i < args.count { meetingDirPath = args[i] }
            case "--window-id":
                i += 1
                if i < args.count { windowId = UInt32(args[i]) }
            case "--bundle-id":
                i += 1
                if i < args.count { bundleId = args[i] }
            case "--mic":
                micEnabled = true
            case "--keep-audio":
                keepAudio = true
            case "--locale":
                i += 1
                if i < args.count { localeId = args[i] }
            default:
                break
            }
            i += 1
        }

        guard let meetingDirPath, !meetingDirPath.isEmpty else {
            JsonIO.shared.emitError("INVALID_ARGS", "--meeting-dir is required")
            exit(2)
        }
        let meetingDir = URL(fileURLWithPath: meetingDirPath, isDirectory: true)
        let session = CaptureSession(
            meetingDir: meetingDir,
            windowId: windowId,
            bundleId: bundleId,
            micEnabled: micEnabled,
            keepAudio: keepAudio,
            localeId: localeId
        )

        let hotkeys = GlobalHotkeyManager()
        hotkeys.onTrigger = { action, label in
            struct HotkeyPayload: Encodable {
                let action: String
                let label: String
                let timestampMs: Int64
            }
            JsonIO.shared.emit("hotkey", HotkeyPayload(action: action, label: label, timestampMs: session.relativeMs()))
        }
        let conflicts: [String] = await MainActor.run {
            hotkeys.registerAll()
        }

        await session.start(micEnabled: micEnabled, hotkeyConflicts: conflicts)

        // Read stdin JSONL commands asynchronously without blocking main RunLoop
        let inputTask = Task.detached {
            while let line = readLine(strippingNewline: true) {
                let trimmed = line.trimmingCharacters(in: .whitespacesAndNewlines)
                if trimmed.isEmpty { continue }
                guard let data = trimmed.data(using: .utf8),
                      let cmd = try? JSONDecoder().decode(HelperCommandEnvelope.self, from: data)
                else {
                    JsonIO.shared.emitError("BAD_COMMAND", "Invalid JSONL command")
                    continue
                }
                await session.handleCommand(cmd)
                if cmd.op == "stop" {
                    break
                }
            }
            await session.stop()
            await MainActor.run {
                hotkeys.unregisterAll()
                CFRunLoopStop(CFRunLoopGetMain())
            }
        }

        await MainActor.run {
            _ = NSApplication.shared
            CFRunLoopRun()
        }
        _ = await inputTask.value
    }

    private static func printJson<T: Encodable>(_ value: T) {
        let enc = JSONEncoder()
        enc.outputFormatting = [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]
        if let data = try? enc.encode(value), let str = String(data: data, encoding: .utf8) {
            print(str)
        }
    }

    private static func jsonString(_ str: String) -> String {
        let escaped = str.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "\"", with: "\\\"")
        return "\"\(escaped)\""
    }
}
