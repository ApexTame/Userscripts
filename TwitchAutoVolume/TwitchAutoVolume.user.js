// ==UserScript==
// @name         Twitch AutoVolume
// @namespace    https://github.com/ApexTame
// @version      1.0.0
// @description  Automatically remembers and restores your preferred volume level for each Twitch channel.
// @author       ApexTame
// @match        *://*.twitch.tv/*
// @icon         https://static.twitchcdn.net/assets/favicon-32-e29e246c157142c94346.png
// @updateURL    https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchAutoVolume/TwitchAutoVolume.user.js
// @downloadURL  https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchAutoVolume/TwitchAutoVolume.user.js
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        window.onurlchange
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const STORAGE_KEY = 'volumes';
  const SLIDER_SELECTOR = '[data-a-target="player-volume-slider"], input.tw-range[aria-label*="Volume" i], input.tw-range';
  const RESERVED_ROUTES = new Set([
    'directory',
    'videos',
    'clips',
    'downloads',
    'jobs',
    'settings',
    'subscriptions',
    'inventory',
    'wallet',
    'drops',
    'search',
    'following',
    'p',
    'products',
    'turbo',
    'prime',
    'team',
    'u',
    'popout',
    'embed',
    'moderator',
    'friends',
    'messages',
    'payments',
    'bits',
    'store',
    'login',
    'signup',
    'activate',
    'logout',
    'broadcast',
  ]);

  let currentChannel = null;
  let currentAbortController = null;
  let applyingVolumeUntil = 0;
  let userAdjustedOnChannel = false;
  let saveTimer = 0;

  function sanitizeChannel(name) {
    const cleaned = String(name || '').trim().toLowerCase();
    if (!cleaned || RESERVED_ROUTES.has(cleaned)) return null;
    return /^[a-z0-9_]{1,25}$/.test(cleaned) ? cleaned : null;
  }

  function resolveChannelFromUrl() {
    const parts = window.location.pathname.split('/').filter(Boolean);
    if (!parts.length) return null;

    const first = parts[0].toLowerCase();
    if (first === 'popout' || first === 'embed' || first === 'moderator') {
      return parts[1]?.toLowerCase() === 'u' ? sanitizeChannel(parts[2]) : sanitizeChannel(parts[1]);
    }
    if (first === 'u') {
      return sanitizeChannel(parts[1]);
    }
    if (first === 'videos') {
      return resolveChannelFromDom();
    }
    return sanitizeChannel(first);
  }

  function resolveChannelFromDom() {
    const link =
      document.querySelector('a[data-a-target="user-channel-header-item"]') ||
      document.querySelector('.channel-info-content a[href^="/"]');
    if (!link) return null;
    const seg = (link.getAttribute('href') || '').split('/').filter(Boolean)[0];
    return sanitizeChannel(seg);
  }

  function getSavedVolumes() {
    const stored = GM_getValue(STORAGE_KEY, {});
    return stored && typeof stored === 'object' ? stored : {};
  }

  function getSavedVolumeFor(channel) {
    if (!channel) return null;
    const volumes = getSavedVolumes();
    const raw = volumes[channel] ?? volumes[Object.keys(volumes).find((k) => k.toLowerCase() === channel)];
    if (raw === undefined || raw === null || raw === '') return null;
    const num = Number(raw);
    if (!Number.isFinite(num)) return null;
    return Math.max(0, Math.min(1, num));
  }

  function saveVolumeFor(channel, volume) {
    if (!channel) return;
    const num = Number(volume);
    if (!Number.isFinite(num)) return;
    const clamped = Math.round(Math.max(0, Math.min(1, num)) * 1000) / 1000;
    const volumes = getSavedVolumes();
    if (Number(volumes[channel]) === clamped) return;
    volumes[channel] = clamped;
    GM_setValue(STORAGE_KEY, volumes);
  }

  function scheduleSave(channel, volume) {
    if (!channel) return;
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      saveTimer = 0;
      saveVolumeFor(channel, volume);
    }, 150);
  }

  function getReactFiber(el) {
    if (!el) return null;
    const target = el.wrappedJSObject || el;
    for (const key in target) {
      if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) {
        return target[key];
      }
    }
    return null;
  }

  function getTwitchPlayerCore() {
    const playerEl =
      document.querySelector('[data-a-target="video-player"]') || document.querySelector('.video-player');
    const startFiber = getReactFiber(playerEl);
    if (!startFiber) return null;

    const extractCore = (n) => {
      let ctx = n.dependencies?.firstContext;
      while (ctx) {
        const mp = ctx.memoizedValue?.mediaPlayerInstance;
        if (mp) return mp.playerInstance?.core || mp.playerInstance || mp.core || mp;
        ctx = ctx.next;
      }
      const propMp = n.memoizedProps?.mediaPlayerInstance || n.stateNode?.props?.mediaPlayerInstance;
      if (propMp) return propMp.playerInstance?.core || propMp.playerInstance || propMp.core || propMp;
      return null;
    };

    let cur = startFiber;
    for (let depth = 0; cur && depth <= 35; depth += 1) {
      try {
        const core = extractCore(cur);
        if (core) return core;
      } catch {}
      cur = cur.return;
    }

    const pending = [startFiber];
    let steps = 0;
    while (pending.length && steps < 400) {
      const node = pending.pop();
      steps += 1;
      try {
        const core = extractCore(node);
        if (core) return core;
      } catch {}
      for (let child = node.child; child; child = child.sibling) pending.push(child);
    }

    return null;
  }

  function getVolumeSlider() {
    return document.querySelector(SLIDER_SELECTOR);
  }

  function getVideoElement() {
    const core = getTwitchPlayerCore();
    return core?.mediaSinkManager?.video || document.querySelector('[data-a-target="video-player"] video') || document.querySelector('video');
  }

  function setInputNativeValue(input, value) {
    const protoSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    if (protoSetter) {
      protoSetter.call(input, String(value));
    } else {
      input.value = String(value);
    }
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }

  function applyVolume(volume) {
    applyingVolumeUntil = Date.now() + 600;
    let applied = false;

    const core = getTwitchPlayerCore();
    if (core && typeof core.setVolume === 'function') {
      try {
        core.setVolume(volume);
        applied = true;
      } catch {}
    }

    const slider = getVolumeSlider();
    if (slider) {
      const sliderVal = Number(slider.value);
      if (!applied || Math.abs(sliderVal - volume) > 0.005) {
        setInputNativeValue(slider, volume);
        applied = true;
      }
    }

    const video = getVideoElement();
    if (video && Math.abs(video.volume - volume) > 0.005) {
      video.volume = volume;
      applied = true;
    }

    return applied;
  }

  function waitForPlayerReady(signal, timeoutMs = 15000) {
    return new Promise((resolve) => {
      const check = () => Boolean(getTwitchPlayerCore() || getVolumeSlider() || getVideoElement());
      if (check()) {
        resolve(true);
        return;
      }
      if (signal.aborted) {
        resolve(false);
        return;
      }

      let done = false;
      const finish = (ok) => {
        if (done) return;
        done = true;
        mo.disconnect();
        clearTimeout(timer);
        resolve(ok);
      };

      const mo = new MutationObserver(() => {
        if (check()) finish(true);
      });
      mo.observe(document.documentElement, { childList: true, subtree: true });

      const timer = setTimeout(() => finish(false), timeoutMs);
      signal.addEventListener('abort', () => finish(false), { once: true });
    });
  }

  function bindChannelListeners(channel, savedVolume, signal) {
    let boundSlider = null;
    let boundVideo = null;

    const onSliderChange = (event) => {
      if (Date.now() < applyingVolumeUntil) return;
      userAdjustedOnChannel = true;
      scheduleSave(channel, event.target.value);
    };

    const onVideoVolumeChange = () => {
      if (Date.now() < applyingVolumeUntil) return;
      if (!boundVideo || boundVideo.muted) return;
      userAdjustedOnChannel = true;
      scheduleSave(channel, boundVideo.volume);
    };

    const onMediaReady = () => {
      if (savedVolume === null || userAdjustedOnChannel) return;
      applyVolume(savedVolume);
    };

    const attach = () => {
      if (signal.aborted) return;

      const slider = getVolumeSlider();
      if (slider && slider !== boundSlider) {
        if (boundSlider) {
          boundSlider.removeEventListener('input', onSliderChange);
          boundSlider.removeEventListener('change', onSliderChange);
        }
        boundSlider = slider;
        boundSlider.addEventListener('input', onSliderChange);
        boundSlider.addEventListener('change', onSliderChange);
      }

      const video = getVideoElement();
      if (video && video !== boundVideo) {
        if (boundVideo) {
          boundVideo.removeEventListener('volumechange', onVideoVolumeChange);
          boundVideo.removeEventListener('loadedmetadata', onMediaReady);
          boundVideo.removeEventListener('play', onMediaReady);
        }
        boundVideo = video;
        boundVideo.addEventListener('volumechange', onVideoVolumeChange);
        boundVideo.addEventListener('loadedmetadata', onMediaReady, { once: true });
        boundVideo.addEventListener('play', onMediaReady, { once: true });
      }
    };

    attach();

    const mo = new MutationObserver(() => {
      if (!boundSlider?.isConnected || !boundVideo?.isConnected) {
        attach();
      }
    });
    mo.observe(document.body, { childList: true, subtree: true });

    signal.addEventListener(
      'abort',
      () => {
        mo.disconnect();
        if (boundSlider) {
          boundSlider.removeEventListener('input', onSliderChange);
          boundSlider.removeEventListener('change', onSliderChange);
        }
        if (boundVideo) {
          boundVideo.removeEventListener('volumechange', onVideoVolumeChange);
          boundVideo.removeEventListener('loadedmetadata', onMediaReady);
          boundVideo.removeEventListener('play', onMediaReady);
        }
      },
      { once: true }
    );
  }

  async function initChannel(channel, signal) {
    const ready = await waitForPlayerReady(signal);
    if (!ready || signal.aborted) return;

    const savedVolume = getSavedVolumeFor(channel);
    bindChannelListeners(channel, savedVolume, signal);

    if (savedVolume !== null) {
      applyVolume(savedVolume);
    }
  }

  async function handleNavigation() {
    let channel = resolveChannelFromUrl();

    if (!channel && window.location.pathname.startsWith('/videos/')) {
      const waitCtrl = new AbortController();
      if (currentAbortController) currentAbortController.abort();
      currentAbortController = waitCtrl;
      currentChannel = null;

      channel = await new Promise((resolve) => {
        let done = false;
        const finish = (val) => {
          if (done) return;
          done = true;
          mo.disconnect();
          clearTimeout(timer);
          resolve(val);
        };
        const mo = new MutationObserver(() => {
          const found = resolveChannelFromDom();
          if (found) finish(found);
        });
        mo.observe(document.documentElement, { childList: true, subtree: true });
        const timer = setTimeout(() => finish(null), 8000);
        waitCtrl.signal.addEventListener('abort', () => finish(null), { once: true });
      });

      if (waitCtrl.signal.aborted || !channel) return;
    }

    if (channel === currentChannel) return;

    if (currentAbortController) {
      currentAbortController.abort();
      currentAbortController = null;
    }

    currentChannel = channel;
    userAdjustedOnChannel = false;
    clearTimeout(saveTimer);

    if (!channel) return;

    currentAbortController = new AbortController();
    initChannel(channel, currentAbortController.signal);
  }

  function hookNavigation() {
    const wrap = (methodName) => {
      const orig = history[methodName];
      if (typeof orig !== 'function') return;
      history[methodName] = function (...args) {
        const ret = orig.apply(this, args);
        queueMicrotask(handleNavigation);
        return ret;
      };
    };

    wrap('pushState');
    wrap('replaceState');
    window.addEventListener('popstate', handleNavigation);
    window.addEventListener('hashchange', handleNavigation);
    if (window.onurlchange === null) {
      window.addEventListener('urlchange', handleNavigation);
    }
  }

  hookNavigation();
  handleNavigation();
})();
