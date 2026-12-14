import Foundation
import CoreGraphics
guard CommandLine.arguments.count == 2, let pid = Int(CommandLine.arguments[1]) else { exit(2) }
let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]] ?? []
let count = windows.filter {
  guard ($0[kCGWindowOwnerPID as String] as? Int) == pid,
        ($0[kCGWindowLayer as String] as? Int) == 0,
        let bounds = $0[kCGWindowBounds as String] as? [String: Any],
        let width = bounds["Width"] as? NSNumber,
        let height = bounds["Height"] as? NSNumber else { return false }
  return width.intValue >= 320 && height.intValue >= 200
}.count
print(count)
