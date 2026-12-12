// ==UserScript==
// @name         Twitch Chatter Count
// @namespace    https://github.com/ApexTame
// @version      1.0.1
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

  const format = new Intl.NumberFormat('en-US');
  const streamDescription = 'stream-info-card-component__description';
  const query = createChatterQuery();

  function createChatterQuery() {
    const name = (value) => ({ kind: 'Name', value });
    const selectionSet = (field) => ({ kind: 'SelectionSet', selections: [field] });
    const variable = { kind: 'Variable', name: name('name') };
    const count = { kind: 'Field', name: name('count') };
    const chatters = { kind: 'Field', name: name('chatters'), selectionSet: selectionSet(count) };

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
          selectionSet: selectionSet({
            kind: 'Field',
            name: name('channel'),
            arguments: [{ kind: 'Argument', name: name('name'), value: variable }],
            selectionSet: selectionSet(chatters),
          }),
        },
      ],
    };
  }

  async function getCount(client, name, signal) {
    const { data } = await client.query({
      query,
      variables: { name },
      fetchPolicy: 'no-cache',
      context: { queryDeduplication: false, fetchOptions: { signal } },
    });
    const count = data?.channel?.chatters?.count;
    return Number.isSafeInteger(count) && count >= 0 ? count : null;
  }

  function login(value) {
    return typeof value === 'string' && /^\w{1,25}$/.test(value) ? value.toLowerCase() : '';
  }

  function getChannel() {
    const { hostname, pathname, search } = location;
    if (hostname === 'player.twitch.tv') return login(new URLSearchParams(search).get('channel'));
    if (hostname === 'dashboard.twitch.tv') return login(pathname.match(/^\/u\/(\w+)\/stream-manager(?:\/|$)/i)?.[1]);
    if (!['www.twitch.tv', 'twitch.tv', 'm.twitch.tv'].includes(hostname)) return '';

    const [, page, channel] = pathname.toLowerCase().split('/');
    if (['embed', 'popout', 'moderator'].includes(page)) return login(channel);
    if (!/^\/\w+\/?$/.test(pathname)) return '';
    if (
      /^(browse|clips|directory|downloads|drops|following|friends|inventory|jobs|login|messages|p|payments|search|settings|signup|store|subscriptions|team|turbo|videos|wallet)$/.test(
        page,
      )
    )
      return '';
    return login(page);
  }

  function getReactRoot() {
    const containers = [document.getElementById('root'), document, document.documentElement, document.body, ...document.body.children];
    for (const container of containers) {
      if (!container) continue;
      const key = Object.keys(container).find((key) => key.startsWith('__reactContainer$'));
      const root = (key && container[key]?.stateNode) ?? container._reactRootContainer;
      const current = root?._internalRoot?.current ?? root?.current;
      if (current) return current;
    }
  }

  function addRooms(rooms, props) {
    function add(value) {
      const room = login(value);
      if (room) rooms.add(room);
    }

    for (const member of props.sharedChatDataByChannelID?.values?.() ?? []) {
      if (member?.status === 'ACTIVE') add(member.login);
    }
    for (const guests of [props.guestStarGuests, props.guestList, props.costreamDetails?.topCostreamers]) {
      if (!Array.isArray(guests)) continue;
      for (const guest of guests) add(guest?.user?.login ?? guest?.login);
    }
  }

  function getStream(channel) {
    const rooms = new Set([channel]);
    const targets = new Map();
    const participants = [];
    let client;

    function place(element, { append = false, room, manager = false } = {}) {
      if (!element.isConnected) return;
      const control = element.closest('button, a, [role="button"]');
      targets.set(control ?? element, { append: append && !control, room, manager });
      return true;
    }

    function findTarget(element, props, className) {
      switch (props['data-a-target']) {
        case 'animated-channel-viewers-count':
          return place(element);
        case 'channel-viewers-count':
          if (!element.querySelector('[data-a-target="animated-channel-viewers-count"]')) {
            return place(element, { append: element.localName === 'div' });
          }
          return;
        case 'tw-stat-value':
          if (location.hostname === 'm.twitch.tv' && element.closest('#channel-player')) return place(element);
          return;
      }

      if (props['data-test-selector'] === streamDescription) {
        const viewers = '[data-a-target="channel-viewers-count"], [data-a-target="animated-channel-viewers-count"]';
        if (element.closest(viewers) || element.querySelector(viewers)) return;
        const numeric = Array.from(element.childNodes).some((node) => !node.classList?.contains('tcc-count') && /\d/.test(node.textContent));
        if (numeric) return place(element, { append: true });
      } else if (className.includes('tw-channel-status-indicator')) {
        participants.push(element);
      } else if (className.includes('sunlight-live-indicator') && location.hostname === 'dashboard.twitch.tv') {
        return place(element, { manager: true });
      }
    }

    function visit(fiber, owner, inStream) {
      const props = fiber.memoizedProps;
      const className = typeof props?.className === 'string' ? props.className : '';
      if (props?.role === 'log' || className.includes('chat-scrollable-area__message-container')) return;
      if (!client) {
        const candidate = props?.value?.client ?? props?.client ?? fiber.stateNode?.props?.client;
        if (typeof candidate?.query === 'function') client = candidate;
      }

      const current = login(props?.channelLogin) || owner;
      const scoped = inStream || props?.id === 'live-channel-stream-information' || className.includes('chat-list--default');
      let streamBranch = scoped;
      if (typeof fiber.type === 'string' && fiber.stateNode && props) {
        if (findTarget(fiber.stateNode, props, className)) streamBranch = true;
      }
      for (let child = fiber.child; child; child = child.sibling) {
        if (visit(child, current, scoped)) streamBranch = true;
      }
      const relevant = current ? current === channel : streamBranch;
      if (relevant && (props?.sharedChatDataByChannelID || props?.guestStarGuests || props?.guestList || props?.costreamDetails)) {
        addRooms(rooms, props);
      }
      return streamBranch;
    }

    const root = getReactRoot();
    if (root) visit(root, '', false);

    for (const element of document.querySelectorAll('.ffz-stat[data-key="viewers"] .ffz-stat-text')) place(element);
    if (rooms.size > 1) {
      for (const element of participants) {
        if (!element.closest('.tw-dialog-layer') || element.closest('.online-side-nav-channel-tooltip__body')) continue;
        const row = element.parentElement?.parentElement?.parentElement;
        const link = row?.querySelector('a[href^="/"]');
        const room = login(link?.pathname.split('/')[1]) || login(row?.querySelector('p')?.textContent.trim());
        if (rooms.has(room)) place(element, { room });
      }
    }
    return { client, rooms, targets };
  }

  function createCounter() {
    const counter = document.createElement('span');
    counter.className = 'tcc-count';
    return counter;
  }

  function display(counter, room, readings) {
    const entries = room ? [readings.get(room)] : [...readings.values()];
    let label, title;
    if (entries.every((entry) => entry.count != null)) {
      label = format.format(entries.reduce((sum, entry) => sum + entry.count, 0));
      const scope = room ? ' in ' + room : entries.length > 1 ? ' across participating rooms' : '';
      title = label + ' logged-in chatters' + scope;
    } else if (entries.some((entry) => entry.pending)) {
      label = '…';
      title = 'Loading chatter count';
    } else {
      label = '—';
      title = 'Chatter count unavailable';
    }

    const text = counter.classList.contains('tcc-manager') ? 'CHATTERS: ' + label : '(' + label + ')';
    if (counter.textContent !== text) counter.textContent = text;
    if (counter.title !== title) {
      counter.title = title;
      counter.setAttribute('aria-label', title);
    }
  }

  function start() {
    const counters = new Map();
    const readings = new Map();
    let channel, client, timer;

    function render() {
      if (channel !== getChannel()) return;
      for (const { counter, room } of counters.values()) display(counter, room, readings);
    }

    function request(room, entry) {
      const controller = new AbortController();
      entry.pending = controller;
      const timeout = setTimeout(() => controller.abort(), 10_000);

      function finish(count) {
        if (entry.pending !== controller) return;
        clearTimeout(timeout);
        entry.pending = null;
        entry.count = count;
        if (readings.get(room) === entry) render();
      }

      controller.signal.addEventListener('abort', () => finish(null), { once: true });
      getCount(client, room, controller.signal).then(finish, () => finish(null));
    }

    function mount(targets) {
      for (const [anchor, { counter }] of counters) {
        if (targets.has(anchor)) continue;
        counter.remove();
        counters.delete(anchor);
      }
      for (const [anchor, { append, manager, room }] of targets) {
        const counter = counters.get(anchor)?.counter ?? createCounter();
        counter.classList.toggle('tcc-manager', manager);
        counters.set(anchor, { counter, room });
        if (append) {
          if (counter.parentElement !== anchor) anchor.append(counter);
        } else if (anchor.nextElementSibling !== counter) {
          anchor.after(counter);
        }
      }
    }

    function clear() {
      clearTimeout(timer);
      timer = null;
      channel = null;
      client = null;
      for (const { counter } of counters.values()) counter.remove();
      counters.clear();
      for (const entry of readings.values()) entry.pending?.abort();
      readings.clear();
    }

    function sync() {
      if (document.hidden) return;
      const next = getChannel();
      if (!next) return clear();
      const stream = getStream(next);
      if (!stream.targets.size) return clear();
      if (next !== channel || client !== stream.client) clear();
      channel = next;
      client = stream.client;

      for (const [room, entry] of readings) {
        if (stream.rooms.has(room)) continue;
        readings.delete(room);
        entry.pending?.abort();
      }

      const due = !timer;
      if (due) {
        timer = setTimeout(() => {
          timer = null;
          sync();
        }, 30_000);
      }
      for (const room of stream.rooms) {
        const existing = readings.get(room);
        const entry = existing ?? { count: null, pending: null };
        readings.set(room, entry);
        if (client && !entry.pending && (due || !existing)) request(room, entry);
      }
      mount(stream.targets);
      render();
    }

    const stopWatching = watchReact(sync);
    sync();
    return () => {
      stopWatching();
      clear();
    };
  }

  function watchReact(sync) {
    let timer;
    let stopped = false;
    const cleanup = [];

    function schedule() {
      if (stopped || timer || document.hidden) return;
      timer = setTimeout(() => {
        timer = null;
        sync();
      }, 150);
    }

    function changed({ target, attributeName, oldValue, addedNodes, removedNodes }) {
      if (target.nodeType === Node.TEXT_NODE) {
        return target.parentElement?.closest('[data-test-selector="' + streamDescription + '"]');
      }
      if (attributeName === 'class') {
        const relevant = /tw-dialog-layer|tw-channel-status-indicator|sunlight-live-indicator|ffz-stat|chat-list--default/;
        if (!relevant.test(oldValue) && !relevant.test(target.className)) return false;
      }
      if (target.closest('.tcc-count, [role="log"], .chat-scrollable-area__message-container')) return false;
      if (attributeName || removedNodes.length) return true;
      return Array.from(addedNodes).some((node) => {
        if (node.nodeType === Node.TEXT_NODE) return target.dataset.testSelector === streamDescription;
        return node.nodeType === Node.ELEMENT_NODE && !node.classList.contains('tcc-count');
      });
    }

    const observer = new MutationObserver((records) => {
      if (!timer && records.some(changed)) schedule();
    });
    observer.observe(document.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributeOldValue: true,
      attributeFilter: ['id', 'class', 'data-a-target', 'data-test-selector', 'data-key', 'href'],
    });

    const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
    const previous = hook?.onCommitFiberRoot;
    if (typeof previous === 'function') {
      function onCommit(...args) {
        const result = previous.apply(this, args);
        const changes = observer.takeRecords();
        if (!timer && (!changes.length || changes.some(changed))) schedule();
        return result;
      }
      try {
        hook.onCommitFiberRoot = onCommit;
        cleanup.push(() => {
          if (hook.onCommitFiberRoot === onCommit) hook.onCommitFiberRoot = previous;
        });
      } catch {}
    }

    if (window.navigation) {
      window.navigation.addEventListener('currententrychange', schedule);
      cleanup.push(() => window.navigation.removeEventListener('currententrychange', schedule));
    } else {
      for (const method of ['pushState', 'replaceState']) {
        const original = history[method];
        function navigate(...args) {
          const result = original.apply(this, args);
          schedule();
          return result;
        }
        history[method] = navigate;
        cleanup.push(() => {
          if (history[method] === navigate) history[method] = original;
        });
      }
    }

    window.addEventListener('popstate', schedule);
    document.addEventListener('visibilitychange', schedule);
    return () => {
      stopped = true;
      observer.disconnect();
      clearTimeout(timer);
      window.removeEventListener('popstate', schedule);
      document.removeEventListener('visibilitychange', schedule);
      for (const restore of cleanup) restore();
    };
  }

  const style = document.createElement('style');
  style.textContent = `
    .tcc-count {
      margin-inline-start: 4px;
      color: #ff8280;
      font: inherit;
      font-weight: 600;
      white-space: nowrap;
    }
    .tw-root--theme-light .tcc-count { color: #b4232a }
    .tcc-count.tcc-manager {
      margin-inline-start: 8px;
      padding: 3px;
      border-radius: 4px;
      background: #ff8280;
      color: black;
      font-size: 11px;
    }
    .tw-root--theme-light .tcc-manager { background: #d64a4a; color: white }
  `;
  document.head.append(style);

  let stop = start();
  window.addEventListener('pagehide', () => stop());
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) stop = start();
  });
})();
