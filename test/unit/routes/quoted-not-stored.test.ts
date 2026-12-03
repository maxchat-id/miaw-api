/**
 * A reply to a message miaw-core no longer stores.
 *
 * miaw-core keeps only the newest messages of each chat. v1 `/send-text` and
 * `/send-media` (what the MaxChat gateway calls, with `quoted` and no
 * `chatJid`) used to answer 404 when the quoted id was not in the store, so
 * the reply was never sent. It now goes out without the quote.
 */

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../src/config/index.js';
import { registerSchemas } from '../../../src/schemas/index.js';
import { errorHandler } from '../../../src/utils/errorHandler.js';
import { messagingRoutes } from '../../../src/routes/messaging.js';

const GROUP = '120363000000000000@g.us';
const OTHER = '6281100000009@s.whatsapp.net';

describe('quoting a message that is no longer stored', () => {
  let server: FastifyInstance;
  let client: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    const ok = () => vi.fn(async () => ({ success: true, messageId: 'MSG-1' }));
    client = {
      sendText: ok(),
      sendImage: ok(),
      getChatMessages: vi.fn(async (jid: string) => ({
        success: true,
        messages: jid === GROUP ? [{ id: 'STORED-1', raw: {} }] : [],
      })),
      getMessageCounts: vi.fn(
        () =>
          new Map([
            [OTHER, 0],
            [GROUP, 1],
          ]),
      ),
    };

    const instanceManager = {
      getClient: vi.fn(() => client),
      getInstance: vi.fn(() => ({ instanceId: 'bot', status: 'connected' })),
    };

    server = Fastify({ logger: false });
    server.setErrorHandler(errorHandler);
    server.decorate('instanceManager', instanceManager as any);
    registerSchemas(server);
    await server.register(messagingRoutes);
    await server.ready();
  });

  afterEach(async () => {
    await server.close();
    vi.clearAllMocks();
  });

  const post = (url: string, payload: unknown) =>
    server.inject({ method: 'POST', url, headers: { 'x-api-key': config.apiKey }, payload });

  it('v1 send-text still quotes a stored message found without chatJid', async () => {
    const res = await post('/instances/bot/send-text', {
      to: GROUP,
      text: 'balas',
      quoted: 'STORED-1',
    });

    expect(res.statusCode).toBe(200);
    expect(client.sendText).toHaveBeenCalledWith(GROUP, 'balas', {
      quoted: expect.objectContaining({ id: 'STORED-1' }),
    });
  });

  it('v1 send-text sends without the quote instead of failing', async () => {
    const res = await post('/instances/bot/send-text', {
      to: GROUP,
      text: 'balas',
      quoted: 'TRIMMED-1',
    });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toMatchObject({ success: true, data: { messageId: 'MSG-1', to: GROUP } });
    // Every chat was searched before giving up on the quote.
    expect(client.getChatMessages).toHaveBeenCalledTimes(2);
    expect(client.sendText).toHaveBeenCalledWith(GROUP, 'balas', undefined);
  });

  it('v1 send-text keeps the tags when the quote is dropped', async () => {
    const res = await post('/instances/bot/send-text', {
      to: GROUP,
      text: '@6281100000001 ini',
      quoted: 'TRIMMED-1',
      chatJid: GROUP,
      mentions: ['6281100000001'],
    });

    expect(res.statusCode).toBe(200);
    expect(client.sendText).toHaveBeenCalledWith(GROUP, '@6281100000001 ini', {
      mentions: ['6281100000001'],
    });
  });

  it('v1 send-media sends without the quote instead of failing', async () => {
    const res = await post('/instances/bot/send-media', {
      to: GROUP,
      media: 'https://x.test/a.png',
      mimetype: 'image/png',
      caption: 'lihat',
      quoted: 'TRIMMED-1',
    });

    expect(res.statusCode).toBe(200);
    expect(client.sendImage).toHaveBeenCalledTimes(1);
    expect(client.sendImage.mock.calls[0][2]).toMatchObject({ caption: 'lihat' });
    expect(client.sendImage.mock.calls[0][2].quoted).toBeUndefined();
  });
});
