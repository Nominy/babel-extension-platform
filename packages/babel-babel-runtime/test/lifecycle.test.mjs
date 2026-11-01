import test from 'node:test';
import assert from 'node:assert/strict';
import { createPageBridge, registerDomLifecycle } from '../src/index.mjs';

test('registerDomLifecycle ensures immediately and on observed DOM churn', () => {
  const calls = [];
  const observer = class {
    constructor(callback) {
      this.callback = callback;
      calls.push('constructed');
    }

    observe(root, options) {
      calls.push(['observe', root.id, options.childList, options.subtree]);
      this.callback();
    }

    disconnect() {
      calls.push('disconnect');
    }
  };

  const originalObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = observer;

  try {
    const dispose = registerDomLifecycle(() => calls.push('ensure'), {
      root: { id: 'root' }
    });
    dispose();
  } finally {
    globalThis.MutationObserver = originalObserver;
  }

  assert.deepEqual(calls, [
    'constructed',
    ['observe', 'root', true, true],
    'ensure',
    'ensure',
    'disconnect'
  ]);
});

test('registerDomLifecycle disconnects its observer when the first mount throws', () => {
  const calls = [];
  let observerCallback = null;
  const observer = class {
    constructor(callback) {
      observerCallback = callback;
    }

    observe() {
      calls.push('observe');
    }

    disconnect() {
      calls.push('disconnect');
      observerCallback = null;
    }
  };

  const originalObserver = globalThis.MutationObserver;
  globalThis.MutationObserver = observer;
  const failure = new Error('mount failed');

  try {
    assert.throws(() => registerDomLifecycle(() => {
      calls.push('ensure');
      throw failure;
    }, { root: { id: 'root' } }), (error) => error === failure);
  } finally {
    globalThis.MutationObserver = originalObserver;
  }

  // The caller never received a dispose handle, so no observer may stay live.
  assert.deepEqual(calls, ['observe', 'ensure', 'disconnect']);
  assert.equal(observerCallback, null);
});

test('createPageBridge.post keeps envelope fields authoritative over payload keys', () => {
  const posted = [];
  const originalWindow = globalThis.window;
  globalThis.window = { postMessage: (message, origin) => posted.push([message, origin]) };

  try {
    const bridge = createPageBridge({ commandSource: 'command', eventSource: 'event', injectScriptPath: 'x.js' });
    bridge.post('fetch', { reviewActionId: 'r1', source: 'event', type: 'hijack' });
  } finally {
    if (originalWindow === undefined) delete globalThis.window;
    else globalThis.window = originalWindow;
  }

  assert.deepEqual(posted, [[{ reviewActionId: 'r1', source: 'command', type: 'fetch' }, '*']]);
});
