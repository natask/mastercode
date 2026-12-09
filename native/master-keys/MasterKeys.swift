import AppKit
import ApplicationServices
import Foundation

// Watches the backslash key system-wide for dictation.
//   hold `\`        -> prints `hold-start`, then `hold-stop` on release
//   double-tap `\`  -> prints `sticky-start`; the next `\` press prints `sticky-stop`
//   tap `\` once    -> types a normal backslash after the double-tap window closes
//   Return or Esc while recording -> prints `submit` or `cancel`
// Reads `paste`, `paste-enter`, and `quit` on stdin. Prints `ready`, or `permission-needed` and then `ready` once Accessibility is granted.

let backslashKey: CGKeyCode = 42
let returnKey: CGKeyCode = 36
let escapeKey: CGKeyCode = 53
let vKey: CGKeyCode = 9
let injectedMarker: Int64 = 0x4D41_5354  // "MAST"
let holdDelay: TimeInterval = 0.25
let doubleTapWindow: TimeInterval = 0.28

enum KeyState {
  case idle
  case pressed(Date)
  case waitingForSecondTap
  case holding
  case stickyStarting
  case sticky
  case stickyEnding
}

final class Keys {
  var state = KeyState.idle
  var tap: CFMachPort?
  var holdTimer: Timer?
  var tapTimer: Timer?

  func emit(_ line: String) {
    FileHandle.standardOutput.write((line + "\n").data(using: .utf8)!)
    let sound: String? =
      line.hasSuffix("-start") ? "Tink" : line.hasSuffix("-stop") || line == "submit" ? "Pop" : nil
    if let sound { NSSound(named: NSSound.Name(sound))?.play() }
  }

  var recording: Bool {
    switch state {
    case .holding, .sticky, .stickyStarting: return true
    default: return false
    }
  }

  func post(_ key: CGKeyCode, flags: CGEventFlags = [], proxy: CGEventTapProxy? = nil) {
    let source = CGEventSource(stateID: .hidSystemState)
    for down in [true, false] {
      guard let event = CGEvent(keyboardEventSource: source, virtualKey: key, keyDown: down)
      else { continue }
      event.flags = flags
      event.setIntegerValueField(.eventSourceUserData, value: injectedMarker)
      if let proxy { event.tapPostEvent(proxy) } else { event.post(tap: .cgSessionEventTap) }
    }
  }

  func flushPendingBackslash(proxy: CGEventTapProxy?) {
    tapTimer?.invalidate()
    tapTimer = nil
    if case .waitingForSecondTap = state {
      state = .idle
      post(backslashKey, proxy: proxy)
    }
  }

  func handle(type: CGEventType, event: CGEvent, proxy: CGEventTapProxy) -> Unmanaged<CGEvent>? {
    if type == .tapDisabledByTimeout || type == .tapDisabledByUserInput {
      if let tap { CGEvent.tapEnable(tap: tap, enable: true) }
      return Unmanaged.passUnretained(event)
    }
    if event.getIntegerValueField(.eventSourceUserData) == injectedMarker {
      return Unmanaged.passUnretained(event)
    }
    let key = CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode))
    let modified = !event.flags.intersection([
      .maskCommand, .maskControl, .maskAlternate, .maskShift,
    ]).isEmpty
    let repeating = event.getIntegerValueField(.keyboardEventAutorepeat) != 0

    if recording && type == .keyDown && (key == returnKey || key == escapeKey) {
      holdTimer?.invalidate()
      state = .idle
      emit(key == returnKey ? "submit" : "cancel")
      return nil
    }

    guard key == backslashKey, !modified else {
      if type == .keyDown { flushPendingBackslash(proxy: proxy) }
      return Unmanaged.passUnretained(event)
    }

    switch (state, type) {
    case (.idle, .keyDown):
      if repeating { return Unmanaged.passUnretained(event) }
      state = .pressed(Date())
      holdTimer = Timer.scheduledTimer(withTimeInterval: holdDelay, repeats: false) { _ in
        if case .pressed = self.state {
          self.state = .holding
          self.emit("hold-start")
        }
      }
      return nil
    case (.pressed, .keyDown), (.holding, .keyDown):
      return nil
    case (.sticky, .keyDown) where repeating:
      return nil
    case (.pressed, .keyUp):
      holdTimer?.invalidate()
      state = .waitingForSecondTap
      tapTimer = Timer.scheduledTimer(withTimeInterval: doubleTapWindow, repeats: false) { _ in
        self.flushPendingBackslash(proxy: nil)
      }
      return nil
    case (.waitingForSecondTap, .keyDown):
      tapTimer?.invalidate()
      state = .stickyStarting
      emit("sticky-start")
      return nil
    case (.stickyStarting, .keyUp):
      state = .sticky
      return nil
    case (.holding, .keyUp):
      state = .idle
      emit("hold-stop")
      return nil
    case (.sticky, .keyDown):
      state = .stickyEnding
      emit("sticky-stop")
      return nil
    case (.stickyEnding, .keyUp):
      state = .idle
      return nil
    default:
      return nil
    }
  }

  func command(_ line: String) {
    switch line.trimmingCharacters(in: .whitespaces) {
    case "paste":
      post(vKey, flags: .maskCommand)
    case "paste-enter":
      post(vKey, flags: .maskCommand)
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.08) { self.post(returnKey) }
    case "quit":
      exit(0)
    default:
      break
    }
  }
}

let keys = Keys()
let mask =
  (1 << CGEventType.keyDown.rawValue) | (1 << CGEventType.keyUp.rawValue)
  | (1 << CGEventType.tapDisabledByTimeout.rawValue)
let callback: CGEventTapCallBack = { proxy, type, event, _ in
  keys.handle(type: type, event: event, proxy: proxy)
}

func installTap() -> Bool {
  guard
    let tap = CGEvent.tapCreate(
      tap: .cgSessionEventTap, place: .headInsertEventTap, options: .defaultTap,
      eventsOfInterest: CGEventMask(mask), callback: callback, userInfo: nil)
  else { return false }
  keys.tap = tap
  let source = CFMachPortCreateRunLoopSource(kCFAllocatorDefault, tap, 0)
  CFRunLoopAddSource(CFRunLoopGetMain(), source, .commonModes)
  CGEvent.tapEnable(tap: tap, enable: true)
  keys.emit("ready")
  return true
}

let trusted = AXIsProcessTrustedWithOptions(
  [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
if !installTap() {
  keys.emit(trusted ? "tap-failed" : "permission-needed")
  // Accessibility can be granted while we run; pick it up without a restart.
  Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { timer in
    if AXIsProcessTrusted() && installTap() { timer.invalidate() }
  }
}

FileHandle.standardInput.readabilityHandler = { handle in
  let data = handle.availableData
  if data.isEmpty { exit(0) }
  for line in String(decoding: data, as: UTF8.self).split(separator: "\n") {
    DispatchQueue.main.async { keys.command(String(line)) }
  }
}
CFRunLoopRun()
