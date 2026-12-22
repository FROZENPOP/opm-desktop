# Security

OPM Desktop runs an AI agent that can read files, edit them and run commands on your computer, so security reports matter.

**Please report vulnerabilities privately** through GitHub: the repository's **Security** tab → **Report a vulnerability**. Include what an attacker could do, the steps to reproduce, and the app and Pi versions. Please don't open a public issue for it.

Things that count: a way around the permission levels or approval cards, content (a web page, a file, a model's output) that gets the app to run something or open a path without asking, the renderer reaching Node or the file system outside the preload bridge, and anything that leaks files, credentials or network access.

This covers the Windows and the Mac app alike.

Download the app only from this repository's [Releases page](https://github.com/FROZENPOP/opm-desktop/releases). From 0.9.6 the installers are built on GitHub's own machines from the tagged commit. Neither is signed with a paid certificate: Windows SmartScreen warns about it, and macOS opens it only after you allow it in System Settings (its ad-hoc signature lets it run on Apple Silicon, but doesn't say who made it). To check a download, compare its SHA-256 with the one the Releases page shows beside the file: `Get-FileHash OPM-Desktop-Setup.exe` in PowerShell, or `shasum -a 256 OPM-Desktop-mac-arm64.dmg` on a Mac.

Fixes go into the next release; the release notes credit the reporter unless you'd rather not be named.
