/**
 * Paging chat messages (miaw-core #16, D10).
 *
 * With the sqlite store a chat can hold far more than the in-memory cache.
 * `limit` / `before` page through all of it, newest first; with neither the
 * route answers with the cache, as before. Both the v1 and the v2 route.
 */

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../src/config/index.js';
import { registerSchemas } from '../../../src/schemas/index.js';
import { errorHandler } from '../../../src/utils/errorHandler.js';
import { basicGetsRoutes } from '../../../src/routes/basic-gets.js';
import { chatRoutesV2 } from '../../../src/routes/v2/chats.js';

const CHAT = '628111@s.whatsapp.net';
const V1 = `/instances/bot/chats/${encodeURIComponent(CHAT)}/messages`;
const V2 = `/api/v2/instances/bot/chats/${encodeURIComponent(CHAT)}/messages`;

describe('chat messages paging', () => {
  let server: FastifyInstance;
  let client: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    client = {
      getChatMessages: vi.fn(async (_jid: string, options?: { before?: string }) =>
        options?.before === 'bad'
          ? { success: false, error: 'Invalid message cursor: bad' }
          : options
            ? { success: true, messages: [{ id: 'MSG-2' }], nextCursor: 'CUR-1' }
            : { success: true, messages: [{ id: 'MSG-1' }, { id: 'MSG-2' }] },
      ),
    };
    const instanceManager = {
      getClient: vi.fn(() => client),
      getInstance: vi.fn(() => ({ instanceId: 'bot', status: 'connected' })),
    } as any;

    server = Fastify({ logger: false });
    server.setErrorHandler(errorHandler);
    server.decorate('instanceManager', instanceManager);
    registerSchemas(server);
    await basicGetsRoutes(server, instanceManager);
    await server.register(chatRoutesV2, { prefix: '/api/v2' });
    await server.ready();
  });

  afterEach(async () => {
    await server.close();
    vi.clearAllMocks();
  });

  const get = (url: string) =>
    server.inject({ method: 'GET', url, headers: { 'x-api-key': config.apiKey } });

  describe.each([
    ['v1', V1, (res: any) => res.json()],
    ['v2', V2, (res: any) => res.json().data],
  ])('%s', (_name, url, body) => {
    it('answers with the cache when neither limit nor before is given', async () => {
      const res = await get(url);
      expect(res.statusCode).toBe(200);
      expect(client.getChatMessages).toHaveBeenCalledWith(CHAT);
    });

    it('passes limit and before to the client and returns nextCursor', async () => {
      const res = await get(`${url}?limit=20&before=CUR-0`);
      expect(res.statusCode).toBe(200);
      expect(client.getChatMessages).toHaveBeenCalledWith(CHAT, { limit: 20, before: 'CUR-0' });
      expect(body(res).nextCursor).toBe('CUR-1');
    });

    it('pages with before alone, leaving the default limit to the client', async () => {
      await get(`${url}?before=CUR-0`);
      expect(client.getChatMessages).toHaveBeenCalledWith(CHAT, { before: 'CUR-0' });
    });

    it.each(['0', '501', 'abc'])('rejects limit=%s with 400', async (limit) => {
      const res = await get(`${url}?limit=${limit}`);
      expect(res.statusCode).toBe(400);
      expect(client.getChatMessages).not.toHaveBeenCalled();
    });

    it('rejects a cursor it did not make with 400', async () => {
      const res = await get(`${url}?before=bad`);
      expect(res.statusCode).toBe(400);
    });
  });

  it('v2 reports nextCursor as null on the last page', async () => {
    const res = await get(V2);
    expect(res.json().data).toEqual({
      items: [{ id: 'MSG-1' }, { id: 'MSG-2' }],
      total: 2,
      nextCursor: null,
    });
  });
});
