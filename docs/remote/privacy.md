# Privacy policy for OPM Remote

*In effect since 27 December 2026. This policy covers the iPhone app OPM Remote, made by the developer of OPM Desktop ("we").*

**In short: the app collects nothing about you for us.** OPM Remote connects your iPhone to OPM Desktop on your own computer. We run no server, there is no account with us, and the app has no advertising, no analytics and no tracking. Nothing you do in it is sent to us.

## What the app sends, and where

Everything goes to one place: the computer you paired it with.

- **When you pair:** the one-time code from the computer's screen, the name iOS gives the app for your phone (usually just "iPhone"), and the app's version. The computer answers with a key for this phone.
- **Each time it connects after that:** that key, so that the computer knows your phone, and the app's version.
- **When you use it:** your messages, your answers to approvals, and what you ask for, such as opening, starting, renaming, archiving or deleting a session. Each message carries a random key of its own, so that the computer can say what became of it.
- **Photos you add to a message.** The app makes them smaller and removes the location and other details stored in the file before it sends them. It gets only the photos you pick or take.

The computer sends back what the app shows: your sessions and their folders, the models you can choose, the conversations, and the commands, files and code changes in them.

The connection goes through **Tailscale**, which you install and sign in to yourself. The app connects only to a Tailscale address, and only while Tailscale is connected on the iPhone; otherwise it sends nothing. [Tailscale says](https://tailscale.com/kb/1257/connection-types) that the traffic between your devices is encrypted from one end to the other, also when it passes through its relay servers. For its own service, Tailscale keeps data such as your account and the names and addresses of your devices. Its [privacy policy](https://tailscale.com/privacy-policy) says what.

## What happens on your computer

What you send becomes part of your session on your computer, like anything you type there. OPM Desktop also keeps your phone's name, when it was paired and last connected, and a scrambled form (a hash) of its key.

Pi passes your messages to the model you chose. A model that runs on your computer reads them there. If you set Pi up with a cloud provider, they go from your computer to that provider, under its privacy policy. That is your choice on the computer; the app has no AI service of its own.

Whichever model you use, it can also reach the internet from your computer through OPM Desktop's tools. When it searches the web, the search it wrote goes to DuckDuckGo, or to Bing if DuckDuckGo doesn't answer, and a page it reads is fetched from that website. A search can contain something from your conversation. Commands it runs can use the internet too. OPM Desktop asks you before a web search or a page, unless you allowed it for the whole session or set the permissions to Full access.

## What stays on the iPhone

- **The key for each paired computer**, in the iPhone's Keychain, for this device only. It isn't synced to iCloud and doesn't move to another phone with a backup.
- **A few settings:** the name and address of each paired computer, when you last connected, and small choices such as the theme. These are part of the iPhone's backup, also in iCloud if you back up there.
- **A list of messages on their way**, so that the app can tell you if one didn't arrive, even when iOS closed the app in between. For each message it holds a random key, which computer and which session it was for, how many photos it had, and when you sent it. It holds no text and no photos. An entry goes when Pi has the message, or when the app has shown you what else became of it. It also goes when you remove the computer, and after a week, the next time you open the app or it connects. This list is part of the iPhone's backup too.

Conversations, their photos, and what you type are kept only in memory while the app runs. It doesn't save them on the phone.

When you leave an app, iOS keeps a picture of its page for the app switcher. OPM Remote covers its page first, so your conversation isn't in that picture.

Text and photos you copy in the app go to the iPhone's clipboard, as in any app.

## What the app asks for

- **Camera:** to read the pairing code, and to take a photo when you want to add one to a message. Reading the code saves no picture.
- **Microphone:** only while you dictate. Your speech is turned into text with Apple's speech recognition on the iPhone. The app doesn't save the recording or send it to anyone, and [Apple says](https://developer.apple.com/documentation/speech/asking-permission-to-use-speech-recognition) that this kind of recognition doesn't send your voice to its servers. The first time you use a language, the iPhone may download its speech model from Apple.
- **Local network:** to connect to your computer. The app connects only to the computers you pair.

You can refuse each of these, or change your mind in the iPhone's Settings. Without the camera you can paste the pairing code. Without the microphone you can type.

## Apple

Apple runs the App Store and has its own [privacy policy](https://www.apple.com/legal/privacy/). If you chose in the iPhone's settings to share data with app developers, Apple may show us crash reports and usage figures that don't say who you are.

If you tap a web link in a conversation, or the help and privacy links in Settings, it opens in your browser, and that website's own rules apply.

## Deleting your data

We have no data about you, so there is nothing for us to delete. To remove what is on your devices:

1. **On the phone:** open the app's Settings and choose **Remove** beside each computer. That deletes its key, its name and address, and the list of messages on their way to it. Then delete the app. If you delete the app first, the key can stay in the iPhone's Keychain; step 2 makes it useless.
2. **On the computer:** open OPM Desktop's **Settings**, **Remote control**, and choose **Remove** beside the phone. Its key stops working at once.
3. **Your sessions** are on your computer. Delete them there or from the phone; they go to the Trash or Recycle Bin.

## Children

The app is a tool for people who write software. It isn't aimed at children, and it collects nothing from anyone.

## Changes and questions

If this policy changes, the new text appears on this page with a new date. [Earlier versions](https://github.com/FROZENPOP/opm-desktop/commits/main/docs/remote/privacy.md) stay public.

For a question, see [Help with OPM Remote](support.md#contact).
