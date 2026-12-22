<p align="right">
  <a href="README.zh-CN.md">简体中文</a> · <strong>English</strong>
</p>

# Android Live

See and control real Android phones in the task sidebar at 60 fps. You and the agent work on the
same phone, or the agent works on a separate background screen while you keep using yours.

## What it does

- **Live view and control**: touch, scroll, keyboard with input methods, system keys, rotation, turning the phone's screen off.
- **Several phones at once**: show up to six phones side by side, optionally repeating your input on all of them.
- **Clipboard, sound, screenshots and recording**: copy and paste between phone and computer, play the phone's sound on the computer, record to MP4.
- **Files**: drop a file on the screen to send it to the phone; an APK is installed.
- **USB or Wi-Fi**: prepare Wi-Fi over USB, or pair with a QR code or pairing code. The view follows when you plug in or unplug.
- **Agent tools**: tap, swipe, type, launch apps, read on-screen elements, take screenshots, record, send files, and use a background screen that does not disturb you.

## Before you start

1. Install [Android SDK Platform-Tools](https://developer.android.com/tools/releases/platform-tools) (adb). On macOS: `brew install android-platform-tools`.
2. On the phone, turn on **Developer options → USB debugging**, connect the cable and tap **Allow**.
   Or connect over Wi-Fi from the sidebar (Android 11 or later).
3. Ask the agent to open the phone, for example: “Open my Android phone in the sidebar.”

## Requirements and limits

| Feature | Needs |
| --- | --- |
| Live view, touch, typing, files, recording | Android 5 or later |
| Background screen | Android 10 or later |
| Phone sound, on-screen elements, wireless pairing | Android 11 or later |

- Developed and tested on macOS. On Windows and Linux, clipboard sync, saving screenshots from the sidebar and QR code pairing are not available, agent screenshots also need `ffmpeg`, and the rest has not been tested.
- Banking and other protected apps may show a black screen or refuse to open on the background screen.

## Privacy

- The plugin talks only to your phones through adb and to a page on this computer (`127.0.0.1`, protected by a random token). It has no server and sends nothing elsewhere by itself.
- What the agent reads goes to the AI model you use, as with any tool: screenshots, on-screen text, and the device list, which includes SIM phone numbers and ICCIDs.
- Text copied on the phone is synced to the computer's clipboard while the live view is open (macOS). Syncing the computer's clipboard to the phone automatically is off by default.
- Phone names, phone numbers you type and recent Wi-Fi addresses are stored on this computer only (`~/Library/Application Support/Android Live` on macOS, `~/.config/android-live` elsewhere).

## Development

- `i18n.js` holds the interface text in every supported language. `node --test .tests/android-live.test.mjs` checks that nothing is missing.
- `helper/build.sh` builds `bin/android-live-ui.dex` from `helper/*.java`.
- `bin/scrcpy-server` and `node/vendor/mediabunny.cjs` are unmodified upstream releases; see `THIRD-PARTY-LICENSES.txt`.
