/**
 * Unit tests for the message-store limits set from the environment.
 *
 * miaw-core keeps a bounded number of messages per chat and per instance.
 * These variables change the limits for every instance of the server; unset,
 * miaw-core's own defaults apply.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

const originalEnv = { ...process.env };
const VARIABLES = [
  'MIAW_MAX_MESSAGES_PER_CHAT',
  'MIAW_MAX_STORED_MESSAGES',
  'MIAW_STORE_MESSAGE_THUMBNAILS',
  'MESSAGE_STORE',
  'MESSAGE_RETENTION_DAYS',
];

describe('message-store limits from the environment', () => {
  beforeEach(() => {
    process.env = { ...originalEnv };
    for (const name of VARIABLES) delete process.env[name];
    vi.resetModules();
  });

  afterEach(() => {
    process.env = { ...originalEnv };
    vi.resetModules();
  });

  it('are undefined when unset, leaving the core defaults in place', async () => {
    const { config } = await import('../../../src/config');

    expect(config.maxMessagesPerChat).toBeUndefined();
    expect(config.maxStoredMessages).toBeUndefined();
    expect(config.storeMessageThumbnails).toBeUndefined();
    expect(config.messageStore).toBeUndefined();
    expect(config.messageRetentionDays).toBeUndefined();
  });

  it('pick the store kind and the retention', async () => {
    process.env.MESSAGE_STORE = 'sqlite';
    process.env.MESSAGE_RETENTION_DAYS = '30';

    const { config } = await import('../../../src/config');

    expect(config.messageStore).toBe('sqlite');
    expect(config.messageRetentionDays).toBe(30);
  });

  it('reject a store kind other than memory or sqlite', async () => {
    process.env.MESSAGE_STORE = 'mongo';

    await expect(import('../../../src/config')).rejects.toThrow(/MESSAGE_STORE/);
  });

  it('reject a retention that is not a whole number of days', async () => {
    process.env.MESSAGE_RETENTION_DAYS = '1.5';

    await expect(import('../../../src/config')).rejects.toThrow(/MESSAGE_RETENTION_DAYS/);
  });

  it('read whole numbers, with 0 for no limit', async () => {
    process.env.MIAW_MAX_MESSAGES_PER_CHAT = ' 200 ';
    process.env.MIAW_MAX_STORED_MESSAGES = '0';
    process.env.MIAW_STORE_MESSAGE_THUMBNAILS = 'true';

    const { config } = await import('../../../src/config');

    expect(config.maxMessagesPerChat).toBe(200);
    expect(config.maxStoredMessages).toBe(0);
    expect(config.storeMessageThumbnails).toBe(true);
  });

  it.each(['-1', '1.5', 'many', '10k'])('reject "%s" as a limit', async (value) => {
    process.env.MIAW_MAX_MESSAGES_PER_CHAT = value;

    await expect(import('../../../src/config')).rejects.toThrow(/MIAW_MAX_MESSAGES_PER_CHAT/);
  });
});
