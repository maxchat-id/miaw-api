/**
 * Unit tests for the server-wide message-store limits.
 *
 * They come from MIAW_MAX_MESSAGES_PER_CHAT, MIAW_MAX_STORED_MESSAGES and
 * MIAW_STORE_MESSAGE_THUMBNAILS and reach every client the manager builds,
 * including the ones rebuilt by restore(). A limit that is not set is not
 * passed, so miaw-core's default applies.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

const coreMock = vi.hoisted(() => ({ options: [] as any[], clients: [] as any[] }));

vi.mock('miaw-core', () => {
  class MiawClient {
    on = vi.fn().mockReturnThis();
    removeAllListeners = vi.fn();
    disconnect = vi.fn();
    connect = vi.fn().mockResolvedValue(undefined);
    retention: number;
    getRuntimeOptions = vi.fn(() => ({ messageRetentionDays: this.retention }));
    setMessageRetentionDays = vi.fn((days: number) => {
      if (!Number.isInteger(days) || days < 0) throw new RangeError('bad retention');
      this.retention = days;
      return Promise.resolve();
    });
    constructor(opts: any) {
      coreMock.options.push(opts);
      coreMock.clients.push(this);
      this.retention = opts.messageRetentionDays ?? 90;
    }
  }
  return {
    MiawClient,
    validateProxyConfig: () => true,
    maskProxyUrl: (proxy: string) => proxy,
  };
});

import { InstanceManager } from '../../../src/services/InstanceManager';

let sessionPath: string;

function makeManager(messageStore?: Record<string, unknown>): InstanceManager {
  return new InstanceManager({
    sessionPath,
    webhookSecret: 'test-secret',
    webhookTimeout: 1000,
    webhookMaxRetries: 3,
    webhookRetryDelay: 1000,
    messageStore,
  });
}

describe('server-wide message-store limits', () => {
  beforeEach(async () => {
    coreMock.options.length = 0;
    coreMock.clients.length = 0;
    sessionPath = await fs.mkdtemp(path.join(os.tmpdir(), 'miaw-message-store-'));
  });

  afterEach(async () => {
    await fs.rm(sessionPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  it('reach a new instance', async () => {
    await makeManager({ maxMessagesPerChat: 200, maxStoredMessages: 0 }).createInstance({
      instanceId: 'bot',
    });

    expect(coreMock.options[0]).toMatchObject({
      instanceId: 'bot',
      maxMessagesPerChat: 200,
      maxStoredMessages: 0,
    });
    expect(coreMock.options[0]).not.toHaveProperty('storeMessageThumbnails');
  });

  it('are not passed when unset, so the core defaults apply', async () => {
    await makeManager({
      maxMessagesPerChat: undefined,
      maxStoredMessages: undefined,
      storeMessageThumbnails: undefined,
    }).createInstance({ instanceId: 'bot' });
    await makeManager(undefined).createInstance({ instanceId: 'bot-2' });

    for (const options of coreMock.options) {
      expect(options).not.toHaveProperty('maxMessagesPerChat');
      expect(options).not.toHaveProperty('maxStoredMessages');
      expect(options).not.toHaveProperty('storeMessageThumbnails');
    }
  });

  it('reach instances rebuilt by restore()', async () => {
    await fs.writeFile(
      path.join(sessionPath, 'instances.json'),
      JSON.stringify([{ instanceId: 'bot' }]),
    );

    await makeManager({ maxMessagesPerChat: 300 }).restore();

    expect(coreMock.options).toHaveLength(1);
    expect(coreMock.options[0]).toMatchObject({ instanceId: 'bot', maxMessagesPerChat: 300 });
  });

  it('pass the store kind and the retention from the environment', async () => {
    await makeManager({ messageStore: 'sqlite', messageRetentionDays: 30 }).createInstance({
      instanceId: 'bot',
    });

    expect(coreMock.options[0]).toMatchObject({ messageStore: 'sqlite', messageRetentionDays: 30 });
  });
});

describe('per-instance message retention', () => {
  beforeEach(async () => {
    coreMock.options.length = 0;
    coreMock.clients.length = 0;
    sessionPath = await fs.mkdtemp(path.join(os.tmpdir(), 'miaw-message-retention-'));
  });

  afterEach(async () => {
    await fs.rm(sessionPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  const readRegistry = async () =>
    JSON.parse(await fs.readFile(path.join(sessionPath, 'instances.json'), 'utf8'));

  it('wins over the environment, and shows in the state', async () => {
    const state = await makeManager({ messageRetentionDays: 30 }).createInstance({
      instanceId: 'bot',
      clientOptions: { messageRetentionDays: 7 },
    });

    expect(coreMock.options[0].messageRetentionDays).toBe(7);
    expect(state.messageRetentionDays).toBe(7);
  });

  it('shows the effective value when the instance sets none', async () => {
    const state = await makeManager().createInstance({ instanceId: 'bot' });

    expect(state.messageRetentionDays).toBe(90);
  });

  it('changes on the live client, in the state and in the registry', async () => {
    const manager = makeManager();
    await manager.createInstance({ instanceId: 'bot' });

    const state = manager.setMessageRetentionDays('bot', 14);
    await (manager as any).persistQueue;

    expect(coreMock.clients[0].setMessageRetentionDays).toHaveBeenCalledWith(14);
    expect(state.messageRetentionDays).toBe(14);
    expect(manager.getInstance('bot')?.messageRetentionDays).toBe(14);
    expect((await readRegistry())[0].clientOptions).toEqual({ messageRetentionDays: 14 });
  });

  it('survives a restart', async () => {
    const manager = makeManager();
    await manager.createInstance({ instanceId: 'bot' });
    manager.setMessageRetentionDays('bot', 0);
    await (manager as any).persistQueue;

    await makeManager().restore();

    expect(coreMock.options[1]).toMatchObject({ instanceId: 'bot', messageRetentionDays: 0 });
  });

  it('refuses an unknown instance and a bad value, changing nothing', async () => {
    const manager = makeManager();
    await manager.createInstance({ instanceId: 'bot' });

    expect(() => manager.setMessageRetentionDays('nope', 5)).toThrow(/not found/);
    expect(() => manager.setMessageRetentionDays('bot', -1)).toThrow(RangeError);
    expect(manager.getInstance('bot')?.messageRetentionDays).toBe(90);
  });
});
