# Security

OPM Desktop runs an AI agent that can read files, edit them and run commands on your computer, so security reports matter.

**Please report vulnerabilities privately** through GitHub: the repository's **Security** tab → **Report a vulnerability**. Include what an attacker could do, the steps to reproduce, and the app and Pi versions. Please don't open a public issue for it.

Things that count: a way around the permission levels or approval cards, content (a web page, a file, a model's output) that gets the app to run something or open a path without asking, the renderer reaching Node or the file system outside the preload bridge, and anything that leaks files, credentials or network access.

Fixes go into the next release; the release notes credit the reporter unless you'd rather not be named.
