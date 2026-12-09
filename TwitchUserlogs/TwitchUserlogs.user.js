// ==UserScript==
// @name         Twitch Non-Mod Usercard Logs (7TV + BTTV)
// @namespace    https://github.com/ApexTame
// @version      1.0.0
// @description  Displays User Logs for non-moderators in Twitch usercards ( 7TV, BTTV & native Twitch).
// @author       ApexTame
// @match        *://*.twitch.tv/*
// @icon         https://static.twitchcdn.net/assets/favicon-32-e29e246c157142c94346.png
// @updateURL    https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchUserlogs/TwitchUserlogs.user.js
// @downloadURL  https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchUserlogs/TwitchUserlogs.user.js
// @grant        GM_xmlhttpRequest
// @grant        GM_addStyle
// @connect      logs.zonian.dev
// @connect      *
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const ZONIAN_API_BASE = 'https://logs.zonian.dev/api';
  const FALLBACK_INSTANCES = ['https://logs.ivr.fi'];
  const PREFERRED_INSTANCE_ORDER = ['https://logs.ivr.fi', 'https://logs.susgee.dev', 'https://logs.jimmyboy.dev', 'https://logs.cyex.app'];

  const INITIAL_MIN_MESSAGES = 40;
  const MAX_INITIAL_MONTHS = 3;
  const USER_LIST_CACHE_TTL_MS = 5 * 60 * 1000;

  const RESERVED_TWITCH_ROUTES = new Set([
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

  // Caches
  const channelInstancesCache = new Map(); // channel -> Promise<string[]>
  const userAvailableLogsCache = new Map(); // `${channel}:${user}` -> { ts, result }

  // =========================================================================
  // Styles (adapts automatically to 7TV v3, new 7TV, BTTV & Twitch themes)
  // =========================================================================
  const STYLES = `
    .ul-justlog-timeline {
      display: flex;
      flex-direction: column;
      width: 100%;
      box-sizing: border-box;
    }

    /* Hide native empty states once historical logs are loaded */
    .ul-justlog-timeline.ul-has-logs ~ .seventv-user-card-message-timeline .seventv-user-card-message-timeline-empty,
    .seventv-usercard-body > .ul-justlog-timeline.ul-has-logs ~ [class*="empty"] {
      display: none !important;
    }

    /* BTTV / native Twitch .viewer-card wrapper panel */
    .ul-card-panel {
      border-top: 1px solid var(--color-border-base, rgba(255, 255, 255, 0.12));
      background-color: var(--color-background-base, #18181b);
      color: var(--color-text-base, #efeff1);
      display: flex;
      flex-direction: column;
      width: 100%;
      box-sizing: border-box;
    }

    .ul-card-panel-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      padding: 0.6rem 1rem;
      font-size: 1.2rem;
      font-weight: 700;
      cursor: pointer;
      user-select: none;
      color: var(--color-text-base, #efeff1);
      border-bottom: 1px solid var(--color-border-base, rgba(255, 255, 255, 0.08));
    }

    .ul-card-panel-header:hover {
      background-color: var(--color-background-interactable-hover, rgba(255, 255, 255, 0.06));
    }

    .ul-card-panel-chevron {
      font-size: 1rem;
      opacity: 0.7;
      transition: transform 120ms ease-in-out;
    }

    .ul-card-panel.ul-collapsed .ul-card-panel-chevron {
      transform: rotate(-90deg);
    }

    .ul-card-panel.ul-collapsed .ul-card-scroll {
      display: none;
    }

    .ul-card-scroll {
      overflow-y: auto;
      max-height: 24rem;
      width: 100%;
      padding: 0.25rem 0.5rem 0.5rem;
      box-sizing: border-box;
    }

    .ul-card-scroll::-webkit-scrollbar {
      width: 6px;
    }

    .ul-card-scroll::-webkit-scrollbar-thumb {
      border-radius: 10px;
      background-color: rgba(150, 150, 160, 0.45);
    }

    /* Shared timeline toolbar & messages */
    .ul-justlog-toolbar {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      padding: 0.5rem 0.75rem 0.25rem;
      font-size: 1.1rem;
      color: var(--seventv-muted, var(--color-text-alt-2, #adadb8));
    }

    .ul-justlog-load-btn {
      cursor: pointer;
      background: var(--seventv-background-shade-1, var(--color-background-button-secondary-default, rgba(255, 255, 255, 0.08)));
      color: var(--seventv-text-color-normal, var(--color-text-base, #efeff1));
      border: 1px solid var(--color-border-base, rgba(255, 255, 255, 0.14));
      border-radius: 0.3rem;
      padding: 0.25rem 0.65rem;
      font-size: 1.1rem;
      font-weight: 600;
      transition: background-color 120ms ease-in-out, border-color 120ms ease-in-out;
    }

    .ul-justlog-load-btn:hover:not(:disabled) {
      background: var(--seventv-highlight-neutral-1, var(--color-background-button-secondary-hover, rgba(255, 255, 255, 0.16)));
      border-color: var(--seventv-primary, #9147ff);
    }

    .ul-justlog-load-btn:disabled {
      opacity: 0.55;
      cursor: default;
    }

    .ul-justlog-ext-link {
      color: var(--seventv-muted, var(--color-text-alt-2, #adadb8));
      text-decoration: none;
      font-size: 1.1rem;
      margin-left: auto;
      opacity: 0.85;
      transition: color 120ms ease-in-out, opacity 120ms ease-in-out;
    }

    .ul-justlog-ext-link:hover {
      color: var(--seventv-text-color-normal, var(--color-text-base, #efeff1));
      opacity: 1;
      text-decoration: underline;
    }

    .ul-justlog-status {
      text-align: center;
      padding: 0.75rem 1rem;
      font-size: 1.2rem;
      color: var(--seventv-muted, var(--color-text-alt-2, #adadb8));
    }

    .ul-timeline-section {
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      grid-template-rows: auto auto;
      grid-template-areas:
        "dateboundleft date dateboundright"
        "msg msg msg";
      padding-bottom: 0.85rem;
    }

    .ul-timeline-section > .ul-date-bound-left {
      grid-area: dateboundleft;
    }

    .ul-timeline-section > .ul-date-bound-right {
      grid-area: dateboundright;
    }

    .ul-date-boundary {
      height: 0.01rem;
      align-self: center;
      border-bottom: 0.01rem solid rgba(128, 128, 128, 0.35);
      margin: 0 0.5rem;
    }

    .ul-timeline-section > label.ul-date-label {
      grid-area: date;
      display: grid;
      justify-items: center;
      font-size: 1.2rem;
      font-weight: 600;
      color: var(--seventv-muted, var(--color-text-alt-2, #adadb8));
      margin: 0.45rem 0.25rem;
      white-space: nowrap;
    }

    .ul-timeline-list {
      grid-area: msg;
      display: grid;
      grid-template-columns: 1fr;
      row-gap: 0.7rem;
      margin: 0 0.5rem;
    }

    .ul-user-message {
      display: block;
      line-height: 1.45;
      font-size: 1.25rem;
      word-break: break-word;
      overflow-wrap: anywhere;
      position: relative;
      padding: 0.1rem 0.25rem;
      border-radius: 0.25rem;
    }

    .ul-user-message:hover {
      background-color: rgba(255, 255, 255, 0.05);
    }

    .ul-timestamp {
      margin-right: 0.45rem;
      font-variant-numeric: tabular-nums;
      letter-spacing: -0.04rem;
      color: var(--seventv-muted, var(--color-text-alt-2, #adadb8));
      font-size: 1.1rem;
    }

    .ul-username {
      font-weight: 700;
    }

    .ul-message-body {
      color: var(--seventv-text-color-normal, var(--color-text-base, #efeff1));
    }

    .ul-message-body.ul-action-msg {
      font-style: italic;
    }

    .ul-emote {
      display: inline-block;
      vertical-align: middle;
      height: 1.6em;
      width: auto;
      margin: -0.25em 0.1em;
    }

    .ul-copy-btn {
      display: none;
      position: absolute;
      right: 0.25rem;
      top: 0.1rem;
      cursor: pointer;
      background: var(--seventv-background-shade-1, var(--color-background-alt, rgba(24, 24, 27, 0.92)));
      color: var(--seventv-muted, var(--color-text-alt-2, #adadb8));
      border: 1px solid rgba(255, 255, 255, 0.16);
      border-radius: 0.25rem;
      padding: 0.1rem 0.35rem;
      font-size: 1rem;
      line-height: 1.2;
    }

    .ul-user-message:hover .ul-copy-btn {
      display: inline-flex;
      align-items: center;
    }

    .ul-copy-btn:hover {
      color: var(--seventv-text-color-normal, var(--color-text-base, #efeff1));
      border-color: var(--seventv-primary, #9147ff);
    }
  `;

  function injectStyles() {
    if (typeof GM_addStyle === 'function') {
      GM_addStyle(STYLES);
    } else {
      const style = document.createElement('style');
      style.textContent = STYLES;
      (document.head || document.documentElement).appendChild(style);
    }
  }

  // =========================================================================
  // Networking (native fetch first since JustLog/zonian send ACAO:*,
  // with GM_xmlhttpRequest fallback to avoid any CORS issues)
  // =========================================================================
  async function httpGetJson(url, signal) {
    try {
      const resp = await fetch(url, {
        method: 'GET',
        credentials: 'omit',
        signal,
      });
      const text = await resp.text();
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      return { ok: resp.ok, status: resp.status, data, text };
    } catch (err) {
      if (err && err.name === 'AbortError') throw err;
      if (typeof GM_xmlhttpRequest !== 'function') throw err;
      return gmGetJson(url, signal);
    }
  }

  function gmGetJson(url, signal) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) {
        reject(new DOMException('Aborted', 'AbortError'));
        return;
      }

      const req = GM_xmlhttpRequest({
        method: 'GET',
        url,
        timeout: 12000,
        onload(resp) {
          const text = resp.responseText || '';
          let data = null;
          try {
            data = text ? JSON.parse(text) : null;
          } catch {
            data = null;
          }
          resolve({
            ok: resp.status >= 200 && resp.status < 300,
            status: resp.status,
            data,
            text,
          });
        },
        onerror() {
          reject(new Error(`Network error fetching ${url}`));
        },
        ontimeout() {
          reject(new Error(`Timeout fetching ${url}`));
        },
      });

      if (signal) {
        signal.addEventListener(
          'abort',
          () => {
            try {
              req.abort();
            } catch {
              // ignore
            }
            reject(new DOMException('Aborted', 'AbortError'));
          },
          { once: true },
        );
      }
    });
  }

  // =========================================================================
  // Channel & Login Helpers
  // =========================================================================
  function sanitizeLogin(value) {
    const cleaned = String(value || '')
      .trim()
      .toLowerCase()
      .replace(/^@/, '');
    return /^[a-z0-9_]{1,25}$/.test(cleaned) ? cleaned : null;
  }

  function extractLoginFromText(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return null;
    const intlMatch = trimmed.match(/\(([a-zA-Z0-9_]{1,25})\)\s*$/);
    if (intlMatch) return sanitizeLogin(intlMatch[1]);
    return sanitizeLogin(trimmed);
  }

  function extractLoginFromHref(href) {
    if (!href) return null;
    try {
      const parsed = new URL(href, window.location.origin);
      const segs = parsed.pathname.split('/').filter(Boolean);
      const candidate = segs[0];
      if (!candidate || RESERVED_TWITCH_ROUTES.has(candidate.toLowerCase())) return null;
      return sanitizeLogin(candidate);
    } catch {
      return null;
    }
  }

  function getCurrentChannel() {
    const pathSegments = window.location.pathname
      .split('/')
      .map((s) => s.trim())
      .filter(Boolean);

    if (pathSegments.length > 0) {
      const first = pathSegments[0].toLowerCase();

      if (first === 'popout') {
        if (pathSegments[1]?.toLowerCase() === 'u' && pathSegments[2]) {
          return sanitizeLogin(pathSegments[2]);
        }
        if (pathSegments[1]) {
          return sanitizeLogin(pathSegments[1]);
        }
      }

      if ((first === 'embed' || first === 'moderator' || first === 'u') && pathSegments[1]) {
        return sanitizeLogin(pathSegments[1]);
      }

      if (!RESERVED_TWITCH_ROUTES.has(first)) {
        return sanitizeLogin(first);
      }
    }

    const headerLink =
      document.querySelector('a[data-a-target="user-channel-header-item"]') || document.querySelector('.channel-info-content a[href^="/"]');
    if (headerLink) {
      return extractLoginFromHref(headerLink.getAttribute('href'));
    }

    return null;
  }

  function getReactFiberTargetLogin(element) {
    try {
      const el = element?.wrappedJSObject || element;
      const fiberKey = Object.keys(el).find((k) => k.startsWith('__reactFiber$') || k.startsWith('__reactInternalInstance$'));
      if (!fiberKey) return null;

      const root = el[fiberKey];
      const queue = [root];
      const visited = new Set();
      let steps = 0;

      while (queue.length > 0 && steps < 60) {
        const node = queue.shift();
        if (!node || visited.has(node)) continue;
        visited.add(node);
        steps++;

        const props = node.memoizedProps || node.stateNode?.props;
        if (props?.targetLogin) {
          return sanitizeLogin(props.targetLogin);
        }

        if (node.child) queue.push(node.child);
        if (node.sibling) queue.push(node.sibling);
        if (node.return && steps < 15) queue.push(node.return);
      }
    } catch {
      // React internals inaccessible in sandbox
    }
    return null;
  }

  // =========================================================================
  // Time / Signature Helpers (for deduplicating native messages across cards)
  // =========================================================================
  function getTimelineDateKey(date) {
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  function normalizeDateLabel(label) {
    const m = String(label || '')
      .trim()
      .match(/^(\d{4})-0?(\d{1,2})-0?(\d{1,2})$/);
    return m ? `${m[1]}-${Number(m[2])}-${Number(m[3])}` : null;
  }

  function normalizeTimeTo24h(timeStr) {
    const cleaned = String(timeStr || '')
      .trim()
      .toUpperCase();
    const m = cleaned.match(/^(\d{1,2}):(\d{2})(?::\d{2})?\s*(AM|PM)?$/);
    if (!m) return cleaned;
    let h = Number(m[1]);
    const min = m[2];
    const ampm = m[3];
    if (ampm === 'PM' && h < 12) h += 12;
    if (ampm === 'AM' && h === 12) h = 0;
    return `${String(h).padStart(2, '0')}:${min}`;
  }

  function buildMessageFingerprint(dateKey, dateObj, text) {
    const hhmm = `${String(dateObj.getHours()).padStart(2, '0')}:${String(dateObj.getMinutes()).padStart(2, '0')}`;
    const normalizedText = String(text || '')
      .replace(/^\u0001ACTION |\u0001$/g, '')
      .trim();
    return `${dateKey}|${hhmm}|${normalizedText}`;
  }

  // =========================================================================
  // Card Adapters (Clean multi-extension detection)
  // =========================================================================
  const CARD_ADAPTERS = [
    // 1. New 7TV Extension (Svelte) — .seventv-usercard
    {
      id: 'seventv-v4',
      selector: '.seventv-usercard',

      isModCard(card) {
        if (!card.classList.contains('seventv-usercard--no-tabs')) return true;
        if (card.querySelector('.seventv-usercard-tabs, [role="tablist"]')) return true;
        return false;
      },

      getUsername(card) {
        const twitchLink = card.querySelector('a.seventv-usercard-icon-button[href*="twitch.tv/"], .seventv-usercard-actions a[href*="twitch.tv/"]');
        if (twitchLink) {
          const login = extractLoginFromHref(twitchLink.getAttribute('href'));
          if (login) return login;
        }
        const displayEl = card.querySelector('.seventv-usercard-display-name');
        return displayEl ? extractLoginFromText(displayEl.textContent) : null;
      },

      getFallbackColor(card) {
        const displayEl = card.querySelector('.seventv-usercard-display-name');
        if (displayEl?.style?.color) return displayEl.style.color;
        return '#a970ff';
      },

      mount(card, timelineRoot) {
        const body = card.querySelector('.seventv-usercard-body');
        if (!body) return null;
        // Insert before Svelte's first anchor comment node so Svelte reactivity stays isolated
        body.insertBefore(timelineRoot, body.firstChild);
        return { scrollContainer: body };
      },

      cleanup(card) {
        card.querySelectorAll(':scope > .seventv-usercard-body > .ul-justlog-timeline').forEach((el) => el.remove());
      },

      collectNativeSignatures(card) {
        const ids = new Set();
        const fingerprints = new Set();
        card.querySelectorAll('.seventv-usercard-body > .seventv-usercard-bucket').forEach((bucket) => {
          const dateKey = normalizeDateLabel(bucket.querySelector('.seventv-usercard-bucket-label')?.textContent);
          if (!dateKey) return;
          bucket.querySelectorAll('.seventv-usercard-item--message').forEach((item) => {
            const timeText = normalizeTimeTo24h(item.querySelector('.seventv-usercard-item-time')?.textContent);
            const msgText = (item.querySelector('.seventv-usercard-item-text')?.textContent || '').trim();
            if (timeText && msgText) {
              fingerprints.add(`${dateKey}|${timeText}|${msgText}`);
            }
          });
        });
        return { ids, fingerprints };
      },
    },

    // 2. Legacy 7TV v3 Extension (Vue) — .seventv-user-card
    {
      id: 'seventv-v3',
      selector: '.seventv-user-card',

      isModCard(card) {
        const dataEl = card.querySelector('.seventv-user-card-data');
        if (dataEl?.getAttribute('show-tabs') === 'true') return true;
        if (card.querySelector('.seventv-user-card-tabs')) return true;
        return false;
      },

      getUsername(card) {
        const profileLink = card.querySelector('a.seventv-user-card-usertag');
        if (profileLink) {
          const login = extractLoginFromHref(profileLink.getAttribute('href'));
          if (login) return login;
        }
        const usernameEl =
          card.querySelector('.seventv-user-card-usertag .seventv-chat-user-username') || card.querySelector('.seventv-user-card-usertag');
        return usernameEl ? extractLoginFromText(usernameEl.textContent) : null;
      },

      getFallbackColor(card) {
        const cssVar = getComputedStyle(card).getPropertyValue('--seventv-user-card-color').trim();
        if (cssVar) return cssVar;
        const chatUser = card.querySelector('.seventv-user-card-usertag .seventv-chat-user');
        if (chatUser?.style?.color) return chatUser.style.color;
        return '#a970ff';
      },

      mount(card, timelineRoot) {
        const scrollContainer = card.querySelector('.seventv-user-card-data .scrollable-contents');
        const nativeTimeline = scrollContainer?.querySelector('.seventv-user-card-message-timeline');
        if (!scrollContainer || !nativeTimeline) return null;
        scrollContainer.insertBefore(timelineRoot, nativeTimeline);
        return { scrollContainer };
      },

      cleanup(card) {
        card.querySelectorAll('.ul-justlog-timeline').forEach((el) => el.remove());
      },

      collectNativeSignatures(card) {
        const ids = new Set();
        const fingerprints = new Set();
        card.querySelectorAll('.seventv-user-card-message-timeline [msg-id]').forEach((el) => {
          const id = el.getAttribute('msg-id');
          if (id) ids.add(id);
        });
        return { ids, fingerprints };
      },
    },

    // 3. BetterTTV & Native Twitch Viewer Card — .viewer-card
    {
      id: 'bttv-twitch',
      selector: '.viewer-card',

      isModCard(card) {
        // Twitch native mod logs / tabs or BTTV/Twitch mod action controls
        if (
          card.querySelector(
            '.bttv-moderator-card-actions, .viewer-card-mod-logs, [data-test-selector="viewer-card-mod-logs"], [data-a-target="viewer-card-mod-logs"], [data-a-target="viewer-card-ban-button"], [data-a-target="viewer-card-timeout-button"], [data-test-selector="ban-button"], [data-test-selector="timeout-button"], [role="tablist"]',
          )
        ) {
          return true;
        }
        return false;
      },

      getUsername(card) {
        // Primary: profile anchor in viewer card header
        const headerLink =
          card.querySelector('.viewer-card-header__display-name a[href^="/"]') || card.querySelector('.viewer-card-header a[href^="/"]');
        if (headerLink) {
          const login = extractLoginFromHref(headerLink.getAttribute('href'));
          if (login) return login;
        }

        // Secondary: React fiber targetLogin (same approach as BetterTTV)
        const fiberLogin = getReactFiberTargetLogin(card);
        if (fiberLogin) return fiberLogin;

        // Fallback: header display name text (ignoring BTTV nickname button)
        const h4 = card.querySelector('.viewer-card-header__display-name h4');
        if (h4) {
          const clone = h4.cloneNode(true);
          clone.querySelectorAll('.bttv-moderator-card-nickname-change-button').forEach((n) => n.remove());
          const login = extractLoginFromText(clone.textContent);
          if (login) return login;
        }

        return null;
      },

      getFallbackColor(card) {
        const displayName = card.querySelector('.viewer-card-header__display-name h4, .viewer-card-header__display-name a');
        const color = displayName ? getComputedStyle(displayName).color : '';
        if (color && color !== 'rgb(255, 255, 255)' && color !== 'rgb(239, 239, 241)') {
          return color;
        }
        return '#a970ff';
      },

      mount(card, timelineRoot, username) {
        // Ensure card header is rendered before mounting panel
        if (!card.querySelector('.viewer-card-header__display-name, .viewer-card-header')) {
          return null;
        }

        const panel = document.createElement('div');
        panel.className = 'ul-card-panel';

        const header = document.createElement('div');
        header.className = 'ul-card-panel-header';

        const nameEl = card.querySelector('.viewer-card-header__display-name h4, .viewer-card-header__display-name a');
        let displayName = username || 'User';
        if (nameEl) {
          const clone = nameEl.cloneNode(true);
          clone.querySelectorAll('.bttv-moderator-card-nickname-change-button').forEach((n) => n.remove());
          const cleaned = clone.textContent.trim();
          if (cleaned) displayName = cleaned;
        }

        const title = document.createElement('span');
        title.textContent = `${displayName} Logs`;
        header.appendChild(title);

        const chevron = document.createElement('span');
        chevron.className = 'ul-card-panel-chevron';
        chevron.textContent = '▼';
        header.appendChild(chevron);

        header.addEventListener('click', () => {
          panel.classList.toggle('ul-collapsed');
        });

        const scrollBox = document.createElement('div');
        scrollBox.className = 'ul-card-scroll';
        scrollBox.appendChild(timelineRoot);

        panel.appendChild(header);
        panel.appendChild(scrollBox);
        card.appendChild(panel);

        return { scrollContainer: scrollBox };
      },

      cleanup(card) {
        card.querySelectorAll(':scope > .ul-card-panel').forEach((el) => el.remove());
      },

      collectNativeSignatures(card) {
        const ids = new Set();
        const fingerprints = new Set();
        card.querySelectorAll('.bttv-moderator-card-messages [data-id]').forEach((el) => {
          const id = el.getAttribute('data-id');
          if (id) ids.add(id);
        });
        return { ids, fingerprints };
      },
    },
  ];

  const COMBINED_CARD_SELECTOR = CARD_ADAPTERS.map((a) => a.selector).join(', ');

  function detectAdapter(card) {
    if (!card || card.nodeType !== Node.ELEMENT_NODE) return null;
    for (const adapter of CARD_ADAPTERS) {
      if (card.matches(adapter.selector)) {
        return adapter;
      }
    }
    return null;
  }

  // =========================================================================
  // JustLog & logs.zonian.dev API
  // =========================================================================
  function sortInstances(instances) {
    const unique = Array.from(new Set(instances.map((u) => u.replace(/\/+$/, ''))));
    return unique.sort((a, b) => {
      const ai = PREFERRED_INSTANCE_ORDER.indexOf(a);
      const bi = PREFERRED_INSTANCE_ORDER.indexOf(b);
      if (ai === -1 && bi === -1) return 0;
      if (ai === -1) return 1;
      if (bi === -1) return -1;
      return ai - bi;
    });
  }

  async function getChannelInstances(channel) {
    if (channelInstancesCache.has(channel)) {
      return channelInstancesCache.get(channel);
    }

    const promise = (async () => {
      try {
        const res = await httpGetJson(`${ZONIAN_API_BASE}/${encodeURIComponent(channel)}`);
        if (res.ok && res.data && !res.data.error && res.data.available?.channel) {
          const instances = res.data.channelLogs?.instances;
          if (Array.isArray(instances) && instances.length > 0) {
            return sortInstances(instances);
          }
        }
        if (res.status === 404 || (res.ok && res.data && res.data.available?.channel === false)) {
          return [];
        }
      } catch {
        // zonian unreachable; fall back to default public instance
      }
      return FALLBACK_INSTANCES;
    })();

    channelInstancesCache.set(channel, promise);
    return promise;
  }

  async function resolveUserLogSource(channel, username, signal) {
    const cacheKey = `${channel}:${username}`;
    const cached = userAvailableLogsCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < USER_LIST_CACHE_TTL_MS) {
      return cached.result;
    }

    const instances = await getChannelInstances(channel);
    if (!instances.length) {
      return { status: 'channel_not_logged', baseURL: null, availableLogs: [] };
    }

    let optedOutDetected = false;

    for (const baseURL of instances) {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
      try {
        const url = `${baseURL}/list?channel=${encodeURIComponent(channel)}&user=${encodeURIComponent(username)}`;
        const res = await httpGetJson(url, signal);

        if (res.status === 403) {
          const bodyStr = (res.data?.error || res.text || '').toLowerCase();
          if (bodyStr.includes('opt')) {
            optedOutDetected = true;
          }
          continue;
        }

        if (!res.ok || !res.data || !Array.isArray(res.data.availableLogs)) {
          continue;
        }

        if (res.data.availableLogs.length === 0) {
          continue;
        }

        const sortedMonths = [...res.data.availableLogs]
          .filter((m) => m && m.year && m.month)
          .sort((a, b) => Number(b.year) * 100 + Number(b.month) - (Number(a.year) * 100 + Number(a.month)));

        if (sortedMonths.length > 0) {
          const result = {
            status: 'ok',
            baseURL,
            availableLogs: sortedMonths,
          };
          userAvailableLogsCache.set(cacheKey, { ts: Date.now(), result });
          return result;
        }
      } catch (err) {
        if (err && err.name === 'AbortError') throw err;
        // try next instance
      }
    }

    const result = {
      status: optedOutDetected ? 'opted_out' : 'no_logs',
      baseURL: instances[0] || null,
      availableLogs: [],
    };
    userAvailableLogsCache.set(cacheKey, { ts: Date.now(), result });
    return result;
  }

  async function fetchMonthMessages(baseURL, channel, username, year, month, signal) {
    const url = `${baseURL}/channel/${encodeURIComponent(channel)}/user/${encodeURIComponent(username)}/${encodeURIComponent(year)}/${encodeURIComponent(month)}?jsonBasic=true`;
    const res = await httpGetJson(url, signal);
    if (!res.ok || !res.data || !Array.isArray(res.data.messages)) {
      return [];
    }
    return res.data.messages;
  }

  // =========================================================================
  // Message Parsing & DOM Rendering (XSS-safe)
  // =========================================================================
  function parseTwitchEmotesTag(emotesTag) {
    if (!emotesTag || typeof emotesTag !== 'string') return [];
    const parsed = [];
    const groups = emotesTag.split('/');
    for (const group of groups) {
      const colonIdx = group.indexOf(':');
      if (colonIdx === -1) continue;
      const id = group.slice(0, colonIdx);
      const ranges = group.slice(colonIdx + 1).split(',');
      for (const range of ranges) {
        const [startStr, endStr] = range.split('-');
        const start = Number(startStr);
        const end = Number(endStr);
        if (id && Number.isInteger(start) && Number.isInteger(end) && start >= 0 && end >= start) {
          parsed.push({ id, start, end });
        }
      }
    }
    parsed.sort((a, b) => a.start - b.start);
    return parsed;
  }

  function renderMessageBody(bodyEl, rawText, emotesTag) {
    let text = typeof rawText === 'string' ? rawText : '';
    let isAction = false;

    if (text.startsWith('\u0001ACTION ') && text.endsWith('\u0001')) {
      isAction = true;
      text = text.slice(8, -1);
      bodyEl.classList.add('ul-action-msg');
    }

    const emotes = parseTwitchEmotesTag(emotesTag);
    if (emotes.length === 0 || isAction) {
      bodyEl.textContent = text;
      return;
    }

    const chars = Array.from(text);
    let cursor = 0;

    for (const emote of emotes) {
      if (emote.start < cursor || emote.end >= chars.length) continue;

      if (emote.start > cursor) {
        bodyEl.appendChild(document.createTextNode(chars.slice(cursor, emote.start).join('')));
      }

      const emoteCode = chars.slice(emote.start, emote.end + 1).join('');
      const img = document.createElement('img');
      img.className = 'ul-emote';
      img.src = `https://static-cdn.jtvnw.net/emoticons/v2/${encodeURIComponent(emote.id)}/default/dark/1.0`;
      img.alt = emoteCode;
      img.title = emoteCode;
      img.loading = 'lazy';
      bodyEl.appendChild(img);

      cursor = emote.end + 1;
    }

    if (cursor < chars.length) {
      bodyEl.appendChild(document.createTextNode(chars.slice(cursor).join('')));
    }
  }

  function formatTime(date) {
    return date.toLocaleTimeString(undefined, {
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function createMessageElement(msg, fallbackColor) {
    const date = new Date(msg.timestamp);
    const msgId = msg.id || msg.tags?.id || `${msg.timestamp}:${msg.text}`;
    const displayName = msg.displayName || msg.tags?.['display-name'] || msg.username || '';
    const color = msg.tags?.color || fallbackColor;

    const row = document.createElement('span');
    row.className = 'ul-user-message';
    row.dataset.msgId = msgId;
    row.dataset.ts = String(date.getTime());

    const tsEl = document.createElement('span');
    tsEl.className = 'ul-timestamp';
    tsEl.textContent = formatTime(date);
    tsEl.title = date.toLocaleString();
    row.appendChild(tsEl);

    const userEl = document.createElement('span');
    userEl.className = 'ul-username';
    userEl.style.color = color;
    userEl.textContent = displayName;
    row.appendChild(userEl);

    const sepEl = document.createElement('span');
    sepEl.textContent = ': ';
    row.appendChild(sepEl);

    const bodyEl = document.createElement('span');
    bodyEl.className = 'ul-message-body';
    renderMessageBody(bodyEl, msg.text, msg.tags?.emotes);
    if (bodyEl.classList.contains('ul-action-msg')) {
      bodyEl.style.color = color;
    }
    row.appendChild(bodyEl);

    const copyBtn = document.createElement('button');
    copyBtn.type = 'button';
    copyBtn.className = 'ul-copy-btn';
    copyBtn.title = 'Copy message';
    copyBtn.textContent = 'Copy';
    copyBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      const plain = typeof msg.text === 'string' ? msg.text.replace(/^\u0001ACTION |\u0001$/g, '') : '';
      navigator.clipboard?.writeText(plain).then(
        () => {
          copyBtn.textContent = 'Copied';
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1000);
        },
        () => {},
      );
    });
    row.appendChild(copyBtn);

    return row;
  }

  function createDateSection(dateKey) {
    const section = document.createElement('section');
    section.className = 'ul-timeline-section';
    section.dataset.timelineId = dateKey;

    const leftBound = document.createElement('div');
    leftBound.className = 'ul-date-boundary ul-date-bound-left';
    section.appendChild(leftBound);

    const label = document.createElement('label');
    label.className = 'ul-date-label';
    label.textContent = dateKey;
    section.appendChild(label);

    const rightBound = document.createElement('div');
    rightBound.className = 'ul-date-boundary ul-date-bound-right';
    section.appendChild(rightBound);

    const list = document.createElement('div');
    list.className = 'ul-timeline-list';
    section.appendChild(list);

    return section;
  }

  // =========================================================================
  // Unified UserCard Controller
  // =========================================================================
  const activeCardControllers = new WeakMap(); // card -> { key, adapter, abortController }

  function cleanupCard(card) {
    const prev = activeCardControllers.get(card);
    if (prev) {
      prev.abortController.abort();
      prev.adapter.cleanup(card);
      activeCardControllers.delete(card);
    } else {
      card.querySelectorAll('.ul-justlog-timeline, .ul-card-panel').forEach((el) => el.remove());
    }
  }

  async function handleUserCard(card) {
    if (!card || !card.isConnected) return;

    const adapter = detectAdapter(card);
    if (!adapter) return;

    // Only run for non-mods (mods already have native Twitch logs / tabs)
    if (adapter.isModCard(card)) {
      cleanupCard(card);
      return;
    }

    const channel = getCurrentChannel();
    const username = adapter.getUsername(card);
    if (!channel || !username) return;

    const cardKey = `${adapter.id}:${channel}:${username}`;
    const existing = activeCardControllers.get(card);
    if (existing && existing.key === cardKey) {
      return;
    }

    cleanupCard(card);

    // Build shared timeline UI
    const root = document.createElement('div');
    root.className = 'ul-justlog-timeline';

    const toolbar = document.createElement('div');
    toolbar.className = 'ul-justlog-toolbar';
    toolbar.style.display = 'none';

    const loadOlderBtn = document.createElement('button');
    loadOlderBtn.type = 'button';
    loadOlderBtn.className = 'ul-justlog-load-btn';
    toolbar.appendChild(loadOlderBtn);

    const extLink = document.createElement('a');
    extLink.className = 'ul-justlog-ext-link';
    extLink.target = '_blank';
    extLink.rel = 'noopener noreferrer';
    toolbar.appendChild(extLink);

    const statusEl = document.createElement('div');
    statusEl.className = 'ul-justlog-status';
    statusEl.textContent = 'Loading logs...';

    const sectionsContainer = document.createElement('div');
    sectionsContainer.className = 'ul-justlog-sections';

    root.appendChild(toolbar);
    root.appendChild(statusEl);
    root.appendChild(sectionsContainer);

    const mounted = adapter.mount(card, root, username);
    if (!mounted || !mounted.scrollContainer) return;

    const { scrollContainer } = mounted;
    const abortController = new AbortController();
    const { signal } = abortController;
    activeCardControllers.set(card, { key: cardKey, adapter, abortController });

    const state = {
      baseURL: null,
      availableLogs: [],
      nextMonthIndex: 0,
      loadingMore: false,
      totalRendered: 0,
      renderedIds: new Set(),
      dateSections: new Map(), // dateKey -> { section, list, sortVal }
      fallbackColor: adapter.getFallbackColor(card),
    };

    function updateToolbar() {
      if (!state.baseURL) return;
      toolbar.style.display = 'flex';

      extLink.href = `${state.baseURL}/?channel=${encodeURIComponent(channel)}&username=${encodeURIComponent(username)}`;
      try {
        extLink.textContent = `${new URL(state.baseURL).host} ↗`;
      } catch {
        extLink.textContent = 'Full logs ↗';
      }

      if (state.nextMonthIndex < state.availableLogs.length) {
        const next = state.availableLogs[state.nextMonthIndex];
        const paddedMonth = String(next.month).padStart(2, '0');
        loadOlderBtn.style.display = 'inline-block';
        loadOlderBtn.disabled = state.loadingMore;
        loadOlderBtn.textContent = state.loadingMore ? 'Loading...' : `Load older (${next.year}-${paddedMonth})`;
      } else {
        loadOlderBtn.style.display = 'none';
      }
    }

    function insertMessagesBatch(messages, preserveScroll) {
      const nativeSigs = adapter.collectNativeSignatures(card);
      const grouped = new Map(); // dateKey -> { sortVal, msgs[] }

      for (const msg of messages) {
        if (!msg || !msg.timestamp) continue;
        const msgId = msg.id || msg.tags?.id || `${msg.timestamp}:${msg.text}`;
        if (state.renderedIds.has(msgId) || nativeSigs.ids.has(msgId)) continue;

        const date = new Date(msg.timestamp);
        if (Number.isNaN(date.getTime())) continue;

        const dateKey = getTimelineDateKey(date);
        if (nativeSigs.fingerprints.size > 0) {
          const fp = buildMessageFingerprint(dateKey, date, msg.text);
          if (nativeSigs.fingerprints.has(fp)) continue;
        }

        if (!grouped.has(dateKey)) {
          grouped.set(dateKey, {
            sortVal: new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime(),
            msgs: [],
          });
        }
        grouped.get(dateKey).msgs.push({ msg, ts: date.getTime(), msgId });
      }

      if (grouped.size === 0) return 0;

      const sortedDates = Array.from(grouped.entries()).sort((a, b) => a[1].sortVal - b[1].sortVal);

      const prevScrollHeight = scrollContainer.scrollHeight;
      const prevScrollTop = scrollContainer.scrollTop;

      let addedCount = 0;

      for (const [dateKey, entry] of sortedDates) {
        entry.msgs.sort((a, b) => a.ts - b.ts);

        let secEntry = state.dateSections.get(dateKey);
        if (!secEntry) {
          const section = createDateSection(dateKey);
          const list = section.querySelector('.ul-timeline-list');
          secEntry = { section, list, sortVal: entry.sortVal };
          state.dateSections.set(dateKey, secEntry);

          let inserted = false;
          for (const existingSec of sectionsContainer.children) {
            const existingKey = existingSec.dataset.timelineId;
            const existingMeta = state.dateSections.get(existingKey);
            if (existingMeta && entry.sortVal < existingMeta.sortVal) {
              sectionsContainer.insertBefore(section, existingSec);
              inserted = true;
              break;
            }
          }
          if (!inserted) {
            sectionsContainer.appendChild(section);
          }
        }

        if (!secEntry.list.firstChild) {
          const frag = document.createDocumentFragment();
          for (const item of entry.msgs) {
            state.renderedIds.add(item.msgId);
            frag.appendChild(createMessageElement(item.msg, state.fallbackColor));
            addedCount++;
          }
          secEntry.list.appendChild(frag);
        } else {
          // Strict chronological insert (handles months splitting a local date)
          for (const item of entry.msgs) {
            state.renderedIds.add(item.msgId);
            const rowEl = createMessageElement(item.msg, state.fallbackColor);
            let inserted = false;
            for (const existingRow of secEntry.list.children) {
              if (item.ts < Number(existingRow.dataset.ts || 0)) {
                secEntry.list.insertBefore(rowEl, existingRow);
                inserted = true;
                break;
              }
            }
            if (!inserted) {
              secEntry.list.appendChild(rowEl);
            }
            addedCount++;
          }
        }
      }

      state.totalRendered += addedCount;
      if (state.totalRendered > 0) {
        root.classList.add('ul-has-logs');
        statusEl.style.display = 'none';
      }

      if (preserveScroll && addedCount > 0) {
        const delta = scrollContainer.scrollHeight - prevScrollHeight;
        if (delta > 0) {
          scrollContainer.scrollTop = prevScrollTop + delta;
        }
      }

      return addedCount;
    }

    async function loadNextMonth(preserveScroll) {
      if (state.loadingMore || state.nextMonthIndex >= state.availableLogs.length) return 0;
      state.loadingMore = true;
      updateToolbar();

      try {
        let added = 0;
        let attempts = 0;
        while (state.nextMonthIndex < state.availableLogs.length && added === 0 && attempts < 3) {
          const { year, month } = state.availableLogs[state.nextMonthIndex++];
          attempts++;
          const msgs = await fetchMonthMessages(state.baseURL, channel, username, year, month, signal);
          if (signal.aborted || !card.isConnected) return 0;
          added += insertMessagesBatch(msgs, preserveScroll);
        }
        return added;
      } catch (err) {
        if (err && err.name === 'AbortError') return 0;
        console.warn('[UserLogs] Failed to load month:', err);
        return 0;
      } finally {
        state.loadingMore = false;
        if (!signal.aborted && card.isConnected) {
          updateToolbar();
        }
      }
    }

    loadOlderBtn.addEventListener('click', () => {
      loadNextMonth(true);
    });

    const onScroll = () => {
      if (signal.aborted || !card.isConnected) return;
      if (scrollContainer.scrollTop <= 10 && !state.loadingMore && state.nextMonthIndex < state.availableLogs.length && state.totalRendered > 0) {
        loadNextMonth(true);
      }
    };
    scrollContainer.addEventListener('scroll', onScroll, { passive: true });
    signal.addEventListener('abort', () => {
      scrollContainer.removeEventListener('scroll', onScroll);
    });

    try {
      const source = await resolveUserLogSource(channel, username, signal);
      if (signal.aborted || !card.isConnected) return;

      if (source.status === 'channel_not_logged') {
        statusEl.textContent = `No public logs available for #${channel}`;
        return;
      }

      if (source.status === 'opted_out') {
        statusEl.textContent = `${username} has opted out of public logs`;
        return;
      }

      if (source.status !== 'ok' || source.availableLogs.length === 0) {
        statusEl.textContent = `No logs found for ${username} in #${channel}`;
        return;
      }

      state.baseURL = source.baseURL;
      state.availableLogs = source.availableLogs;
      updateToolbar();

      let monthsLoaded = 0;
      while (state.nextMonthIndex < state.availableLogs.length && state.totalRendered < INITIAL_MIN_MESSAGES && monthsLoaded < MAX_INITIAL_MONTHS) {
        const { year, month } = state.availableLogs[state.nextMonthIndex++];
        monthsLoaded++;
        const msgs = await fetchMonthMessages(state.baseURL, channel, username, year, month, signal);
        if (signal.aborted || !card.isConnected) return;
        insertMessagesBatch(msgs, false);
      }

      updateToolbar();

      if (state.totalRendered === 0) {
        statusEl.textContent = `No older logs found for ${username} in #${channel}`;
      } else {
        requestAnimationFrame(() => {
          if (!signal.aborted && card.isConnected) {
            scrollContainer.scrollTop = scrollContainer.scrollHeight;
          }
        });
      }
    } catch (err) {
      if (err && err.name === 'AbortError') return;
      console.warn('[UserLogs] Error loading logs:', err);
      if (card.isConnected) {
        statusEl.textContent = 'Failed to load logs';
      }
    }
  }

  // =========================================================================
  // Clean DOM Observer for 7TV v4, 7TV v3, and BTTV/Twitch UserCards
  // =========================================================================
  function isIgnoredFastPathNode(node) {
    const cl = node.classList;
    if (!cl) return false;
    return (
      cl.contains('seventv-user-message') ||
      cl.contains('seventv-message') ||
      cl.contains('seventv-chat-message-container') ||
      cl.contains('chat-line__message') ||
      cl.contains('ul-justlog-timeline') ||
      cl.contains('ul-card-panel') ||
      cl.contains('ul-timeline-section') ||
      cl.contains('ul-user-message')
    );
  }

  function scanNodeForCards(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (isIgnoredFastPathNode(node)) return;

    if (node.matches(COMBINED_CARD_SELECTOR)) {
      scheduleCardCheck(node);
      return;
    }

    if (node.children && node.children.length > 0) {
      const cards = node.querySelectorAll(COMBINED_CARD_SELECTOR);
      if (cards.length > 0) {
        cards.forEach((card) => scheduleCardCheck(card));
        return;
      }
    }

    const closestCard = node.closest(COMBINED_CARD_SELECTOR);
    if (closestCard) {
      scheduleCardCheck(closestCard);
    }
  }

  function cleanupRemovedCards(node) {
    if (!node || node.nodeType !== Node.ELEMENT_NODE) return;
    if (node.matches(COMBINED_CARD_SELECTOR)) {
      cleanupCard(node);
      return;
    }
    if (node.children && node.children.length > 0) {
      node.querySelectorAll(COMBINED_CARD_SELECTOR).forEach((card) => cleanupCard(card));
    }
  }

  const pendingCards = new Set();
  function scheduleCardCheck(card) {
    if (pendingCards.has(card)) return;
    pendingCards.add(card);
    requestAnimationFrame(() => {
      pendingCards.delete(card);
      handleUserCard(card);
    });
  }

  function startObserver() {
    const observer = new MutationObserver((mutations) => {
      for (const m of mutations) {
        if (m.type === 'childList') {
          for (const node of m.addedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              scanNodeForCards(node);
            }
          }
          for (const node of m.removedNodes) {
            if (node.nodeType === Node.ELEMENT_NODE) {
              cleanupRemovedCards(node);
            }
          }
        } else if (m.type === 'attributes' && m.target.nodeType === Node.ELEMENT_NODE) {
          if (isIgnoredFastPathNode(m.target)) continue;
          const card = m.target.closest(COMBINED_CARD_SELECTOR);
          if (card) {
            scheduleCardCheck(card);
          }
        }
      }
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['href', 'show-tabs', 'class'],
    });

    // Handle any card already open at script init
    document.querySelectorAll(COMBINED_CARD_SELECTOR).forEach((card) => scheduleCardCheck(card));
  }

  // =========================================================================
  // Init
  // =========================================================================
  injectStyles();
  if (document.body) {
    startObserver();
  } else {
    window.addEventListener('DOMContentLoaded', startObserver, { once: true });
  }
})();
