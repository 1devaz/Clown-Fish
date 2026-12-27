# <img src="screenshots/clown-fish.png" width="34" align="absmiddle" alt="Clown Fish" /> Clown Fish — All-in-One Discord Plugin for Vencord

[![Clown Fish Discord Plugin Overview](screenshots/plugin-overview.gif)](screenshots/plugin-overview.mp4)

> 🎥 **[Watch the full 1080p60 overview video (`plugin-overview.mp4`)](screenshots/plugin-overview.mp4)**

**Clown Fish (`ClownFish`)** is an all-in-one **Vencord** plugin for **Discord Desktop** combining **VC Controls**, **Find Member**, **AutoKick**, **About** (User Notes, Meet Counter, Previous Nicknames & PFPs), **SafeSend**, and **TextColor** into a single **Dark & White mode** header launcher.

> Looking for the two standalone companion plugins?
> - **🔕 [Notification Blocker (`NotificationBlocker`)](https://github.com/1devaz/Notification-Blocker)** — Silence server notifications, `@everyone`/`@role` spam & unread badges while keeping direct `@mentions`.
> - **📝 [Chat Transcript (`ChatTranscript`)](https://github.com/1devaz/Chat-Transcript)** — Live 100% offline speech-to-text inside Discord using Moonshine / Whisper.

---

### 🎛 1 · VC Controls
Run your voice channels without typing bot commands:

- Lock, hide, claim, rename, and set user limits directly from one compact panel.
- Bulk kick, reject, or permit users (including **Permit removed** & **Permit by ID**), add co-owners, and put one-click **✕** reject buttons right on voice members and call cards.
- Automatically detect server VC bot prefixes/dialects (including `Socialize (!voice)`), review a searchable **VC Join Log**, and automatically enforce **AutoKick**.

![VC Controls](screenshots/voice-manager.png)

### 🔍 2 · Find Member
Search members by display name, username, or immutable user ID across every server you're in:

- Compact **Dark & White mode** discovery home showing **Active in Voice & Recent** avatars, live **Recent Met** list with channel names, and one-click **Go to VC**, **Mention**, and **Profile** buttons.
- Includes **Quick Filters** (`In Voice`, `AutoKick`, `Recent`, `Server`, `Friends`), **Quick Tools** (`By ID`, `In VC`, `Bulk`, `Join Log`), saved **Your Searches**, and **Meet: N** + **(i)** About badges on every member card.

![Find Member](screenshots/find-member.png)

### ⚡ 3 · AutoKick *(formerly Voice Tagger)*
Flag troublemakers once and keep them out automatically:

- Tag any user with quick presets like `KICKED ME`, custom labels, 7 color swatches, private details, or automatic matching against keywords in your Discord notes (`kick, kicked, rejected, reject`).
- Displays colored warning badges in voice channels, member lists, chat messages, and call cards, fires toast / desktop alerts when tagged users join your VC, and auto-rejects them automatically.
- Includes a searchable **AutoKick Manager** with JSON Export & Import backups.

![AutoKick](screenshots/voice-tagger.png)

### ⓘ 4 · About — Notes, Meet Count, Nickname History & PFPs
Built-in user memory keyed by Discord's **immutable User ID** (so nothing gets lost even if someone changes their name or avatar):

- **Card Left Side (`Meet: N` + `(i)`):** Every call card and member row shows `Meet: 6` (or `Meet: 0`) alongside an interactive **`(i)` icon** on the left side.
- **Custom Notes:** Add private notes for any user inside the **About** tab or by clicking `(i)` — your note shows right inside the hover popover.
- **Previous Nicknames & User ID:** Automatically remembers previous display names, usernames, and server nicknames whenever a user changes their name, paired with their permanent User ID.
- **Previous PFPs:** Records recent avatar changes seen for each User ID and displays them inside the `(i)` hover card and About modal.

### 🔒 5 · SafeSend
Protect your messages in any text channel or DM:

- **Self-destruct timer:** Automatically delete your messages after `10s`, `1m`, `5m`, `1h`, or `24h` (persisted across Discord restarts).
- **Edit logger warning:** Warns before editing (`"Edits are logged"`) and offers **Delete + resend** instead.
- **Bulk deleter:** Clean up your messages (or everyone's with Manage Messages) by time range in the background.

![SafeSend](screenshots/safesend-showcase.png)

### 🎨 6 · TextColor
Send colored, gradient, or rainbow ANSI text from the chat bar or Clown Fish Hub, apply Unicode letter styles & case transforms, or render styled text as a PNG image (`colored.png`, 16px–44px, custom hex colors) so mobile users see the exact colors too.

![TextColor](screenshots/colortext-showcase.png)

---

## Install

**1.** Install [Git](https://git-scm.com/download/win) and [Node.js](https://nodejs.org) (LTS), then open **PowerShell** and run:

```powershell
npm install -g pnpm
```

**2.** Clone Vencord and **Clown Fish**:

```powershell
cd $HOME\Desktop
git clone https://github.com/Vendicated/Vencord
git clone https://github.com/1devaz/Clown-Fish clown-fish
cd Vencord
```

Copy the single `clownFish` plugin folder into `Vencord/src/userplugins`:

```powershell
Copy-Item ..\clown-fish\clownFish -Destination src\userplugins -Recurse -Force
```

**3.** Build and inject Vencord (pick your Discord install and press **Install**):

```powershell
pnpm install
pnpm build
pnpm inject
```

**4.** Fully quit Discord and reopen it. Go to **Settings → Vencord → Plugins** and enable **ClownFish**.

> **Already have Vencord?** Copy `clownFish`, run `pnpm build`, and restart Discord. Your existing settings, tags, and meet counts migrate automatically.

---

## Update

```powershell
cd $HOME\Desktop\Vencord
git -C ..\clown-fish pull
Copy-Item ..\clown-fish\clownFish -Destination src\userplugins -Recurse -Force
pnpm build
```

Then restart Discord.

## Notes
- Source code only: no `.exe`, no hidden binaries.
- Client mods are against Discord's Terms of Service. Use at your own risk.
- License: GPL-3.0-or-later, same as Vencord.

---

## Keywords & Topics (SEO)

`clown fish discord plugin` · `clownfish vencord plugin` · `discord all in one plugin` · `discord voice channel manager` · `discord temp voice kick reject permit` · `discord find members across servers` · `discord search user id` · `discord autokick vc` · `discord voice tagger` · `discord user notes meet count` · `discord nickname history tracker` · `discord previous avatar pfp history` · `discord self destruct messages` · `discord colored text ansi` · `discord command palette dark light mode`
