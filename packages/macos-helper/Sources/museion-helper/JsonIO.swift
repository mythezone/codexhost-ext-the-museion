import Foundation

private struct JsonEnvelope<P: Encodable>: Encodable {
    let type: String
    let tsMs: Int64
    let payload: P
}

final class JsonIO: @unchecked Sendable {
    static let shared = JsonIO()
    private let lock = NSLock()
    private let encoder: JSONEncoder = {
        let e = JSONEncoder()
        e.outputFormatting = [.withoutEscapingSlashes]
        return e
    }()

    func emit<T: Encodable>(_ event: String, _ payload: T) {
        let env = JsonEnvelope(type: event, tsMs: Int64(Date().timeIntervalSince1970 * 1000), payload: payload)
        guard let data = try? encoder.encode(env),
              var line = String(data: data, encoding: .utf8)
        else { return }
        line.append("\n")
        lock.lock()
        defer { lock.unlock() }
        if let out = line.data(using: .utf8) {
            FileHandle.standardOutput.write(out)
        }
    }

    func emitError(_ code: String, _ message: String) {
        struct ErrPayload: Encodable {
            let code: String
            let message: String
        }
        emit("error", ErrPayload(code: code, message: message))
    }

    func emitLog(_ message: String) {
        struct LogPayload: Encodable {
            let message: String
        }
        emit("log", LogPayload(message: message))
    }
}

struct HelperCommandEnvelope: Decodable {
    let op: String
    let forceNewPage: Bool?
    let frozen: Bool?
    let micEnabled: Bool?
    let keepAudio: Bool?
    let roi: CaptureRoiPayload?
}

struct CaptureRoiPayload: Decodable {
    let crop: RectPayload
    let masks: [RectPayload]?
}

struct RectPayload: Decodable {
    let x: Double
    let y: Double
    let width: Double
    let height: Double
}
