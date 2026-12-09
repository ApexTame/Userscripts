// ==UserScript==
// @name         Twitch Chatter Count
// @namespace    https://github.com/ApexTame
// @version      1.0.2
// @description  Shows how many logged-in users are connected to chat.
// @author       ApexTame
// @match        *://*.twitch.tv/*
// @icon         https://static.twitchcdn.net/assets/favicon-32-e29e246c157142c94346.png
// @updateURL    https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchChatterCount/TwitchChatterCount.user.js
// @downloadURL  https://raw.githubusercontent.com/ApexTame/Userscripts/main/TwitchChatterCount/TwitchChatterCount.user.js
// @grant        none
// @sandbox      raw
// @inject-into  page
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const REFRESH_MS = 30000;
  const CHATTERS_QUERY = createChattersQuery();
  const countFormatter = new Intl.NumberFormat('en-US');

  function channelLogin(value) {
    return typeof value === 'string' && /^\w{1,25}$/.test(value) ? value.toLowerCase() : '';
  }

  function getTwitchChannel() {
    const { hostname, pathname, search } = location;
    const [, first, second, third] = pathname.split('/');
    if (hostname === 'player.twitch.tv') return channelLogin(new URLSearchParams(search).get('channel'));
    if (hostname === 'dashboard.twitch.tv') return first === 'u' && third === 'stream-manager' ? channelLogin(second) : '';
    if (!['www.twitch.tv', 'twitch.tv', 'm.twitch.tv'].includes(hostname)) return '';
    if (['moderator', 'popout', 'embed'].includes(first)) return channelLogin(second);
    if (
      second ||
      /^(browse|directory|downloads|drops|following|friends|inventory|jobs|login|messages|p|payments|search|settings|signup|store|subscriptions|team|turbo|videos|wallet)$/.test(
        first,
      )
    )
      return '';
    return channelLogin(first);
  }

  function createChattersQuery() {
    const name = (value) => ({ kind: 'Name', value });
    function field(value, child) {
      const node = { kind: 'Field', name: name(value) };
      if (child) node.selectionSet = { kind: 'SelectionSet', selections: [child] };
      return node;
    }
    const variable = { kind: 'Variable', name: name('name') };
    const channel = field('channel', field('chatters', field('count')));
    channel.arguments = [{ kind: 'Argument', name: name('name'), value: variable }];
    return {
      kind: 'Document',
      definitions: [
        {
          kind: 'OperationDefinition',
          operation: 'query',
          name: name('GetChannelChattersCount'),
          variableDefinitions: [
            {
              kind: 'VariableDefinition',
              variable,
              type: { kind: 'NonNullType', type: { kind: 'NamedType', name: name('String') } },
            },
          ],
          selectionSet: { kind: 'SelectionSet', selections: [channel] },
        },
      ],
    };
  }

  function getReactRoot() {
    const candidates = [document.querySelector('#root'), document, document.documentElement, document.body, ...document.body.children];
    for (const node of candidates) {
      if (!node) continue;
      const key = Object.keys(node).find((key) => key.startsWith('__reactContainer$') || key === '_reactRootContainer');
      const root = node[key];
      const current = root?.stateNode?.current ?? root?._internalRoot?.current ?? root?.current;
      if (current) return current;
    }
    return null;
  }

  function visitReactFibers(root, visit) {
    const pending = root ? [root] : [];
    while (pending.length) {
      const fiber = pending.pop();
      visit(fiber);
      for (let child = fiber.child; child; child = child.sibling) pending.push(child);
    }
  }

  function watchReactComponents(sync) {
    let active = true;
    let timer = 0;
    function schedule() {
      if (!active || timer || document.hidden) return;
      timer = window.setTimeout(() => {
        timer = 0;
        if (!document.hidden) sync();
      }, 250);
    }

    const observer = new MutationObserver((records) => {
      for (const { target, addedNodes, removedNodes, type } of records) {
        const element = target.nodeType === 1 ? target : target.parentElement;
        if (element?.closest('.tcc-count, [role="log"], .chat-scrollable-area__message-container')) continue;
        if (
          type === 'childList' &&
          addedNodes.length &&
          !removedNodes.length &&
          [...addedNodes].every((node) => node.classList?.contains('tcc-count'))
        )
          continue;
        schedule();
        return;
      }
    });
    observer.observe(document, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['data-a-target', 'data-test-selector', 'data-key', 'id', 'href', 'class'],
    });

    const devtools = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const originalCommit = devtools?.onCommitFiberRoot;
    function onCommit(renderer, root, ...args) {
      const result = originalCommit?.call(this, renderer, root, ...args);
      if (active && root?.current === getReactRoot()) schedule();
      return result;
    }
    if (devtools) {
      try {
        devtools.onCommitFiberRoot = onCommit;
      } catch {}
    }
    const historyMethods = [];
    if (window.navigation) {
      window.navigation.addEventListener('currententrychange', schedule);
    } else {
      for (const method of ['pushState', 'replaceState']) {
        const original = history[method];
        function navigate(...args) {
          const result = original.apply(this, args);
          schedule();
          return result;
        }
        history[method] = navigate;
        historyMethods.push(() => {
          if (history[method] === navigate) history[method] = original;
        });
      }
    }
    window.addEventListener('popstate', schedule);
    document.addEventListener('visibilitychange', schedule);
    sync();
    return () => {
      active = false;
      clearTimeout(timer);
      observer.disconnect();
      window.navigation?.removeEventListener('currententrychange', schedule);
      historyMethods.forEach((restore) => restore());
      window.removeEventListener('popstate', schedule);
      document.removeEventListener('visibilitychange', schedule);
      if (devtools?.onCommitFiberRoot === onCommit) devtools.onCommitFiberRoot = originalCommit;
    };
  }

  function belongsToChannel(fiber, channel) {
    for (let owner = fiber; owner; owner = owner.return) {
      const props = owner.memoizedProps;
      if (props?.channelLogin) return channelLogin(props.channelLogin) === channel;
      if (props?.id === 'live-channel-stream-information' || owner.stateNode?.classList?.contains('chat-list--default')) return true;
    }
    return false;
  }

  function collectRooms(props, rooms) {
    function add(login) {
      const room = channelLogin(login);
      if (room) rooms.add(room);
    }
    for (const participant of props.sharedChatDataByChannelID?.values?.() ?? []) {
      if (participant.status === 'ACTIVE') add(participant.login);
    }
    for (const guests of [props.guestStarGuests, props.guestList, props.costreamDetails?.topCostreamers]) {
      if (Array.isArray(guests)) {
        for (const guest of guests) add(guest?.user?.login ?? guest?.login);
      }
    }
  }

  function getViewerTarget(fiber, props) {
    const host = fiber.stateNode;
    const target = props['data-a-target'];
    const classes = typeof props.className === 'string' ? props.className : '';
    let room = '';
    let manager = false;
    let inside = false;
    if (target === 'channel-viewers-count') {
      if (host.querySelector('[data-a-target="animated-channel-viewers-count"]')) return null;
      inside = fiber.type === 'div';
    } else if (props['data-test-selector'] === 'stream-info-card-component__description') {
      if (
        !/\d/.test(host.textContent) ||
        host.querySelector('[data-a-target$="channel-viewers-count"]') ||
        host.closest('[data-a-target="channel-viewers-count"]')
      )
        return null;
      inside = true;
    } else if (classes.includes('sunlight-live-indicator') && location.hostname === 'dashboard.twitch.tv') {
      manager = true;
    } else if (classes.includes('tw-channel-status-indicator') && host.closest('.tw-dialog-layer')) {
      if (host.closest('.online-side-nav-channel-tooltip__body')) return null;
      const row = host.parentElement?.parentElement?.parentElement;
      room = channelLogin(row?.querySelector('a[href^="/"]')?.pathname.split('/')[1]) || channelLogin(row?.querySelector('p')?.textContent.trim());
      if (!room) return null;
    } else if (target === 'tw-stat-value') {
      if (location.hostname !== 'm.twitch.tv' || !host.closest('#channel-player')) return null;
    } else if (target !== 'animated-channel-viewers-count') {
      return null;
    }
    if (!host.isConnected) return null;
    const interactive = host.closest('button, a, [role="button"]');
    return { anchor: interactive ?? host, inside: inside && !interactive, manager, room };
  }

  function readTwitchStream(channel) {
    const rooms = new Set([channel]);
    const targets = new Map();
    let client = null;
    visitReactFibers(getReactRoot(), (fiber) => {
      const props = fiber.memoizedProps;
      if (!props) return;
      if (typeof fiber.type !== 'string') {
        const candidate = props.value?.client ?? props.client ?? fiber.stateNode?.props?.client;
        if (!client && typeof candidate?.query === 'function') client = candidate;
        if (props.sharedChatDataByChannelID || props.guestStarGuests || props.guestList || props.costreamDetails) {
          if (belongsToChannel(fiber, channel)) collectRooms(props, rooms);
        }
      } else if (fiber.stateNode instanceof HTMLElement) {
        const target = getViewerTarget(fiber, props);
        if (target) targets.set(target.anchor, target);
      }
    });
    for (const element of document.querySelectorAll('.ffz-stat[data-key="viewers"] .ffz-stat-text')) {
      const anchor = element.closest('button, a, [role="button"]') ?? element;
      targets.set(anchor, { anchor, inside: false, manager: false, room: '' });
    }
    for (const [anchor, { room }] of targets) {
      if (room && (rooms.size < 2 || !rooms.has(room))) targets.delete(anchor);
    }
    return { channel, client, rooms: [...rooms].sort(), targets };
  }

  function startChatterCount() {
    const badges = new Map();
    const counts = new Map();
    let stream;
    let request;
    let nextRefresh = 0;
    let refreshTimer = 0;

    function render() {
      const values = stream?.rooms.map((room) => counts.get(room)) ?? [];
      const total = values.every(Number.isSafeInteger) ? values.reduce((sum, count) => sum + count, 0) : null;
      for (const [anchor, { button, inside, manager, room }] of badges) {
        const count = room ? counts.get(room) : total;
        const available = Number.isSafeInteger(count);
        const label = available ? countFormatter.format(count) : request ? '…' : '—';
        const text = manager ? 'CHATTERS: ' + label : '(' + label + ')';
        const title = available
          ? label + ' logged-in chatters' + (room ? ' in ' + room : values.length > 1 ? ' across participating rooms' : '') + '. Click to refresh.'
          : request
            ? 'Loading chatter count'
            : 'Chatter count unavailable. Click to retry.';
        if (button.textContent !== text) button.textContent = text;
        if (button.title !== title) {
          button.title = title;
          button.setAttribute('aria-label', title);
        }
        if (inside) {
          if (button.parentElement !== anchor) anchor.append(button);
        } else if (anchor.nextElementSibling !== button) anchor.after(button);
      }
    }

    async function refresh() {
      if (!stream?.client || !badges.size || request || document.hidden) return;
      const { channel, client, rooms } = stream;
      const controller = new AbortController();
      request = controller;
      nextRefresh = Date.now() + REFRESH_MS;
      function finish() {
        if (request !== controller) return;
        request = null;
        render();
      }
      const timeout = setTimeout(() => {
        controller.abort();
        if (request === controller) counts.clear();
        finish();
      }, 10000);
      render();
      try {
        const results = await Promise.allSettled(
          rooms.map(async (name) => {
            const result = await client.query({
              query: CHATTERS_QUERY,
              variables: { name },
              fetchPolicy: 'no-cache',
              context: { fetchOptions: { signal: controller.signal } },
            });
            return result.data?.channel?.chatters?.count;
          }),
        );
        if (controller.signal.aborted || getTwitchChannel() !== channel) return;
        counts.clear();
        results.forEach(({ value }, index) => {
          if (Number.isSafeInteger(value) && value >= 0) counts.set(rooms[index], value);
        });
      } finally {
        clearTimeout(timeout);
        finish();
      }
    }

    function synchronize(force = false) {
      clearTimeout(refreshTimer);
      const channel = getTwitchChannel();
      const next = channel ? readTwitchStream(channel) : null;
      if (
        next?.channel !== stream?.channel ||
        next?.client !== stream?.client ||
        next?.rooms.join(',') !== stream?.rooms.join(',') ||
        !next?.targets.size
      ) {
        request?.abort();
        request = null;
        counts.clear();
        nextRefresh = 0;
      }
      stream = next;
      for (const [anchor, { button }] of badges) {
        if (!next?.targets.has(anchor)) {
          button.remove();
          badges.delete(anchor);
        }
      }
      if (!next?.targets.size) return;
      for (const [anchor, target] of next.targets) {
        let button = badges.get(anchor)?.button;
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'tcc-count';
          button.onclick = (event) => {
            event.stopPropagation();
            synchronize(true);
          };
        }
        button.classList.toggle('tcc-manager', target.manager);
        badges.set(anchor, { ...target, button });
      }
      if (!document.hidden && (force || Date.now() >= nextRefresh)) void refresh();
      render();
      if (!document.hidden) refreshTimer = setTimeout(synchronize, nextRefresh ? Math.max(1, nextRefresh - Date.now()) : REFRESH_MS);
    }

    const stopWatcher = watchReactComponents(synchronize);
    return () => {
      stopWatcher();
      clearTimeout(refreshTimer);
      request?.abort();
      request = null;
      for (const { button } of badges.values()) button.remove();
      badges.clear();
    };
  }

  function ensureStyles() {
    if (document.getElementById('tcc-styles')) return;
    const style = document.createElement('style');
    style.id = 'tcc-styles';
    style.textContent = `
      .tcc-count {
        padding: 0;
        border: 0;
        background: transparent;
        margin-inline-start: 4px;
        color: #ff8280;
        font: inherit;
        font-weight: 600;
        white-space: nowrap;
        cursor: pointer;
      }
      .tcc-count:hover { opacity: .75; }
      .tw-root--theme-light .tcc-count { color: #b4232a; }
      .tcc-count.tcc-manager {
        background: #ff8280;
        color: black;
        font-size: 11px;
        padding: 3px;
        border-radius: 4px;
        margin-inline-start: 8px;
      }
      .tw-root--theme-light .tcc-manager { background: #d64a4a; color: white; }
    `;
    document.head.append(style);
  }

  ensureStyles();
  let stop = startChatterCount();
  window.addEventListener('pagehide', () => {
    stop();
  });
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) stop = startChatterCount();
  });
})();
