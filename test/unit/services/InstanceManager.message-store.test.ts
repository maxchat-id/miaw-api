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

const coreMock = vi.hoisted(() => ({ options: [] as any[] }));

vi.mock('miaw-core', () => {
  class MiawClient {
    on = vi.fn().mockReturnThis();
    removeAllListeners = vi.fn();
    disconnect = vi.fn();
    connect = vi.fn().mockResolvedValue(undefined);
    constructor(opts: unknown) {
      coreMock.options.push(opts);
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
});
