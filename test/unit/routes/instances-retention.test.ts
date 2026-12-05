/**
 * Message retention over the v1 instance routes: set at create, changed with
 * PATCH, and reported by every route that answers with the instance.
 */

import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../../src/config/index.js';
import { registerSchemas } from '../../../src/schemas/index.js';
import { errorHandler } from '../../../src/utils/errorHandler.js';
import { instanceRoutes } from '../../../src/routes/instances.js';

describe('v1 instance routes and message retention', () => {
  let server: FastifyInstance;
  let state: Record<string, unknown>;
  let manager: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    state = {
      instanceId: 'bot',
      status: 'disconnected',
      webhookEvents: [],
      webhookEnabled: false,
      createdAt: new Date('2026-12-01T00:00:00.000Z'),
      lastActivity: new Date('2026-12-01T00:00:00.000Z'),
      messageRetentionDays: 30,
    };
    manager = {
      createInstance: vi.fn(async () => state),
      getInstance: vi.fn(() => state),
      listInstances: vi.fn(() => [state]),
      updateWebhook: vi.fn(() => state),
      setMessageRetentionDays: vi.fn((_id: string, days: number) => {
        state = { ...state, messageRetentionDays: days };
        return state;
      }),
    };

    server = Fastify({ logger: false });
    server.setErrorHandler(errorHandler);
    server.decorate('instanceManager', manager as any);
    registerSchemas(server);
    await server.register(instanceRoutes);
    await server.ready();
  });

  afterEach(async () => {
    await server.close();
    vi.clearAllMocks();
  });

  const call = (method: string, url: string, payload?: unknown) =>
    server.inject({
      method: method as any,
      url,
      headers: { 'x-api-key': config.apiKey },
      ...(payload === undefined ? {} : { payload }),
    });

  it('accepts a retention at create and reports it', async () => {
    const res = await call('POST', '/instances', {
      instanceId: 'bot',
      clientOptions: { messageRetentionDays: 30 },
    });

    expect(res.statusCode).toBe(201);
    expect(manager.createInstance).toHaveBeenCalledWith(
      expect.objectContaining({ clientOptions: { messageRetentionDays: 30 } }),
    );
    expect(res.json().data.messageRetentionDays).toBe(30);
  });

  it('reports the retention when listing and reading', async () => {
    expect((await call('GET', '/instances')).json().data[0].messageRetentionDays).toBe(30);
    expect((await call('GET', '/instances/bot')).json().data.messageRetentionDays).toBe(30);
  });

  it('changes the retention with PATCH, leaving the webhook alone', async () => {
    const res = await call('PATCH', '/instances/bot', { messageRetentionDays: 0 });

    expect(res.statusCode).toBe(200);
    expect(manager.setMessageRetentionDays).toHaveBeenCalledWith('bot', 0);
    expect(manager.updateWebhook).not.toHaveBeenCalled();
    expect(res.json().data.messageRetentionDays).toBe(0);
  });

  it('changes the webhook and the retention in one PATCH', async () => {
    const res = await call('PATCH', '/instances/bot', {
      webhookEvents: ['message'],
      messageRetentionDays: 7,
    });

    expect(res.statusCode).toBe(200);
    expect(manager.setMessageRetentionDays).toHaveBeenCalledWith('bot', 7);
    expect(manager.updateWebhook).toHaveBeenCalledWith('bot', { webhookEvents: ['message'] });
  });

  it.each([-1, 1.5])('rejects %j as a retention', async (value) => {
    const res = await call('PATCH', '/instances/bot', { messageRetentionDays: value });

    expect(res.statusCode).toBe(400);
    expect(manager.setMessageRetentionDays).not.toHaveBeenCalled();
  });

  it('404s an unknown instance', async () => {
    manager.setMessageRetentionDays.mockImplementation(() => {
      throw new Error('Instance nope not found');
    });

    expect((await call('PATCH', '/instances/nope', { messageRetentionDays: 7 })).statusCode).toBe(
      404,
    );
  });
});
