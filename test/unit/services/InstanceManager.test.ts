/**
 * Unit tests for InstanceManager service
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';

const coreMock = vi.hoisted(() => ({ clients: [] as any[], options: [] as any[] }));

// Mock miaw-core so createInstance does not spin up a real WhatsApp client
vi.mock('miaw-core', () => {
  class MiawClient {
    getRuntimeOptions = vi.fn(() => ({ messageRetentionDays: 90 }));
    handlers = new Map<string, (...args: any[]) => void>();
    on = vi.fn((event: string, handler: (...args: any[]) => void) => {
      this.handlers.set(event, handler);
      return this;
    });
    removeAllListeners = vi.fn();
    disconnect = vi.fn();
    dispose = vi.fn().mockResolvedValue(undefined);
    connect = vi.fn().mockResolvedValue(undefined);
    options: any;
    constructor(opts: unknown) {
      this.options = opts;
      coreMock.clients.push(this);
      coreMock.options.push(opts);
    }
    emitTest(event: string, ...args: any[]) {
      this.handlers.get(event)?.(...args);
    }
  }
  return {
    MiawClient,
    validateProxyConfig: (proxy: string | { url: string }) => {
      const raw = typeof proxy === 'string' ? proxy : proxy.url;
      return /^(https?|socks|socks4|socks4a|socks5|socks5h):\/\//.test(raw);
    },
    maskProxyUrl: (proxy: string | { url: string; password?: string }) => {
      const raw = typeof proxy === 'string' ? proxy : proxy.url;
      const url = new URL(raw);
      if (typeof proxy !== 'string' && proxy.password) url.password = proxy.password;
      if (url.password) url.password = '****';
      return url.toString();
    },
  };
});

import { InstanceManager } from '../../../src/services/InstanceManager';

describe('InstanceManager.updateWebhook', () => {
  let manager: InstanceManager;

  beforeEach(() => {
    manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
  });

  it('updates webhookUrl and recomputes webhookEnabled', async () => {
    await manager.createInstance({ instanceId: 'bot' });

    const state = manager.updateWebhook('bot', {
      webhookUrl: 'https://example.test/hook',
    });

    expect(state.webhookUrl).toBe('https://example.test/hook');
    expect(state.webhookEnabled).toBe(true);
  });

  it('updates webhookEvents without touching webhookUrl', async () => {
    await manager.createInstance({
      instanceId: 'bot',
      webhookUrl: 'https://example.test/hook',
    });

    const state = manager.updateWebhook('bot', {
      webhookEvents: ['message', 'qr'],
    });

    expect(state.webhookEvents).toEqual(['message', 'qr']);
    expect(state.webhookUrl).toBe('https://example.test/hook');
    expect(state.webhookEnabled).toBe(true);
  });

  it('clears the webhook when webhookUrl is null', async () => {
    await manager.createInstance({
      instanceId: 'bot',
      webhookUrl: 'https://example.test/hook',
    });

    const state = manager.updateWebhook('bot', { webhookUrl: null });

    expect(state.webhookUrl).toBeUndefined();
    expect(state.webhookEnabled).toBe(false);
  });

  it('leaves fields unchanged when not provided', async () => {
    await manager.createInstance({
      instanceId: 'bot',
      webhookUrl: 'https://example.test/hook',
      webhookEvents: ['message'],
    });

    const state = manager.updateWebhook('bot', {});

    expect(state.webhookUrl).toBe('https://example.test/hook');
    expect(state.webhookEvents).toEqual(['message']);
  });

  it('throws when the instance does not exist', () => {
    expect(() => manager.updateWebhook('missing', { webhookUrl: 'https://x.test' })).toThrow(
      'not found',
    );
  });
});

describe('InstanceManager QR caching (C4/C5)', () => {
  const handlerFor = (client: unknown, event: string) => {
    const on = (client as { on: { mock: { calls: [string, (arg?: unknown) => void][] } } }).on;
    const call = on.mock.calls.find(([e]) => e === event);
    if (!call) throw new Error(`no handler for ${event}`);
    return call[1];
  };

  it('caches lastQr on the qr event and clears it on connect', async () => {
    const manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
    await manager.createInstance({ instanceId: 'bot' });
    const client = manager.getClient('bot');

    handlerFor(client, 'qr')('QR-STRING');
    expect(manager.getInstance('bot')?.lastQr).toBe('QR-STRING');
    expect(manager.getInstance('bot')?.status).toBe('qr_required');

    handlerFor(client, 'connection')('connected');
    expect(manager.getInstance('bot')?.lastQr).toBeUndefined();
    expect(manager.getInstance('bot')?.status).toBe('connected');
  });

  it('caches the pairing code the same way, since it expires too', async () => {
    const manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
    await manager.createInstance({ instanceId: 'bot' });
    const client = manager.getClient('bot');

    handlerFor(client, 'pairing_code')('ABCD-1234');
    expect(manager.getInstance('bot')?.lastPairingCode).toBe('ABCD-1234');
    expect(manager.getInstance('bot')?.status).toBe('qr_required');

    // Pairing clears both challenges: a stale code is worse than none.
    handlerFor(client, 'connection')('connected');
    expect(manager.getInstance('bot')?.lastPairingCode).toBeUndefined();
  });

  it('drops the pairing code when the connection that issued it ends', async () => {
    const manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
    await manager.createInstance({ instanceId: 'bot' });
    const client = manager.getClient('bot');

    handlerFor(client, 'pairing_code')('ABCD-1234');
    // miaw-core#24: an expired code ends in `disconnected`; the code died with
    // its socket, so GET …/authentication/pairing-code must not serve it.
    handlerFor(client, 'connection')('disconnected');
    expect(manager.getInstance('bot')?.lastPairingCode).toBeUndefined();
  });

  it('drops the QR when the connection that issued it ends', async () => {
    const manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
    await manager.createInstance({ instanceId: 'bot' });
    const client = manager.getClient('bot');

    handlerFor(client, 'qr')('qr-payload');
    // A QR ref is bound to its socket like a pairing code; once the client
    // stops, GET …/qr must not serve one nobody can scan.
    handlerFor(client, 'connection')('disconnected');
    expect(manager.getInstance('bot')?.lastQr).toBeUndefined();
  });
});

describe('InstanceManager proxy resolution', () => {
  let manager: InstanceManager;

  beforeEach(() => {
    coreMock.clients.length = 0;
    coreMock.options.length = 0;
    manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
  });

  it('rebuilds a disconnected client with a replacement proxy', async () => {
    await manager.createInstance({
      instanceId: 'bot',
      webhookUrl: 'https://example.test/hook',
      clientOptions: { debug: true, autoReconnect: false },
    });

    const result = await manager.replaceProxy('bot', 'http://region:secret@proxy.test:8080');

    expect(coreMock.clients).toHaveLength(2);
    expect(coreMock.clients[0].removeAllListeners).toHaveBeenCalledOnce();
    // Disposed, not only disconnected: its message store and retention timer go with it.
    expect(coreMock.clients[0].dispose).toHaveBeenCalledOnce();
    expect(coreMock.clients[1].disconnect).not.toHaveBeenCalled();
    expect(coreMock.options[1]).toMatchObject({
      instanceId: 'bot',
      sessionPath: './sessions',
      debug: true,
      autoReconnect: false,
      proxy: 'http://region:secret@proxy.test:8080',
    });
    expect(result).toMatchObject({
      source: 'explicit',
      protocol: 'http',
      downloadProxied: true,
    });
    expect(JSON.stringify(result)).not.toContain('secret');
    expect(manager.getInstance('bot')?.webhookUrl).toBe('https://example.test/hook');
  });

  it.each(['connected', 'connecting', 'reconnecting', 'qr_required'])(
    'rejects proxy replacement while the instance is %s',
    async (status) => {
      await manager.createInstance({ instanceId: 'bot' });
      coreMock.clients[0].emitTest('connection', status);

      await expect(manager.replaceProxy('bot', 'http://proxy.test:8080')).rejects.toThrow(
        'must be disconnected',
      );
      expect(coreMock.clients).toHaveLength(1);
    },
  );

  it('uses the pool by default, supports an override, and returns to the pool', async () => {
    const pooledProxy = { url: 'socks5h://pool.test:1080', label: 'pool' };
    const select = vi.fn(() => pooledProxy);
    const pooledManager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
      proxyPool: { select } as any,
    });

    await pooledManager.createInstance({ instanceId: 'bot' });
    expect(coreMock.options[0]).toMatchObject({ proxy: pooledProxy });
    expect(pooledManager.getProxy('bot').source).toBe('pool');

    await pooledManager.replaceProxy('bot', 'http://override.test:8080');
    expect(pooledManager.getProxy('bot').source).toBe('explicit');

    const restored = await pooledManager.replaceProxy('bot');
    expect(restored).toMatchObject({
      source: 'pool',
      protocol: 'socks5h',
      downloadProxied: false,
    });
    expect(select).toHaveBeenCalledWith('bot');
  });
});

describe('InstanceManager.dispose', () => {
  let manager: InstanceManager;

  beforeEach(() => {
    coreMock.clients.length = 0;
    manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
  });

  it('disposes every managed client exactly once regardless of connection state', async () => {
    const statuses = ['connected', 'connecting', 'reconnecting', 'qr_required', 'disconnected'];

    for (const [index, status] of statuses.entries()) {
      await manager.createInstance({ instanceId: `bot-${index}` });
      if (status === 'qr_required') {
        coreMock.clients[index].emitTest('qr', 'QR-STRING');
      } else if (status !== 'disconnected') {
        coreMock.clients[index].emitTest('connection', status);
      }
    }

    await manager.dispose();

    for (const client of coreMock.clients) {
      expect(client.dispose).toHaveBeenCalledOnce();
      expect(client.disconnect).not.toHaveBeenCalled();
      expect(client.removeAllListeners).toHaveBeenCalledOnce();
    }
    expect(manager.listInstances()).toEqual([]);
  });

  it('runs at most two client disposals concurrently', async () => {
    let active = 0;
    let maxActive = 0;
    const releases: (() => void)[] = [];

    for (let index = 0; index < 5; index += 1) {
      await manager.createInstance({ instanceId: `bot-${index}` });
      coreMock.clients[index].dispose.mockImplementation(
        () =>
          new Promise<void>((resolve) => {
            active += 1;
            maxActive = Math.max(maxActive, active);
            releases[index] = () => {
              active -= 1;
              resolve();
            };
          }),
      );
    }

    const disposal = manager.dispose();
    await vi.waitFor(() => expect(releases.filter(Boolean)).toHaveLength(2));

    for (let index = 0; index < 5; index += 1) {
      releases[index]();
      if (index < 4) {
        await vi.waitFor(() => expect(releases[index + 1]).toBeTypeOf('function'));
      }
    }
    await disposal;

    expect(maxActive).toBe(2);
  });

  it('logs the code of a client error', async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    (manager as any).logger = logger;
    await manager.createInstance({ instanceId: 'bot' });

    const error = Object.assign(new Error('disk full'), { code: 'MESSAGE_STORE_WRITE_FAILED' });
    coreMock.clients[0].emitTest('error', error);

    expect(logger.error).toHaveBeenCalledWith(
      { instanceId: 'bot', error: 'disk full', code: 'MESSAGE_STORE_WRITE_FAILED' },
      'Instance error',
    );
    // Settle the registry write createInstance started, so it cannot race the next test's.
    await (manager as any).persistQueue;
  });

  it('attempts every client, cleans state, and rejects with all disposal failures', async () => {
    const logger = { info: vi.fn(), error: vi.fn() };
    (manager as any).logger = logger;
    manager.on('webhook', vi.fn());

    for (let index = 0; index < 4; index += 1) {
      await manager.createInstance({ instanceId: `bot-${index}` });
    }
    coreMock.clients[0].dispose.mockRejectedValue(new Error('first failure'));
    coreMock.clients[2].dispose.mockRejectedValue(new Error('second failure'));

    const disposal = manager.dispose();

    await expect(disposal).rejects.toMatchObject({
      name: 'AggregateError',
      errors: [expect.any(Error), expect.any(Error)],
    });
    for (const client of coreMock.clients) {
      expect(client.dispose).toHaveBeenCalledOnce();
      expect(client.removeAllListeners).toHaveBeenCalledOnce();
    }
    expect(logger.error).toHaveBeenCalledTimes(2);
    expect(manager.listInstances()).toEqual([]);
    expect(manager.listenerCount('webhook')).toBe(0);
  });
});

describe('InstanceManager.connectIfIdle', () => {
  let manager: InstanceManager;

  beforeEach(async () => {
    coreMock.clients.length = 0;
    manager = new InstanceManager({
      sessionPath: './sessions',
      webhookSecret: 'test-secret',
      webhookTimeout: 1000,
      webhookMaxRetries: 3,
      webhookRetryDelay: 1000,
    });
    await manager.createInstance({ instanceId: 'bot' });
  });

  it('connects when the instance is settled off', async () => {
    const status = await manager.connectIfIdle('bot');

    expect(coreMock.clients[0].connect).toHaveBeenCalledOnce();
    expect(status).toBe('disconnected');
  });

  it('is a no-op once the socket is up or handshaking', async () => {
    // The dashboard polls connect every ~10s; none of these may rebuild it.
    for (const [event, arg] of [
      ['qr', 'QR-STRING'],
      ['reconnecting', 1],
      ['connection', 'connected'],
    ] as const) {
      coreMock.clients[0].emitTest(event, arg);
      await manager.connectIfIdle('bot');
    }

    expect(coreMock.clients[0].connect).not.toHaveBeenCalled();
  });

  it('connects again after a real disconnect', async () => {
    coreMock.clients[0].emitTest('connection', 'connected');
    await manager.connectIfIdle('bot');
    expect(coreMock.clients[0].connect).not.toHaveBeenCalled();

    coreMock.clients[0].emitTest('disconnected', 'socket closed');
    await manager.connectIfIdle('bot');

    expect(coreMock.clients[0].connect).toHaveBeenCalledOnce();
  });

  it('returns undefined for an unknown instance', async () => {
    expect(await manager.connectIfIdle('nope')).toBeUndefined();
  });
});
