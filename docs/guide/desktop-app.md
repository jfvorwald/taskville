# The desktop app

`pnpm desktop` opens the city in a window of its own ([what it needs](../../README.md#desktop-app)).

Closing that window puts the app away into the tray or menu bar; Quit there ends it (in the window's own menu too, which Alt shows on Linux and Windows), and where your desktop shows no tray, starting the app again brings the window back. A put-away app still counts as an open window, so the engine holds permission requests for it as it does for a hidden browser tab. To have it start when you log in, tick "Open at login" in either menu, and untick it to turn that off (not offered for a checkout on macOS).
