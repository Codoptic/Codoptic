// Codoptic's helper for Mac apps. It has its own name in System Settings, so what the person allows goes to this and not
// to their terminal. It takes orders only from the file socket it is started with, which only this user can open.
// Codoptic decides which apps may be used (lib/mac-control). Password fields, file choosers, the person's own use of the Mac
// and stopping are checked here, at the moment of acting.
import AppKit
import ApplicationServices
import Carbon.HIToolbox
import ScreenCaptureKit

struct Fault: Error { let code: String; let message: String }
func fault(_ code: String, _ message: String) -> Fault { Fault(code: code, message: message) }

// macOS reopens the app by itself after a permission changes, and then gives it no arguments.
let socketPath = CommandLine.arguments.count > 1 ? CommandLine.arguments[1] : NSHomeDirectory() + "/.codoptic/mac/s"

// MARK: Elements

func value(_ e: AXUIElement, _ name: String) -> CFTypeRef? {
  var out: CFTypeRef?
  return AXUIElementCopyAttributeValue(e, name as CFString, &out) == .success ? out : nil
}
func text(_ e: AXUIElement, _ name: String) -> String {
  guard let v = value(e, name) else { return "" }
  if let s = v as? String { return clean(s) }
  if let s = v as? NSAttributedString { return clean(s.string) }
  if let n = v as? NSNumber { return n.stringValue }
  return ""
}
func clean(_ s: String) -> String { s.split(whereSeparator: { $0.isWhitespace || $0.isNewline }).joined(separator: " ") }
func cut(_ s: String, _ n: Int) -> String { s.count > n ? s.prefix(n) + "…" : s }
func elements(_ e: AXUIElement, _ name: String) -> [AXUIElement] { (value(e, name) as? [AXUIElement]) ?? [] }
func element(_ e: AXUIElement, _ name: String) -> AXUIElement? {
  guard let v = value(e, name), CFGetTypeID(v) == AXUIElementGetTypeID() else { return nil }
  return (v as! AXUIElement)
}
func flag(_ e: AXUIElement, _ name: String) -> Bool? { (value(e, name) as? NSNumber)?.boolValue }
func frame(_ e: AXUIElement) -> CGRect? {
  guard let p = value(e, kAXPositionAttribute), let s = value(e, kAXSizeAttribute) else { return nil }
  var point = CGPoint.zero, size = CGSize.zero
  guard CFGetTypeID(p) == AXValueGetTypeID(), CFGetTypeID(s) == AXValueGetTypeID() else { return nil }
  AXValueGetValue(p as! AXValue, .cgPoint, &point)
  AXValueGetValue(s as! AXValue, .cgSize, &size)
  return CGRect(origin: point, size: size)
}
func actions(_ e: AXUIElement) -> [String] {
  var out: CFArray?
  return AXUIElementCopyActionNames(e, &out) == .success ? (out as? [String]) ?? [] : []
}
func isSecret(_ e: AXUIElement) -> Bool { text(e, kAXSubroleAttribute) == kAXSecureTextFieldSubrole }

let words: [String: String] = [
  "AXButton": "button", "AXTextField": "text field", "AXTextArea": "text area", "AXCheckBox": "checkbox", "AXRadioButton": "radio button", "AXPopUpButton": "pop-up menu", "AXComboBox": "combo box",
  "AXLink": "link", "AXMenuItem": "menu item", "AXMenuBarItem": "menu", "AXMenuButton": "menu button", "AXSlider": "slider", "AXTabGroup": "tabs", "AXRow": "row", "AXCell": "cell", "AXDisclosureTriangle": "disclosure",
  "AXIncrementor": "stepper", "AXSwitch": "switch", "AXSearchField": "search field", "AXImage": "image", "AXColorWell": "colour", "AXDateField": "date field",
]
let editable: Set<String> = ["AXTextField", "AXTextArea", "AXComboBox", "AXSearchField", "AXDateField"]
let useful: Set<String> = ["AXButton", "AXCheckBox", "AXRadioButton", "AXPopUpButton", "AXLink", "AXMenuItem", "AXMenuButton", "AXSlider", "AXRow", "AXDisclosureTriangle", "AXIncrementor", "AXSwitch", "AXColorWell"]

func name(_ e: AXUIElement) -> String {
  for a in [kAXTitleAttribute, kAXDescriptionAttribute, "AXPlaceholderValue", kAXHelpAttribute] { let t = text(e, a); if !t.isEmpty { return cut(t, 160) } }
  if let label = element(e, kAXTitleUIElementAttribute) { let t = text(label, kAXValueAttribute); if !t.isEmpty { return cut(t, 160) } }
  // A row or button that only holds text is known by that text.
  var found: [String] = []
  var queue = elements(e, kAXChildrenAttribute), seen = 0
  while !queue.isEmpty, seen < 24, found.count < 4 {
    let next = queue.removeFirst(); seen += 1
    if ["AXStaticText", "AXTextField"].contains(text(next, kAXRoleAttribute)), !isSecret(next) { let t = text(next, kAXValueAttribute); if !t.isEmpty { found.append(t) } }
    queue += elements(next, kAXChildrenAttribute)
  }
  return cut(found.joined(separator: " · "), 160)
}
func role(_ e: AXUIElement) -> String {
  if isSecret(e) { return "private field" }
  let sub = text(e, kAXSubroleAttribute), r = text(e, kAXRoleAttribute)
  return words[sub] ?? words[r] ?? r.replacingOccurrences(of: "AX", with: "").lowercased()
}

/// An Open or Save box reaches every file on the Mac, so choosing in one is left to the person. Only its way out may be used.
func isFileBox(_ e: AXUIElement) -> Bool { ["open-panel", "save-panel"].contains(text(e, "AXIdentifier")) }
func fileBox(_ top: AXUIElement) -> AXUIElement? {
  for window in elements(top, kAXWindowsAttribute) {
    if isFileBox(window) { return window }
    if let sheet = elements(window, kAXChildrenAttribute).first(where: { text($0, kAXRoleAttribute) == kAXSheetRole && isFileBox($0) }) { return sheet }
  }
  return nil
}
let waysOut: Set<String> = ["CancelButton", "DontSaveButton"]
func refuseInFileBox(_ top: AXUIElement, _ e: AXUIElement? = nil) throws {
  if fileBox(top) != nil, e.map({ !waysOut.contains(text($0, "AXIdentifier")) }) ?? true { throw fault("fileBox", "A box for choosing a file is open. Only the person may choose or name a file: ask them to, or press Escape to close it.") }
}

// MARK: Apps

let own = Bundle.main.bundleIdentifier ?? ""
var refs: [String: (AXUIElement, pid_t)] = [:]
var nextRef = 1
var shots: [String: (origin: CGPoint, scale: CGFloat, size: CGSize)] = [:]

func running(_ id: String) throws -> NSRunningApplication {
  guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: id).first(where: { !$0.isTerminated }) else { throw fault("notRunning", "That app is not open. Use action open first.") }
  return app
}
func root(_ app: NSRunningApplication) throws -> AXUIElement {
  let e = AXUIElementCreateApplication(app.processIdentifier)
  AXUIElementSetMessagingTimeout(e, 2)
  // Apps built on Electron describe their windows only when asked to.
  AXUIElementSetAttributeValue(e, "AXManualAccessibility" as CFString, kCFBooleanTrue)
  return e
}

func read(_ id: String) throws -> [String: Any] {
  let app = try running(id), top = try root(app)
  refs = refs.filter { $0.value.1 != app.processIdentifier }
  var lines: [String] = [], count = 0, stopped = false
  let until = Date().addingTimeInterval(8)
  func add(_ e: AXUIElement) -> String {
    let key = "m\(nextRef)"; nextRef += 1
    refs[key] = (e, app.processIdentifier)
    return key
  }
  func walk(_ e: AXUIElement, _ depth: Int) {
    count += 1
    if count > 2500 || Date() > until { stopped = true; return }
    if depth > 60 || stopped { return }
    let r = text(e, kAXRoleAttribute)
    if isFileBox(e) {
      lines.append("(a box for choosing or naming a file is open: only the person may use it)")
      var queue = elements(e, kAXChildrenAttribute), seen = 0
      while !queue.isEmpty, seen < 400 {
        let next = queue.removeFirst(); seen += 1
        if waysOut.contains(text(next, "AXIdentifier")) { lines.append("[\(add(next))] button \"\(name(next))\"") }
        queue += elements(next, kAXChildrenAttribute)
      }
      return
    }
    if r == "AXStaticText" || r == "AXHeading" {
      let t = text(e, kAXValueAttribute), shown = t.isEmpty ? text(e, kAXTitleAttribute) : t
      if !shown.isEmpty { lines.append((r == "AXHeading" ? "# " : "") + cut(shown, 2000)) }
      return
    }
    let secret = isSecret(e), edits = editable.contains(r)
    if secret || edits || useful.contains(r) || (r == "AXImage" && actions(e).contains(kAXPressAction)) {
      let n = name(e)
      var line = "[\(add(e))] \(role(e)) \"\(n)\""
      if secret { line += " (private, not shown)" }
      else if edits { let v = text(e, kAXValueAttribute); if !v.isEmpty { line += " = \"\(cut(v, 4000))\"" } }
      else if ["AXCheckBox", "AXRadioButton", "AXSwitch"].contains(r) { line += text(e, kAXValueAttribute) == "1" ? " (on)" : " (off)" }
      else if r == "AXPopUpButton" || r == "AXSlider" { let v = text(e, kAXValueAttribute); if !v.isEmpty { line += " = \"\(cut(v, 200))\"" } }
      if flag(e, kAXEnabledAttribute) == false { line += " (switched off)" }
      if flag(e, kAXSelectedAttribute) == true { line += " (selected)" }
      if flag(e, kAXFocusedAttribute) == true { line += " (has focus)" }
      if !(n.isEmpty && r == "AXRow") { lines.append(line) }
      // Its words are in its name already; a row can still hold buttons of its own.
      if r != "AXRow" { return }
      for child in elements(e, kAXChildrenAttribute) { for inner in elements(child, kAXChildrenAttribute) + [child] where useful.contains(text(inner, kAXRoleAttribute)) { walk(inner, depth + 2) } }
      return
    }
    // A long list describes only what is on screen, as a person would see it.
    let visible = ["AXTable", "AXOutline", "AXList"].contains(r) ? elements(e, "AXVisibleRows") + (r == "AXList" ? elements(e, "AXVisibleChildren") : []) : []
    for child in visible.isEmpty ? elements(e, kAXChildrenAttribute) : visible { walk(child, depth + 1) }
  }
  let windows = elements(top, kAXWindowsAttribute)
  let main = element(top, kAXFocusedWindowAttribute) ?? element(top, kAXMainWindowAttribute) ?? windows.first
  if let main {
    lines.append("Window: \(text(main, kAXTitleAttribute))")
    walk(main, 0)
  }
  for other in windows where main == nil || !CFEqual(other, main) {
    if [kAXDialogSubrole, kAXSystemDialogSubrole].contains(text(other, kAXSubroleAttribute)) { lines.append("Dialog: \(text(other, kAXTitleAttribute))"); walk(other, 0) }
    else { lines.append("Another window, behind: \(text(other, kAXTitleAttribute))") }
  }
  // A menu that is open right now hangs off the app, not a window.
  for menu in elements(top, kAXChildrenAttribute) where text(menu, kAXRoleAttribute) == kAXMenuRole { lines.append("Open menu:"); walk(menu, 0) }
  return ["app": app.localizedName ?? id, "title": main.map { text($0, kAXTitleAttribute) } ?? "", "lines": lines, "cut": stopped, "windows": windows.count]
}

func find(_ ref: String, _ id: String) throws -> AXUIElement {
  let app = try running(id)
  guard let (e, pid) = refs[ref], pid == app.processIdentifier else { throw fault("gone", "There is no such control now. Read the app again and use a new reference.") }
  guard value(e, kAXRoleAttribute) != nil else { refs[ref] = nil; throw fault("gone", "That control is no longer there. Read the app again.") }
  return e
}

func locate(_ ref: String, _ id: String) throws -> [String: Any] {
  let e = try find(ref, id)
  return ["role": role(e), "name": name(e), "secret": isSecret(e), "disabled": flag(e, kAXEnabledAttribute) == false]
}

// MARK: Acting

/// The person comes first: while they are using the mouse or keyboard, the agent waits, and gives up after ten seconds.
func waitForPerson() throws {
  let kinds: [CGEventType] = [.mouseMoved, .leftMouseDown, .leftMouseDragged, .scrollWheel, .keyDown]
  for _ in 0..<50 {
    if stopped { throw fault("stopped", "The person stopped the agent.") }
    if kinds.allSatisfy({ CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: $0) > 0.8 }) { return }
    Thread.sleep(forTimeInterval: 0.2)
  }
  throw fault("busy", "The person is using the Mac right now, so nothing was done. Wait a little, then try again.")
}
var stopped = false

/// macOS gives the front app alone its shortcuts and its window's commands: behind another app, Close is greyed out and cmd+W is dropped.
/// So for those the app comes forward for a moment, and the one the person was in comes back after it.
func inFront<T>(_ app: NSRunningApplication, _ act: () throws -> T) throws -> T {
  let before = NSWorkspace.shared.frontmostApplication
  guard before?.processIdentifier != app.processIdentifier else { return try act() }
  try bringForward(app)
  defer {
    Thread.sleep(forTimeInterval: 0.35)
    // Only when it is still in front: the person may have gone somewhere else by now.
    if !stopped, let before, !before.isTerminated, isInFront(app) {
      AXUIElementSetAttributeValue(AXUIElementCreateApplication(before.processIdentifier), kAXFrontmostAttribute as CFString, kCFBooleanTrue)
    }
  }
  return try act()
}
func isInFront(_ app: NSRunningApplication) -> Bool { flag(AXUIElementCreateApplication(app.processIdentifier), kAXFrontmostAttribute) == true }
func bringForward(_ app: NSRunningApplication) throws {
  app.activate()
  if !isInFront(app) { AXUIElementSetAttributeValue(AXUIElementCreateApplication(app.processIdentifier), kAXFrontmostAttribute as CFString, kCFBooleanTrue) }
  for _ in 0..<20 where !isInFront(app) { Thread.sleep(forTimeInterval: 0.1) }
  if stopped { throw fault("stopped", "The person stopped the agent.") }
  guard isInFront(app) else { throw fault("behind", "That app could not be brought to the front, so nothing was done.") }
  Thread.sleep(forTimeInterval: 0.3)
}

func focusedIsSecret(_ top: AXUIElement) -> Bool { IsSecureEventInputEnabled() || (element(top, kAXFocusedUIElementAttribute).map(isSecret) ?? false) }

func press(_ ref: String, _ id: String) throws -> [String: Any] {
  let e = try find(ref, id)
  if flag(e, kAXEnabledAttribute) == false { throw fault("disabled", "That control is switched off right now.") }
  try refuseInFileBox(try root(try running(id)), e)
  let can = actions(e)
  try waitForPerson()
  for action in [kAXPressAction, kAXPickAction, "AXOpen", kAXConfirmAction, kAXShowMenuAction] where can.contains(action) {
    let result = AXUIElementPerformAction(e, action as CFString)
    // A press that opens a dialog answers only once the dialog is closed, so no answer in time is not a failure.
    if result == .success || result == .cannotComplete { return ["how": "pressed"] }
  }
  if AXUIElementSetAttributeValue(e, kAXSelectedAttribute as CFString, kCFBooleanTrue) == .success { return ["how": "selected"] }
  guard let box = frame(e), box.width > 0 else { throw fault("noWay", "That control cannot be pressed.") }
  try click(CGPoint(x: box.midX, y: box.midY), id)
  return ["how": "clicked"]
}

func click(_ point: CGPoint, _ id: String, twice: Bool = false) throws {
  let app = try running(id), top = try root(app)
  try bringForward(app)
  try refuseInFileBox(top)
  if stopped { throw fault("stopped", "The person stopped the agent.") }
  // Only this app gets the click: whatever is at that point must belong to it.
  var hit: AXUIElement?
  var pid: pid_t = 0
  // Its window can be on another desktop, and sliding there takes a moment.
  for _ in 0..<12 {
    if AXUIElementCopyElementAtPosition(AXUIElementCreateSystemWide(), Float(point.x), Float(point.y), &hit) == .success, let hit { AXUIElementGetPid(hit, &pid) }
    if pid == app.processIdentifier || stopped { break }
    Thread.sleep(forTimeInterval: 0.1)
  }
  if stopped { throw fault("stopped", "The person stopped the agent.") }
  guard pid == app.processIdentifier else {
    throw fault("covered", "Another app is in front at that point, so nothing was clicked.")
  }
  let back = CGEvent(source: nil)?.location
  let source = CGEventSource(stateID: .privateState)
  for n in 1...(twice ? 2 : 1) where !stopped {
    for kind in [CGEventType.leftMouseDown, .leftMouseUp] {
      let event = CGEvent(mouseEventSource: source, mouseType: kind, mouseCursorPosition: point, mouseButton: .left)
      event?.setIntegerValueField(.mouseEventClickState, value: Int64(n))
      event?.post(tap: .cghidEventTap)
      Thread.sleep(forTimeInterval: 0.03)
    }
  }
  if let back { CGWarpMouseCursorPosition(back) }
}

/// A field is replaced. A text area may be a whole document, so there the text goes in at the cursor unless `replace` is asked for.
func type(_ ref: String, _ id: String, _ words: String, _ replace: Bool?) throws -> [String: Any] {
  let e = try find(ref, id), app = try running(id), top = try root(app)
  if isSecret(e) { throw fault("secret", "That field is for a password. Only the person may fill it in.") }
  try refuseInFileBox(top)
  try waitForPerson()
  let whole = replace ?? (text(e, kAXRoleAttribute) != "AXTextArea")
  if !whole {
    let before = text(e, kAXValueAttribute)
    if AXUIElementSetAttributeValue(e, kAXSelectedTextAttribute as CFString, words as CFString) == .success, text(e, kAXValueAttribute) != before { return ["how": "inserted"] }
  }
  var settable = DarwinBoolean(false)
  AXUIElementIsAttributeSettable(e, kAXValueAttribute as CFString, &settable)
  if whole, settable.boolValue, AXUIElementSetAttributeValue(e, kAXValueAttribute as CFString, words as CFString) == .success, clean(text(e, kAXValueAttribute)) == clean(words) { return ["how": "set"] }
  AXUIElementSetAttributeValue(e, kAXFocusedAttribute as CFString, kCFBooleanTrue)
  Thread.sleep(forTimeInterval: 0.15)
  guard flag(e, kAXFocusedAttribute) == true else { throw fault("noFocus", "That field does not take text this way. Press it first, then type again.") }
  if focusedIsSecret(top) { throw fault("secret", "A password field is active. Only the person may type there.") }
  if whole {
    // Selected first, or the words would be added to what is there. cmd+A reaches only the front app.
    var all = CFRange(location: 0, length: text(e, kAXValueAttribute).utf16.count)
    if all.length > 0, AXValueCreate(.cfRange, &all).map({ AXUIElementSetAttributeValue(e, kAXSelectedTextRangeAttribute as CFString, $0) }) != .success {
      try inFront(app) { try send(key: kVK_ANSI_A, flags: .maskCommand, to: app.processIdentifier) }
    }
  }
  let source = CGEventSource(stateID: .privateState)
  if words.isEmpty { try send(key: kVK_Delete, flags: [], to: app.processIdentifier) }
  var units = Array(words.utf16)[...]
  while !units.isEmpty {
    if stopped { throw fault("stopped", "The person stopped the agent while it was typing.") }
    // A tab in the text, or the app itself, can move on to another field, and the person can start typing.
    if focusedIsSecret(top) || flag(e, kAXFocusedAttribute) != true { throw fault("moved", "Another field took over, so typing stopped partway. Read the app to see what is there.") }
    if CGEventSource.secondsSinceLastEventType(.hidSystemState, eventType: .keyDown) < 0.3 { throw fault("busy", "The person started typing, so typing stopped partway. Read the app to see what is there.") }
    var part = Array(units.prefix(16))
    // Never cut a character in half.
    if let last = part.last, UTF16.isLeadSurrogate(last) { part.removeLast() }
    units = units.dropFirst(part.count)
    for down in [true, false] {
      let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
      event?.keyboardSetUnicodeString(stringLength: part.count, unicodeString: part)
      event?.postToPid(app.processIdentifier)
    }
    Thread.sleep(forTimeInterval: 0.012)
  }
  return ["how": "typed"]
}

let keys: [String: Int] = [
  "enter": kVK_Return, "return": kVK_Return, "tab": kVK_Tab, "escape": kVK_Escape, "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_ForwardDelete, "arrowup": kVK_UpArrow, "arrowdown": kVK_DownArrow,
  "arrowleft": kVK_LeftArrow, "arrowright": kVK_RightArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
  "a": 0, "s": 1, "d": 2, "f": 3, "h": 4, "g": 5, "z": 6, "x": 7, "c": 8, "v": 9, "b": 11, "q": 12, "w": 13, "e": 14, "r": 15, "y": 16, "t": 17, "1": 18, "2": 19, "3": 20, "4": 21, "6": 22, "5": 23, "9": 25, "7": 26, "8": 28, "0": 29,
  "o": 31, "u": 32, "i": 34, "p": 35, "l": 37, "j": 38, "k": 40, "n": 45, "m": 46, ",": 43, ".": 47, "/": 44,
]
func send(key: Int, flags: CGEventFlags, to pid: pid_t) throws {
  let source = CGEventSource(stateID: .privateState)
  for down in [true, false] {
    let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: down)
    event?.flags = flags
    event?.postToPid(pid)
  }
  Thread.sleep(forTimeInterval: 0.03)
}
func key(_ combo: String, _ id: String) throws -> [String: Any] {
  let app = try running(id), top = try root(app)
  var parts = combo.lowercased().split(separator: "+", omittingEmptySubsequences: true).map(String.init)
  guard let last = parts.popLast(), let code = keys[last] else { throw fault("badKey", "Keys: Enter, Tab, Escape, Space, Backspace, Delete, arrows such as ArrowDown, Home, End, PageUp, PageDown, or a letter or digit with cmd, shift, option or ctrl, such as cmd+s.") }
  var flags: CGEventFlags = []
  for part in parts {
    switch part {
    case "cmd", "command": flags.insert(.maskCommand)
    case "shift": flags.insert(.maskShift)
    case "option", "alt": flags.insert(.maskAlternate)
    case "ctrl", "control": flags.insert(.maskControl)
    default: throw fault("badKey", "\(part) is not a modifier. Use cmd, shift, option or ctrl.")
    }
  }
  if focusedIsSecret(top) { throw fault("secret", "A password field is active. Only the person may use it.") }
  if last != "escape" { try refuseInFileBox(top) }
  try waitForPerson()
  if flags.isSubset(of: .maskShift) { try send(key: code, flags: flags, to: app.processIdentifier) }
  else {
    try inFront(app) {
      // Coming forward can put the cursor somewhere else.
      if focusedIsSecret(top) { throw fault("secret", "A password field is active. Only the person may use it.") }
      if last != "escape" { try refuseInFileBox(top) }
      try send(key: code, flags: flags, to: app.processIdentifier)
    }
  }
  return ["how": "key"]
}

func menu(_ path: String, _ id: String) throws -> [String: Any] {
  let app = try running(id), top = try root(app)
  guard var level = element(top, kAXMenuBarAttribute).map({ elements($0, kAXChildrenAttribute) }) else { throw fault("noMenu", "That app has no menu bar.") }
  let steps = path.components(separatedBy: ">").map(clean).filter { !$0.isEmpty }
  func plain(_ s: String) -> String { s.lowercased().replacingOccurrences(of: "…", with: "").replacingOccurrences(of: "...", with: "") }
  // The Apple menu sleeps, restarts and opens settings; Services starts other apps.
  if let apple = level.first { level.removeFirst(); if let first = steps.first, plain(text(apple, kAXTitleAttribute)) == plain(first) { throw fault("noMenu", "The Apple menu may not be used.") } }
  let services = NSApp.servicesMenu?.title ?? "Services"
  if steps.contains(where: { ["services", plain(services)].contains(plain($0)) }) { throw fault("noMenu", "The Services menu starts other apps, so it may not be used.") }
  for (i, step) in steps.enumerated() {
    guard let item = level.first(where: { plain(text($0, kAXTitleAttribute)) == plain(step) }) else {
      throw fault("noItem", "There is no \"\(step)\". The choices are: \(level.map { text($0, kAXTitleAttribute) }.filter { !$0.isEmpty }.joined(separator: " | "))")
    }
    if i == steps.count - 1 {
      let inside = elements(item, kAXChildrenAttribute).flatMap { elements($0, kAXChildrenAttribute) }
      if !inside.isEmpty { throw fault("noItem", "\"\(step)\" is a menu. Its choices are: \(inside.map { text($0, kAXTitleAttribute) }.filter { !$0.isEmpty }.joined(separator: " | "))") }
      try waitForPerson()
      func choose() throws {
        if flag(item, kAXEnabledAttribute) == false { throw fault("disabled", "\"\(step)\" is switched off right now.") }
        let result = AXUIElementPerformAction(item, kAXPressAction as CFString)
        guard result == .success || result == .cannotComplete else { throw fault("failed", "The menu item could not be used.") }
      }
      if flag(item, kAXEnabledAttribute) == false { try inFront(app, choose) } else { try choose() }
      return ["how": "menu"]
    }
    level = elements(item, kAXChildrenAttribute).flatMap { elements($0, kAXChildrenAttribute) }
  }
  throw fault("noItem", "menu needs a path such as File > Save.")
}

func scroll(_ id: String, _ amount: Int) throws -> [String: Any] {
  let app = try running(id), top = try root(app)
  guard let window = element(top, kAXFocusedWindowAttribute) ?? element(top, kAXMainWindowAttribute), let box = frame(window) else { throw fault("noWindow", "That app has no window open.") }
  try waitForPerson()
  let event = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(clamping: -amount), wheel2: 0, wheel3: 0)
  event?.location = CGPoint(x: box.midX, y: box.midY)
  event?.postToPid(app.processIdentifier)
  return ["how": "scrolled"]
}

func shot(_ id: String) async throws -> [String: Any] {
  guard CGPreflightScreenCaptureAccess() else { throw fault("notAllowed", "macOS has not allowed the Codoptic app to take pictures of windows. The person can allow it in Codoptic's Settings, Mac apps. Reading the app as text works without it.") }
  let app = try running(id)
  let top = try? root(app)
  let asked = top.flatMap { element($0, kAXFocusedWindowAttribute) ?? element($0, kAXMainWindowAttribute) ?? elements($0, kAXWindowsAttribute).first }
  let title = asked.map { text($0, kAXTitleAttribute) } ?? "", place = asked.flatMap(frame)
  // Windows on another desktop too. Apps also keep windows nobody sees, so one that is not on screen must be the window the app names.
  let content = try await SCShareableContent.excludingDesktopWindows(true, onScreenWindowsOnly: false)
  func same(_ w: SCWindow) -> Bool { place.map { abs($0.minX - w.frame.minX) < 3 && abs($0.minY - w.frame.minY) < 3 && abs($0.width - w.frame.width) < 3 && abs($0.height - w.frame.height) < 3 } ?? false }
  let mine = content.windows.filter { $0.owningApplication?.processID == app.processIdentifier && $0.windowLayer == 0 && $0.frame.width > 60 && $0.frame.height > 60 }
  guard let window = mine.first(where: same) ?? mine.first(where: { !title.isEmpty && clean($0.title ?? "") == title }) ?? mine.first(where: \.isOnScreen) else { throw fault("noWindow", "That app has no window open to take a picture of. If it is minimised, only the person can bring it back.") }
  let scale = min(1, 1280 / window.frame.width)
  let config = SCStreamConfiguration()
  config.width = Int(window.frame.width * scale)
  config.height = Int(window.frame.height * scale)
  config.showsCursor = false
  config.ignoreShadowsSingleWindow = true
  let image = try await SCScreenshotManager.captureImage(contentFilter: SCContentFilter(desktopIndependentWindow: window), configuration: config)
  guard let data = NSBitmapImageRep(cgImage: image).representation(using: .jpeg, properties: [.compressionFactor: 0.75]) else { throw fault("failed", "The picture could not be made.") }
  shots[id] = (window.frame.origin, scale, window.frame.size)
  return ["data": data.base64EncodedString(), "title": window.title ?? "", "width": config.width, "height": config.height]
}

func open(_ query: String) async throws -> [String: Any] {
  let space = NSWorkspace.shared
  guard let url = space.urlForApplication(withBundleIdentifier: query) else { throw fault("noApp", "That app is not on this Mac.") }
  let config = NSWorkspace.OpenConfiguration()
  config.activates = false
  _ = try await space.openApplication(at: url, configuration: config)
  try await Task.sleep(nanoseconds: 900_000_000)
  return [:]
}

/// Every app a person could mean by name, open or not. Codoptic matches the name and refuses the ones it must.
func apps() -> [[String: Any]] {
  var out: [String: [String: Any]] = [:]
  let manager = FileManager.default
  for folder in ["/Applications", "/Applications/Utilities", "/System/Applications", "/System/Applications/Utilities", NSHomeDirectory() + "/Applications"] {
    for item in (try? manager.contentsOfDirectory(atPath: folder)) ?? [] where item.hasSuffix(".app") {
      if let id = Bundle(path: "\(folder)/\(item)")?.bundleIdentifier { out[id] = ["id": id, "name": manager.displayName(atPath: "\(folder)/\(item)").replacingOccurrences(of: ".app", with: ""), "open": false] }
    }
  }
  for app in NSWorkspace.shared.runningApplications where app.activationPolicy == .regular { if let id = app.bundleIdentifier { out[id] = ["id": id, "name": app.localizedName ?? id, "open": true] } }
  out[own] = nil
  return Array(out.values)
}

// MARK: The link to Codoptic

final class Link {
  var fd: Int32 = -1
  let lock = NSLock()
  func send(_ body: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: body) else { return }
    data.append(10)
    lock.lock(); defer { lock.unlock() }
    data.withUnsafeBytes { raw in
      var sent = 0
      while sent < raw.count { let n = write(fd, raw.baseAddress! + sent, raw.count - sent); if n <= 0 { return }; sent += n }
    }
  }
  func dial() -> Bool {
    var address = sockaddr_un()
    address.sun_family = sa_family_t(AF_UNIX)
    let limit = MemoryLayout.size(ofValue: address.sun_path)
    guard socketPath.utf8.count < limit else { return false }
    withUnsafeMutablePointer(to: &address.sun_path) { $0.withMemoryRebound(to: CChar.self, capacity: limit) { _ = strlcpy($0, socketPath, limit) } }
    fd = socket(AF_UNIX, SOCK_STREAM, 0)
    let size = socklen_t(MemoryLayout<sockaddr_un>.size)
    let ok = withUnsafePointer(to: &address) { $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { connect(fd, $0, size) } } == 0
    if !ok { close(fd) }
    return ok
  }
}
let link = Link()

/// A small card beside System Settings that says what to turn on, and can be dragged into the list if the app is not in it.
@MainActor final class Guide {
  static let shared = Guide()
  private var panel: NSPanel?
  private var timer: Timer?

  func show(_ page: String, granted: @escaping () -> Bool) {
    close()
    if granted() { return }
    let icon = DragIcon(frame: NSRect(x: 16, y: 18, width: 48, height: 48))
    let title = NSTextField(labelWithString: "Turn on Codoptic")
    title.font = .systemFont(ofSize: 14, weight: .semibold)
    title.frame = NSRect(x: 78, y: 46, width: 290, height: 20)
    let more = NSTextField(wrappingLabelWithString: "In the \(page) list. Not there? Drag this icon into it, or press + and choose Codoptic in Applications.")
    more.font = .systemFont(ofSize: 12)
    more.textColor = .secondaryLabelColor
    more.frame = NSRect(x: 78, y: 10, width: 290, height: 34)
    let box = NSPanel(contentRect: NSRect(x: 0, y: 0, width: 384, height: 84), styleMask: [.titled, .closable, .nonactivatingPanel, .utilityWindow], backing: .buffered, defer: false)
    box.title = "Codoptic"
    box.level = .floating
    box.hidesOnDeactivate = false
    box.isReleasedWhenClosed = false
    for part in [icon, title, more] { box.contentView?.addSubview(part) }
    if let area = NSScreen.main?.visibleFrame { box.setFrameOrigin(NSPoint(x: area.midX - box.frame.width / 2, y: area.minY + 48)) }
    box.orderFrontRegardless()
    panel = box
    var left = 300
    timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { _ in
      MainActor.assumeIsolated {
        left -= 1
        if granted() || left <= 0 || Guide.shared.panel?.isVisible != true { Guide.shared.close() }
      }
    }
  }
  func close() {
    timer?.invalidate()
    timer = nil
    panel?.close()
    panel = nil
  }
}

final class DragIcon: NSImageView, NSDraggingSource {
  override init(frame: NSRect) {
    super.init(frame: frame)
    image = NSWorkspace.shared.icon(forFile: Bundle.main.bundlePath)
    imageScaling = .scaleProportionallyUpOrDown
    toolTip = "Drag into the list"
    setAccessibilityLabel("Codoptic. Drag into the list, or turn it on there.")
  }
  required init?(coder: NSCoder) { nil }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { .copy }
  override func mouseDown(with event: NSEvent) {
    let item = NSDraggingItem(pasteboardWriter: Bundle.main.bundleURL as NSURL)
    item.setDraggingFrame(bounds, contents: image)
    beginDraggingSession(with: [item], event: event, source: self)
  }
}

func status() -> [String: Any] { ["accessibility": AXIsProcessTrusted(), "screen": CGPreflightScreenCaptureAccess(), "stopped": stopped, "version": Bundle.main.infoDictionary?["CFBundleVersion"] as? String ?? ""] }

func handle(_ method: String, _ p: [String: Any]) async throws -> Any {
  let id = p["app"] as? String ?? "", ref = p["ref"] as? String ?? ""
  if stopped, !["status", "apps", "allow", "again", "quit"].contains(method) { throw fault("stopped", "The person stopped the agent. Ask them before using any app again.") }
  if !["status", "apps", "allow", "again", "quit", "open", "shot"].contains(method), !AXIsProcessTrusted() { throw fault("notAllowed", "macOS has not allowed the Codoptic app to use apps yet. The person can allow it in Codoptic's Settings, Mac apps.") }
  switch method {
  case "status": return status()
  case "apps": return apps()
  case "allow":
    let screen = p["what"] as? String == "screen"
    // macOS lists an app under a permission only once it has asked for it. Then the very page is opened, so nothing has to be looked for.
    await MainActor.run {
      if screen { CGRequestScreenCaptureAccess() } else { _ = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary) }
      if let page = URL(string: "x-apple.systempreferences:com.apple.preference.security?" + (screen ? "Privacy_ScreenCapture" : "Privacy_Accessibility")) { NSWorkspace.shared.open(page) }
      Guide.shared.show(screen ? "Screen & System Audio Recording" : "Accessibility") { screen ? CGPreflightScreenCaptureAccess() : AXIsProcessTrusted() }
    }
    return status()
  case "again": stopped = false; return [String: Any]()
  case "open": return try await open(id)
  case "read": return try read(id)
  case "locate": return try locate(ref, id)
  case "press": return try press(ref, id)
  case "type": return try type(ref, id, p["text"] as? String ?? "", p["replace"] as? Bool)
  case "key": return try key(p["key"] as? String ?? "", id)
  case "menu": return try menu(p["path"] as? String ?? "", id)
  case "scroll": return try scroll(id, p["amount"] as? Int ?? 400)
  case "point":
    guard let last = shots[id] else { throw fault("noShot", "Take a screenshot first: x and y are places in it.") }
    let x = p["x"] as? Double ?? -1, y = p["y"] as? Double ?? -1
    guard x >= 0, y >= 0, x <= last.size.width * last.scale, y <= last.size.height * last.scale else { throw fault("outside", "That point is outside the picture.") }
    try waitForPerson()
    try click(CGPoint(x: last.origin.x + x / last.scale, y: last.origin.y + y / last.scale), id, twice: p["twice"] as? Bool ?? false)
    return ["how": "clicked"]
  case "shot": return try await shot(id)
  case "quit": DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) { NSApp.terminate(nil) }; return [String: Any]()
  default: throw fault("unknown", "The helper does not know \(method).")
  }
}

func listen() {
  Thread.detachNewThread {
    var misses = 0
    while true {
      guard link.dial() else {
        // Codoptic is gone: so is the reason to run.
        misses += 1
        if misses > 30 { exit(0) }
        Thread.sleep(forTimeInterval: 2)
        continue
      }
      misses = 0
      link.send(["event": "hello"].merging(status()) { a, _ in a })
      var buffer = Data(), chunk = [UInt8](repeating: 0, count: 65536)
      while true {
        let n = Darwin.read(link.fd, &chunk, chunk.count)
        if n <= 0 { break }
        buffer.append(contentsOf: chunk[0..<n])
        while let end = buffer.firstIndex(of: 10) {
          let line = buffer[buffer.startIndex..<end]
          buffer = Data(buffer[buffer.index(after: end)...])
          guard let message = try? JSONSerialization.jsonObject(with: line) as? [String: Any], let number = message["id"] as? Int, let method = message["method"] as? String else { continue }
          let done = DispatchSemaphore(value: 0)
          // One at a time, in order.
          Task.detached {
            do { link.send(["id": number, "result": try await handle(method, message["params"] as? [String: Any] ?? [:])]) }
            catch let f as Fault { link.send(["id": number, "error": ["code": f.code, "message": f.message]]) }
            catch { link.send(["id": number, "error": ["code": "failed", "message": error.localizedDescription]]) }
            done.signal()
          }
          done.wait()
        }
      }
      close(link.fd)
    }
  }
}

// MARK: Stopping

final class Delegate: NSObject, NSApplicationDelegate {
  var item: NSStatusItem?
  var lastEscape = Date.distantPast
  func applicationDidFinishLaunching(_ notification: Notification) {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
    item.button?.image = NSImage(systemSymbolName: "cursorarrow.rays", accessibilityDescription: "Codoptic can use apps you allowed")
    let menu = NSMenu()
    menu.addItem(withTitle: "Codoptic can use apps you allowed", action: nil, keyEquivalent: "")
    menu.addItem(.separator())
    let stop = NSMenuItem(title: "Stop the agent now (or press Esc twice)", action: #selector(stopNow), keyEquivalent: "")
    stop.target = self
    menu.addItem(stop)
    item.menu = menu
    self.item = item
    NSEvent.addGlobalMonitorForEvents(matching: .keyDown) { [weak self] event in
      // Only a key the person pressed: the helper's own keys go straight to one app and never pass here.
      guard let self, event.keyCode == UInt16(kVK_Escape) else { return }
      if Date().timeIntervalSince(self.lastEscape) < 0.6 { self.stopNow() }
      self.lastEscape = Date()
    }
    listen()
  }
  @objc func stopNow() { stopped = true; link.send(["event": "stopped"]) }
}
signal(SIGPIPE, SIG_IGN)
// An app that hangs may not hang the helper with it.
AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 2)
let delegate = Delegate()
NSApplication.shared.delegate = delegate
NSApplication.shared.setActivationPolicy(.accessory)
NSApplication.shared.run()
