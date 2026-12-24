<div align="center">
  <img src="public/pillar.svg" alt="GEE logo" width="96" height="96">

  <h1>GEE</h1>

  <p>A Dynamic Island for Windows 10 and 11.</p>

  <p>
    <a href="https://github.com/GeePersonal/gee-dynamic-island/releases/latest"><strong>Download for Windows</strong></a>
    ·
    <a href="#features">Features</a>
    ·
    <a href="#setting-up-prism-the-ai-assistant">Set up the AI</a>
    ·
    <a href="#building-it-yourself">Build it yourself</a>
  </p>

  <p>
    <a href="https://github.com/GeePersonal/gee-dynamic-island/releases/latest"><img alt="Latest release" src="https://img.shields.io/github/v/release/GeePersonal/gee-dynamic-island?label=version"></a>
    <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-yellow.svg"></a>
    <img alt="Windows 10 and 11" src="https://img.shields.io/badge/Windows-10%20%7C%2011-0078D6">
  </p>
</div>

GEE puts a small black pill at the top centre of your screen, like the Dynamic Island on an iPhone. It shows the time and a few small indicators. Hover over it and it grows a little; click it and it opens into a panel with your music, timers, notifications, settings, a to-do list and an AI assistant.

On the left of the pill lives **Gee**, a small robot. Gee reacts to what your computer is doing: it dances when music plays, celebrates when a timer finishes, and falls asleep if you leave it alone.

GEE is a fork of **[PILLAR](https://github.com/warpirate/pillar-dynamic-island-for-windows)** by **[warpirate](https://github.com/warpirate)** (Mahamad Suhail). They built the original app: the pill, media controls, timers, notifications, the volume mixer and Prism. GEE adds the robot, materials, connection animations, the battery ring, GitHub support in Prism, global hotkeys and robot-only mode. See [Credits](#credits).

---

## Download

**[Download the latest version](https://github.com/GeePersonal/gee-dynamic-island/releases/latest)**

On the release page, under **Assets**, pick one:

| File | Who it's for |
| --- | --- |
| `GEE_1.0.0_x64-setup.exe` | Most people. A normal installer. |
| `GEE_1.0.0_x64_en-US.msi` | IT departments and managed computers. |

You need Windows 10 or 11, 64-bit. The installer is about 3 MB.

### Installing

1. Run `GEE_1.0.0_x64-setup.exe`.
2. Windows may show a blue box saying **"Windows protected your PC"**. This happens because the app isn't signed with a paid certificate, not because anything is wrong. Click **More info**, then **Run anyway**.
3. Follow the installer. When it finishes, the pill appears at the top of your screen.

GEE also puts an icon in the system tray (the area near the clock, bottom right). Right-click it to open a tab directly or to quit.

To uninstall, go to **Settings → Apps → Installed apps**, find **GEE**, and click **Uninstall**.

---

## The basics

| You do this | GEE does this |
| --- | --- |
| Move the mouse over the pill | The pill grows slightly and shows the date. |
| Click the pill | It opens the full panel. |
| Click anywhere outside the panel | It closes again. |
| Right-click the pill | A small menu: expand, open the Focus tab, switch tabs, hide. |
| Click and drag left or right on the open panel | Switches tabs. |
| Double-click Gee | Hides the pill and leaves only Gee. Double-click Gee again to bring it back. |

### Keyboard shortcuts

These work from any app:

| Shortcut | What it does |
| --- | --- |
| `Alt` + `Shift` + `H` | Hide or show the pill. |
| `Alt` + `Shift` + `Space` | Open or close the panel. |
| `Alt` + `Shift` + `P` | Open the Focus tab (tasks and notes). |
| `Alt` + `Shift` + `A` | Open Prism, the AI assistant. |

When the panel is open you can also use `Tab` to move between controls and `Esc` to close it.

---

## Features

### The pill

When the panel is closed, the pill shows:

- **The time** in the middle. If a timer is running, it shows the countdown instead.
- **Gee** on the left (you can turn Gee off).
- **A battery ring** on the right, showing how full your battery is: green above 50%, yellow down to 21%, red at 20% and below.
- **A ring around the edge** of the pill while a timer is running, which fills as the time passes.

The pill hides itself when you're in a full-screen app or game, and comes back when you leave it.

### Gee, the robot

Gee is a tiny animated robot on the left side of the pill. It's there for fun, and it also gives you quick hints about what's happening:

| When... | Gee... |
| --- | --- |
| you hover over the pill | waves hello |
| music is playing | dances |
| a timer finishes | celebrates |
| a notification arrives | looks surprised |
| your charger, Wi-Fi or a Bluetooth device connects | looks happy |
| something disconnects | looks surprised |
| nothing is happening | looks around, hops, stretches, tilts its head |
| you haven't touched the pill for 2 minutes | falls asleep |

**Charging reminder.** When your laptop is at 40% battery or less and not plugged in, Gee carries a charger cable across the pill and plugs it into the battery ring. The ring flashes a lightning bolt. This repeats every 30 seconds until you plug in.

If you turn on **reduce motion** in Windows (Settings → Accessibility → Visual effects → Animation effects), Gee still changes expression but stops moving around.

You can turn Gee off in **Settings → Appearance**.

### Robot-only mode

Sometimes you want the screen clear but still want to see Gee. **Double-click Gee** and the pill disappears, leaving only Gee in the same spot. Clicks around Gee go through to the window underneath, so it doesn't block anything.

**Double-click Gee again** and the pill comes back. The pill also comes back if you open the panel with a shortcut or from the tray, or if you turn Gee off.

Robot-only mode resets when you restart GEE.

### Connection moments

When you plug in your charger, connect to Wi-Fi or pair a Bluetooth device, the pill widens for a moment and plays a short animation in the middle, such as a plug sliding in or a Wi-Fi signal filling up. It shows the network or device name where it can. Unplugging or disconnecting plays a matching animation.

### Media (the Media tab)

Works with any app that shows up in the Windows media controls: Spotify, YouTube in your browser, Apple Music, VLC and others.

- Play, pause, next and previous.
- A progress bar you can drag to jump to a different point in the song.
- The album artwork, song title and artist.
- Shuffle and repeat, where the app supports them.

By default the pill picks up a colour from the album artwork, so its accents match whatever is playing. You can turn this off in **Settings → Appearance**.

### Timers (the Timer tab)

Focus timers in the Pomodoro style: work for a set time, then take a break.

1. Pick a category: Focus, Study, Work or Personal.
2. Pick a length: **Quick Focus** (15 minutes), **Pomodoro** (25 minutes) or **Deep Work** (50 minutes).
3. The timer starts. You can pause, resume or stop it.

While it runs, the countdown replaces the clock in the pill and a ring fills around the edge. When it finishes, the pill shows **Done!**, Gee celebrates and you get a Windows notification.

### Notifications (the Notifs tab)

GEE shows your Windows notifications as they arrive. A card slides out under the pill and then folds into it, and a small badge counts the ones you haven't seen.

The Notifs tab keeps a list of recent notifications. Click one to open the app it came from, or dismiss it with the X.

The first time, Windows may ask whether GEE can read your notifications. Allow it, or this tab stays empty. You can change this later in **Settings → Privacy & security → Notifications**.

### Focus (the Focus tab)

Three views, **Tasks**, **Notes** and **Agenda**, all stored on your computer only.

- Add a task by typing and pressing Enter. GEE won't add the same task twice.
- Tick tasks off when they're done.
- Keep short notes.
- **Quick Add Task** in the tray menu adds a task called "Quick task" and opens this tab.

### Settings (the Settings tab)

- **Volume**: the system volume, plus a separate slider for each app that is playing sound. You can also switch output devices, for example from speakers to headphones.
- **Brightness**: screen brightness. This works on laptop screens and on many external monitors.
- **System monitor**: live CPU and memory use.
- **Start with Windows**: turn this on and GEE opens when you log in.
- **Tabs**: hide tabs you don't use. A **+** button appears so you can bring them back.
- **Pill indicators**: choose which small indicators show on the closed pill (battery, media and so on).

### Appearance (Settings → Appearance)

- **Material**: what the pill's surface looks like. Choose from **Glass**, **Matte**, **Grain**, **Titanium**, **Carbon**, **Aurora** or **Neon**.
- **Style**: a floating pill, or flush against the top of the screen like a notch.
- **Transparency**: how see-through the pill is.
- **Accent colour**: a set of preset colours, or let the album artwork choose.
- **Animation speed**.
- **Gee**: show or hide the robot.
- **Reset**: puts everything back to the defaults.

Changes save automatically.

### Prism (the Prism tab)

Prism is a chat assistant built into the panel. It knows a little about what you're doing, so you can ask short practical questions such as:

- "What's playing right now?"
- "Start a 25 minute focus timer."
- "Turn the volume down to 30%."
- "What was that last notification about?"
- "Which of my GitHub issues are still open?"

Prism needs a free API key before it works. See the next section.

---

## Setting up Prism (the AI assistant)

Prism uses **[Groq](https://groq.com)** to run the AI model. Groq has a free plan, and setting it up takes about five minutes.

### 1. Get a Groq API key

1. Go to **[console.groq.com](https://console.groq.com)** and sign up. You can use a Google or GitHub account.
2. Open **[API Keys](https://console.groq.com/keys)** in the menu on the left.
3. Click **Create API Key**, give it any name (for example `GEE`) and click **Submit**.
4. Copy the key. It starts with `gsk_`. **Groq only shows it once**, so paste it somewhere safe.

Treat this key like a password. Don't post it online or share it.

### 2. Give the key to GEE

GEE reads the key from a Windows **environment variable** called `GROQ_API_KEY`. That's a named setting Windows keeps for your account. Set it with one of these two methods.

**Option A: through Windows settings (no typing commands)**

1. Press the **Windows key** and type `environment variables`.
2. Click **Edit environment variables for your account**.
3. In the top box (**User variables**), click **New...**
4. Enter:
   - Variable name: `GROQ_API_KEY`
   - Variable value: your key, for example `gsk_abc123...`
5. Click **OK**, then **OK** again.

**Option B: with PowerShell**

Open PowerShell (press the Windows key and type `PowerShell`) and run this, with your own key in place of the example:

```powershell
[Environment]::SetEnvironmentVariable("GROQ_API_KEY", "gsk_your_key_here", "User")
```

### 3. Restart GEE

GEE only reads the key when it starts, so:

1. Right-click the GEE icon in the system tray and choose **Quit GEE**.
2. Open GEE again from the Start menu.

Open the Prism tab and ask it something. If it answers, you're done.

### Actions: letting Prism change things

At the top of the Prism tab there is an **Actions** switch.

- **Actions: Off**: Prism only answers questions.
- **Actions: On**: Prism can also do things for you: start, pause and stop timers; change the volume; mute; change brightness; play, pause and skip music.

### Connecting GitHub (optional)

If you use GitHub, Prism can look at your repositories, issues, pull requests, notifications, commits and files, and can turn issues into tasks in the Focus tab.

To connect it, do **one** of these, then restart GEE:

- **If you use the GitHub CLI**, run `gh auth login` once. GEE uses that login.
- **Otherwise**, create a token at **[github.com/settings/tokens](https://github.com/settings/tokens)** and save it as an environment variable named `GITHUB_TOKEN`, the same way you saved `GROQ_API_KEY` above.

Prism can read GitHub on its own, but **anything that changes GitHub** (opening an issue, commenting, merging a pull request, starring a repo, creating a repo) shows up as a card you have to approve first. It never makes those changes without you clicking to confirm. Your token stays on your computer and is never sent to the AI.

### What Prism sends to Groq

When you send a message, Prism sends Groq your message and recent chat, plus a short summary of what's going on:

- the name of the app you're using and its window title
- the song that's playing
- timer status
- battery, volume and brightness levels
- the app names and titles of your last few notifications (not the full notification text)
- your open tasks

It does **not** take screenshots or read what's on your screen. Nothing is sent until you send a message. You can read Groq's own policy at [groq.com/privacy-policy](https://groq.com/privacy-policy/).

### If Prism doesn't work

| Message or problem | Fix |
| --- | --- |
| "GROQ_API_KEY is not set" | The key isn't saved, or GEE was already running when you saved it. Check step 2, then quit GEE from the tray and open it again. |
| "Prism request failed" | Check your internet connection. If that's fine, make sure the key was copied in full and hasn't been deleted at console.groq.com/keys. |
| Replies are slow or it says to wait | You've hit Groq's free-plan limit for now. GEE retries once automatically. Wait a minute and try again. |
| GitHub questions say "not connected" | Follow the GitHub steps above, then restart GEE. |

---

## Privacy

- Your tasks, notes, settings and timers are stored only on your computer.
- GEE has no accounts, analytics or tracking.
- The only things that go over the internet are Prism messages (to Groq, when you send one) and GitHub requests (when you ask Prism about GitHub).

---

## Building it yourself

You only need this if you want to change the code. To just use GEE, [download it](#download) instead.

### What you need

- Windows 10 or 11
- [Node.js](https://nodejs.org/) 18 or newer
- [Rust](https://rustup.rs/)
- Microsoft Edge WebView2. This is already installed on Windows 11 and on most up-to-date Windows 10 computers.

### Steps

```powershell
git clone https://github.com/GeePersonal/gee-dynamic-island.git
cd gee-dynamic-island
npm install

# Run it with live reload while you work on it
npm run tauri dev

# Build the installers
npm run tauri build
```

The installers end up in `src-tauri/target/release/bundle/`, under `nsis/` and `msi/`. The first build takes several minutes because Rust compiles everything from scratch. Later builds are much faster.

To use Prism while developing, set the key in the same PowerShell window before you run the app:

```powershell
$env:GROQ_API_KEY = "gsk_your_key_here"
npm run tauri dev
```

### How the code is organised

```
src/                      the interface (React + TypeScript)
  components/Pill/        the pill and every tab
    mascot/               Gee the robot
    modules/              one file per tab or panel (media, timer, battery, Prism...)
    materials.tsx         the pill's surface materials
  hooks/                  reading media, battery, volume, notifications, settings
  lib/                    talking to the Rust side, Prism context, task storage
src-tauri/                the Windows side (Rust)
  src/lib.rs              window control, media, audio, notifications, hotkeys, Groq
  src/github.rs           Prism's GitHub tools
```

The interface is built with React, TypeScript, Tailwind CSS and Motion. The app around it uses [Tauri 2](https://tauri.app), with Rust talking to Windows for media, audio, notifications and system information.

---

## Credits

GEE is built on **[PILLAR](https://github.com/warpirate/pillar-dynamic-island-for-windows)** by **[warpirate](https://github.com/warpirate)** (Mahamad Suhail), released under the MIT licence. PILLAR includes the pill itself, the media controls, timers, notifications, volume mixer, system monitor, Focus tab and Prism. Their full commit history is kept in this repository. If you like GEE, go and star the original.

What GEE adds on top of PILLAR:

- Gee the robot and robot-only mode
- Pill materials, notch style and colour from album artwork
- Connection animations for the charger, Wi-Fi and Bluetooth
- The battery ring and charging reminder
- Album artwork in the Media tab
- GitHub tools in Prism and turning issues into tasks
- Global keyboard shortcuts
- Many smaller fixes

The Dynamic Island idea comes from Apple. GEE isn't affiliated with Apple.

## License

MIT. See [LICENSE](LICENSE). The original copyright notice from PILLAR is kept, as the licence requires.
