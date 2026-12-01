import Foundation

public struct NormalizedRect: Codable, Sendable, Equatable {
    public var x: Double
    public var y: Double
    public var width: Double
    public var height: Double

    public init(x: Double, y: Double, width: Double, height: Double) {
        self.x = max(0, min(1, x))
        self.y = max(0, min(1, y))
        self.width = max(0, min(1 - self.x, width))
        self.height = max(0, min(1 - self.y, height))
    }

    public static let full = NormalizedRect(x: 0, y: 0, width: 1, height: 1)
}

public struct CaptureRoiConfig: Codable, Sendable, Equatable {
    public var crop: NormalizedRect
    public var masks: [NormalizedRect]

    public init(crop: NormalizedRect = .full, masks: [NormalizedRect] = []) {
        self.crop = crop
        self.masks = masks
    }
}

public enum SlideSceneKind: String, Codable, Sendable, Equatable {
    case slide
    case code
    case browser
    case demo
    case unknown
}

public struct SlideDetectionConfig: Codable, Sendable, Equatable {
    public var sampleWidth: Int
    public var sampleHeight: Int
    public var gridCols: Int
    public var gridRows: Int
    public var debounceMs: Int64
    public var minStableFrames: Int
    public var changeBlockRatioThreshold: Double
    public var blockMeanDeltaThreshold: Double
    public var stabilityBlockDeltaThreshold: Double
    public var maxRevisitHamming: Int
    public var revisitMaxChangedBlocks: Int
    public var demoEnterMs: Int64
    public var transientDetourMs: Int64

    public init(
        sampleWidth: Int = 320,
        sampleHeight: Int = 180,
        gridCols: Int = 8,
        gridRows: Int = 8,
        debounceMs: Int64 = 1000,
        minStableFrames: Int = 3,
        changeBlockRatioThreshold: Double = 0.08,
        blockMeanDeltaThreshold: Double = 10.0,
        stabilityBlockDeltaThreshold: Double = 5.0,
        maxRevisitHamming: Int = 6,
        revisitMaxChangedBlocks: Int = 2,
        demoEnterMs: Int64 = 4000,
        transientDetourMs: Int64 = 8000
    ) {
        self.sampleWidth = sampleWidth
        self.sampleHeight = sampleHeight
        self.gridCols = gridCols
        self.gridRows = gridRows
        self.debounceMs = debounceMs
        self.minStableFrames = minStableFrames
        self.changeBlockRatioThreshold = changeBlockRatioThreshold
        self.blockMeanDeltaThreshold = blockMeanDeltaThreshold
        self.stabilityBlockDeltaThreshold = stabilityBlockDeltaThreshold
        self.maxRevisitHamming = maxRevisitHamming
        self.revisitMaxChangedBlocks = revisitMaxChangedBlocks
        self.demoEnterMs = demoEnterMs
        self.transientDetourMs = transientDetourMs
    }
}

public struct BlockSignature: Sendable, Equatable {
    public let meanLuma: [Double]
    public let edgeEnergy: [Double]
    public let activeMask: [Bool]
    public let pHash: UInt64
    public let sceneHint: SlideSceneKind

    public init(
        meanLuma: [Double],
        edgeEnergy: [Double],
        activeMask: [Bool],
        pHash: UInt64,
        sceneHint: SlideSceneKind
    ) {
        self.meanLuma = meanLuma
        self.edgeEnergy = edgeEnergy
        self.activeMask = activeMask
        self.pHash = pHash
        self.sceneHint = sceneHint
    }
}

public struct RegisteredSlideSnapshot: Sendable, Equatable {
    public let pageId: String
    public let signature: BlockSignature
    public let createdAtMs: Int64

    public init(pageId: String, signature: BlockSignature, createdAtMs: Int64) {
        self.pageId = pageId
        self.signature = signature
        self.createdAtMs = createdAtMs
    }
}

public enum SlideDecision: Sendable, Equatable {
    case none
    case enteredDemoMode(timestampMs: Int64)
    case newPage(
        pageId: String,
        parentPageId: String?,
        visitStartMs: Int64,
        capturedAtMs: Int64,
        pHashHex: String,
        sceneKind: SlideSceneKind,
        manual: Bool
    )
    case revisitPage(
        pageId: String,
        visitStartMs: Int64,
        capturedAtMs: Int64,
        pHashHex: String,
        sceneKind: SlideSceneKind,
        manual: Bool
    )
    case ignoredDetour(pageId: String, timestampMs: Int64)
}

public struct AudioTrackConfig: Codable, Sendable, Equatable {
    public var captureAppAudio: Bool
    public var captureMic: Bool
    public var micDeviceId: String?
    public var keepAudio: Bool
    public var locale: String

    public init(
        captureAppAudio: Bool = true,
        captureMic: Bool = false,
        micDeviceId: String? = nil,
        keepAudio: Bool = false,
        locale: String = "zh-CN"
    ) {
        self.captureAppAudio = captureAppAudio
        self.captureMic = captureMic
        self.micDeviceId = micDeviceId
        self.keepAudio = keepAudio
        self.locale = locale
    }
}

public struct HotkeyBinding: Codable, Sendable, Equatable {
    public var action: String
    public var label: String

    public init(action: String, label: String) {
        self.action = action
        self.label = label
    }
}

public struct SourceWindowInfo: Codable, Sendable, Equatable {
    public var windowId: UInt32
    public var title: String
    public var ownerName: String
    public var bundleId: String
    public var width: Int
    public var height: Int

    public init(windowId: UInt32, title: String, ownerName: String, bundleId: String, width: Int, height: Int) {
        self.windowId = windowId
        self.title = title
        self.ownerName = ownerName
        self.bundleId = bundleId
        self.width = width
        self.height = height
    }
}

public struct AudioInputDeviceInfo: Codable, Sendable, Equatable {
    public var id: String
    public var name: String
    public var isDefault: Bool

    public init(id: String, name: String, isDefault: Bool) {
        self.id = id
        self.name = name
        self.isDefault = isDefault
    }
}

public struct ProbeReport: Codable, Sendable, Equatable {
    public var platform: String
    public var osVersion: String
    public var helperVersion: String
    public var screenRecordingAuthorized: Bool
    public var microphoneAuthorized: Bool
    public var speechAuthorized: Bool
    public var speechAnalyzerSupported: Bool
    public var supportedLocales: [String]
    public var installedLocales: [String]
    public var audioInputs: [AudioInputDeviceInfo]
    public var executablePath: String

    public init(
        platform: String,
        osVersion: String,
        helperVersion: String,
        screenRecordingAuthorized: Bool,
        microphoneAuthorized: Bool,
        speechAuthorized: Bool,
        speechAnalyzerSupported: Bool,
        supportedLocales: [String],
        installedLocales: [String],
        audioInputs: [AudioInputDeviceInfo],
        executablePath: String
    ) {
        self.platform = platform
        self.osVersion = osVersion
        self.helperVersion = helperVersion
        self.screenRecordingAuthorized = screenRecordingAuthorized
        self.microphoneAuthorized = microphoneAuthorized
        self.speechAuthorized = speechAuthorized
        self.speechAnalyzerSupported = speechAnalyzerSupported
        self.supportedLocales = supportedLocales
        self.installedLocales = installedLocales
        self.audioInputs = audioInputs
        self.executablePath = executablePath
    }
}
