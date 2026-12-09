# Twitch Non-Mod Usercard Logs

A userscript that displays public chat history (via JustLog) directly inside Twitch usercards when you are **not** a moderator.

## Supported Usercards

- **7TV**
- **BetterTTV (BTTV)** & **native Twitch**.

If you already have moderator permissions in a channel, the script automatically steps aside and leaves native mod logs untouched.

## Features

- **Automatic log discovery**: Finds active JustLog instances per channel via `logs.zonian.dev` (cached per session with automatic instance fallback).
- **Infinite scroll & manual pagination**: Loads recent months on open, scrolls to the latest messages, and loads older months when scrolling to the top or clicking **Load older**.
- **Native-style rendering**: Groups messages by date, renders native Twitch emotes, formats `/me` actions, deduplicates against live messages, and includes a hover **Copy** button plus a direct link to the full web logs.
- **Privacy aware**: Respects JustLog user opt-outs (`403`).

## Installation

1. Install a userscript manager such as [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. Open or import `TwitchUserlogs.user.js` into your userscript manager and enable it.
3. Open any Twitch channel where you aren't a mod and click a chatter's username in chat.

## APIs Used

- [`logs.zonian.dev`](https://logs.zonian.dev/) — channel log instance discovery
- [JustLog](https://github.com/gempir/justlog) community instances (e.g., `logs.ivr.fi`) — monthly user chat logs
