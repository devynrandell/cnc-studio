# CNC Studio Wi-Fi bridge

Browsers don't let a secure website (CNC Studio) open plain `ws://` / `http://` connections to machines on your
local network, but they do let it reach `localhost`. This tiny program runs on the computer next to your machine and
relays between CNC Studio and a FluidNC controller on your Wi-Fi: live status, jogging, and sending jobs to the SD card.

* Mac: double-click **Start Wi-Fi Bridge.command** (the first run installs [Bun](https://bun.sh)). Windows/Linux: `bun bridge.ts`.
* Leave the window open, then in CNC Studio choose **Machine → FluidNC (Wi-Fi)**, type the machine's address and Connect.
* Use Chrome or Edge. The first time, the browser may ask to let CNC Studio access devices on your local network: allow it.

It listens only on `127.0.0.1:8765`, only relays to local-network addresses (192.168.x.x, 10.x.x.x, 172.16–31.x.x,
`*.local`, plain names), and only for CNC Studio pages.
