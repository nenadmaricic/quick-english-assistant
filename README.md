# Quick English Assistant

A menu bar and system tray translator for macOS and Windows. Translate Serbian business messages, fix English, adjust tone or run your own prompt. Review and edit the result before copying or replacing the selected text. The app never presses Enter in the source application.

## First translation

1. Open **Quick English Assistant.app** from **dist/mac-arm64**, or install **dist/Quick English Assistant Setup 0.1.0.exe** on Windows x64. These are local development builds. The Mac build has an ad hoc signature and no notarization. The Windows installer is unsigned.
2. Click **Connect a provider** or the gear. Choose a connection below. No model needs to be installed for cloud use.
3. Open **Choose model**. Search and select a model. Use **Make default** to remember that exact provider, account and model. Enabling automatic translation is a separate choice in Settings.
4. Try “Možeš li da proveriš MR do petka?” in the Original box and click **Translate**. Edit the result. To compare, choose a second model and run again. **Previous result** swaps back to your edited draft. Switching the model by itself never submits the message.
5. Press Esc to hide the editor. For selection capture on macOS, use **Settings → Request macOS Accessibility access**, then allow the application or helper shown by macOS in Privacy & Security → Accessibility. Restart if prompted. Selection capture on Windows uses UI Automation with normal user privileges.
6. Select a sentence in an unsent TextEdit or Notepad draft and use the global shortcut. Check the displayed source, provider and draft. **Replace** writes plain text, which may lose formatting, links and mentions. **Restore original** resets the editor only. For an already replaced selection, use Undo in the source app if available.

| Action | macOS | Windows |
| --- | --- | --- |
| Capture selected text | ⌘⌥E | Ctrl+Shift+E |
| Search models | ⌘K | Ctrl+K |
| Run or stop | ⌘Return | Ctrl+Enter |
| Dismiss dialog or hide editor | Esc | Esc |

A nonempty editor retains its draft when the global shortcut is pressed. Close it before capturing another message. To change the global shortcut, enter modifiers and a letter or digit in Settings, such as Command+Shift+J or Control+Alt+J. If a model disappears, refresh the picker and choose another. There is no automatic fallback. The tray menu reopens the editor and provides Quit.

## Connections

- **ChatGPT** — Click **Continue with ChatGPT** and approve plan use in the browser. The app uses the [local OAuth flow](https://developers.openai.com/siwc/token-sharing-open-source/sign-in), shows models available to that connection and streams [Responses](https://developers.openai.com/siwc/token-sharing-open-source/models-and-inference). Eligibility, permissions and plan limits apply. Use Manage usage to check them. Sign out before connecting a different account.
- **Claude Code** — Install the native Claude CLI, sign in with a Claude plan and confirm your billing settings before enabling Claude Code in Settings. Save settings and choose an alias or supply a model ID. Alias availability depends on the plan. The CLI receives the message through standard input with tools and session persistence disabled. CLI usage is subject to [Anthropic's current terms and limits](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan).
- **Ollama** — Run Ollama on 127.0.0.1 port 11434, install a local model and refresh the picker. For local processing, enable [Ollama local-only mode](https://docs.ollama.com/faq) before use. The app filters known cloud entries and checks model metadata before sending the selection. It cannot verify the server's network settings.
- **OpenAI API and Groq** — Optional, separately billed connections. Add a provider key under API keys. Model lists can include models with different capabilities. If one rejects a text request, choose a compatible chat model.

**Privacy.** The chosen provider receives your source text and instructions when you run a command or opt into submission on shortcut. Only use approved providers for work messages. OS-protected encryption secures local credentials. Preferences, custom prompts, model IDs and recent choices are stored on disk. Do not put secrets in custom prompts. The app does not save message history. Clipboard managers and external providers have their own policies.

**Selection limits.** No accessible selection means manual paste. Missing or changed target information means Copy only. Some applications expose limited accessibility data or lose selection on focus changes. During automated paste, leave the clipboard and source window alone. The helper attempts to restore the prior clipboard when still owned. Native paste events cannot prove the destination consumed the text. Check the draft after replacement. Copy explicitly changes the clipboard.

## Development

Use Node.js 24 and npm. Building the native adapter needs Xcode Command Line Tools on macOS or the .NET 10 SDK for Windows x64. The Windows build includes its own runtime. The macOS helper uses Objective-C++ and the Windows helper uses C#. No Swift installation is needed.

~~~sh
npm ci
npm test
npm run smoke
npm start
~~~

- **npm run typecheck** checks application and test TypeScript.
- **npm run smoke** opens Electron using a temporary profile and loopback model simulator. It checks draft recovery, cancellation, defaults, custom prompts and restart. It does not contact real providers.
- **npm run pack:mac** builds and ad hoc signs an Apple Silicon app on macOS.
- **npm run pack:win** builds the Windows x64 helper and NSIS installer. The build can also run on Apple Silicon with the .NET 10 SDK.
- **src/main/providers.ts** defines the common adapter contract. Providers list models and generate text. **src/main/store.ts** binds models to accounts, settings and protected credentials. **src/main/platform.ts** owns native selection handles through a short-lived helper. **src/renderer** contains the editor and picker.

### Verification for the first build

The packaged Mac app launched, registered the default shortcut and discovered the installed Claude CLI. Automated tests use synthetic content. Live account approval, provider output quality and real-world selection replacement need validation. The Windows installer was built on macOS and has not been run on Windows.

Before wider use, test TextEdit or Notepad, Teams, Outlook, Slack and Chrome on each available OS. Use unsent drafts. Check duplicate phrases in different fields, changed selection, permissions denied, clipboard changes, protected fields and Windows elevated targets. Verify that no message is sent. Test Latin and Cyrillic, mixed code, dates, links and negation. Record any applications requiring manual copy and paste.
