/**
 * Instance Management Routes
 * POST /instances - Create new instance
 * GET /instances - List all instances
 * GET /instances/:id - Get instance details
 * DELETE /instances/:id - Delete instance
 */

import { FastifyInstance } from 'fastify';
import type { WebhookEvent } from '../types';
import { config } from '../config';
import { createAuthMiddleware } from '../middleware/auth';
import { ConflictError, NotFoundError } from '../utils/errorHandler';
import { assertSafeWebhookUrl } from '../utils/ssrf';

/**
 * Register instance routes
 */
export async function instanceRoutes(server: FastifyInstance): Promise<void> {
  // All routes require authentication
  server.addHook('onRequest', createAuthMiddleware());

  /**
   * POST /instances
   * Create a new WhatsApp instance
   */
  server.post(
    '/instances',
    {
      schema: {
        description: 'Create a new WhatsApp instance',
        tags: ['Instances'],
        summary: 'Create instance',
        body: {
          $ref: 'createInstance#',
        },
        response: {
          201: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              data: {
                type: 'object',
                properties: {
                  instanceId: { type: 'string' },
                  status: { type: 'string' },
                  webhookUrl: { type: 'string', nullable: true },
                  webhookEvents: { type: 'array', items: { type: 'string' } },
                  webhookEnabled: { type: 'boolean' },
                  createdAt: { type: 'string', format: 'date-time' },
                  lastActivity: { type: 'string', format: 'date-time' },
                  messageRetentionDays: { type: 'integer' },
                },
              },
            },
          },
          409: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const body = request.body as {
        instanceId: string;
        webhookUrl?: string;
        webhookEvents?: WebhookEvent[];
      };

      const instanceManager = server.instanceManager;

      if (body.webhookUrl) {
        await assertSafeWebhookUrl(body.webhookUrl, config.webhookSsrfAllowlist);
      }

      try {
        const state = await instanceManager.createInstance(body);
        reply.status(201).send({
          success: true,
          data: state,
        });
      } catch (err: any) {
        if (err.message?.includes('already exists')) {
          throw new ConflictError(`Instance ${body.instanceId} already exists`);
        }
        throw err;
      }
    },
  );

  /**
   * GET /instances
   * List all instances
   */
  server.get(
    '/instances',
    {
      schema: {
        description: 'List all WhatsApp instances',
        tags: ['Instances'],
        summary: 'List instances',
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              data: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    instanceId: { type: 'string' },
                    status: { type: 'string' },
                    webhookUrl: { type: 'string', nullable: true },
                    webhookEvents: { type: 'array', items: { type: 'string' } },
                    webhookEnabled: { type: 'boolean' },
                    createdAt: { type: 'string', format: 'date-time' },
                    lastActivity: { type: 'string', format: 'date-time' },
                    messageRetentionDays: { type: 'integer' },
                  },
                },
              },
            },
          },
        },
      },
    },
    async (_request, reply) => {
      const instanceManager = server.instanceManager;
      const instances = instanceManager.listInstances();

      reply.send({
        success: true,
        data: instances,
      });
    },
  );

  /**
   * GET /instances/:id
   * Get instance details
   */
  server.get(
    '/instances/:id',
    {
      schema: {
        description: 'Get instance details',
        tags: ['Instances'],
        summary: 'Get instance',
        params: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          required: ['id'],
        },
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              data: {
                type: 'object',
                properties: {
                  instanceId: { type: 'string' },
                  status: { type: 'string' },
                  webhookUrl: { type: 'string', nullable: true },
                  webhookEvents: { type: 'array', items: { type: 'string' } },
                  webhookEnabled: { type: 'boolean' },
                  createdAt: { type: 'string', format: 'date-time' },
                  lastActivity: { type: 'string', format: 'date-time' },
                  messageRetentionDays: { type: 'integer' },
                  connectedAt: { type: 'string', format: 'date-time', nullable: true },
                  phoneNumber: { type: 'string', nullable: true },
                },
              },
            },
          },
          404: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const instanceManager = server.instanceManager;
      const instance = instanceManager.getInstance(params.id);

      if (!instance) {
        throw new NotFoundError('Instance');
      }

      reply.send({
        success: true,
        data: instance,
      });
    },
  );

  /**
   * PATCH /instances/:id
   * Update instance webhook settings without recreating it
   */
  server.patch(
    '/instances/:id',
    {
      schema: {
        description:
          'Update instance webhook settings (URL and/or events) and how many days its ' +
          'messages are kept (messageRetentionDays, 0 = all; sqlite message store only)',
        tags: ['Instances'],
        summary: 'Update instance',
        params: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          required: ['id'],
        },
        body: {
          $ref: 'updateInstance#',
        },
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              data: {
                type: 'object',
                properties: {
                  instanceId: { type: 'string' },
                  status: { type: 'string' },
                  webhookUrl: { type: 'string', nullable: true },
                  webhookEvents: { type: 'array', items: { type: 'string' } },
                  webhookEnabled: { type: 'boolean' },
                  createdAt: { type: 'string', format: 'date-time' },
                  lastActivity: { type: 'string', format: 'date-time' },
                  messageRetentionDays: { type: 'integer' },
                  connectedAt: { type: 'string', format: 'date-time', nullable: true },
                  phoneNumber: { type: 'string', nullable: true },
                },
              },
            },
          },
          404: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const { messageRetentionDays, ...webhook } = request.body as {
        webhookUrl?: string | null;
        webhookEvents?: WebhookEvent[];
        messageRetentionDays?: number;
      };
      const instanceManager = server.instanceManager;

      if (webhook.webhookUrl) {
        await assertSafeWebhookUrl(webhook.webhookUrl, config.webhookSsrfAllowlist);
      }

      try {
        let state =
          messageRetentionDays === undefined
            ? undefined
            : instanceManager.setMessageRetentionDays(params.id, messageRetentionDays);
        if (state === undefined || Object.keys(webhook).length > 0) {
          state = instanceManager.updateWebhook(params.id, webhook);
        }
        reply.send({
          success: true,
          data: state,
        });
      } catch (err: any) {
        if (err.message?.includes('not found')) {
          throw new NotFoundError('Instance');
        }
        throw err;
      }
    },
  );

  /**
   * DELETE /instances/:id
   * Delete instance
   */
  server.delete(
    '/instances/:id',
    {
      schema: {
        description: 'Delete a WhatsApp instance',
        tags: ['Instances'],
        summary: 'Delete instance',
        params: {
          type: 'object',
          properties: {
            id: { type: 'string' },
          },
          required: ['id'],
        },
        response: {
          200: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              message: { type: 'string' },
            },
          },
          404: {
            type: 'object',
            properties: {
              success: { type: 'boolean' },
              error: {
                type: 'object',
                properties: {
                  code: { type: 'string' },
                  message: { type: 'string' },
                },
              },
            },
          },
        },
      },
    },
    async (request, reply) => {
      const params = request.params as { id: string };
      const instanceManager = server.instanceManager;

      try {
        await instanceManager.deleteInstance(params.id);
        reply.send({
          success: true,
          message: 'Instance deleted successfully',
        });
      } catch (err: any) {
        if (err.message?.includes('not found')) {
          throw new NotFoundError('Instance');
        }
        throw err;
      }
    },
  );
}
