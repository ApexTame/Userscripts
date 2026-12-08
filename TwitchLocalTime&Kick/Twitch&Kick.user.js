// ==UserScript==
// @name         Twitch + Kick VOD Local Time
// @namespace    https://github.com/ApexTame
// @version      2.2.1
// @description  Displays real-world local date/time on Twitch and Kick VODs.
// @author       ApexTame
// @match        *://*.twitch.tv/*
// @match        *://*.kick.com/*
// @updateURL    https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchLocalTime%26Kick/Twitch%26Kick.user.js
// @downloadURL  https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchLocalTime%26Kick/Twitch%26Kick.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const TWITCH_GQL_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
  const TWITCH_NIELSEN_HASH = '2dbf505ee929438369e68e72319d1106bb3c142e295332fac157c90638968586';

  const vodStartCache = new Map();

  const STYLE_ID = 'vlt-vod-local-time-styles';
  const STYLES = `
    [data-vlt-vod-seek-bound] {
      translate: var(--vlt-vod-seek-preview-shift, 0px);
    }

    span[data-vlt-vod-seek-bound] {
      width: max-content;
      max-width: 100%;
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
    }
    .vlt-current-time {
      display: inline-flex;
      align-items: center;
      margin-left: 4px;
      margin-right: auto;
      font-size: inherit;
      font-weight: inherit;
      font-variant-numeric: tabular-nums;
      color: inherit;
      white-space: nowrap;
      pointer-events: none;
      user-select: none;
    }
    .vlt-preview-p {
      white-space: pre-line !important;
      text-align: center !important;
      line-height: 1.25 !important;
      font-variant-numeric: tabular-nums;
      padding: 2px 6px !important;
      height: auto !important;
    }

    .vlt-preview-p-host {
      height: auto !important;
      min-height: fit-content !important;
      overflow: visible !important;
    }
    .vlt-hover-tooltip {
      position: fixed;
      z-index: 2147483640;
      pointer-events: none;
      transform: translate(-50%, -100%);
      padding: 5px 9px;
      border-radius: 6px;
      background: rgba(14, 14, 16, 0.92);
      border: 1px solid rgba(255, 255, 255, 0.14);
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.45);
      color: #efeff1;
      text-align: center;
      font-family: Inter, Roobert, "Helvetica Neue", Helvetica, Arial, sans-serif;
      font-variant-numeric: tabular-nums;
      white-space: nowrap;
      line-height: 1.35;
      opacity: 0;
      transition: opacity 80ms ease-out;
    }

    .vlt-hover-tooltip.vlt-visible {
      opacity: 1;
    }

    .vlt-hover-tooltip-offset {
      font-size: 12px;
      font-weight: 700;
      color: #ffffff;
    }

    .vlt-hover-tooltip-local {
      font-size: 11px;
      font-weight: 500;
      color: #d3d3dc;
    }
  `;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = STYLES;
    (document.head || document.documentElement).appendChild(style);
  }

  const localTimeFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });

  function formatVodLocalTime(startedAtMs, offsetSeconds) {
    return localTimeFormatter.format(startedAtMs + offsetSeconds * 1000);
  }

  function formatDuration(totalSeconds) {
    const secs = Math.max(0, Math.floor(totalSeconds));
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    const s = secs % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function parsePlaybackTime(text) {
    if (!text) return null;
    const match = String(text)
      .trim()
      .match(/^(\d{1,3}):(\d{2})(?::(\d{2}))?$/);
    if (!match) return null;
    if (match[3] !== undefined) {
      return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]);
    }
    return Number(match[1]) * 60 + Number(match[2]);
  }

  function parseUtcTimestampMs(raw) {
    if (!raw) return null;
    const str = String(raw).trim();
    const isoValue = str.includes('T') ? str : str.replace(' ', 'T');
    const timestamp = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/i.test(isoValue) ? isoValue : `${isoValue}Z`);
    return Number.isFinite(timestamp) ? timestamp : null;
  }

  function isElementVisible(el, stopAt) {
    if (!el || !el.isConnected) return false;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return false;
    let cur = el;
    for (let depth = 0; cur && cur !== stopAt && depth < 6; depth += 1) {
      const style = getComputedStyle(cur);
      if (style.display === 'none' || style.visibility === 'hidden' || parseFloat(style.opacity) <= 0.05) {
        return false;
      }
      cur = cur.parentElement;
    }
    return true;
  }

  function hasExistingLocalTime(text) {
    const s = String(text || '');
    return /\(.*(?:am|pm|\d{4}).*\)/i.test(s) || /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/i.test(s);
  }

  const FIBER_PREFIXES = ['__reactFiber$', '__reactInternalInstance$'];
  const WATCHER_FRAME_BUDGET_MS = 8;
  const docWatchers = new WeakMap();

  function getReactFiber(element) {
    if (!element) return null;
    for (const key in element) {
      if (FIBER_PREFIXES.some((prefix) => key.startsWith(prefix))) {
        return Reflect.get(element, key);
      }
    }
    return null;
  }

  function findFiberParent(firstFiber, matches, traversalLimit = 20) {
    let fiber = firstFiber;
    for (let depth = 0; fiber && depth <= traversalLimit; depth += 1) {
      try {
        if (fiber.elementType && matches(fiber)) return fiber;
      } catch {}
      fiber = fiber.return;
    }
    return null;
  }

  function getReactRoot(pageDocument = document) {
    const candidates = [pageDocument, pageDocument.documentElement];
    if (pageDocument.body) candidates.push(pageDocument.body, ...pageDocument.body.children);
    for (const node of candidates) {
      if (node instanceof Element && (node.localName.startsWith('zenx-') || (typeof node.id === 'string' && node.id.startsWith('zenx-')))) {
        continue;
      }
      const key = Object.keys(node).find((name) => name.startsWith('__reactContainer$') || name.startsWith('_reactRootContainer'));
      if (!key) continue;
      const entry = Reflect.get(node, key);
      if (!entry) continue;
      if (entry._internalRoot?.current) return entry._internalRoot.current;
      return entry.stateNode?.current ?? entry;
    }
    return null;
  }

  function visitReactFibers(root, visit) {
    const pending = [root];
    while (pending.length) {
      const fiber = pending.pop();
      if (!fiber) continue;
      visit(fiber);
      for (let child = fiber.child; child; child = child.sibling) pending.push(child);
    }
  }

  function findReactComponent(matches, root = getReactRoot(document)) {
    if (!root) return null;
    const pending = [root];
    while (pending.length) {
      const fiber = pending.pop();
      try {
        if (matches(fiber)) return fiber;
      } catch {}
      for (let child = fiber.child; child; child = child.sibling) pending.push(child);
    }
    return null;
  }

  function extractReactChildrenText(children) {
    if (typeof children === 'string' || typeof children === 'number') {
      return String(children);
    }
    if (Array.isArray(children)) {
      return children.map(extractReactChildrenText).join('');
    }
    if (children && typeof children === 'object' && children.props) {
      return extractReactChildrenText(children.props.children);
    }
    return '';
  }

  function createReactWatcher(pageDocument) {
    const subscribers = new Set();
    let frame = 0;
    let scheduled = null;
    let commitTimer = 0;
    let scanning = false;
    let pending = false;

    const defer = (callback) => {
      const run = () => {
        if (scheduled !== run) return;
        scheduled = null;
        frame = 0;
        callback();
      };
      scheduled = run;
      if (pageDocument.hidden) queueMicrotask(run);
      else frame = requestAnimationFrame(run);
    };

    const onVisibilityChange = () => {
      if (!pageDocument.hidden || !frame || !scheduled) return;
      cancelAnimationFrame(frame);
      frame = 0;
      queueMicrotask(scheduled);
    };

    const synchronize = (fibers, remaining) => {
      const deadline = performance.now() + WATCHER_FRAME_BUDGET_MS;
      try {
        while (remaining.length && subscribers.size) {
          const sync = remaining.shift();
          if (subscribers.has(sync)) sync(fibers);
          if (performance.now() >= deadline) break;
        }
      } finally {
        if (remaining.length && subscribers.size) {
          defer(() => synchronize(fibers, remaining));
        } else {
          scanning = false;
          if (pending) {
            pending = false;
            schedule();
          }
        }
      }
    };

    const scan = () => {
      if (commitTimer) window.clearTimeout(commitTimer);
      commitTimer = 0;
      const root = getReactRoot(pageDocument);
      const fibers = [];
      if (root) visitReactFibers(root, (fiber) => fibers.push(fiber));
      scanning = true;
      synchronize(fibers, [...subscribers]);
    };

    const schedule = () => {
      if (!subscribers.size) return;
      if (scanning) {
        pending = true;
        return;
      }
      if (!scheduled) defer(scan);
    };

    const scheduleCommit = () => {
      if ((!scanning && scheduled) || commitTimer) return;
      commitTimer = window.setTimeout(() => {
        commitTimer = 0;
        schedule();
      }, 250);
    };

    const isOwnElement = (node) =>
      node instanceof Element &&
      (node.classList.contains('vlt-current-time') ||
        node.classList.contains('vlt-hover-tooltip') ||
        node.localName.startsWith('zenx-') ||
        (typeof node.id === 'string' && node.id.startsWith('zenx-')));

    const observer = new MutationObserver((records) => {
      let changed = false;
      for (const record of records) {
        const target = record.target instanceof Element ? record.target : record.target.parentElement;
        if (!target || target.closest('.vlt-hover-tooltip, zenx-root, zenx-container')) continue;
        if (record.type === 'childList') {
          const mutatedElements = [...record.addedNodes, ...record.removedNodes].filter((node) => node instanceof Element);
          if (mutatedElements.length && mutatedElements.every(isOwnElement)) continue;
          changed = true;
          if (mutatedElements.length) {
            schedule();
            return;
          }
          continue;
        }
        changed = true;
        if (
          record.type === 'attributes' &&
          (record.attributeName === 'id' ||
            record.attributeName === 'data-testid' ||
            record.attributeName === 'data-a-target' ||
            record.attributeName === 'data-state')
        ) {
          schedule();
          return;
        }
      }
      if (changed) scheduleCommit();
    });

    observer.observe(pageDocument, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['data-testid', 'data-a-target', 'data-state', 'id', 'href', 'src'],
    });
    pageDocument.addEventListener('visibilitychange', onVisibilityChange);

    const devtools = Reflect.get(pageDocument.defaultView ?? window, '__REACT_DEVTOOLS_GLOBAL_HOOK__');
    const originalCommit = devtools?.onCommitFiberRoot;
    const onCommit = function (renderer, root, ...args) {
      const result = originalCommit?.call(devtools, renderer, root, ...args);
      if (root?.current === getReactRoot(pageDocument)) scheduleCommit();
      return result;
    };
    if (devtools && typeof devtools === 'object') {
      try {
        devtools.onCommitFiberRoot = onCommit;
      } catch {}
    }

    return {
      trigger: schedule,
      subscribe(sync) {
        subscribers.add(sync);
        schedule();
        return () => {
          subscribers.delete(sync);
          if (subscribers.size) return;
          observer.disconnect();
          pageDocument.removeEventListener('visibilitychange', onVisibilityChange);
          if (devtools?.onCommitFiberRoot === onCommit) {
            try {
              devtools.onCommitFiberRoot = originalCommit;
            } catch {}
          }
          if (frame) cancelAnimationFrame(frame);
          if (commitTimer) window.clearTimeout(commitTimer);
          frame = 0;
          scheduled = null;
          commitTimer = 0;
          scanning = false;
          pending = false;
          docWatchers.delete(pageDocument);
        };
      },
    };
  }

  function watchReactComponents({ identify, hook, document: pageDocument = document }) {
    let mounted = new Map();
    const unhook = (entry) => {
      try {
        entry.unhook();
      } catch (err) {
        console.warn('[VOD Local Time] React unhook error:', err);
      }
    };

    let watcher = docWatchers.get(pageDocument);
    if (!watcher) {
      watcher = createReactWatcher(pageDocument);
      docWatchers.set(pageDocument, watcher);
    }

    const unsubscribe = watcher.subscribe((fibers) => {
      const next = new Map();
      for (const fiber of fibers) {
        try {
          const match = identify(fiber);
          if (!match) continue;
          const previousKey = mounted.has(fiber) ? fiber : fiber.alternate;
          const previous = previousKey ? mounted.get(previousKey) : undefined;
          if (previousKey) mounted.delete(previousKey);
          if (previous?.key === match.key) {
            next.set(fiber, previous);
            continue;
          }
          if (previous) unhook(previous);
          next.set(fiber, { key: match.key, unhook: hook(fiber, match.data) });
        } catch (err) {
          console.warn('[VOD Local Time] React sync error:', err);
        }
      }
      mounted.forEach(unhook);
      mounted = next;
    });

    return () => {
      unsubscribe();
      mounted.forEach(unhook);
      mounted.clear();
    };
  }

  function watchReactHost(matches, mount, pageDocument = document) {
    return watchReactComponents({
      document: pageDocument,
      identify: (fiber) => {
        if (typeof fiber.type !== 'string' || !fiber.memoizedProps || !matches(fiber.memoizedProps, fiber)) return null;
        return fiber.stateNode instanceof HTMLElement ? { key: pageDocument.location.pathname, data: fiber.stateNode } : null;
      },
      hook: (fiber, element) => mount(element, fiber),
    });
  }

  function triggerReactRescan(pageDocument = document) {
    docWatchers.get(pageDocument)?.trigger();
  }

  function getKickVodRoute(pathname = window.location.pathname) {
    const [first = '', second = '', third = ''] = pathname.split('/').filter(Boolean);
    if (first && second === 'videos' && third) {
      return { kind: 'vod', channelSlug: first, videoId: third };
    }
    if (first === 'video' && second) {
      return { kind: 'vod', channelSlug: '', videoId: second };
    }
    return { kind: 'other', channelSlug: '', videoId: '' };
  }

  function getKickNativeVideo(player) {
    try {
      const video = player?.getHTMLVideoElement?.();
      return video instanceof HTMLVideoElement ? video : null;
    } catch {
      return null;
    }
  }

  function getKickPlayerFiber(element) {
    return findFiberParent(
      getReactFiber(element),
      (fiber) =>
        typeof fiber.type === 'string' &&
        (fiber.memoizedProps?.id === 'injected-channel-player' || fiber.memoizedProps?.id === 'injected-embedded-channel-player-video'),
      60,
    );
  }

  function getKickPlayerVideo(element) {
    const root =
      getKickPlayerFiber(element) ??
      findFiberParent(
        getReactFiber(element),
        (fiber) => {
          const props = fiber.memoizedProps;
          return Boolean(props && ('playbackVideoId' in props || ('identifier' in props && 'playback' in props)));
        },
        80,
      );
    if (!root) return null;

    const player = findReactComponent((fiber) => typeof fiber.memoizedProps?.videoPlayer?.getHTMLVideoElement === 'function', root)?.memoizedProps
      ?.videoPlayer;
    const nativeVideo = getKickNativeVideo(player);
    if (nativeVideo) return nativeVideo;

    const host = root.stateNode;
    if (host instanceof HTMLElement) {
      const portaledPlayer = findReactComponent((fiber) => {
        const video = getKickNativeVideo(fiber.memoizedProps?.videoPlayer);
        return video !== null && host.contains(video);
      }, getReactRoot(element.ownerDocument))?.memoizedProps?.videoPlayer;
      const video = getKickNativeVideo(portaledPlayer);
      if (video) return video;
    }

    const video = findReactComponent((fiber) => fiber.type === 'video' && fiber.memoizedProps?.id === 'video-player', root)?.stateNode;
    return video instanceof HTMLVideoElement ? video : null;
  }

  function hasPrecedingDurationSibling(owner) {
    for (let sibling = owner.return?.child ?? null; sibling && sibling !== owner; sibling = sibling.sibling) {
      if (typeof (sibling.memoizedProps && Reflect.get(sibling.memoizedProps, 'durationMs')) === 'number') {
        return true;
      }
    }
    return false;
  }

  const seekPreviewClampers = new WeakMap();
  function clampKickVodSeekPreview(label) {
    let caption = seekPreviewClampers.get(label);
    if (!caption) {
      const preview = label.parentElement;
      if (!preview) return () => {};
      const offsetVar = '--vlt-vod-seek-preview-shift';
      const boundAttr = 'data-vlt-vod-seek-bound';
      const thumbnail = Array.from(preview.children).find((child) => child instanceof HTMLImageElement);
      const parts = thumbnail ? [label, thumbnail] : [label];
      const limits = new Map();

      const position = (part) => {
        const match = /^translateX\((-?[\d.]+)px\)$/.exec(part.style.transform);
        const left = match ? Number(match[1]) : 0;
        const maxLeft = limits.get(part) ?? 0;
        const shift = Math.max(0, Math.min(left, maxLeft)) - left;
        const value = shift ? `${shift}px` : '';
        if (part.style.getPropertyValue(offsetVar) !== value) part.style.setProperty(offsetVar, value);
      };

      const measure = () => {
        const width = preview.clientWidth;
        for (const part of parts) limits.set(part, Math.max(0, width - part.offsetWidth));
        parts.forEach(position);
      };

      const resize = new ResizeObserver(measure);
      resize.observe(preview);
      const observer = new MutationObserver(() => parts.forEach(position));
      for (const part of parts) {
        part.setAttribute(boundAttr, '');
        resize.observe(part);
        observer.observe(part, { attributes: true, attributeFilter: ['style'] });
      }
      measure();

      caption = {
        users: 0,
        dispose: () => {
          observer.disconnect();
          resize.disconnect();
          for (const part of parts) {
            part.style.removeProperty(offsetVar);
            part.removeAttribute(boundAttr);
          }
          seekPreviewClampers.delete(label);
        },
      };
      seekPreviewClampers.set(label, caption);
    }

    const owner = caption;
    owner.users += 1;
    return () => {
      owner.users -= 1;
      if (!owner.users) owner.dispose();
    };
  }

  async function fetchKickVodStartedAt({ channelSlug, videoId }, signal) {
    const cacheKey = `kick:${videoId}`;
    if (vodStartCache.has(cacheKey)) return vodStartCache.get(cacheKey);

    let channelData = null;

    if (channelSlug) {
      try {
        const chResp = await fetch(`https://kick.com/api/v2/channels/${encodeURIComponent(channelSlug)}`, {
          credentials: 'include',
          signal,
        });
        if (chResp.ok) {
          channelData = await chResp.json();
          const channelId = Number(channelData?.id);
          if (Number.isSafeInteger(channelId) && channelId > 0) {
            const vidsResp = await fetch(`https://web.kick.com/api/v1/channels/${channelId}/videos`, {
              credentials: 'include',
              headers: { 'X-App-Platform': 'web' },
              signal,
            });
            if (vidsResp.ok) {
              const payload = await vidsResp.json();
              const list = Array.isArray(payload?.data) ? payload.data : [];
              const match = list.find((item) => String(item?.id ?? '') === videoId);
              const startedAt = parseUtcTimestampMs(match?.start_time || match?.created_at);
              if (startedAt !== null) {
                vodStartCache.set(cacheKey, startedAt);
                return startedAt;
              }
            }
          }
        }
      } catch (err) {
        if (err?.name === 'AbortError') return null;
      }
    }

    try {
      const resp = await fetch(`https://kick.com/api/v1/video/${encodeURIComponent(videoId)}`, {
        credentials: 'include',
        signal,
      });
      if (resp.ok) {
        const data = await resp.json();
        const startedAt = parseUtcTimestampMs(data?.livestream?.start_time || data?.start_time || data?.livestream?.created_at || data?.created_at);
        if (startedAt !== null) {
          vodStartCache.set(cacheKey, startedAt);
          return startedAt;
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return null;
    }

    const liveStartedAt = parseUtcTimestampMs(channelData?.livestream?.start_time || channelData?.livestream?.created_at);
    if (liveStartedAt !== null) {
      vodStartCache.set(cacheKey, liveStartedAt);
      return liveStartedAt;
    }

    return null;
  }

  function startKickLocalTime() {
    let video = null;
    let startedAt = null;
    const labels = new Map();

    const write = (label, text) => {
      const node = label.element.firstChild;
      if (node instanceof Text) node.data = text;
    };

    const restore = (label) => {
      if (label.rendered !== null && label.element.firstChild?.textContent === label.rendered) {
        write(label, label.base);
      }
      label.rendered = null;
    };

    const update = () => {
      labels.forEach((label) => {
        if (!label.base || startedAt === null || !video || (label.kind === 'current' && !video.paused)) {
          restore(label);
          return;
        }
        const localTime = formatVodLocalTime(startedAt, label.kind === 'current' ? video.currentTime : label.seconds);
        const text = label.kind === 'current' ? `${label.base} (${localTime})` : `${label.base} - ${localTime}`;
        label.rendered = text;
        if (label.element.firstChild?.textContent !== text) write(label, text);
      });
    };

    const stopVideo = watchReactHost(
      (props, fiber) => fiber.type === 'video' && props.id === 'video-player' && getKickVodRoute(window.location.pathname).kind === 'vod',
      (host) => {
        const route = getKickVodRoute(window.location.pathname);
        if (!(host instanceof HTMLVideoElement) || route.kind !== 'vod') return () => {};
        const controller = new AbortController();
        labels.forEach(restore);
        video = host;
        startedAt = null;
        host.addEventListener('pause', update);
        host.addEventListener('play', update);
        host.addEventListener('seeked', update);

        fetchKickVodStartedAt(route, controller.signal)
          .then((ts) => {
            if (controller.signal.aborted || video !== host || ts === null) return;
            startedAt = ts;
            update();
          })
          .catch(() => {});

        return () => {
          controller.abort();
          host.removeEventListener('pause', update);
          host.removeEventListener('play', update);
          host.removeEventListener('seeked', update);
          if (video !== host) return;
          labels.forEach(restore);
          video = null;
          startedAt = null;
        };
      },
    );

    const stopLabels = watchReactComponents({
      identify: (fiber) => {
        if (fiber.type !== 'span' || !(fiber.stateNode instanceof HTMLElement) || !video) return null;
        const owner = fiber.return;
        const durationMs = owner?.memoizedProps && Reflect.get(owner.memoizedProps, 'durationMs');
        const current = typeof durationMs === 'number';

        if (current && owner && hasPrecedingDurationSibling(owner)) return null;

        if (
          !current &&
          (fiber.memoizedProps?.role === 'slider' ||
            !fiber.memoizedProps?.ref ||
            !findFiberParent(
              owner,
              (parent) => typeof parent.memoizedProps?.durationInMs === 'number' && typeof parent.memoizedProps.handleSeekbarClick === 'function',
              8,
            ))
        ) {
          return null;
        }

        const route = getKickVodRoute(window.location.pathname);
        if (route.kind !== 'vod' || getKickPlayerVideo(fiber.stateNode) !== video) return null;

        return {
          key: `${route.videoId}:${current ? 'current' : 'hover'}`,
          data: { element: fiber.stateNode, base: '', seconds: 0, kind: current ? 'current' : 'hover', rendered: null },
        };
      },
      hook: (_fiber, label) => {
        const unclamp = label.kind === 'hover' ? clampKickVodSeekPreview(label.element) : undefined;
        labels.set(label.element, label);

        const readLabel = () => {
          const text = label.element.firstChild?.textContent ?? '';
          if (text === label.rendered) return;
          const seconds = parsePlaybackTime(text);
          label.base = seconds === null ? '' : text;
          label.seconds = seconds ?? 0;
          label.rendered = null;
          update();
        };

        const observer = new MutationObserver(readLabel);
        observer.observe(label.element, { childList: true, characterData: true, subtree: true });
        readLabel();

        return () => {
          observer.disconnect();
          unclamp?.();
          restore(label);
          if (labels.get(label.element) === label) labels.delete(label.element);
        };
      },
    });

    return () => {
      stopLabels();
      stopVideo();
    };
  }

  function getTwitchVodId(pathname = window.location.pathname) {
    const m = pathname.match(/^\/videos\/(\d+)/);
    return m ? m[1] : null;
  }

  function getTwitchVodStartFromReactCache(vodId) {
    try {
      const rootFiber = getReactRoot(document);
      if (!rootFiber) return null;
      const apolloNode = findReactComponent((n) => (n.memoizedProps?.value?.client || n.pendingProps?.value?.client)?.cache?.data != null, rootFiber);
      const client = apolloNode?.memoizedProps?.value?.client || apolloNode?.pendingProps?.value?.client;
      if (!client?.cache) return null;
      const store = client.cache.data?.data || (typeof client.cache.extract === 'function' ? client.cache.extract() : null);
      const entry = store?.[`Video:${vodId}`];
      return parseUtcTimestampMs(entry?.createdAt || entry?.recordedAt || entry?.publishedAt);
    } catch {
      return null;
    }
  }

  async function fetchTwitchVodStartedAt(vodId, signal) {
    const cacheKey = `twitch:${vodId}`;
    if (vodStartCache.has(cacheKey)) return vodStartCache.get(cacheKey);

    const fromCache = getTwitchVodStartFromReactCache(vodId);
    if (fromCache !== null) {
      vodStartCache.set(cacheKey, fromCache);
      return fromCache;
    }

    try {
      const resp = await fetch('https://gql.twitch.tv/gql', {
        method: 'POST',
        headers: {
          'Client-Id': TWITCH_GQL_CLIENT_ID,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify([
          {
            operationName: 'NielsenContentMetadata',
            variables: {
              vodID: vodId,
              isVODContent: true,
              isLiveContent: false,
              isCollectionContent: false,
              login: '',
              collectionID: '',
            },
            extensions: {
              persistedQuery: {
                version: 1,
                sha256Hash: TWITCH_NIELSEN_HASH,
              },
            },
          },
        ]),
        signal,
      });

      if (resp.ok) {
        const data = await resp.json();
        const startedAt = parseUtcTimestampMs(data?.[0]?.data?.video?.createdAt);
        if (startedAt !== null) {
          vodStartCache.set(cacheKey, startedAt);
          return startedAt;
        }
      }
    } catch (err) {
      if (err?.name === 'AbortError') return null;
      console.warn('[VOD Local Time] Twitch GQL fetch failed:', err);
    }

    return null;
  }

  function extractTwitchPlayerCore(fiber) {
    let ctx = fiber.dependencies?.firstContext;
    while (ctx) {
      const mp = ctx.memoizedValue?.mediaPlayerInstance;
      if (mp) return mp.playerInstance?.core || mp.playerInstance || mp.core || mp;
      ctx = ctx.next;
    }
    const propMp = fiber.memoizedProps?.mediaPlayerInstance || fiber.stateNode?.props?.mediaPlayerInstance;
    if (propMp) return propMp.playerInstance?.core || propMp.playerInstance || propMp.core || propMp;
    return null;
  }

  function getTwitchPlayerCore(playerContainer) {
    const startFiber = getReactFiber(playerContainer);
    if (!startFiber) return null;

    const up = findFiberParent(startFiber, (n) => extractTwitchPlayerCore(n) != null, 35);
    if (up) return extractTwitchPlayerCore(up);

    const down = findReactComponent((n) => extractTwitchPlayerCore(n) != null, startFiber);
    return down ? extractTwitchPlayerCore(down) : null;
  }

  function createFloatingTooltip() {
    const el = document.createElement('div');
    el.className = 'vlt-hover-tooltip';

    const offsetLine = document.createElement('div');
    offsetLine.className = 'vlt-hover-tooltip-offset';
    const localLine = document.createElement('div');
    localLine.className = 'vlt-hover-tooltip-local';

    el.appendChild(offsetLine);
    el.appendChild(localLine);
    document.body.appendChild(el);

    return {
      show(clientX, anchorTopY, offsetSeconds, startedAtMs) {
        const host = document.fullscreenElement || document.body;
        if (el.parentElement !== host) host.appendChild(el);

        offsetLine.textContent = formatDuration(offsetSeconds);
        localLine.textContent = formatVodLocalTime(startedAtMs, offsetSeconds);

        const pad = 12;
        const halfW = (el.offsetWidth || 180) / 2;
        const clampedX = Math.max(pad + halfW, Math.min(window.innerWidth - pad - halfW, clientX));
        const clampedY = Math.max(48, anchorTopY - 10);

        el.style.left = `${clampedX}px`;
        el.style.top = `${clampedY}px`;
        el.classList.add('vlt-visible');
      },
      hide() {
        el.classList.remove('vlt-visible');
      },
      destroy() {
        el.remove();
      },
    };
  }

  function startTwitchLocalTime() {
    let activeVodId = null;
    let startedAt = null;
    let playerContainer = null;
    let sliderEl = null;
    const previewPEls = new Set();

    const floatingTooltip = createFloatingTooltip();
    let fallbackRaf = 0;
    let pendingPointer = null;

    const getSeekbarTrack = () => {
      if (sliderEl?.isConnected && isElementVisible(sliderEl, playerContainer)) {
        return sliderEl;
      }
      const root = playerContainer?.isConnected
        ? playerContainer
        : document.querySelector('[data-a-target="video-player"]') || document.querySelector('.video-player');
      if (!root) return null;

      const interactionArea = root.querySelector('[data-test-selector="seekbar-interaction-area__interactionArea"]');
      if (interactionArea && isElementVisible(interactionArea, root)) return interactionArea;

      const seekbarTarget = root.querySelector('[data-a-target="player-seekbar"]');
      if (seekbarTarget && isElementVisible(seekbarTarget, root)) return seekbarTarget;

      let best = null;
      let bestWidth = 0;
      for (const el of root.querySelectorAll('[role="slider"]')) {
        if (!isElementVisible(el, root)) continue;
        const w = el.getBoundingClientRect().width;
        if (w > bestWidth && w > 120) {
          best = el;
          bestWidth = w;
        }
      }
      if (best) sliderEl = best;
      return best;
    };

    const getPlayerCore = () => (playerContainer?.isConnected ? getTwitchPlayerCore(playerContainer) : null);

    const getVideo = () => {
      const core = getPlayerCore();
      return core?.mediaSinkManager?.video || playerContainer?.querySelector('video') || null;
    };

    const getPositionSeconds = () => {
      const core = getPlayerCore();
      if (core && typeof core.getPosition === 'function') {
        const pos = core.getPosition();
        if (Number.isFinite(pos)) return pos;
      }
      const sliderFiber = getReactFiber(sliderEl);
      const ariaNow = Number(sliderFiber?.memoizedProps?.['aria-valuenow']);
      if (Number.isFinite(ariaNow)) return ariaNow;

      const v = getVideo();
      return v && Number.isFinite(v.currentTime) ? v.currentTime : null;
    };

    const getDurationSeconds = () => {
      const core = getPlayerCore();
      if (core && typeof core.getDuration === 'function') {
        const dur = core.getDuration();
        if (Number.isFinite(dur) && dur > 0) return dur;
      }
      const sliderFiber = getReactFiber(sliderEl);
      const ariaMax = Number(sliderFiber?.memoizedProps?.['aria-valuemax']);
      if (Number.isFinite(ariaMax) && ariaMax > 0) return ariaMax;

      const root = playerContainer?.isConnected ? playerContainer : document;
      const ariaSlider = root.querySelector('[data-a-target="player-seekbar"] [role="slider"][aria-valuemax]');
      const domAriaMax = Number(ariaSlider?.getAttribute('aria-valuemax'));
      if (Number.isFinite(domAriaMax) && domAriaMax > 0) return domAriaMax;

      const v = getVideo();
      if (v && Number.isFinite(v.duration) && v.duration > 0) return v.duration;

      const durEl = root.querySelector('[data-a-target="player-seekbar-duration"]');
      return parsePlaybackTime(durEl?.textContent);
    };

    const updatePreviewP = (pEl) => {
      if (startedAt === null || !pEl?.isConnected) return false;
      const fiber = getReactFiber(pEl);
      const rawTime = extractReactChildrenText(fiber?.memoizedProps?.children).trim();
      const offsetSeconds = parsePlaybackTime(rawTime);
      if (offsetSeconds === null) return false;

      const formatted = `${rawTime}\n${formatVodLocalTime(startedAt, offsetSeconds)}`;
      pEl.classList.add('vlt-preview-p');
      pEl.parentElement?.classList.add('vlt-preview-p-host');
      const textNode = pEl.firstChild;
      if (textNode instanceof Text) {
        if (textNode.data !== formatted) textNode.data = formatted;
      } else if (pEl.textContent !== formatted) {
        pEl.textContent = formatted;
      }
      return isElementVisible(pEl, playerContainer);
    };

    const hasVisiblePreviewP = () => {
      for (const pEl of previewPEls) {
        if (pEl.isConnected && updatePreviewP(pEl)) return true;
      }
      if (playerContainer?.isConnected) {
        const playerFiber = getReactFiber(playerContainer);
        const playerRect = playerContainer.getBoundingClientRect();
        const track = getSeekbarTrack();
        const sliderRect = track ? track.getBoundingClientRect() : null;
        const found = findReactComponent((n) => {
          if (n.type !== 'p' || !(n.stateNode instanceof HTMLElement)) return false;
          const target = n.memoizedProps?.['data-a-target'];
          if (target === 'player-seekbar-current-time' || target === 'player-seekbar-duration') return false;
          const pEl = n.stateNode;
          if (!isElementVisible(pEl, playerContainer) || pEl.closest('.vod-seekbar-time-labels')) return false;
          const raw = extractReactChildrenText(n.memoizedProps?.children).trim();
          if (parsePlaybackTime(raw) === null) return false;
          const r = pEl.getBoundingClientRect();
          if (r.top < playerRect.top || r.bottom > playerRect.bottom) return false;
          if (sliderRect && r.bottom > sliderRect.bottom + 8) return false;
          return true;
        }, playerFiber);
        if (found?.stateNode instanceof HTMLElement) {
          return updatePreviewP(found.stateNode);
        }
      }
      return false;
    };

    const stopPlayer = watchReactHost(
      (props, fiber) => fiber.type === 'div' && props['data-a-target'] === 'video-player' && getTwitchVodId(window.location.pathname) !== null,
      (host) => {
        const vodId = getTwitchVodId(window.location.pathname);
        if (!vodId) return () => {};
        const controller = new AbortController();
        playerContainer = host;
        activeVodId = vodId;
        startedAt = null;

        fetchTwitchVodStartedAt(vodId, controller.signal).then((ts) => {
          if (controller.signal.aborted || activeVodId !== vodId || ts === null) return;
          startedAt = ts;
          previewPEls.forEach((pEl) => updatePreviewP(pEl));
          triggerReactRescan(document);
        });

        return () => {
          controller.abort();
          if (playerContainer === host) {
            playerContainer = null;
            activeVodId = null;
            startedAt = null;
            floatingTooltip.hide();
          }
        };
      },
    );

    const stopSlider = watchReactComponents({
      identify: (fiber) => {
        if (!playerContainer || typeof fiber.type !== 'string' || !(fiber.stateNode instanceof HTMLElement)) {
          return null;
        }
        const props = fiber.memoizedProps;
        if (!props) return null;
        const isSeekbar =
          props['data-test-selector'] === 'seekbar-interaction-area__interactionArea' ||
          props['data-a-target'] === 'player-seekbar' ||
          (props.role === 'slider' && Number(props['aria-valuemax']) > 1);
        if (!isSeekbar) return null;
        if (!playerContainer.contains(fiber.stateNode)) return null;
        const vodId = getTwitchVodId(window.location.pathname);
        return vodId ? { key: `${vodId}:slider`, data: fiber.stateNode } : null;
      },
      hook: (_fiber, el) => {
        if (!sliderEl?.isConnected || el.matches('[data-test-selector="seekbar-interaction-area__interactionArea"]')) {
          sliderEl = el;
        }
        return () => {
          if (sliderEl === el) sliderEl = null;
        };
      },
    });

    const stopCurrentTime = watchReactComponents({
      identify: (fiber) => {
        if (!playerContainer || startedAt === null) return null;
        if (
          typeof fiber.type !== 'string' ||
          !(fiber.stateNode instanceof HTMLElement) ||
          fiber.memoizedProps?.['data-a-target'] !== 'player-seekbar-current-time'
        ) {
          return null;
        }
        const vodId = getTwitchVodId(window.location.pathname);
        return vodId ? { key: `${vodId}:${startedAt}:current`, data: fiber.stateNode } : null;
      },
      hook: (_fiber, anchorEl) => {
        anchorEl.parentElement?.querySelectorAll(':scope > .vlt-current-time').forEach((el) => el.remove());

        const badge = document.createElement('span');
        badge.className = 'vlt-current-time';
        anchorEl.insertAdjacentElement('afterend', badge);

        let lastSec = -1;
        let boundVideo = null;

        const sync = (force = false) => {
          if (startedAt === null) return;
          if (hasExistingLocalTime(anchorEl.textContent)) {
            badge.style.display = 'none';
            return;
          }
          badge.style.display = '';
          const pos = getPositionSeconds();
          if (pos === null || !Number.isFinite(pos)) return;
          const sec = Math.max(0, Math.floor(pos));
          if (!force && sec === lastSec) return;
          lastSec = sec;
          badge.textContent = `(${formatVodLocalTime(startedAt, sec)})`;
        };

        const onTime = () => sync(false);
        const onState = () => sync(true);

        const attachVideo = () => {
          const v = getVideo();
          if (v === boundVideo) return;
          if (boundVideo) {
            boundVideo.removeEventListener('timeupdate', onTime);
            boundVideo.removeEventListener('seeked', onState);
            boundVideo.removeEventListener('pause', onState);
            boundVideo.removeEventListener('play', onState);
            boundVideo.removeEventListener('loadedmetadata', onState);
          }
          boundVideo = v;
          if (boundVideo) {
            boundVideo.addEventListener('timeupdate', onTime);
            boundVideo.addEventListener('seeked', onState);
            boundVideo.addEventListener('pause', onState);
            boundVideo.addEventListener('play', onState);
            boundVideo.addEventListener('loadedmetadata', onState);
          }
          sync(true);
        };

        attachVideo();
        const anchorObserver = new MutationObserver(() => {
          if (!boundVideo?.isConnected) attachVideo();
          sync(false);
        });
        anchorObserver.observe(anchorEl, { childList: true, characterData: true, subtree: true });

        return () => {
          anchorObserver.disconnect();
          if (boundVideo) {
            boundVideo.removeEventListener('timeupdate', onTime);
            boundVideo.removeEventListener('seeked', onState);
            boundVideo.removeEventListener('pause', onState);
            boundVideo.removeEventListener('play', onState);
            boundVideo.removeEventListener('loadedmetadata', onState);
          }
          badge.remove();
        };
      },
    });

    const stopPreviewP = watchReactComponents({
      identify: (fiber) => {
        if (!playerContainer || fiber.type !== 'p' || !(fiber.stateNode instanceof HTMLElement)) return null;
        const target = fiber.memoizedProps?.['data-a-target'];
        if (target === 'player-seekbar-current-time' || target === 'player-seekbar-duration') return null;
        const pEl = fiber.stateNode;
        if (!playerContainer.contains(pEl) || pEl.closest('.vod-seekbar-time-labels')) return null;

        const rawText = extractReactChildrenText(fiber.memoizedProps?.children).trim();
        if (parsePlaybackTime(rawText) === null) return null;

        const vodId = getTwitchVodId(window.location.pathname);
        return vodId ? { key: `${vodId}:preview-p`, data: pEl } : null;
      },
      hook: (_fiber, pEl) => {
        previewPEls.add(pEl);
        const sync = () => {
          if (updatePreviewP(pEl)) floatingTooltip.hide();
        };
        const mo = new MutationObserver(sync);
        mo.observe(pEl, { childList: true, characterData: true, subtree: true });
        sync();

        return () => {
          mo.disconnect();
          previewPEls.delete(pEl);
          pEl.classList.remove('vlt-preview-p');
          pEl.parentElement?.classList.remove('vlt-preview-p-host');
        };
      },
    });

    const flushFallbackTooltip = () => {
      fallbackRaf = 0;
      const ptr = pendingPointer;
      if (!ptr || startedAt === null) {
        floatingTooltip.hide();
        return;
      }
      if (hasVisiblePreviewP()) {
        floatingTooltip.hide();
        return;
      }
      const duration = getDurationSeconds();
      if (!duration || ptr.width <= 0) {
        floatingTooltip.hide();
        return;
      }
      const ratio = Math.max(0, Math.min(1, (ptr.clientX - ptr.left) / ptr.width));
      floatingTooltip.show(ptr.clientX, ptr.top, ratio * duration, startedAt);
    };

    const onPointerMove = (e) => {
      if (startedAt === null) {
        pendingPointer = null;
        floatingTooltip.hide();
        return;
      }

      const track = getSeekbarTrack();
      if (!track) {
        pendingPointer = null;
        floatingTooltip.hide();
        return;
      }

      const rect = track.getBoundingClientRect();
      const insideTrack =
        rect.width > 0 &&
        e.clientX >= rect.left &&
        e.clientX <= rect.right &&
        e.clientY >= rect.top - 16 &&
        e.clientY <= rect.bottom + 16;

      if (!insideTrack) {
        pendingPointer = null;
        floatingTooltip.hide();
        return;
      }

      if (hasVisiblePreviewP()) {
        pendingPointer = null;
        floatingTooltip.hide();
        return;
      }

      pendingPointer = {
        clientX: e.clientX,
        left: rect.left,
        width: rect.width,
        top: rect.top,
      };

      if (!fallbackRaf) {
        fallbackRaf = requestAnimationFrame(flushFallbackTooltip);
      }
    };

    const onPointerLeave = () => {
      pendingPointer = null;
      if (fallbackRaf) {
        cancelAnimationFrame(fallbackRaf);
        fallbackRaf = 0;
      }
      floatingTooltip.hide();
    };

    document.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave, { passive: true });

    return () => {
      if (fallbackRaf) cancelAnimationFrame(fallbackRaf);
      document.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
      stopPreviewP();
      stopCurrentTime();
      stopSlider();
      stopPlayer();
      floatingTooltip.destroy();
    };
  }

  function hookHistoryNavigation() {
    const wrap = (methodName) => {
      const orig = history[methodName];
      if (typeof orig !== 'function') return;
      history[methodName] = function (...args) {
        const ret = orig.apply(this, args);
        queueMicrotask(() => triggerReactRescan(document));
        return ret;
      };
    };
    wrap('pushState');
    wrap('replaceState');
    window.addEventListener('popstate', () => triggerReactRescan(document));
    window.addEventListener('hashchange', () => triggerReactRescan(document));
  }

  ensureStyles();
  hookHistoryNavigation();

  const host = window.location.hostname;
  if (host.endsWith('kick.com')) {
    startKickLocalTime();
  } else if (host.endsWith('twitch.tv')) {
    startTwitchLocalTime();
  }
})();
