// ==UserScript==
// @name         Twitch Clips Feed - No History Spam & Focus Fix
// @namespace    https://github.com/ApexTame
// @version      1.0.0
// @description  Prevents Twitch's scrollable Clips feed from flooding your browser history and removes the focus outline box on clip titles when using arrow keys.
// @author       ApexTame
// @match        *://*.twitch.tv/*
// @match        *://clips.twitch.tv/*
// @icon         https://static.twitchcdn.net/assets/favicon-32-e29e246c157142c94346.png
// @updateURL    https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchClipsFeedFix/TwitchClipsFeedFix.user.js
// @downloadURL  https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchClipsFeedFix/TwitchClipsFeedFix.user.js
// @grant        unsafeWindow
// @run-at       document-start
// ==/UserScript==

(function () {
  'use strict';

  const win = typeof unsafeWindow !== 'undefined' ? unsafeWindow : window;
  // fix for outline box on clip titles when using arrow keys
  const STYLE_ID = 'tcff-clips-feed-fix-styles';
  const STYLES = `
    section[aria-label="Clips"] h1:focus,
    section[aria-label="Clips"] h1:focus-visible,
    section[aria-label="Clips"] [tabindex="-1"]:focus,
    section[aria-label="Clips"] [tabindex="-1"]:focus-visible {
      outline: none !important;
      box-shadow: none !important;
    }
  `;

  function extractClipSlug(urlLike) {
    if (!urlLike) return null;
    try {
      const parsed = new URL(String(urlLike), win.location.origin);
      const host = parsed.hostname.toLowerCase();
      const parts = parsed.pathname.split('/').filter(Boolean);

      if (host === 'clips.twitch.tv') {
        const first = parts[0];
        if (first && first.toLowerCase() !== 'embed') return first;
        return parsed.searchParams.get('clip') || null;
      }

      if (!host.endsWith('twitch.tv')) return null;

      const clipIdx = parts.findIndex((p) => p.toLowerCase() === 'clip');
      if (clipIdx !== -1 && parts[clipIdx + 1]) {
        return parts[clipIdx + 1];
      }

      const clipsIdx = parts.findIndex((p) => p.toLowerCase() === 'clips');
      if (clipsIdx !== -1 && parts[clipsIdx + 1] && parts[clipsIdx + 1].toLowerCase() !== 'feed') {
        return parts[clipsIdx + 1];
      }

      const queryClip = parsed.searchParams.get('clip');
      if (queryClip) return queryClip;
    } catch {}
    return null;
  }

  function isClipsFeedOpen() {
    return Boolean(document.querySelector('section[aria-label="Clips"]'));
  }

  function shouldBlockClipHistoryChange(targetUrl) {
    if (targetUrl === undefined || targetUrl === null || targetUrl === '') return false;
    const nextSlug = extractClipSlug(targetUrl);
    if (!nextSlug) return false;

    const currentSlug = extractClipSlug(win.location.href);
    if (currentSlug && nextSlug !== currentSlug) {
      return true;
    }

    if (isClipsFeedOpen() && nextSlug !== currentSlug) {
      return true;
    }

    return false;
  }

  function patchHistoryOn(targetWin) {
    if (!targetWin?.History?.prototype) return;

    const proto = targetWin.History.prototype;
    const origPushState = proto.pushState;
    const origReplaceState = proto.replaceState;

    const wrappedPushState = function (state, unused, url) {
      if (shouldBlockClipHistoryChange(url)) {
        return origReplaceState.call(this, state, unused);
      }
      return origPushState.apply(this, arguments);
    };

    const wrappedReplaceState = function (state, unused, url) {
      if (shouldBlockClipHistoryChange(url)) {
        return origReplaceState.call(this, state, unused);
      }
      return origReplaceState.apply(this, arguments);
    };

    proto.pushState = wrappedPushState;
    proto.replaceState = wrappedReplaceState;

    try {
      if (Object.prototype.hasOwnProperty.call(targetWin.history, 'pushState')) {
        targetWin.history.pushState = wrappedPushState;
      }
      if (Object.prototype.hasOwnProperty.call(targetWin.history, 'replaceState')) {
        targetWin.history.replaceState = wrappedReplaceState;
      }
    } catch {}

    if (targetWin.Navigation?.prototype?.navigate) {
      const origNavigate = targetWin.Navigation.prototype.navigate;
      targetWin.Navigation.prototype.navigate = function (url, options) {
        if (shouldBlockClipHistoryChange(url)) {
          return { committed: Promise.resolve(), finished: Promise.resolve() };
        }
        return origNavigate.apply(this, arguments);
      };
    }
  }

  function injectStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLES;
    (document.head || document.documentElement).appendChild(style);
  }

  patchHistoryOn(win);
  if (win !== window) {
    patchHistoryOn(window);
  }

  if (document.documentElement) {
    injectStyles();
  }
  window.addEventListener('DOMContentLoaded', injectStyles, { once: true });
})();
