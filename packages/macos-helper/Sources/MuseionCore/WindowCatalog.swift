import Foundation

public enum WindowCatalog {
    private static let excludedBundleIds: Set<String> = [
        "com.apple.WindowManager",
        "com.apple.controlcenter",
        "com.apple.notificationcenterui",
        "com.apple.Spotlight",
        "com.apple.dock",
        "com.apple.SystemUIServer",
        "com.apple.screencaptureui",
    ]

    private static let meetingHints: [String] = [
        "com.tencent.meeting",
        "wemeet",
        "腾讯会议",
        "us.zoom.xos",
        "zoom",
        "teams",
        "feishu",
        "lark",
        "bytedance.feishu",
        "dingtalk",
        "alibaba.dingtalk",
        "钉钉",
        "webex",
        "voov",
        "classin",
    ]

    private static let slideDocHints: [String] = [
        "keynote",
        "powerpoint",
        "com.apple.preview",
        "preview",
        "wps",
        "acrobat",
        "skim",
        "obsidian",
        "notion",
        "libreoffice",
    ]

    private static let browserHints: [String] = [
        "safari",
        "chrome",
        "arc",
        "edge",
        "firefox",
        "brave",
    ]

    public static func isExcludedSystemChrome(
        bundleId: String,
        title: String,
        ownerName: String,
        width: Int,
        height: Int,
        layer: Int = 0
    ) -> Bool {
        if layer != 0 { return true }
        if width < 160 || height < 120 { return true }
        if excludedBundleIds.contains(bundleId) { return true }
        let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedOwner = ownerName.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmedTitle.isEmpty && trimmedOwner.isEmpty
    }

    public static func buildWindowInfo(
        windowId: UInt32,
        rawTitle: String?,
        ownerName: String,
        bundleId: String,
        width: Int,
        height: Int
    ) -> SourceWindowInfo {
        let trimmedOwner = ownerName.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedBundle = bundleId.trimmingCharacters(in: .whitespacesAndNewlines)
        let trimmedTitle = (rawTitle ?? "").trimmingCharacters(in: .whitespacesAndNewlines)

        let owner = !trimmedOwner.isEmpty ? trimmedOwner : (!trimmedTitle.isEmpty ? trimmedTitle : trimmedBundle)
        let title: String
        if !trimmedTitle.isEmpty {
            title = trimmedTitle
        } else if !owner.isEmpty {
            title = "\(owner) (\(width)×\(height))"
        } else {
            title = "Window #\(windowId)"
        }

        return SourceWindowInfo(
            windowId: windowId,
            title: title,
            ownerName: owner,
            bundleId: trimmedBundle,
            width: width,
            height: height
        )
    }

    public static func priorityRank(for window: SourceWindowInfo) -> Int {
        let haystack = "\(window.bundleId) \(window.ownerName) \(window.title)".lowercased()
        if meetingHints.contains(where: { haystack.contains($0) }) { return 0 }
        if slideDocHints.contains(where: { haystack.contains($0) }) { return 1 }
        if browserHints.contains(where: { haystack.contains($0) }) { return 2 }
        return 3
    }

    public static func sortWindows(_ windows: [SourceWindowInfo]) -> [SourceWindowInfo] {
        windows.sorted { a, b in
            let rankA = priorityRank(for: a)
            let rankB = priorityRank(for: b)
            if rankA != rankB { return rankA < rankB }
            let areaA = a.width * a.height
            let areaB = b.width * b.height
            if areaA != areaB { return areaA > areaB }
            return a.windowId < b.windowId
        }
    }
}
