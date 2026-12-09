# Twitch Chatter Count

See how many logged-in accounts are connected to a live Twitch chat, including people who haven't sent a message. If the viewer count reads **1,234 (230)**, the stream has 1,234 viewers and 230 accounts in chat.

The count refreshes every 30 seconds while the tab is visible. Click the number in parentheses to refresh it yourself. A dash means Twitch couldn't supply the count.

During shared streams, the main counter adds the participating rooms together. An account connected to two rooms can count twice. Open Twitch's shared-stream details to see individual room counts.

## Install

1. Install [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Open [Twitch Chatter Count](https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchChatterCount/TwitchChatterCount.user.js), select **Install**, and refresh the Twitch channel.

The placement and styling follow [Enhancer's chatter counter](https://github.com/enhancer-app/enhancer/blob/master/src/platforms/twitch/modules/chatters/chatters.module.tsx). The userscript runs independently.
