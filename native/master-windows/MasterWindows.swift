import AppKit
import ApplicationServices
import Foundation

// One-shot window helper for the launcher. Prints one JSON value on stdout.
//   apps                          installed app bundles
//   windows                       windows per running app (ids and titles when Accessibility is granted)
//   trusted                       whether Accessibility is granted (never prompts)
//   frontmost                     the frontmost app's pid
//   open <bundleId> <mode>        mode: new-window | new-instance | focus
//   tile <pid> <layout>           move that app's focused window
//   split <pid> <bundleId>        new window of bundleId on the right, pid's window on the left
//   tile-app <pid>                tile all windows of that pid's app in a grid
//   focus-window <pid> <id>       bring one window to the front, restoring it if minimized
// Exit 0 on success, 3 when Accessibility is needed, 1 on any other failure.

func emit(_ value: Any) {
  let data = try! JSONSerialization.data(withJSONObject: value, options: [.sortedKeys, .fragmentsAllowed])
  FileHandle.standardOutput.write(data)
  FileHandle.standardOutput.write("\n".data(using: .utf8)!)
}

func fail(_ message: String, code: Int32 = 1) -> Never {
  FileHandle.standardError.write((message + "\n").data(using: .utf8)!)
  exit(code)
}

func requireTrusted() {
  if !AXIsProcessTrusted() { fail("permission-needed", code: 3) }
}

// MARK: Apps

func installedApps() -> [[String: String]] {
  let home = FileManager.default.homeDirectoryForCurrentUser.path
  let roots = [
    "/Applications", "/Applications/Utilities", "/System/Applications",
    "/System/Applications/Utilities", "/System/Library/CoreServices/Applications",
    "\(home)/Applications", "\(home)/Applications/Chrome Apps.localized",
  ]
  var seen = Set<String>()
  var apps: [[String: String]] = []
  for root in roots {
    guard let names = try? FileManager.default.contentsOfDirectory(atPath: root) else { continue }
    for name in names where name.hasSuffix(".app") {
      let path = (root as NSString).appendingPathComponent(name)
      guard let bundle = Bundle(path: path), let bundleId = bundle.bundleIdentifier,
        !seen.contains(bundleId)
      else { continue }
      seen.insert(bundleId)
      let display =
        (bundle.localizedInfoDictionary?["CFBundleDisplayName"] as? String)
        ?? (bundle.infoDictionary?["CFBundleDisplayName"] as? String)
        ?? (name as NSString).deletingPathExtension
      apps.append(["name": display, "bundleId": bundleId, "path": path])
    }
  }
  return apps
}

// MARK: AX helpers

// Private but stable since 10.x; window switchers (AltTab, Rectangle) rely on it for a window's CGWindowID.
@_silgen_name("_AXUIElementGetWindow")
func _AXUIElementGetWindow(_ element: AXUIElement, _ id: UnsafeMutablePointer<CGWindowID>) -> AXError

func windowId(_ window: AXUIElement) -> Int {
  var id = CGWindowID(0)
  return _AXUIElementGetWindow(window, &id) == .success ? Int(id) : 0
}

func attribute<T>(_ element: AXUIElement, _ name: String) -> T? {
  var value: CFTypeRef?
  guard AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success else {
    return nil
  }
  return value as? T
}

func standardWindows(_ pid: pid_t) -> [AXUIElement] {
  let app = AXUIElementCreateApplication(pid)
  // A hung app would otherwise stall the whole listing for the default 6 seconds.
  AXUIElementSetMessagingTimeout(app, 1)
  // A napping app can miss the first request; one retry is enough in practice.
  let windows: [AXUIElement] =
    attribute(app, kAXWindowsAttribute) ?? attribute(app, kAXWindowsAttribute) ?? []
  return windows.filter { window in
    let subrole: String? = attribute(window, kAXSubroleAttribute)
    return subrole == nil || subrole == (kAXStandardWindowSubrole as String)
  }
}

func frame(of window: AXUIElement) -> CGRect? {
  guard let positionValue: AXValue = attribute(window, kAXPositionAttribute),
    let sizeValue: AXValue = attribute(window, kAXSizeAttribute)
  else { return nil }
  var position = CGPoint.zero
  var size = CGSize.zero
  AXValueGetValue(positionValue, .cgPoint, &position)
  AXValueGetValue(sizeValue, .cgSize, &size)
  return CGRect(origin: position, size: size)
}

func setFrame(_ window: AXUIElement, _ rect: CGRect) {
  var position = rect.origin
  var size = rect.size
  // Size, move, size again: a window clamped by its old screen settles on the new one.
  if let value = AXValueCreate(.cgSize, &size) {
    AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, value)
  }
  if let value = AXValueCreate(.cgPoint, &position) {
    AXUIElementSetAttributeValue(window, kAXPositionAttribute as CFString, value)
  }
  if let value = AXValueCreate(.cgSize, &size) {
    AXUIElementSetAttributeValue(window, kAXSizeAttribute as CFString, value)
  }
}

func focusedWindow(_ pid: pid_t) -> AXUIElement? {
  let app = AXUIElementCreateApplication(pid)
  if let window: AXUIElement = attribute(app, kAXFocusedWindowAttribute) { return window }
  if let window: AXUIElement = attribute(app, kAXMainWindowAttribute) { return window }
  return standardWindows(pid).first
}

/// The visible frame of the screen holding `rect`, in AX coordinates (origin top-left of the primary screen).
func visibleFrame(containing rect: CGRect?) -> CGRect {
  let primaryHeight = NSScreen.screens.first?.frame.height ?? 0
  let toAX = { (frame: CGRect) in
    CGRect(
      x: frame.minX, y: primaryHeight - frame.maxY, width: frame.width, height: frame.height)
  }
  let screens = NSScreen.screens
  if let rect {
    let center = CGPoint(x: rect.midX, y: rect.midY)
    if let screen = screens.first(where: { toAX($0.frame).contains(center) }) {
      return toAX(screen.visibleFrame)
    }
  }
  return toAX((NSScreen.main ?? screens.first)?.visibleFrame ?? .zero)
}

func layoutRect(_ layout: String, in area: CGRect) -> CGRect? {
  let w = area.width
  let h = area.height
  let x = area.minX
  let y = area.minY
  switch layout {
  case "left": return CGRect(x: x, y: y, width: w / 2, height: h)
  case "right": return CGRect(x: x + w / 2, y: y, width: w / 2, height: h)
  case "top": return CGRect(x: x, y: y, width: w, height: h / 2)
  case "bottom": return CGRect(x: x, y: y + h / 2, width: w, height: h / 2)
  case "left-third": return CGRect(x: x, y: y, width: w / 3, height: h)
  case "center-third": return CGRect(x: x + w / 3, y: y, width: w / 3, height: h)
  case "right-third": return CGRect(x: x + 2 * w / 3, y: y, width: w / 3, height: h)
  case "left-two-thirds": return CGRect(x: x, y: y, width: 2 * w / 3, height: h)
  case "right-two-thirds": return CGRect(x: x + w / 3, y: y, width: 2 * w / 3, height: h)
  case "maximize": return area
  case "center":
    return CGRect(x: x + w * 0.15, y: y + h * 0.1, width: w * 0.7, height: h * 0.8)
  default: return nil
  }
}

/// Grid cells for `count` windows: columns first, then rows.
func gridRects(_ count: Int, in area: CGRect) -> [CGRect] {
  guard count > 0 else { return [] }
  let columns = Int(ceil(sqrt(Double(count))))
  let rows = Int(ceil(Double(count) / Double(columns)))
  let width = area.width / CGFloat(columns)
  let height = area.height / CGFloat(rows)
  return (0..<count).map { index in
    CGRect(
      x: area.minX + CGFloat(index % columns) * width,
      y: area.minY + CGFloat(index / columns) * height, width: width, height: height)
  }
}

// MARK: Windows

func runningRegularApps() -> [NSRunningApplication] {
  NSWorkspace.shared.runningApplications.filter {
    $0.activationPolicy == .regular && $0.bundleIdentifier != nil
  }
}

func windowCounts() -> [String: Any] {
  let trusted = AXIsProcessTrusted()
  var apps: [[String: Any]] = []
  if trusted {
    let running = runningRegularApps()
    var windows = [[[String: Any]]](repeating: [], count: running.count)
    let lock = NSLock()
    // Each app answers AX queries on its own main thread; ask them all at once.
    DispatchQueue.concurrentPerform(iterations: running.count) { index in
      let found: [[String: Any]] = standardWindows(running[index].processIdentifier).map {
        [
          "id": windowId($0), "title": (attribute($0, kAXTitleAttribute) as String?) ?? "",
          "minimized": (attribute($0, kAXMinimizedAttribute) as Bool?) ?? false,
        ]
      }
      lock.lock()
      windows[index] = found
      lock.unlock()
    }
    for (app, found) in zip(running, windows) {
      apps.append([
        "pid": Int(app.processIdentifier), "bundleId": app.bundleIdentifier!, "windows": found,
        "count": found.count,
      ])
    }
  } else {
    // Without Accessibility only on-screen windows are visible; minimized and other-Space windows are not.
    let info =
      CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
      as? [[String: Any]] ?? []
    var counts: [pid_t: Int] = [:]
    for window in info where (window[kCGWindowLayer as String] as? Int) == 0 {
      guard let pid = window[kCGWindowOwnerPID as String] as? pid_t else { continue }
      counts[pid, default: 0] += 1
    }
    for app in runningRegularApps() {
      apps.append([
        "pid": Int(app.processIdentifier), "bundleId": app.bundleIdentifier!, "windows": [[String: Any]](),
        "count": counts[app.processIdentifier] ?? 0,
      ])
    }
  }
  return ["trusted": trusted, "apps": apps]
}

// MARK: Opening

func appURL(_ bundleId: String) -> URL {
  guard let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: bundleId) else {
    fail("unknown-app")
  }
  return url
}

func launch(_ bundleId: String, newInstance: Bool) {
  let configuration = NSWorkspace.OpenConfiguration()
  configuration.activates = true
  configuration.createsNewApplicationInstance = newInstance
  let done = DispatchSemaphore(value: 0)
  var failure: Error?
  NSWorkspace.shared.openApplication(at: appURL(bundleId), configuration: configuration) {
    _, error in
    failure = error
    done.signal()
  }
  if done.wait(timeout: .now() + 20) == .timedOut { fail("launch-timeout") }
  if let failure { fail("launch-failed: \(failure.localizedDescription)") }
}

/// Presses the app's own "New Window" menu item (or its Cmd+N item). False when it has none.
func pressNewWindowMenuItem(_ pid: pid_t) -> Bool {
  let app = AXUIElementCreateApplication(pid)
  guard let menuBar: AXUIElement = attribute(app, kAXMenuBarAttribute) else { return false }
  var commandN: AXUIElement?
  var namedNewWindow: AXUIElement?
  func visit(_ element: AXUIElement, depth: Int) {
    guard depth < 4, namedNewWindow == nil else { return }
    let children: [AXUIElement] = attribute(element, kAXChildrenAttribute) ?? []
    for child in children {
      let role: String? = attribute(child, kAXRoleAttribute)
      if role == (kAXMenuItemRole as String) {
        let enabled: Bool = attribute(child, kAXEnabledAttribute) ?? true
        let title: String = attribute(child, kAXTitleAttribute) ?? ""
        let key: String? = attribute(child, kAXMenuItemCmdCharAttribute)
        let modifiers: Int = attribute(child, kAXMenuItemCmdModifiersAttribute) ?? -1
        if enabled && title.localizedCaseInsensitiveContains("new window")
          && !title.localizedCaseInsensitiveContains("private")
          && !title.localizedCaseInsensitiveContains("incognito")
        {
          namedNewWindow = child
          return
        }
        if enabled && commandN == nil && key?.uppercased() == "N" && modifiers == 0 {
          commandN = child
        }
      }
      visit(child, depth: depth + 1)
    }
  }
  visit(menuBar, depth: 0)
  guard let item = namedNewWindow ?? commandN else { return false }
  return AXUIElementPerformAction(item, kAXPressAction as CFString) == .success
}

func open(_ bundleId: String, mode: String) {
  let running = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId).first
  switch mode {
  case "new-instance":
    launch(bundleId, newInstance: true)
  case "focus":
    guard let running else { return launch(bundleId, newInstance: false) }
    if AXIsProcessTrusted(), let window = standardWindows(running.processIdentifier).first {
      AXUIElementPerformAction(window, kAXRaiseAction as CFString)
    }
    running.unhide()
    running.activate()
  case "new-window":
    // A launch opens the app's first window; only a running app needs a new one.
    guard let running else { return launch(bundleId, newInstance: false) }
    requireTrusted()
    running.activate()
    if !pressNewWindowMenuItem(running.processIdentifier) {
      launch(bundleId, newInstance: true)
    }
  default:
    fail("unknown-mode")
  }
}

func focusWindow(_ pid: pid_t, _ id: Int) {
  requireTrusted()
  guard let app = NSRunningApplication(processIdentifier: pid),
    let window = standardWindows(pid).first(where: { windowId($0) == id })
  else { fail("no-window") }
  if (attribute(window, kAXMinimizedAttribute) as Bool?) == true {
    AXUIElementSetAttributeValue(window, kAXMinimizedAttribute as CFString, kCFBooleanFalse)
  }
  app.unhide()
  app.activate()
  AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue)
  AXUIElementPerformAction(window, kAXRaiseAction as CFString)
}

// MARK: Tiling

func tile(_ pid: pid_t, _ layout: String) {
  requireTrusted()
  guard let window = focusedWindow(pid) else { fail("no-window") }
  guard let rect = layoutRect(layout, in: visibleFrame(containing: frame(of: window))) else {
    fail("unknown-layout")
  }
  setFrame(window, rect)
}

/// Opens a new window of `bundleId` and puts it beside the focused window of `leftPid`.
func split(_ leftPid: pid_t, _ bundleId: String) {
  requireTrusted()
  guard let left = focusedWindow(leftPid) else { fail("no-window") }
  let before = Set(
    NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
      .flatMap { standardWindows($0.processIdentifier) }.map { CFHash($0) })
  open(bundleId, mode: "new-window")
  // The new window appears asynchronously; wait briefly for it.
  var right: AXUIElement?
  for _ in 0..<30 where right == nil {
    Thread.sleep(forTimeInterval: 0.1)
    right = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
      .flatMap { standardWindows($0.processIdentifier) }
      .first { !before.contains(CFHash($0)) }
  }
  guard let right else { fail("no-window") }
  let area = visibleFrame(containing: frame(of: left))
  setFrame(left, layoutRect("left", in: area)!)
  setFrame(right, layoutRect("right", in: area)!)
}

func tileApp(_ pid: pid_t) {
  requireTrusted()
  guard let bundleId = NSRunningApplication(processIdentifier: pid)?.bundleIdentifier else {
    fail("no-window")
  }
  let windows = NSRunningApplication.runningApplications(withBundleIdentifier: bundleId)
    .flatMap { standardWindows($0.processIdentifier) }
  guard let first = windows.first else { fail("no-window") }
  let rects = gridRects(windows.count, in: visibleFrame(containing: frame(of: first)))
  for (window, rect) in zip(windows, rects) { setFrame(window, rect) }
}

// MARK: Main

let args = Array(CommandLine.arguments.dropFirst())
func pid(_ index: Int) -> pid_t {
  guard index < args.count, let value = Int32(args[index]) else { fail("bad-pid") }
  return value
}

switch args.first {
case "apps": emit(installedApps())
case "windows": emit(windowCounts())
case "trusted": emit(AXIsProcessTrusted())
case "frontmost":
  emit(NSWorkspace.shared.frontmostApplication.map { Int($0.processIdentifier) } ?? 0)
case "open" where args.count == 3:
  open(args[1], mode: args[2])
  emit(true)
case "tile" where args.count == 3:
  tile(pid(1), args[2])
  emit(true)
case "split" where args.count == 3:
  split(pid(1), args[2])
  emit(true)
case "focus-window" where args.count == 3:
  guard let id = Int(args[2]) else { fail("bad-window") }
  focusWindow(pid(1), id)
  emit(true)
case "tile-app" where args.count == 2:
  tileApp(pid(1))
  emit(true)
default:
  fail("usage: master-windows apps|windows|trusted|frontmost|open|tile|split|tile-app|focus-window")
}
