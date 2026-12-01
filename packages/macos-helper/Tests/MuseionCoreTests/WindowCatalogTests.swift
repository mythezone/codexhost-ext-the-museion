import XCTest
@testable import MuseionCore

final class WindowCatalogTests: XCTestCase {
    func testExcludesSystemChromeAndTinyWindows() {
        XCTAssertTrue(WindowCatalog.isExcludedSystemChrome(
            bundleId: "com.apple.controlcenter",
            title: "Control Center",
            ownerName: "Control Center",
            width: 300,
            height: 400
        ))
        XCTAssertTrue(WindowCatalog.isExcludedSystemChrome(
            bundleId: "com.tencent.meeting",
            title: "Mini",
            ownerName: "腾讯会议",
            width: 120,
            height: 80
        ))
        XCTAssertTrue(WindowCatalog.isExcludedSystemChrome(
            bundleId: "com.tencent.meeting",
            title: "Overlay",
            ownerName: "腾讯会议",
            width: 800,
            height: 600,
            layer: 25
        ))
        XCTAssertFalse(WindowCatalog.isExcludedSystemChrome(
            bundleId: "com.tencent.meeting",
            title: "",
            ownerName: "腾讯会议",
            width: 1020,
            height: 674
        ))
    }

    func testBuildWindowInfoFallsBackToOwnerDimensions() {
        let info = WindowCatalog.buildWindowInfo(
            windowId: 72970,
            rawTitle: nil,
            ownerName: "腾讯会议",
            bundleId: "com.tencent.meeting",
            width: 1020,
            height: 674
        )
        XCTAssertEqual(info.ownerName, "腾讯会议")
        XCTAssertEqual(info.title, "腾讯会议 (1020×674)")
        XCTAssertEqual(info.bundleId, "com.tencent.meeting")
    }

    func testSortWindowsPrioritizesMeetingsThenSlidesThenBrowsers() {
        let editor = WindowCatalog.buildWindowInfo(
            windowId: 1,
            rawTitle: "Notes",
            ownerName: "TextEdit",
            bundleId: "com.apple.TextEdit",
            width: 1200,
            height: 900
        )
        let browser = WindowCatalog.buildWindowInfo(
            windowId: 2,
            rawTitle: "Docs",
            ownerName: "Safari",
            bundleId: "com.apple.Safari",
            width: 1280,
            height: 800
        )
        let keynote = WindowCatalog.buildWindowInfo(
            windowId: 3,
            rawTitle: "Deck.key",
            ownerName: "Keynote",
            bundleId: "com.apple.iWork.Keynote",
            width: 1280,
            height: 720
        )
        let tencent = WindowCatalog.buildWindowInfo(
            windowId: 4,
            rawTitle: nil,
            ownerName: "腾讯会议",
            bundleId: "com.tencent.meeting",
            width: 1020,
            height: 674
        )
        let sorted = WindowCatalog.sortWindows([editor, browser, keynote, tencent])
        XCTAssertEqual(sorted.map(\.windowId), [4, 3, 2, 1])
    }
}
