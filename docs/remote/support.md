# Help with OPM Remote

OPM Remote is the iPhone app that controls OPM Desktop on your own computer. New here? Start with [Set up OPM Remote](setup.md).

## The app can't reach the computer

Go through these in order. After each one, tap **Try again** in the app.

1. **Is the computer on and awake?** Closing a laptop's lid puts it to sleep.
2. **Is OPM Desktop open, with Remote control on?** Its window may be closed, but the app must be running. On the computer, open **Settings**, then **Remote control**.
3. **Is Tailscale connected on both?** Open it on the iPhone and on the computer. Both must use the same account. Tailscale also asks you to sign in again from time to time, by default every 180 days; until you do, that device is cut off.
4. **On Windows:** open Windows Security, then **Firewall & network protection**, and allow OPM Desktop. If Windows once asked about network access and the answer was no, that answer still blocks the phone.
5. **On a Mac with its firewall on:** open **System Settings**, **Network**, **Firewall**, **Options**, and allow incoming connections for OPM Desktop.
6. **On the iPhone:** open **Settings**, **Apps**, **OPM Remote**. If **Local Network** is listed there, turn it on.

## Pairing doesn't work

| The app says | What to do |
|---|---|
| **This code has expired** | A code works once, for two minutes. Scan the one that is on the computer's screen now, or click **New code** there. |
| **Not allowed on …** | Someone chose **Deny** on the computer, or nobody chose **Allow** there within two minutes. Scan a new code and choose **Allow**. |
| **Nobody answered on …** | No answer came from the computer at all. Check that OPM Desktop is still open, scan a new code and choose **Allow** there. |
| **That isn't a pairing code** | Copy the whole text with **Copy code** on the computer, and paste all of it. |
| **Tailscale is off on this phone** | Open the Tailscale app on the iPhone, connect it, and tap **Try again**. If another VPN app is connected, turn that one off: an iPhone runs one at a time. |
| **That isn't a Tailscale address** | The app connects only through Tailscale. Scan the code that OPM Desktop itself shows. |
| **Can't reach …** | See [above](#the-app-cant-reach-the-computer). |
| **Update OPM Remote** or **Update OPM Desktop** | The two versions don't fit together. Update the one it names: the app in the App Store, OPM Desktop from its [releases page](https://github.com/FROZENPOP/opm-desktop/releases). |
| **The camera is off** | Tap **Open Settings** and turn on **Camera**. Or choose **Copy code** on the computer, and **Paste a code** in the app. |
| **The camera didn't start** | Another app may be using it. Close that one and tap **Try again**, or paste the code. |
| **No camera here** | This device can't scan codes. Choose **Copy code** on the computer, and **Paste a code** in the app. |

## On the computer, there is no pairing code

- **"Tailscale isn't connected on this computer":** install [Tailscale](https://tailscale.com/download), sign in, and check that it says connected. The code appears by itself within 10 seconds.
- **"Another program is in the way":** quit a second copy of OPM Desktop if there is one, or restart the computer.
- **"Remote control couldn't start":** disconnect and reconnect Tailscale, or restart the computer.
- **There is no Remote control in Settings:** your version of OPM Desktop is too old. Get the latest from the [releases page](https://github.com/FROZENPOP/opm-desktop/releases).

## Questions

**Why did I get no notification?** The app has none. When you open it, the list shows which sessions need an approval.

**Is my message lost if the connection drops?** It stays in the message box until the computer has it. If the answer gets lost, the app asks the computer what became of the message. If the computer never got it, the app may send it once more by itself, within a minute, and the computer never takes the same message twice. If that can't be settled, the message stays in the box and the app says that it may not have been sent. Check the conversation before you send it again.

**I closed the app before my message arrived.** Text and photos that Pi didn't have yet are gone from the phone, and so is what you typed but didn't send. The app doesn't store them. When you open it again and it connects, it tells you if a message didn't reach Pi, or may not have.

**Why is the photo button off?** Tap it and the app says why. Either the model you use doesn't take images, and you can choose another one below the message box, or the message has six photos already.

**Why can't I dictate?** Check that the app may use the microphone: the iPhone's **Settings**, **Apps**, **OPM Remote**. Dictation uses the iPhone's first language, under **Settings**, **General**, **Language & Region**. For a language you haven't used before, the iPhone first downloads a speech model from Apple, which needs the internet. Some languages can't be turned into text on the iPhone itself; the app says so, and sends nothing anywhere instead.

**Why doesn't a command such as `/compact` work?** Commands that begin with `/` can only be used on the computer, and so can the permission level.

**How do I start in a new folder?** Open it once in OPM Desktop. After that it is in the app's **New session**.

**I lost my phone.** On the computer, open **Settings**, **Remote control**, and choose **Remove** beside the phone. It is cut off at once. Remove it from your Tailscale account too.

**Does it work with an iPad or Android?** It is made for the iPhone. There is no Android app.

## Contact

- **A question or a problem:** write to [opmremote@gmail.com](mailto:opmremote@gmail.com), or [open an issue on GitHub](https://github.com/FROZENPOP/opm-desktop/issues/new). Say which iPhone and iOS version you have, the app's version (in its Settings, under **About**), and whether the computer runs Windows or macOS. Leave out pairing codes and anything private from your sessions, and remember that issues on GitHub are public.
- **A security problem:** report it [privately on GitHub](https://github.com/FROZENPOP/opm-desktop/security/advisories/new), not as an issue. [SECURITY.md](../../SECURITY.md) says what to include.

What happens to your data is in the [privacy policy](privacy.md).
