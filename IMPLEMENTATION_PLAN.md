# Quick English Assistant for macOS and Windows

## First build status

The Electron editor, model picker, provider connections and both native helpers are implemented. The Mac helper uses Objective-C++ for AppKit and Accessibility. The Windows helper uses C# and ships with a self-contained .NET runtime for UI Automation. Both use the same TypeScript interface. These choices replace the initial C++ proposal below.

The packaged Mac app launched and registered its shortcut. Windows x64 packaging succeeded on macOS and Windows. The packaged Windows editor passed middle-selection and whole-draft replacement in desktop Teams and refused a changed selection. Windows CI covers delayed foreground restoration and clipboard policies. Live provider checks and Notepad replacement remain open. See the [README](./README.md) for setup and the test matrix.

## Original scope

The first release should translate selected Serbian text into editable business English from a configurable shortcut. A user can try a second model on the same text, compare results, and replace the selection without sending a message.

Use the [untested macOS prototype](https://chatgpt.com/space/page_61b64885ca108191960db94fc8af02ed) as a reference. Build one Electron and TypeScript app for both platforms. Swift is optional. Keep all editing, model selection, sign-in, settings and request handling shared.

## Platform boundary

Use Electron for the [global shortcut](https://www.electronjs.org/docs/latest/api/global-shortcut), [tray](https://www.electronjs.org/docs/latest/api/tray), floating window and [clipboard](https://www.electronjs.org/docs/latest/api/clipboard). Electron's [sendInputEvent](https://www.electronjs.org/docs/latest/api/web-contents#contentssendinputeventinputevent) targets its own page. Reading a selection in another app, restoring focus and replacing just that selection need OS integration.

Expose one TypeScript interface in the main process. Implement it first with a test double and a manual paste/copy mode, then connect a native adapter for each OS. Use a maintained binding if it passes the checks below. Otherwise build a small C++ helper per platform with the same request protocol. Bundle only the current platform's binary. No Swift toolchain is required for this design.

| Operation | macOS | Windows |
| --- | --- | --- |
| Capture before opening the editor | Check Accessibility permission, read [AX selected text](https://developer.apple.com/documentation/applicationservices/kaxselectedtextattribute) and range | Use [UI Automation GetSelection](https://learn.microsoft.com/en-us/windows/win32/api/uiautomationclient/nf-uiautomationclient-iuiautomationtextpattern-getselection) and keep the control and range |
| Restore and verify | Reactivate the app, check window, focused control, range and text | Request [foreground activation](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-setforegroundwindow), then check actual foreground window, control, range and text |
| Replace | Write the selected text attribute when supported, otherwise verified ⌘V | Use verified Ctrl+V via [SendInput](https://learn.microsoft.com/en-us/windows/win32/api/winuser/nf-winuser-sendinput). Never overwrite the entire field or elevate privileges |

The adapter returns the selected text, an opaque target ID and supported actions. Keep native handles inside the adapter. Accept only a target ID and draft for replacement. Expire the ID after successful replacement, cancellation or a new capture. If focus or selection cannot be verified, disable Replace and offer Copy. If capture is unavailable, open an empty editable source box for manual paste. Never automatically translate existing clipboard contents.

## How switching works

1. On first launch, connect ChatGPT in Settings and choose a default model from the account's current list. Show the provider, account and usage source. No sample text leaves the device during setup without a deliberate test.
2. Select text in another app and press **⌘⌥E** on macOS or **Ctrl+Shift+E** on Windows. Both shortcuts are configurable. Show the original, action, active provider and model in a floating editor. Start with **Translate to English**. Make **Run on shortcut** opt-in per saved default so the user can review the destination before sending work text.
3. Open a single searchable picker with **⌘K** or **Ctrl+K**, or click the model name. Show recent models above the catalog, group the catalog by provider, and support arrow keys and Return. Show why an unavailable model is disabled and offer Refresh or Connect.
4. Choosing a model cancels pending generation and preserves the current draft. **Run** (⌘Return or Ctrl+Enter) sends the original selection and chosen action to that model. Switching alone sends no message content. Keep the prior draft available through **Previous result**, including manual edits. Label each result with the model that generated it.
5. Treat a switch as temporary. **Make default** explicitly saves the provider, account and model across launches. If it disappears, prompt for a replacement. Never silently change providers, accounts or billing methods.
6. **Replace** writes the visible, completed draft back to the original field. **Copy** puts it on the clipboard. **Restore Original** restores the editor text. **Esc** cancels and closes. Never simulate Return in the source app. Discard session text on close.

## Implementation sequence

### 1. Prove the two risky integrations

- [ ] Scaffold the Electron main process, isolated preload, TypeScript renderer and test runner. Prove the manual paste → translate → copy path on both systems without native dependencies. Pin dependencies and commit a lockfile with the eventual implementation.
- [ ] Validate [Sign in with ChatGPT for local personal apps](https://developers.openai.com/cookbook/articles/sign-in-with-chatgpt) with the official desktop example. Test browser sign-in, plan permission, model discovery and one synthetic translation. Verify model access on the actual account before making it the default. If access is unavailable, display the reason and offer another connection.
- [ ] Prototype both adapters in TextEdit on macOS, Notepad on Windows and Teams drafts on both. Capture selection, move focus to a panel, restore focus and verify the same selection. Confirm behavior with duplicate text in separate fields and after the user changes focus.

**Exit check** — Record the working sign-in path and replacement behavior. If a target cannot be verified, support Copy there and disable Replace.

### 2. Build the provider and session layers

- [ ] Define a shared model reference using provider ID, account ID and model ID. Keep display labels separate. Expose connection status, model listing and cancellable generation through one TypeScript interface. Use a fake provider in tests.
- [ ] Keep sign-in, [Electron safeStorage](https://www.electronjs.org/docs/latest/api/safe-storage) (macOS Keychain and Windows DPAPI), HTTP and child processes in the main process. Validate IPC payloads and sender. Expose narrowly scoped actions through preload. Store credentials encrypted separately from preferences and recent model IDs. Exclude message content and credentials from logs.
- [ ] Implement [ChatGPT model discovery and streaming](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Preserve visible catalog order within each provider, refresh on account change and use the selected model slug. Set `store: false` and `stream: true`. Require a completion event before accepting output. Include the [plan usage indicator and Manage usage link](https://developers.openai.com/siwc/ui-ux-guidelines).
- [ ] Give each capture and generation a unique ID. Abort on switch, cancel or close. Ignore late events. Stream into a preview, preserve edits made during generation, and offer the new result separately if the draft changed. On timeout, quota or sign-in failure, retain the draft and offer a manual retry.

**Exit check** — With two simulated providers, switch mid-request, then deliver the first response last. Verify the draft, provider label and saved default remain correct.

### 3. Complete the tray and editing workflow

- [ ] Add a macOS menu bar or Windows notification area icon, Settings, shortcut registration with collision handling, the floating editor and the picker. Implement Translate to English, Fix English, Make Professional, Make Casual, Make Concise and custom prompts. Keep instructions separate from selected text. Preserve ticket IDs, URLs, names, code and line breaks.
- [ ] Wire both adapters to the same capture and replacement workflow. Reject protected fields, multiple selections and ambiguous targets. Revalidate immediately before replacement. Stop if a Windows app is elevated or focus restoration fails.
- [ ] For simulated Copy/Paste, wait for shortcut modifiers to be released, preserve clipboard contents, target the verified source and restore only if the clipboard is still owned by the operation. Skip automation if clipboard formats cannot be preserved. If a write has an uncertain outcome, never paste a second time. Warn about plain-text formatting loss.

**Exit check** — Translate, edit, switch models, recover the first draft and replace it in a test message. Verify that the message remains unsent and a changed selection blocks replacement.

### 4. Add optional providers independently

| Provider | Model selection and safeguards |
| --- | --- |
| [Claude Code](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan) | Verify subscription authentication and billing before enabling. Use supported aliases or an explicit model ID. Run the installed CLI with `--print` and `--model`, pass text on stdin without a shell, disable tools and session persistence, and isolate it from project context. Test cancellation and API key overrides. |
| [Ollama](https://docs.ollama.com/api/tags) | Discover installed models on loopback and call `/api/chat`. Keep installation optional. Offer a short idle timeout. Exclude cloud models and verify [local-only mode](https://docs.ollama.com/faq) before promising offline processing. |
| API keys, if needed later | Keep paid OpenAI API and free-tier services such as Groq as distinct connections. Require explicit setup and separate credentials for each. |

**Exit check** — Add a second working provider without changing the editor. Test that changing from local to cloud requires an explicit Run and that provider failure causes no outbound retry elsewhere.

### 5. Validate and package

- [ ] Automate tests for model refresh, missing defaults, account changes, cancellation, partial streams, clipboard conflicts and stale targets. Use synthetic data and mock network calls by default.
- [ ] Check Serbian Latin and Cyrillic, mixed English technical terms, negation, deadlines and multiline text against the same examples for each model. Compare meaning, tone, formatting and response time.
- [ ] Test TextEdit on macOS, Notepad on Windows and Teams Desktop, Outlook, Slack and Chrome on both. Use unsent drafts. Record direct replacement, fallback or Copy-only support per app and OS. Repeat with permissions denied, a changed window, an elevated Windows target, Serbian keyboard layouts and an intervening clipboard copy.
- [ ] Build an Apple Silicon `.app` on macOS and an x64 installer on Windows as initial targets. Test each package on its target OS, including permission handling, authentication, model defaults, shortcut behavior after restart and operation without developer tools. Document setup and limitations. Defer public distribution and notarization until requested.
