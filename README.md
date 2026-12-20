# Quick English Assistant

A menu bar and system tray translator for macOS and Windows. Translate Serbian business messages, fix English, adjust tone or run your own prompt. Review and edit the result before copying or replacing the selected text. The app never presses Enter in the source application.

## First translation

1. Download a version from [private GitHub Releases](https://github.com/nenadmaricic/quick-english-assistant/releases). Extract the Apple Silicon ZIP or run the Windows x64 installer. For a local Mac build, open **Quick English Assistant.app** from **dist/mac-arm64**. The Mac build is locally signed without notarization. The Windows installer is unsigned.
2. Click **Connect a provider** or the gear. Choose a connection below. No model needs to be installed for cloud use.
3. Open **Choose model**. Search and select a model. Click the star (**Make default**) in the title bar to remember that exact provider, account and model. Enable **Settings → Editor → Translate automatically on open** to start translating each capture with that model. Changing the default turns this option off until you enable it again.
4. Try “Možeš li da proveriš MR do petka?” in the Original box and click **Translate**. Edit the result. To compare, choose a second model and run again. **Previous result** swaps back to your edited draft. Switching the model by itself never submits the message.
5. For selection capture on macOS, go to **Settings → Selection access → Open System Settings**. In **Privacy & Security**, macOS 27.0–27.2 calls the pane **Device Control and Data Access**. Other versions may call it **Accessibility**. Turn on **Quick English Assistant.app** for the packaged build or **Electron.app** for `npm start`. If missing, use **+** and select the app shown by **Show app in Finder**. This is broad permission to control other apps. Prefer the packaged build, or use manual paste without granting access. Return to Settings and click **Check again**. If prompted, quit and reopen the same build. Windows uses UI Automation with normal user privileges. Close Settings and press Esc to hide the editor.
6. Select a sentence in an unsent TextEdit or Notepad draft and use the global shortcut. Check the displayed source, provider and draft. **Replace** writes plain text, which may lose formatting, links and mentions. **Restore original** resets the editor only. For an already replaced selection, use Undo in the source app if available.

| Action | macOS | Windows |
| --- | --- | --- |
| Capture selection or supported draft | ⌘⌥E | Ctrl+Shift+E |
| Instant replacement in Teams (opt in) | ⌘⌥T | Ctrl+Alt+Shift+E |
| Search models | ⌘K | Ctrl+K |
| Run or stop | ⌘Return | Ctrl+Enter |
| Translate and replace, or replace with the current result | ⌘⇧Return | Ctrl+Shift+Enter |
| Dismiss dialog or hide editor | Esc | Esc |

When the editor is already open, selecting text in another app and pressing the shortcut starts a new capture. **Previous draft** lets you recover the last message and your edits until you close the editor. Recovered drafts are Copy-only because their original selection may have changed. Close Settings before using the shortcut. The tray menu opens the editor for manual input and provides Quit.

On macOS the editor uses the native title bar buttons and follows the system light or dark appearance. Press **⌘,** to open Settings. Closing the window keeps Quick English running in the menu bar.

## Floating toolbar in Microsoft Teams

Close the editor with Esc, then focus a draft or select text in the Microsoft Teams desktop app. Click the purple sparkle to see the five built-in actions and your custom prompts. Pick a model at the bottom to override the default for this action. Choosing an action sends the selected text or draft to that model and opens the result beside the field. Retry runs it again. Copy and Replace are manual. The toolbar hides when you switch away from Teams. Use the global shortcut in other apps, including Teams in a browser.

Right-click the sparkle or click × to dismiss it for the current selection. To switch it off, use **Floating toolbar in Teams** in the tray while the editor is closed or **Settings → Editor → Show floating toolbar in Teams only**. When enabled, the helper checks the foreground app while the editor is hidden. It checks field focus, selection ranges and positions only in Teams. This check does not retrieve message text, send keys, use the clipboard or submit a request. Opening the menu and choosing a model do not submit the draft.

The sparkle stays near the lower-right corner of the Teams window when you focus the draft or select text. The menu opens up and to the left from that spot. If Teams on macOS exposes only its window, the sparkle can appear even when the compose box is hidden.

## Writing preferences

- **Writing style** applies Natural, Professional, Technical or Casual wording across providers. Explicit actions take priority.
- **Personal dictionary** accepts one name to keep per line, or a pair such as `zahtev = request`. It lives in local preferences. Only matching terms are included in the model prompt.
- **Detect English** uses local word and script hints. English drafts switch to **Fix English**. Serbian and uncertain text use **Translate to English**. A manual choice or toolbar action takes priority for that draft.
- **Instant replacement in Teams** requires a saved default. Close the editor, focus the unsent draft and press the instant shortcut. A small spinner shows **Reading**, **Translating** or **Editing**, then **Replacing**, with elapsed seconds. It appears near the Teams field or at the top of the screen when the field position is unavailable, even if the floating toolbar is off. It shows no draft text. Quick English sends the selected text or whole draft to the default model and replaces it after checking focus and text. On Mac, Quick English verifies highlighted Teams text with a fresh Copy before pasting. **No changes** means the model returned the same text and Quick English skipped the paste. Press the shortcut again while reading or translating to cancel. Changing the default disables instant replacement. Review the unsent draft for errors or lost formatting.
- If Teams loses focus or the selection cannot be verified after translation, click the notification or choose **Review translation…** from the Quick English menu bar or tray icon. Check your draft before pasting the result manually. The app holds this copy in memory for two minutes or until you open the editor or start another translation. Reviewing it never repeats the model request.

## Performance

On macOS, Quick English waits for capture to finish before showing or moving the editor so Teams keeps focus during Copy. Windows can show a reading indicator while capture runs. It can start the Claude account check at the same time. The editor can use your saved model while the other providers finish loading. With the toolbar enabled, the native helper reports transitions into and out of Teams. Outside Teams a fallback check runs every 15 seconds in case the OS misses an event.

**Settings → Performance** shows the latest timings in milliseconds. Show editor measures the request to display the window. Capture measures the helper call. First text and Total translation start when the editor submits a request. Timings stay in memory and contain no draft text. Partial results appear during streaming. Copy and Replace become available only after a successful response.

Automatic translation and live typing can reuse up to eight successful results during one open editor session. Reuse requires the same text, action, prompt, model and account. Choosing Translate, Run or Retry explicitly requests a fresh result. Closing the editor or refreshing models clears this in-memory cache.

## Capture and translation

The editor opens with the cursor at the end of **Original** so you can keep typing. While the model works, the result header shows a spinner and elapsed seconds. Click **Stop** to cancel and return to the previous result.

**Selection or whole draft** — Press the global shortcut in an unsent draft. Highlighted text takes priority. With just a caret, Quick English loads all lines of the focused editable field. Replace uses that same scope. Check the Original box before continuing. If the app hides its editing controls, select your text first. The assistant never selects an entire conversation to discover the draft.

**Microsoft Teams on macOS** — Press and release ⌘⌥E in the compose box. If Teams hides the selection from accessibility, the assistant tries ⌘C and checks for fresh clipboard content. When Teams also hides the editor, Quick English checks for a caret by selecting one character with Shift and an arrow key. It then uses ⌘↑ and ⌘⇧↓ to select the draft. This can leave the draft highlighted in Teams. If the check fails, select the draft yourself and use the shortcut again. Automatic translation on open includes Teams clipboard captures and whole drafts. Use **Run & replace** for one step or translate first and edit the result. Replace checks the source window, the field and range when available, and the source text. A clipboard capture requires a matching fresh Copy before paste. If Teams loses the selection, use **Copy** and paste manually. Check the unsent message before sending.

**Translate automatically on open** — With this setting enabled, pressing the shortcut immediately starts translation of the captured selection or full draft with your saved model, even if the source only supports Copy. Opening a blank editor, a failed capture or restoring a previous draft does not start a request. You decide when to replace the source text.

**Live translation** — In **Settings → Editor** enable **Translate while typing in Original**. The delay defaults to 700 ms and accepts 300 to 5,000 ms. After a pause, the app sends the contents of Original to the selected model for the selected action. Further edits cancel the previous request. Earlier requests may still count toward usage. The app does not monitor typing in Teams. Live translation never replaces by itself.

**Speed** — The helper starts before capture. The built-in Claude Opus and Sonnet aliases use low effort and show text as it arrives. Use a recent Claude Code CLI with streaming and effort support. For short messages, you can try Haiku via the model picker. A completed or edited result can be replaced without another model request. Press the combined shortcut during generation to replace once the current request succeeds. Editing Original or moving focus to another app cancels that pending replacement.

To change the Teams shortcut, open **Settings → Instant replacement in Teams**, click the shortcut button and press a combination. Choose **Save settings** to apply it, or **Reset** to restore the platform default before saving. To change the editor shortcut, enter modifiers and a letter or digit in Settings, such as Command+Shift+J or Control+Alt+J. If a model disappears, refresh the picker and choose another. There is no automatic provider fallback.

### macOS shows an enabled switch but selection is blocked

Switching signing identities can invalidate a previous permission. An enabled entry can refer to an older copy. Use **Settings → Selection access → Show app in Finder** to identify the exact bundle. Quit Quick English Assistant from the menu bar. In the macOS permission pane, select only the old Quick English Assistant entry, remove it with **−**, and add the current bundle with **+**. Reopen the same bundle from Finder and check **Selection access**. If it shows **Helper blocked**, macOS recognizes the app but its helper still cannot capture selections. Manual paste works independently of this permission.

## Connections

- **ChatGPT** — Click **Continue with ChatGPT** and approve plan use in the browser. The app uses the [local OAuth flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), shows models available to that connection and streams [Responses](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Eligibility, permissions and plan limits apply. Use Manage usage to check them. Sign out before connecting a different account.
- **Claude Code** — Install the native Claude CLI, sign in with a Claude plan and confirm your billing settings before enabling Claude Code in Settings. Save settings and choose an alias or supply a model ID. Alias availability depends on the plan. The CLI receives the message through standard input with tools and session persistence disabled. CLI usage is subject to [Anthropic's current terms and limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan).
- **Ollama** — Run Ollama on 127.0.0.1 port 11434, install a local model and refresh the picker. For local processing, enable [Ollama local-only mode](https://docs.ollama.com/faq) before use. The app filters known cloud entries and checks model metadata before sending the selection. It cannot verify the server's network settings.
- **OpenAI API and Groq** — Optional, separately billed connections. Add a provider key under API keys. Model lists can include models with different capabilities. If one rejects a text request, choose a compatible chat model.

**Privacy.** The chosen provider receives your source text and instructions when you run a command or opt into submission on shortcut or while typing. Only use approved providers for work messages. OS-protected encryption secures local credentials. Preferences, custom prompts, model IDs and recent choices are stored on disk. Do not put secrets in custom prompts. The app does not save message history. Clipboard managers and external providers have their own policies.

**Selection limits.** If capture fails, paste manually. Missing or changed target information means Copy only. Some applications expose limited accessibility data or lose selection on focus changes. During automated paste, leave the clipboard and source window alone. The helper attempts to restore the prior clipboard when still owned. Native paste events cannot prove the destination consumed the text. Check the draft after replacement. Copy explicitly changes the clipboard.

## Development

Use Node.js 24 and npm. Building the native adapter needs Xcode Command Line Tools on macOS or the .NET 10 SDK for Windows x64. The Windows build includes its own runtime. The macOS helper uses Objective-C++ and the Windows helper uses C#. No Swift installation is needed.

~~~sh
npm ci
npm test
npm run smoke
npm start
~~~

- **npm run typecheck** checks application and test TypeScript.
- On an unlocked Windows desktop, run `dotnet run --project tests/windows/Fixture.csproj -c Release -- --interactive` to exercise focus changes, stale selections and clipboard restoration in two disposable WPF windows. Use an empty or plain-text clipboard.
- **npm run test:mac** checks native Copy fallback and restoration using a private macOS pasteboard.
- **npm run smoke** opens Electron using a temporary profile and loopback model simulator. It checks draft recovery, cancellation, defaults, custom prompts and restart. It does not contact real providers.
- **npm run pack:mac** builds and signs an Apple Silicon app on macOS.
- **npm run pack:win** builds the Windows x64 helper and NSIS installer. The build can also run on Apple Silicon with the .NET 10 SDK.
- **src/main/providers.ts** defines the common adapter contract. Providers list models and generate text. **src/main/store.ts** binds models to accounts, settings and protected credentials. **src/main/platform.ts** owns native selection handles through a short-lived helper. **src/renderer** contains the editor and picker.

If Windows packaging reports `unterminated string parsing line` from `makensis.cmd`, use the native compiler from the same pinned NSIS bundle. In the electron-builder cache under `nsis@1.2.1`, copy the extracted bundle’s `windows` directory to a local tools directory. Copy the bundle’s `elevate.exe` alongside `Bin` in that copy. Set `ELECTRON_BUILDER_NSIS_DIR` to the copied directory and rerun `npm run pack:win`.

### Build verification

The packaged Mac app launched, registered the default shortcut and discovered the installed Claude CLI. On Windows x64, the installed editor replaced selected text and a whole draft in both desktop Teams and Notepad. The Teams whole-draft test used two lines. Editing the draft after capture made Replace refuse and kept the result available to Copy. Clipboard checks verified that the helper preserves text and its history and cloud-sync settings. The tests used Ctrl+Alt+J in a separate profile because Ctrl+Shift+E was already registered. The Windows fixture covers delayed and denied foreground transitions, a selection that expands in stages, and a selection that stays incomplete. Live provider checks remain open. [Windows verification in issue #13](https://github.com/nenadmaricic/quick-english-assistant/issues/13)

Before wider use, test TextEdit or Notepad, Teams, Outlook, Slack and Chrome on each available OS. Use unsent drafts. Check duplicate phrases in different fields, changed selection, permissions denied, clipboard changes, protected fields and Windows elevated targets. Verify that no message is sent. Test Latin and Cyrillic, mixed code, dates, links and negation. Record any applications requiring manual copy and paste.

### Mac signing

`npm run pack:mac` signs both the helper and the app. Set `QEA_MAC_IDENTITY` to a Keychain signing identity to use it. Otherwise this Mac creates a persistent local identity in `~/.config/quick-english-release/mac-signing.p12`. Keep the directory private and back it up securely. File permissions protect this key, the P12 transport password is public. A temporary build keychain is deleted after signing. The first switch from ad hoc signing may require renewing selection access. Keep using the same identity for updates. Local signing does not provide Apple notarization.

## Versions and updates

Sign in to GitHub with an account that can read this private repository. **Settings → GitHub updates → Releases** opens the download history. To opt into automatic downloads, paste a fine-grained token limited to **quick-english-assistant** with **Contents** read-only access and click **Enable**. This immediately saves the token using OS-protected storage. **Disable** removes it.

The packaged app checks on startup and every six hours. It verifies an Ed25519 signature on SHA256SUMS, then checks the version, platform and file hash. Close the editor and choose **Install v…** in the menu bar or tray. Mac installation also checks the current signing requirement and needs a writable app folder. Manual downloads remain available if an update fails.

### Publishing from the signing Mac

Use a clean main branch and the build tools above. Back up `~/.config/quick-english-release/` securely. It holds the Mac signing identity and `update.pem`, the private release key matching the public key in the app. Keep both out of Git. The publisher uses the Git credential helper or GH_TOKEN and requires write access to the private repository.

Run `npm run release -- patch` for fixes, `npm run release -- minor` for features or `npm run release -- major` for a major version. The command bumps both package files, runs local checks, builds and signs the downloads in `dist/releases/vX.Y.Z`, commits the version, pushes main and an annotated tag together and verifies GitHub's uploaded checksums before publishing the draft. Use `npm run release -- resume` after an interrupted upload, with the same local artifacts and tagged HEAD.

The Windows workflow uses a synthetic WPF edit control in a process named ms-teams to exercise UI Automation. Electron smoke tests use simulated input and an offline provider. Validate actual Microsoft Teams separately with an unsent test draft, both with and without a selection. Change the draft mid-translation to check stale replacement refusal.
