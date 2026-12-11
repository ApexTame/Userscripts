// ==UserScript==
// @name         Twitch Chatter Count
// @namespace    https://github.com/ApexTame
// @version      2.0.0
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

  const refreshMs = 30_000;
  const numbers = new Intl.NumberFormat('en-US');
  const animated = '[data-a-target="animated-channel-viewers-count"]';
  const standard = '[data-a-target="channel-viewers-count"]';
  const theater = '[data-test-selector="stream-info-card-component__description"]';
  const mobile = '[data-a-target="tw-stat-value"]';
  const ffz = '.ffz-stat-text';
  const manager = '.sunlight-live-indicator';
  const shared = '.tw-channel-status-indicator';
  const controls = [animated, standard, theater, mobile, ffz, manager, shared].join(',');
  const messages = '[role="log"], .chat-scrollable-area__message-container';

  function login(value) {
    return typeof value === 'string' && /^\w{1,25}$/.test(value) ? value.toLowerCase() : '';
  }

  function currentChannel() {
    const { hostname, pathname, search } = location;
    const [, section, channel, page] = pathname.split('/');
    if (hostname === 'player.twitch.tv') return login(new URLSearchParams(search).get('channel'));
    if (hostname === 'dashboard.twitch.tv') return section === 'u' && page === 'stream-manager' ? login(channel) : '';
    if (!['www.twitch.tv', 'm.twitch.tv', 'twitch.tv'].includes(hostname)) return '';
    if (['moderator', 'embed', 'popout'].includes(section)) return login(channel);
    if (channel || /^(browse|directory|downloads|drops|following|friends|inventory|jobs|login|messages|p|payments|search|settings|signup|store|subscriptions|team|turbo|videos|wallet)$/.test(section)) return '';
    return login(section);
  }

  function readOwners(element, read) {
    const key = Object.keys(element).find(key => key.startsWith('__reactFiber$') || key.startsWith('__reactInternalInstance$'));
    if (!key) return;
    const path = [];
    for (let fiber = element[key]; fiber; fiber = fiber.return) path.push(fiber);
    let current = path.pop()?.stateNode?.current;
    if (!current) return;
    let ownerChannel = '';
    read(current, ownerChannel);
    while (path.length) {
      const expected = path.pop();
      let child = current.child;
      while (child && child !== expected && child !== expected.alternate) child = child.sibling;
      if (!child) return;
      current = child;
      ownerChannel = login(current.memoizedProps?.channelLogin) || ownerChannel;
      read(current, ownerChannel);
    }
    return current;
  }

  function readChannel(channel, hosts) {
    const rooms = new Set([channel]);
    const visited = new Set();
    let client;
    function read(fiber, ownerChannel) {
      if (visited.has(fiber)) return;
      visited.add(fiber);
      const props = fiber.memoizedProps;
      if (!props) return;
      const provider = props.value?.client ?? props.client ?? fiber.stateNode?.props?.client;
      if (!client && typeof provider?.query === 'function') client = provider;
      if (ownerChannel && ownerChannel !== channel) return;
      for (const member of props.sharedChatDataByChannelID?.values?.() ?? []) {
        if (member.status === 'ACTIVE' && login(member.login)) rooms.add(login(member.login));
      }
      for (const list of [props.guestStarGuests, props.guestList, props.costreamDetails?.topCostreamers]) {
        if (!Array.isArray(list)) continue;
        for (const guest of list) {
          const room = login(guest?.user?.login ?? guest?.login);
          if (room) rooms.add(room);
        }
      }
    }

    for (const host of hosts) {
      for (let element = host; element; element = element.parentElement) {
        if (readOwners(element, read)) break;
      }
    }
    for (const scope of document.querySelectorAll('#live-channel-stream-information, .chat-list--default')) {
      let scopeChannel = '';
      const root = readOwners(scope, (fiber, ownerChannel) => {
        scopeChannel = ownerChannel;
        read(fiber, ownerChannel);
      });
      const pending = [[root, scopeChannel]];
      while (pending.length) {
        const [fiber, ownerChannel] = pending.pop();
        if (!fiber || fiber.memoizedProps?.role === 'log' || fiber.stateNode?.classList?.contains('chat-scrollable-area__message-container')) continue;
        const activeChannel = login(fiber.memoizedProps?.channelLogin) || ownerChannel;
        read(fiber, activeChannel);
        for (let child = fiber.child; child; child = child.sibling) pending.push([child, activeChannel]);
      }
    }
    if (!client) {
      const app = document.querySelector('#root > :first-child');
      if (app) readOwners(app, read);
    }
    return { client, rooms };
  }

  function counterPosition(host, rooms) {
    let room = '';
    let append = false;
    let dashboard = false;
    if (host.matches(standard)) {
      if (host.querySelector(animated)) return;
      append = host.localName === 'div';
    } else if (host.matches(theater)) {
      if (host.closest(standard) || host.querySelector(standard + ',' + animated) || !/\d/.test(host.textContent)) return;
      append = true;
    } else if (host.matches(shared)) {
      if (rooms.size < 2 || !host.closest('.tw-dialog-layer') || host.closest('.online-side-nav-channel-tooltip__body')) return;
      const row = host.parentElement?.parentElement?.parentElement;
      room = login(row?.querySelector('a[href^="/"]')?.pathname.split('/')[1]) || login(row?.querySelector('p')?.textContent.trim());
      if (!rooms.has(room)) return;
    } else if (host.matches(manager)) {
      if (location.hostname !== 'dashboard.twitch.tv') return;
      dashboard = true;
    } else if (host.matches(mobile)) {
      if (location.hostname !== 'm.twitch.tv' || !host.closest('#channel-player')) return;
    } else if (host.matches(ffz) && !host.closest('.ffz-stat[data-key="viewers"]')) return;
    const control = host.closest('button, a, [role="button"]');
    return { anchor: control ?? host, append: append && !control, room, dashboard };
  }

  function countDocument() {
    const name = value => ({ kind: 'Name', value });
    const variable = { kind: 'Variable', name: name('name') };
    const select = (...selections) => ({ kind: 'SelectionSet', selections });
    const count = { kind: 'Field', name: name('count') };
    const chatters = { kind: 'Field', name: name('chatters'), selectionSet: select(count) };
    const channel = {
      kind: 'Field', name: name('channel'), selectionSet: select(chatters),
      arguments: [{ kind: 'Argument', name: name('name'), value: variable }],
    };
    return {
      kind: 'Document',
      definitions: [{
        kind: 'OperationDefinition', operation: 'query', name: name('GetChannelChattersCount'), selectionSet: select(channel),
        variableDefinitions: [{ kind: 'VariableDefinition', variable, type: { kind: 'NonNullType', type: { kind: 'NamedType', name: name('String') } } }],
      }],
    };
  }

  const query = countDocument();

  function start() {
    const hosts = new Set();
    const badges = new Map();
    const readings = new Map();
    let channel, client, clock, redraw;
    let stopped = false;

    function discover(node) {
      if (node.matches?.(controls)) hosts.add(node);
      for (const element of node.querySelectorAll(controls)) hosts.add(element);
    }

    function paint() {
      let total = 0;
      const refreshing = [...readings.values()].some(entry => entry.request);
      for (const entry of readings.values()) {
        if (entry.count == null) {
          total = null;
          break;
        }
        total += entry.count;
      }
      for (const { button, room, dashboard } of badges.values()) {
        const value = room ? readings.get(room)?.count : total;
        const loading = room ? readings.get(room)?.request : refreshing;
        const label = value == null ? (loading ? '…' : '—') : numbers.format(value);
        const text = dashboard ? 'CHATTERS: ' + label : '(' + label + ')';
        const title = value == null
          ? (loading ? 'Loading chatter count' : 'Chatter count unavailable. Click to retry.')
          : label + ' logged-in chatters' + (room ? ' in ' + room : readings.size > 1 ? ' across participating rooms' : '') + '. Click to refresh.';
        if (button.textContent !== text) button.textContent = text;
        if (button.title !== title) {
          button.title = title;
          button.setAttribute('aria-label', title);
        }
      }
    }

    async function fetchCount(room, entry) {
      const controller = new AbortController();
      entry.request = controller;
      const timeout = setTimeout(() => controller.abort(), 10_000);
      controller.signal.addEventListener('abort', () => {
        clearTimeout(timeout);
        entry.request = null;
        entry.count = null;
        if (!stopped && readings.get(room) === entry) paint();
      }, { once: true });
      try {
        const result = await client.query({
          query,
          variables: { name: room },
          fetchPolicy: 'no-cache',
          context: { fetchOptions: { signal: controller.signal } },
        });
        const value = result.data?.channel?.chatters?.count;
        if (!controller.signal.aborted) entry.count = Number.isSafeInteger(value) && value >= 0 ? value : null;
      } catch {
        if (!controller.signal.aborted) entry.count = null;
      } finally {
        clearTimeout(timeout);
        if (entry.request === controller) entry.request = null;
        if (!controller.signal.aborted && currentChannel() === channel && readings.get(room) === entry) paint();
      }
    }

    function sync(force = false) {
      clearTimeout(clock);
      if (stopped || document.hidden) return;
      for (const host of hosts) if (!host.isConnected || !host.matches(controls)) hosts.delete(host);
      const next = currentChannel();
      const context = next && hosts.size ? readChannel(next, hosts) : { rooms: new Set(), client: null };
      const mounted = new Set();
      for (const host of next ? hosts : []) {
        const position = counterPosition(host, context.rooms);
        if (!position || mounted.has(position.anchor)) continue;
        const { anchor, append, dashboard } = position;
        mounted.add(anchor);
        let button = badges.get(anchor)?.button;
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'tcc-count';
          button.onclick = event => { event.stopPropagation(); sync(true); };
        }
        button.classList.toggle('tcc-manager', dashboard);
        badges.set(anchor, { ...position, button });
        if (append) {
          if (button.parentElement !== anchor) anchor.append(button);
        } else if (anchor.nextElementSibling !== button) anchor.after(button);
      }
      for (const [anchor, { button }] of badges) {
        if (mounted.has(anchor)) continue;
        button.remove();
        badges.delete(anchor);
      }
      for (const [room, entry] of readings) {
        if (mounted.size && next === channel && context.client === client && context.rooms.has(room)) continue;
        readings.delete(room);
        entry.request?.abort();
      }
      channel = next;
      client = context.client;
      if (!mounted.size) return;
      let nextPoll = Date.now() + refreshMs;
      for (const room of context.rooms) {
        const entry = readings.get(room) ?? { count: null, due: 0, request: null };
        readings.set(room, entry);
        if (client && !entry.request && (force || Date.now() >= entry.due)) {
          entry.due = Date.now() + refreshMs;
          void fetchCount(room, entry);
        }
        if (client) nextPoll = Math.min(nextPoll, entry.due);
      }
      paint();
      clock = setTimeout(sync, Math.max(1, nextPoll - Date.now()));
    }

    function schedule() {
      if (stopped || document.hidden || redraw) return;
      redraw = setTimeout(() => { redraw = 0; sync(); }, 150);
    }

    const observer = new MutationObserver(records => {
      for (const record of records) {
        if (record.target.closest?.('.tcc-count, ' + messages)) continue;
        if (record.type === 'attributes') {
          if (record.target.matches(controls)) hosts.add(record.target);
        } else {
          for (const node of record.addedNodes) {
            if (node.nodeType === 1 && !node.classList.contains('tcc-count')) discover(node);
          }
        }
        schedule();
      }
    });
    discover(document);
    observer.observe(document, { subtree: true, childList: true, attributes: true,
      attributeFilter: ['id', 'class', 'href', 'data-key', 'data-a-target', 'data-test-selector'] });
    const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const previous = hook?.onCommitFiberRoot;
    function committed(...args) {
      const result = previous?.apply(this, args);
      if (hosts.size) schedule();
      return result;
    }
    if (hook) { try { hook.onCommitFiberRoot = committed; } catch {} }
    window.navigation?.addEventListener('currententrychange', schedule);
    const restoreHistory = [];
    if (!window.navigation) {
      for (const method of ['pushState', 'replaceState']) {
        const original = history[method];
        function navigate(...args) {
          const result = original.apply(this, args);
          schedule();
          return result;
        }
        history[method] = navigate;
        restoreHistory.push(() => {
          if (history[method] === navigate) history[method] = original;
        });
      }
    }
    window.addEventListener('popstate', schedule);
    document.addEventListener('visibilitychange', schedule);
    sync();
    return () => {
      stopped = true;
      observer.disconnect();
      clearTimeout(clock);
      clearTimeout(redraw);
      window.navigation?.removeEventListener('currententrychange', schedule);
      for (const restore of restoreHistory) restore();
      window.removeEventListener('popstate', schedule);
      document.removeEventListener('visibilitychange', schedule);
      if (hook?.onCommitFiberRoot === committed) hook.onCommitFiberRoot = previous;
      for (const entry of readings.values()) entry.request?.abort();
      for (const { button } of badges.values()) button.remove();
    };
  }

  const style = document.createElement('style');
  style.textContent = [
    '.tcc-count { margin-inline-start:4px; padding:0; border:0; background:transparent; font:inherit; font-weight:600; color:#ff8280; white-space:nowrap; cursor:pointer }',
    '.tcc-count:hover { opacity:.75 }',
    '.tw-root--theme-light .tcc-count { color:#b4232a }',
    '.tcc-count.tcc-manager { margin-inline-start:8px; padding:3px; border-radius:4px; background:#ff8280; color:black; font-size:11px }',
    '.tw-root--theme-light .tcc-manager { background:#d64a4a; color:white }',
  ].join('\n');
  document.head.append(style);
  let stop = start();
  window.addEventListener('pagehide', () => stop());
  window.addEventListener('pageshow', event => { if (event.persisted) stop = start(); });
})();
