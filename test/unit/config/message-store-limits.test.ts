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
