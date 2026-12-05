/**
 * Query for paging a chat's messages (miaw-core `getChatMessages` options).
 * Neither field given = the in-memory cache, as before paging existed.
 */

import type { FetchChatMessagesOptions } from 'miaw-core';

export const messagePagingQuery = {
  type: 'object',
  properties: {
    limit: {
      type: 'integer',
      minimum: 1,
      maximum: 500,
      description:
        'Messages per page (default 50 when only before is given). Pages run from the newest messages to older ones; each page is oldest first',
    },
    before: {
      type: 'string',
      minLength: 1,
      description: 'nextCursor of the previous page: only older messages',
    },
  },
} as const;

/** The options to pass, or undefined for the cache. */
export function toMessagePaging(query: unknown): FetchChatMessagesOptions | undefined {
  const { limit, before } = (query ?? {}) as FetchChatMessagesOptions;
  if (limit === undefined && before === undefined) return undefined;
  return {
    ...(limit !== undefined ? { limit } : {}),
    ...(before !== undefined ? { before } : {}),
  };
}
