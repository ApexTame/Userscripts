// ==UserScript==
// @name         Twitch Clips - Show Date & Time
// @namespace    https://github.com/ApexTame
// @version      1.0.0
// @description  Displays the exact local date and time a Twitch clip was created.
// @author       ApexTame
// @match        *://*.twitch.tv/*
// @match        *://clips.twitch.tv/*
// @icon         https://static.twitchcdn.net/assets/favicon-32-e29e246c157142c94346.png
// @updateURL    https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchClipsDateTime/TwitchClipsDateTime.user.js
// @downloadURL  https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchClipsDateTime/TwitchClipsDateTime.user.js
// @grant        none
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const TWITCH_GQL_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';
  const STYLE_ID = 'tcd-clip-date-styles';
  const BADGE_CLASS = 'tcd-clip-date';

  const clipMetaCache = new Map();
  const clipMetaInFlight = new Map();

  const dateFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
  });

  const fullDateFormatter = new Intl.DateTimeFormat(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    second: '2-digit',
    timeZoneName: 'short',
  });

  const relativeFormatter = typeof Intl.RelativeTimeFormat === 'function' ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;

  function ensureStyles() {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement('style');
    style.id = STYLE_ID;
    style.textContent = `
      .${BADGE_CLASS} {
        font: inherit;
        color: inherit;
        white-space: nowrap;
      }
    `;
    (document.head || document.documentElement).appendChild(style);
  }

  function formatRelativeTime(timestampMs) {
    if (!relativeFormatter) return '';
    const diffSec = Math.round((timestampMs - Date.now()) / 1000);
    const absSec = Math.abs(diffSec);
    if (absSec < 60) return relativeFormatter.format(diffSec, 'second');
    const diffMin = Math.round(diffSec / 60);
    if (Math.abs(diffMin) < 60) return relativeFormatter.format(diffMin, 'minute');
    const diffHr = Math.round(diffMin / 60);
    if (Math.abs(diffHr) < 24) return relativeFormatter.format(diffHr, 'hour');
    const diffDay = Math.round(diffHr / 24);
    if (Math.abs(diffDay) < 30) return relativeFormatter.format(diffDay, 'day');
    const diffMonth = Math.round(diffDay / 30);
    if (Math.abs(diffMonth) < 12) return relativeFormatter.format(diffMonth, 'month');
    return relativeFormatter.format(Math.round(diffDay / 365), 'year');
  }

  function parseTimestampMs(raw) {
    if (!raw) return null;
    const ts = Date.parse(String(raw));
    return Number.isFinite(ts) ? ts : null;
  }

  function getReactFiber(el) {
    if (!el) return null;
    for (const key in el) {
      if (key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$')) {
        return Reflect.get(el, key);
      }
    }
    return null;
  }

  function getReactRoot(pageDocument = document) {
    const candidates = [pageDocument, pageDocument.documentElement];
    if (pageDocument.body) candidates.push(pageDocument.body, ...pageDocument.body.children);
    for (const node of candidates) {
      const key = Object.keys(node).find((name) => name.startsWith('__reactContainer$') || name.startsWith('_reactRootContainer'));
      if (!key) continue;
      const entry = Reflect.get(node, key);
      if (!entry) continue;
      if (entry._internalRoot?.current) return entry._internalRoot.current;
      return entry.stateNode?.current ?? entry;
    }
    return null;
  }

  function findReactComponent(matches, root = getReactRoot(document), maxNodes = 3000) {
    if (!root) return null;
    const pending = [root];
    let visited = 0;
    while (pending.length && visited < maxNodes) {
      const fiber = pending.pop();
      visited += 1;
      try {
        if (matches(fiber)) return fiber;
      } catch {}
      for (let child = fiber.child; child; child = child.sibling) pending.push(child);
    }
    return null;
  }

  function findClipFromFiberParents(element) {
    let fiber = getReactFiber(element);
    for (let depth = 0; fiber && depth < 30; depth += 1) {
      const props = fiber.memoizedProps;
      const candidate =
        props?.clip || props?.data?.clip || props?.item?.clip || props?.item || fiber.stateNode?.props?.clip || fiber.stateNode?.props?.data?.clip;
      if (candidate && typeof candidate === 'object') {
        const slug = typeof candidate.slug === 'string' ? candidate.slug : null;
        const createdAt = parseTimestampMs(candidate.createdAt);
        if (slug || createdAt !== null) {
          return {
            slug,
            createdAt,
            videoCreatedAt: parseTimestampMs(candidate.video?.createdAt),
            videoOffsetSeconds: Number.isFinite(Number(candidate.videoOffsetSeconds)) ? Number(candidate.videoOffsetSeconds) : null,
          };
        }
      }
      fiber = fiber.return;
    }
    return null;
  }

  function getClipFromApolloCache(slug) {
    if (!slug) return null;
    try {
      const rootFiber = getReactRoot(document);
      if (!rootFiber) return null;
      const apolloNode = findReactComponent(
        (n) => (n.memoizedProps?.value?.client || n.pendingProps?.value?.client)?.cache?.data != null,
        rootFiber,
        600,
      );
      const client = apolloNode?.memoizedProps?.value?.client || apolloNode?.pendingProps?.value?.client;
      const store = client?.cache?.data?.data || (typeof client?.cache?.extract === 'function' ? client.cache.extract() : null);
      if (!store) return null;

      for (const key of Object.keys(store)) {
        if (!key.startsWith('Clip:')) continue;
        const entry = store[key];
        if (entry?.slug !== slug) continue;
        const createdAt = parseTimestampMs(entry.createdAt);
        if (createdAt === null) continue;
        let videoCreatedAt = null;
        const videoRef = entry.video?.__ref;
        if (videoRef && store[videoRef]?.createdAt) {
          videoCreatedAt = parseTimestampMs(store[videoRef].createdAt);
        }
        return {
          slug,
          createdAt,
          videoCreatedAt,
          videoOffsetSeconds: Number.isFinite(Number(entry.videoOffsetSeconds)) ? Number(entry.videoOffsetSeconds) : null,
        };
      }
    } catch {}
    return null;
  }

  function extractSlugFromUrl(urlStr = window.location.href) {
    try {
      const url = new URL(urlStr, window.location.origin);
      const host = url.hostname.toLowerCase();
      const parts = url.pathname.split('/').filter(Boolean);

      if (host === 'clips.twitch.tv') {
        const first = parts[0];
        if (first && first !== 'embed' && /^[A-Za-z0-9_-]{8,}$/.test(first)) {
          return first;
        }
        const queryClip = url.searchParams.get('clip');
        return queryClip && /^[A-Za-z0-9_-]{8,}$/.test(queryClip) ? queryClip : null;
      }

      if (host.endsWith('twitch.tv')) {
        const clipIdx = parts.findIndex((p) => p.toLowerCase() === 'clip');
        if (clipIdx !== -1 && parts[clipIdx + 1] && /^[A-Za-z0-9_-]{8,}$/.test(parts[clipIdx + 1])) {
          return parts[clipIdx + 1];
        }
      }
    } catch {}
    return null;
  }

  function extractSlugFromVideoSrc(container) {
    const video = container?.querySelector('video[src]') || document.querySelector('video[src]');
    const src = video?.getAttribute('src');
    if (!src) return null;
    try {
      const tokenRaw = new URL(src).searchParams.get('token');
      if (!tokenRaw) return null;
      const parsed = JSON.parse(tokenRaw);
      if (typeof parsed?.clip_slug === 'string' && parsed.clip_slug.length >= 8) {
        return parsed.clip_slug;
      }
    } catch {}
    return null;
  }

  async function fetchClipMeta(slug, signal) {
    if (!slug) return null;
    if (clipMetaCache.has(slug)) return clipMetaCache.get(slug);

    const fromCache = getClipFromApolloCache(slug);
    if (fromCache) {
      clipMetaCache.set(slug, fromCache);
      return fromCache;
    }

    if (clipMetaInFlight.has(slug)) {
      return clipMetaInFlight.get(slug);
    }

    const promise = (async () => {
      try {
        const resp = await fetch('https://gql.twitch.tv/gql', {
          method: 'POST',
          headers: {
            'Client-Id': TWITCH_GQL_CLIENT_ID,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            query: 'query($slug: ID!) { clip(slug: $slug) { id slug createdAt videoOffsetSeconds video { id createdAt } } }',
            variables: { slug },
          }),
          signal,
        });
        if (!resp.ok) return null;
        const json = await resp.json();
        const clip = json?.data?.clip;
        const createdAt = parseTimestampMs(clip?.createdAt);
        if (createdAt === null) return null;
        const meta = {
          slug,
          createdAt,
          videoCreatedAt: parseTimestampMs(clip?.video?.createdAt),
          videoOffsetSeconds: Number.isFinite(Number(clip?.videoOffsetSeconds)) ? Number(clip.videoOffsetSeconds) : null,
        };
        clipMetaCache.set(slug, meta);
        return meta;
      } catch {
        return null;
      } finally {
        clipMetaInFlight.delete(slug);
      }
    })();

    clipMetaInFlight.set(slug, promise);
    return promise;
  }

  function findClipMetadataParagraphs() {
    const matches = new Set();

    const clipStage = document.querySelector('section[aria-label="Clips"]');
    if (clipStage) {
      for (const catLink of clipStage.querySelectorAll('a[href*="/directory/category/"]')) {
        const row = catLink.parentElement?.parentElement;
        const p = row?.querySelector(':scope > p');
        if (p) matches.add(p);
      }
      if (matches.size === 0) {
        for (const h1 of clipStage.querySelectorAll('h1')) {
          const siblingRow = h1.nextElementSibling;
          const p = siblingRow?.querySelector('p');
          if (p) matches.add(p);
        }
      }
    }

    if (matches.size === 0) {
      for (const catLink of document.querySelectorAll('a[href*="/directory/category/"]')) {
        const row = catLink.parentElement?.parentElement;
        const p = row?.querySelector(':scope > p');
        if (p && p.textContent?.trim()) {
          const fiberClip = findClipFromFiberParents(p);
          if (fiberClip || extractSlugFromUrl()) {
            matches.add(p);
          }
        }
      }
    }

    if (matches.size === 0 && extractSlugFromUrl()) {
      for (const p of document.querySelectorAll('p')) {
        if (/\bclipped by\b/i.test(p.textContent || '')) {
          matches.add(p);
        }
      }
    }

    return Array.from(matches);
  }

  function buildTooltipText(meta) {
    const lines = [];
    const rel = formatRelativeTime(meta.createdAt);
    lines.push(`Clipped: ${fullDateFormatter.format(meta.createdAt)}${rel ? ` (${rel})` : ''}`);
    if (meta.videoCreatedAt !== null && meta.videoOffsetSeconds !== null) {
      const streamedAt = meta.videoCreatedAt + meta.videoOffsetSeconds * 1000;
      if (Math.abs(meta.createdAt - streamedAt) > 120000) {
        lines.push(`Streamed: ${fullDateFormatter.format(streamedAt)}`);
      }
    }
    return lines.join('\n');
  }

  const activeTargets = new WeakMap();

  async function renderOnParagraph(pEl) {
    if (!pEl?.isConnected) return;

    const stageContainer = pEl.closest('[data-feed-slot-index], section[aria-label="Clips"], main') || document;
    const fiberMeta = findClipFromFiberParents(pEl);
    const slug = fiberMeta?.slug || extractSlugFromVideoSrc(stageContainer) || extractSlugFromUrl();
    if (!slug && fiberMeta?.createdAt == null) return;

    const prev = activeTargets.get(pEl);
    const key = slug || String(fiberMeta.createdAt);
    if (prev && prev.key === key && pEl.querySelector(`:scope > .${BADGE_CLASS}`)) {
      return;
    }

    if (prev) {
      prev.controller.abort();
    }

    const controller = new AbortController();
    activeTargets.set(pEl, { key, controller });

    let meta = fiberMeta?.createdAt != null ? fiberMeta : null;
    if (!meta && slug) {
      meta = await fetchClipMeta(slug, controller.signal);
    }
    if (controller.signal.aborted || !pEl.isConnected || !meta || meta.createdAt === null) return;

    let badge = pEl.querySelector(`:scope > .${BADGE_CLASS}`);
    if (!badge) {
      badge = document.createElement('span');
      badge.className = BADGE_CLASS;
      pEl.appendChild(badge);
    }

    const formatted = ` - ${dateFormatter.format(meta.createdAt)}`;
    if (badge.textContent !== formatted) {
      badge.textContent = formatted;
    }
    badge.title = buildTooltipText(meta);
  }

  let scanScheduled = 0;

  function scanClipPage() {
    scanScheduled = 0;
    const isClipRoute = Boolean(extractSlugFromUrl()) || Boolean(document.querySelector('section[aria-label="Clips"]'));
    if (!isClipRoute) return;

    const targets = findClipMetadataParagraphs();
    for (const pEl of targets) {
      renderOnParagraph(pEl);
    }
  }

  function scheduleScan() {
    if (scanScheduled) return;
    scanScheduled = requestAnimationFrame(scanClipPage);
  }

  function hookNavigation() {
    const wrap = (methodName) => {
      const orig = history[methodName];
      if (typeof orig !== 'function') return;
      history[methodName] = function (...args) {
        const ret = orig.apply(this, args);
        queueMicrotask(scheduleScan);
        return ret;
      };
    };
    wrap('pushState');
    wrap('replaceState');
    window.addEventListener('popstate', scheduleScan);
    window.addEventListener('hashchange', scheduleScan);
  }

  function startObserver() {
    const observer = new MutationObserver((records) => {
      for (const r of records) {
        const target = r.target instanceof Element ? r.target : r.target.parentElement;
        if (target?.classList?.contains(BADGE_CLASS)) continue;
        if (r.type === 'childList') {
          const allOwn = r.addedNodes.length > 0 && Array.from(r.addedNodes).every((n) => n instanceof Element && n.classList.contains(BADGE_CLASS));
          if (allOwn) continue;
        }
        scheduleScan();
        return;
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
    });

    scheduleScan();
  }

  ensureStyles();
  hookNavigation();

  if (document.body) {
    startObserver();
  } else {
    window.addEventListener('DOMContentLoaded', startObserver, { once: true });
  }
})();
