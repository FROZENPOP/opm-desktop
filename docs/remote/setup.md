# Set up OPM Remote

OPM Remote is the iPhone app for OPM Desktop. Pi and your models keep running on your computer; from the phone you follow the sessions, send messages, answer approvals and start new sessions, at home or away.

The phone reaches the computer through [Tailscale](https://tailscale.com), a private network between your own devices. We run no server, and there is no account to make with us.

Setting it up takes four steps, once.

> **Not out yet.** OPM Remote is coming to the App Store, and the version of OPM Desktop you can download today can't be controlled from a phone. The next release can.

## What you need

- An iPhone with iOS 26 or later.
- OPM Desktop's next release or later, set up and working on Windows or on an Apple Silicon Mac. The [setup and guide](../setup.md) shows how.
- Tailscale on both. Its [Personal plan](https://tailscale.com/pricing) is free for non-commercial use.

You can look around first: **Try the demo** on the app's first screen plays a pretend computer, with no computer and no Tailscale.

## 1. Install Tailscale on the computer

**Windows** (Windows 10 or later)

1. Download the installer from [tailscale.com/download](https://tailscale.com/download) and run it.
2. Find the Tailscale icon in the system tray, at the right end of the taskbar. If you don't see it, click the up arrow there.
3. Right-click the icon, choose **Log in** under your account, and sign in in the browser window that opens.

**Mac** (macOS 13 or later)

1. Download Tailscale from [tailscale.com/download](https://tailscale.com/download) and open it.
2. Follow its first steps. They ask you to allow a VPN configuration: that is the private network.
3. Sign in.

Tailscale has no passwords of its own. You sign in with an account you already have, such as Apple, Google, Microsoft or GitHub.

## 2. Install Tailscale on the iPhone

1. Install [Tailscale from the App Store](https://apps.apple.com/app/tailscale/id1470499037) and open it.
2. Choose **Get Started**, and allow the VPN configuration and the notifications it asks for. Tailscale uses the notifications to tell you when you need to sign in again.
3. Choose **Log in** and sign in with **the same account as on the computer**.

Both devices should now be in Tailscale's list, and both connected.

## 3. Turn on Remote control in OPM Desktop

1. Open **Settings**: the gear button, or Ctrl+, (Cmd+, on a Mac).
2. Choose **Remote control** on the left, and turn on the switch at the top.

A pairing code appears.

<img src="images/desktop-remote-control.png" width="600" alt="OPM Desktop's Settings on Remote control: the switch is on, and beside a QR code it says Scan this with the iPhone app. Works once and expires in 2:00.">

*The code in this picture is an example and doesn't work.*

- **"Tailscale isn't connected on this computer"** instead of a code: finish step 1. The code appears by itself within 10 seconds after that.
- **On Windows**, if Windows asks about network access, choose **Allow**.

## 4. Pair the phone

<img src="images/phone-pair.png" width="260" alt="OPM Remote's first screen: three steps, and the buttons Scan code and Try the demo.">

1. In OPM Remote, tap **Scan code** and point the camera at the code. The iPhone asks for the camera the first time; the app uses it to read the code.
2. If the iPhone asks whether OPM Remote may find devices on your local network, tap **Allow**.
3. The computer asks whether this phone may control OPM Desktop. Choose **Allow** there.

<img src="images/desktop-allow.png" width="600" alt="The question on the computer: Allow iPhone to control OPM Desktop? It could do what you can do here, including approving commands. With the buttons Allow and Deny.">

Your sessions appear on the phone.

A code works once, for two minutes; OPM Desktop shows a new one before it runs out. If you can't use the camera, choose **Copy code** on the computer, get the text to your phone, tap **Paste a code** and then **Connect**.

> **A paired phone can do what you can do at the computer**, including approving commands. Pair only your own phone, and keep it locked with a passcode.

## Using it

<p>
<img src="images/phone-sessions.png" width="260" alt="The list of sessions, grouped by folder. One needs approval, others are working or finished.">
<img src="images/phone-approval.png" width="260" alt="A session that asks: Run this command? The whole command, and the buttons Allow once, Allow commands for this session, and Deny.">
</p>

*Both pictures show the demo.*

- **Follow.** Tap a session to open it. Replies, commands and edits appear as they happen. What you do on one side shows on the other.
- **Send.** While Pi is working, your message steers the run: it arrives between Pi's steps. To send it when Pi has finished instead, tap **Steer** and choose **Queue**. The square button stops the run.
- **Approve.** A session that waits for you says **Needs approval**. For a command, the card shows all of it. For a file, it shows which file Pi wants to edit or write; you can read the changed lines once that is done. <!-- the lines: after ios-changes-media --> **Allow once** allows only that. The button below it, such as **Allow commands for this session**, also allows the ones like it that come later in the session.
- **Start.** **New session** offers the folders you have used in OPM Desktop, and your models. Add a new folder on the computer.
- **Tidy up.** Swipe a session that isn't running to the left to archive or delete it. Hold any session to rename it. Archived sessions stay on the computer. Deleted ones go to its Trash or Recycle Bin.
- **See the code changes.** A session's changes open file by file, with the lines added and removed. <!-- after ios-changes-media -->
- **Add photos** from your library or the camera, when the model takes images. <!-- after ios-changes-media -->
- **Dictate.** The microphone button turns speech into text in the message box. It never sends by itself. The first time you use a language, the iPhone may have to download its speech model from Apple. <!-- after ios-changes-media -->
- **Light or dark.** The app follows the iPhone, or choose under **Theme** in its Settings. <!-- after ios-changes-media -->

A few things stay on the computer: the permission level, commands that begin with `/`, and folders you haven't used yet.

## Good to know

- **The computer has to be on and awake.** While Remote control is on, OPM Desktop keeps it from going to sleep on its own. Closing a laptop's lid still puts it to sleep.
- **You can close OPM Desktop's window**, but don't quit the app. It goes on in the system tray, or in the menu bar on a Mac.
- **There are no notifications.** When you open the app, the list shows which sessions need an approval.
- **Tailscale asks you to sign in again** from time to time, by default every 180 days on each device.
- **More than one computer.** Tap the settings button above the session list, then **Pair another computer**. The app uses one at a time.

## Stop using it

- **For now:** turn off the switch in OPM Desktop, under **Settings**, **Remote control**. Nothing can connect while it is off.
- **One phone for good**, also when it is lost: on the computer, under **Paired phones**, choose **Remove**. The phone is cut off at once.
- **On the phone:** open the app's Settings and choose **Remove** beside the computer. The phone deletes its key.

Something doesn't work? See [Help with OPM Remote](support.md). What happens to your data is in the [privacy policy](privacy.md).
