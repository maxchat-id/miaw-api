/**
 * JSON Schema definitions for request validation
 */

import { FastifyInstance } from 'fastify';

/**
 * Register all schemas
 */
export function registerSchemas(server: FastifyInstance): void {
  // Instance ID pattern. Uppercase allowed: maxchat tenant `domain` (used as
  // the instanceId) is a mixed-case opaque token, e.g. `d0EpQi3K2Ipl...`.
  const instanceIdPattern = '^[a-zA-Z0-9_-]+$';
  const proxyUrlPattern = '^(?:https?|socks|socks4|socks4a|socks5|socks5h)://';

  server.addSchema({
    $id: 'proxyConfig',
    oneOf: [
      {
        type: 'string',
        format: 'uri',
        pattern: proxyUrlPattern,
      },
      {
        type: 'object',
        additionalProperties: false,
        required: ['url'],
        properties: {
          url: {
            type: 'string',
            format: 'uri',
            pattern: proxyUrlPattern,
          },
          username: { type: 'string' },
          password: { type: 'string' },
        },
      },
    ],
  });

  // ============================================================================
  // v2 Response Envelopes
  // ============================================================================

  // Stamped onto every 2xx of a `/api/v2` route by registerV2Routes(). `data`
  // is intentionally unconstrained: serialization stays the handler's job.
  server.addSchema({
    $id: 'successEnvelope',
    type: 'object',
    required: ['success', 'data'],
    properties: {
      success: { const: true },
      data: {},
    },
  });

  // Collections put their pagination metadata inside `data`.
  server.addSchema({
    $id: 'collectionData',
    type: 'object',
    required: ['items', 'total'],
    properties: {
      items: { type: 'array', items: {} },
      total: { type: 'integer', minimum: 0 },
    },
  });

  // ============================================================================
  // Instance Schemas
  // ============================================================================

  server.addSchema({
    $id: 'createInstance',
    type: 'object',
    required: ['instanceId'],
    properties: {
      instanceId: {
        type: 'string',
        pattern: instanceIdPattern,
        minLength: 1,
        maxLength: 50,
      },
      webhookUrl: {
        type: 'string',
        format: 'uri',
        nullable: true,
      },
      webhookEvents: {
        type: 'array',
        items: {
          type: 'string',
          enum: [
            'qr',
            'pairing_code',
            'ready',
            'message',
            'message_own',
            'message_edit',
            'message_delete',
            'message_reaction',
            'message_receipt',
            'presence',
            'connection',
            'disconnected',
            'reconnecting',
            'error',
          ],
        },
        nullable: true,
      },
      clientOptions: {
        type: 'object',
        additionalProperties: false,
        properties: {
          debug: { type: 'boolean' },
          autoReconnect: { type: 'boolean' },
          maxReconnectAttempts: { type: 'integer', minimum: 0 },
          // Same bounds as the runtime-options patch (routes/v2/session.ts).
          reconnectDelay: { type: 'integer', minimum: 100, maximum: 600000 },
          syncFullHistory: { type: 'boolean' },
          browser: {
            type: 'array',
            minItems: 3,
            maxItems: 3,
            items: { type: 'string' },
          },
          proxy: {
            $ref: 'proxyConfig#',
          },
          usePairingCode: { type: 'boolean' },
          phoneNumber: { type: 'string', pattern: '^[0-9]+$' },
          messageRetentionDays: { type: 'integer', minimum: 0 },
        },
        allOf: [
          {
            if: { properties: { usePairingCode: { const: true } }, required: ['usePairingCode'] },
            then: { required: ['phoneNumber'] },
          },
        ],
      },
    },
  });

  server.addSchema({
    $id: 'updateInstance',
    type: 'object',
    additionalProperties: false,
    properties: {
      webhookUrl: {
        type: 'string',
        format: 'uri',
        nullable: true,
      },
      webhookEvents: {
        type: 'array',
        items: {
          type: 'string',
          enum: [
            'qr',
            'pairing_code',
            'ready',
            'message',
            'message_own',
            'message_edit',
            'message_delete',
            'message_reaction',
            'message_receipt',
            'presence',
            'connection',
            'disconnected',
            'reconnecting',
            'error',
          ],
        },
        nullable: true,
      },
      messageRetentionDays: {
        type: 'integer',
        minimum: 0,
        description: 'Days the sqlite message store keeps messages; 0 keeps all',
      },
    },
  });

  // ============================================================================
  // Messaging Schemas
  // ============================================================================

  server.addSchema({
    $id: 'sendText',
    type: 'object',
    required: ['to', 'text'],
    properties: {
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      text: {
        type: 'string',
        minLength: 1,
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      quoted: {
        type: 'string',
        nullable: true,
      },
      // Phones or JIDs to tag; the text must also contain each `@<number>`.
      mentions: {
        type: 'array',
        // A phone (digits only) or its JID: <phone>@s.whatsapp.net or <lid>@lid.
        items: { type: 'string', pattern: '^[0-9]{5,20}(@(s\\.whatsapp\\.net|lid))?$' },
        maxItems: 1024,
        nullable: true,
      },
    },
  });

  server.addSchema({
    $id: 'sendMedia',
    type: 'object',
    required: ['to', 'media'],
    properties: {
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      media: {
        // Accept a public URL, a local path, or a `data:` URI (base64). The
        // strict `uri` format rejected data: URIs, so validate as a string.
        type: 'string',
        minLength: 1,
      },
      caption: {
        type: 'string',
        nullable: true,
      },
      fileName: {
        type: 'string',
        nullable: true,
      },
      mimetype: {
        type: 'string',
        nullable: true,
      },
      viewOnce: {
        type: 'boolean',
        nullable: true,
      },
      ptt: {
        type: 'boolean',
        nullable: true,
      },
      gifPlayback: {
        type: 'boolean',
        nullable: true,
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      quoted: {
        type: 'string',
        nullable: true,
      },
      // Phones or JIDs to tag; the text must also contain each `@<number>`.
      mentions: {
        type: 'array',
        // A phone (digits only) or its JID: <phone>@s.whatsapp.net or <lid>@lid.
        items: { type: 'string', pattern: '^[0-9]{5,20}(@(s\\.whatsapp\\.net|lid))?$' },
        maxItems: 1024,
        nullable: true,
      },
    },
  });

  server.addSchema({
    $id: 'editMessage',
    type: 'object',
    required: ['messageId', 'text'],
    properties: {
      messageId: {
        type: 'string',
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      text: {
        type: 'string',
        minLength: 1,
      },
    },
  });

  server.addSchema({
    $id: 'reactionMessage',
    type: 'object',
    required: ['messageId', 'emoji'],
    properties: {
      messageId: {
        type: 'string',
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      emoji: {
        type: 'string',
      },
    },
  });

  server.addSchema({
    $id: 'forwardMessage',
    type: 'object',
    required: ['messageId', 'to'],
    properties: {
      messageId: {
        type: 'string',
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      to: {
        type: 'array',
        items: {
          type: 'string',
        },
        minItems: 1,
        maxItems: 50,
      },
    },
  });

  server.addSchema({
    $id: 'sendImage',
    type: 'object',
    required: ['to', 'image'],
    properties: {
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      image: {
        type: 'string',
        format: 'uri',
      },
      caption: {
        type: 'string',
        nullable: true,
      },
      viewOnce: {
        type: 'boolean',
        nullable: true,
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      quoted: {
        type: 'string',
        nullable: true,
      },
      // Phones or JIDs to tag; the text must also contain each `@<number>`.
      mentions: {
        type: 'array',
        // A phone (digits only) or its JID: <phone>@s.whatsapp.net or <lid>@lid.
        items: { type: 'string', pattern: '^[0-9]{5,20}(@(s\\.whatsapp\\.net|lid))?$' },
        maxItems: 1024,
        nullable: true,
      },
    },
  });

  server.addSchema({
    $id: 'sendVideo',
    type: 'object',
    required: ['to', 'video'],
    properties: {
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      video: {
        type: 'string',
        format: 'uri',
      },
      caption: {
        type: 'string',
        nullable: true,
      },
      viewOnce: {
        type: 'boolean',
        nullable: true,
      },
      gifPlayback: {
        type: 'boolean',
        nullable: true,
      },
      ptv: {
        type: 'boolean',
        nullable: true,
        description: 'Send as video note (circular video)',
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      quoted: {
        type: 'string',
        nullable: true,
      },
      // Phones or JIDs to tag; the text must also contain each `@<number>`.
      mentions: {
        type: 'array',
        // A phone (digits only) or its JID: <phone>@s.whatsapp.net or <lid>@lid.
        items: { type: 'string', pattern: '^[0-9]{5,20}(@(s\\.whatsapp\\.net|lid))?$' },
        maxItems: 1024,
        nullable: true,
      },
    },
  });

  server.addSchema({
    $id: 'sendAudio',
    type: 'object',
    required: ['to', 'audio'],
    properties: {
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      audio: {
        type: 'string',
        format: 'uri',
      },
      ptt: {
        type: 'boolean',
        nullable: true,
        description: 'Send as voice note (push-to-talk)',
      },
      mimetype: {
        type: 'string',
        nullable: true,
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      quoted: {
        type: 'string',
        nullable: true,
      },
    },
  });

  server.addSchema({
    $id: 'sendDocument',
    type: 'object',
    required: ['to', 'document'],
    properties: {
      to: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      document: {
        type: 'string',
        format: 'uri',
      },
      caption: {
        type: 'string',
        nullable: true,
      },
      fileName: {
        type: 'string',
        nullable: true,
      },
      mimetype: {
        type: 'string',
        nullable: true,
      },
      chatJid: {
        type: 'string',
        nullable: true,
      },
      quoted: {
        type: 'string',
        nullable: true,
      },
      // Phones or JIDs to tag; the caption must also contain each `@<number>`.
      mentions: {
        type: 'array',
        // A phone (digits only) or its JID: <phone>@s.whatsapp.net or <lid>@lid.
        items: { type: 'string', pattern: '^[0-9]{5,20}(@(s\\.whatsapp\\.net|lid))?$' },
        maxItems: 1024,
        nullable: true,
      },
    },
  });

  // ============================================================================
  // Contact Schemas
  // ============================================================================

  server.addSchema({
    $id: 'checkNumber',
    type: 'object',
    required: ['phone'],
    properties: {
      phone: {
        type: 'string',
        pattern: '^[0-9]+$',
        minLength: 10,
        maxLength: 15,
      },
    },
  });

  server.addSchema({
    $id: 'checkBatch',
    type: 'object',
    required: ['phones'],
    properties: {
      phones: {
        type: 'array',
        items: {
          type: 'string',
          pattern: '^[0-9]+$',
        },
        minItems: 1,
        maxItems: 50,
      },
    },
  });

  server.addSchema({
    $id: 'addContact',
    type: 'object',
    required: ['phone', 'name'],
    properties: {
      phone: {
        type: 'string',
        pattern: '^[0-9]+$',
        minLength: 10,
        maxLength: 15,
      },
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
      },
      firstName: {
        type: 'string',
        nullable: true,
      },
      lastName: {
        type: 'string',
        nullable: true,
      },
    },
  });

  // ============================================================================
  // Group Schemas
  // ============================================================================

  server.addSchema({
    $id: 'createGroup',
    type: 'object',
    required: ['name', 'participants'],
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 25,
      },
      participants: {
        type: 'array',
        items: {
          type: 'string',
        },
        minItems: 1,
        maxItems: 1023,
      },
    },
  });

  server.addSchema({
    $id: 'groupParticipants',
    type: 'object',
    required: ['participants'],
    properties: {
      participants: {
        type: 'array',
        items: {
          type: 'string',
        },
        minItems: 1,
        maxItems: 50,
      },
    },
  });

  server.addSchema({
    $id: 'updateGroup',
    type: 'object',
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 25,
        nullable: true,
      },
      description: {
        type: 'string',
        nullable: true,
      },
    },
  });

  // ============================================================================
  // Profile Schemas
  // ============================================================================

  server.addSchema({
    $id: 'updateProfilePicture',
    type: 'object',
    required: ['url'],
    properties: {
      url: {
        type: 'string',
        format: 'uri',
      },
    },
  });

  server.addSchema({
    $id: 'updateProfileName',
    type: 'object',
    required: ['name'],
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 25,
      },
    },
  });

  server.addSchema({
    $id: 'updateProfileStatus',
    type: 'object',
    required: ['status'],
    properties: {
      status: {
        type: 'string',
        maxLength: 139,
      },
    },
  });

  // ============================================================================
  // Presence Schemas
  // ============================================================================

  server.addSchema({
    $id: 'setPresence',
    type: 'object',
    required: ['status'],
    properties: {
      status: {
        type: 'string',
        enum: ['available', 'unavailable'],
      },
    },
  });

  // ============================================================================
  // Newsletter Schemas (Phase 12)
  // ============================================================================

  server.addSchema({
    $id: 'createNewsletter',
    type: 'object',
    required: ['name'],
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: 'Newsletter name',
      },
      description: {
        type: 'string',
        maxLength: 2048,
        nullable: true,
        description: 'Newsletter description',
      },
    },
  });

  server.addSchema({
    $id: 'sendNewsletterText',
    type: 'object',
    required: ['text'],
    properties: {
      text: {
        type: 'string',
        minLength: 1,
        description: 'Text message to send to the newsletter',
      },
    },
  });

  server.addSchema({
    $id: 'sendNewsletterImage',
    type: 'object',
    required: ['image'],
    properties: {
      image: {
        type: 'string',
        description: 'Image URL or base64 data',
      },
      caption: {
        type: 'string',
        nullable: true,
        description: 'Image caption',
      },
    },
  });

  server.addSchema({
    $id: 'sendNewsletterVideo',
    type: 'object',
    required: ['video'],
    properties: {
      video: {
        type: 'string',
        description: 'Video URL or base64 data',
      },
      caption: {
        type: 'string',
        nullable: true,
        description: 'Video caption',
      },
    },
  });

  server.addSchema({
    $id: 'updateNewsletterName',
    type: 'object',
    required: ['name'],
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 100,
        description: 'New newsletter name',
      },
    },
  });

  server.addSchema({
    $id: 'updateNewsletterDescription',
    type: 'object',
    required: ['description'],
    properties: {
      description: {
        type: 'string',
        maxLength: 2048,
        description: 'New newsletter description',
      },
    },
  });

  server.addSchema({
    $id: 'updateNewsletterPicture',
    type: 'object',
    required: ['image'],
    properties: {
      image: {
        type: 'string',
        description: 'Image URL or base64 data for newsletter picture',
      },
    },
  });

  server.addSchema({
    $id: 'reactToNewsletterMessage',
    type: 'object',
    required: ['emoji'],
    properties: {
      emoji: {
        type: 'string',
        description: 'Emoji to react with (empty string removes reaction)',
      },
    },
  });

  server.addSchema({
    $id: 'changeNewsletterOwner',
    type: 'object',
    required: ['newOwnerJid'],
    properties: {
      newOwnerJid: {
        type: 'string',
        description: 'JID of the new owner',
      },
    },
  });

  // ============================================================================
  // Product Catalog Schemas (Phase 13)
  // ============================================================================

  server.addSchema({
    $id: 'createProduct',
    type: 'object',
    required: ['name', 'description', 'price', 'currency'],
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 150,
        description: 'Product name',
      },
      description: {
        type: 'string',
        minLength: 1,
        maxLength: 5000,
        description: 'Product description',
      },
      price: {
        type: 'number',
        minimum: 0,
        description: 'Price in cents/base currency units',
      },
      currency: {
        type: 'string',
        minLength: 3,
        maxLength: 3,
        description: 'ISO 4217 currency code (e.g., USD, BRL)',
      },
      imageUrls: {
        type: 'array',
        items: {
          type: 'string',
          format: 'uri',
        },
        maxItems: 10,
        nullable: true,
        description: 'Publicly accessible image URLs',
      },
      isHidden: {
        type: 'boolean',
        nullable: true,
        description: 'Hide product from catalog',
      },
      retailerId: {
        type: 'string',
        maxLength: 100,
        nullable: true,
        description: 'Internal SKU or retailer ID',
      },
      url: {
        type: 'string',
        format: 'uri',
        nullable: true,
        description: 'Product landing page URL',
      },
      originCountryCode: {
        type: 'string',
        minLength: 2,
        maxLength: 2,
        nullable: true,
        description: 'ISO 3166-1 alpha-2 country code',
      },
    },
  });

  server.addSchema({
    $id: 'updateProduct',
    type: 'object',
    properties: {
      name: {
        type: 'string',
        minLength: 1,
        maxLength: 150,
        nullable: true,
        description: 'Product name',
      },
      description: {
        type: 'string',
        minLength: 1,
        maxLength: 5000,
        nullable: true,
        description: 'Product description',
      },
      price: {
        type: 'number',
        minimum: 0,
        nullable: true,
        description: 'Price in cents/base currency units',
      },
      currency: {
        type: 'string',
        minLength: 3,
        maxLength: 3,
        nullable: true,
        description: 'ISO 4217 currency code (e.g., USD, BRL)',
      },
      imageUrls: {
        type: 'array',
        items: {
          type: 'string',
          format: 'uri',
        },
        maxItems: 10,
        nullable: true,
        description: 'Publicly accessible image URLs',
      },
      isHidden: {
        type: 'boolean',
        nullable: true,
        description: 'Hide product from catalog',
      },
      retailerId: {
        type: 'string',
        maxLength: 100,
        nullable: true,
        description: 'Internal SKU or retailer ID',
      },
      url: {
        type: 'string',
        format: 'uri',
        nullable: true,
        description: 'Product landing page URL',
      },
      originCountryCode: {
        type: 'string',
        minLength: 2,
        maxLength: 2,
        nullable: true,
        description: 'ISO 3166-1 alpha-2 country code',
      },
    },
  });

  server.addSchema({
    $id: 'deleteProducts',
    type: 'object',
    required: ['productIds'],
    properties: {
      productIds: {
        type: 'array',
        items: {
          type: 'string',
        },
        minItems: 1,
        maxItems: 100,
        description: 'Array of product IDs to delete',
      },
    },
  });

  registerStrictV2Schemas(server);
}

/**
 * Schemas the v1 routes use, duplicated under a `v2` id and tightened.
 *
 * The originals stay lenient because v1 is frozen: `sendText` and its siblings
 * do not set `additionalProperties` at all, so an unknown key is accepted and
 * passed through, and callers may well be relying on that today. The v2 copies
 * set it — and restate the keys under `propertyNames`, since Fastify's ajv runs
 * with `removeAdditional` and would otherwise strip the key rather than reject
 * it.
 *
 * Built by cloning what was just registered rather than by writing each schema
 * twice, so the two cannot drift.
 */
function registerStrictV2Schemas(server: FastifyInstance): void {
  // proxyConfig first: the clientOptions clone refers to it, and the rewrite
  // below only redirects a $ref whose twin exists.
  const shared = [
    'proxyConfig',
    'createInstance',
    'updateInstance',
    'sendText',
    'sendImage',
    'sendVideo',
    'sendAudio',
    'sendDocument',
  ];
  const twins = new Set(shared.map(v2IdFor));

  for (const id of shared) {
    const original = server.getSchema(id);
    if (!original) {
      continue;
    }

    const strict = tighten(structuredClone(original) as Record<string, any>, twins);
    strict.$id = v2IdFor(id);
    server.addSchema(strict);
  }
}

function v2IdFor(id: string): string {
  return `v2${id[0].toUpperCase()}${id.slice(1)}`;
}

/**
 * Make every object in a schema reject keys it does not declare, and point any
 * `$ref` at its v2 twin so the strictness reaches nested schemas too.
 */
function tighten(node: unknown, twins: Set<string>): any {
  if (Array.isArray(node)) {
    return node.map((item) => tighten(item, twins));
  }
  if (!node || typeof node !== 'object') {
    return node;
  }

  const schema = node as Record<string, any>;

  if (typeof schema.$ref === 'string') {
    const target = v2IdFor(schema.$ref.replace(/#$/, ''));
    if (twins.has(target)) {
      schema.$ref = `${target}#`;
    }
  }

  if (schema.properties && typeof schema.properties === 'object') {
    schema.additionalProperties = false;
    schema.propertyNames = { enum: Object.keys(schema.properties) };
  }

  for (const [key, value] of Object.entries(schema)) {
    // Property names are keys, not schemas - recursing into them would treat a
    // field called `properties` or `items` as a schema keyword.
    if (key === 'properties') {
      for (const [name, sub] of Object.entries(value as Record<string, unknown>)) {
        (value as Record<string, unknown>)[name] = tighten(sub, twins);
      }
      continue;
    }
    schema[key] = tighten(value, twins);
  }

  return schema;
}
