// macOS clipboard watcher, run with: osascript -l JavaScript mac-clipboard-watch.js
// Prints one JSON line {"text": "..."} each time the general pasteboard gets new plain text.
// One copy can bump changeCount more than once with the same content; repeats are not reported.
// Entries that password managers mark as concealed or transient are skipped
// (https://nspasteboard.org). Exits when its parent process (the plugin worker) is gone.
ObjC.import('AppKit');
ObjC.bindFunction('getppid', ['int', []]);

const SKIP_TYPES = ['org.nspasteboard.ConcealedType', 'org.nspasteboard.TransientType'];

function run() {
  const parentPid = $.getppid();
  const pasteboard = $.NSPasteboard.generalPasteboard;
  const stdout = $.NSFileHandle.fileHandleWithStandardOutput;
  let lastChange = pasteboard.changeCount;
  let lastText = null;

  while ($.getppid() === parentPid) {
    delay(0.25);
    const change = pasteboard.changeCount;
    if (change === lastChange) continue;
    lastChange = change;

    const types = ObjC.deepUnwrap(pasteboard.types) || [];
    if (types.some((t) => SKIP_TYPES.includes(t))) {
      lastText = null;
      continue;
    }
    const text = pasteboard.stringForType($.NSPasteboardTypeString);
    if (text.isNil()) {
      lastText = null;
      continue;
    }
    if (text.js === lastText) continue;
    lastText = text.js;

    const line = JSON.stringify({ text: text.js }) + '\n';
    stdout.writeData($(line).dataUsingEncoding($.NSUTF8StringEncoding));
  }
}
