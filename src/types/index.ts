/**
 * API Type Definitions
 */

import type { MiawClientOptions } from 'miaw-core';

// ============================================================================
// Instance Types
// ============================================================================

export type ConnectionState =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'qr_required';

/**
 * Per-instance MiawClient options accepted over the API. Deliberately a subset:
 * transport escape hatches (`agent`/`fetchAgent`) and paths are server-owned.
 */
export type InstanceClientOptions = Pick<
  MiawClientOptions,
  | 'debug'
  | 'autoReconnect'
  | 'maxReconnectAttempts'
  | 'reconnectDelay'
  | 'syncFullHistory'
  | 'browser'
  | 'proxy'
  | 'usePairingCode'
  | 'phoneNumber'
  | 'messageRetentionDays'
>;

export interface InstanceConfig {
  instanceId: string;
  webhookUrl?: string;
  webhookEvents?: WebhookEvent[];
  webhookEnabled?: boolean;
  clientOptions?: InstanceClientOptions;
}

export interface InstanceState {
  instanceId: string;
  status: ConnectionState;
  webhookUrl?: string;
  webhookEvents: WebhookEvent[];
  webhookEnabled: boolean;
  createdAt: Date;
  lastActivity: Date;
  connectedAt?: Date;
  phoneNumber?: string;
  /** Last QR string received (pullable via GET /instances/:id/qr); cleared on connect. */
  lastQr?: string;
  /** Last pairing code received; cleared on connect, like lastQr. */
  lastPairingCode?: string;
  /** Days the sqlite message store keeps messages (0 = all), whoever set it. */
  messageRetentionDays: number;
}

// ============================================================================
// Webhook Types
// ============================================================================

export type WebhookEvent =
  | 'qr'
  | 'pairing_code'
  | 'ready'
  | 'message'
  | 'message_own'
  | 'message_edit'
  | 'message_delete'
  | 'message_reaction'
  | 'message_receipt'
  | 'presence'
  | 'connection'
  | 'disconnected'
  | 'reconnecting'
  | 'error';

export interface WebhookPayload {
  event: WebhookEvent;
  instanceId: string;
  timestamp: number;
  data: any;
}

// ============================================================================
// Message Types
// ============================================================================

export interface SendTextOptions {
  quoted?: string;
}

export interface SendMessageResult {
  success: boolean;
  messageId?: string;
  timestamp?: number;
  error?: string;
}

// ============================================================================
// Response Types
// ============================================================================

export interface ApiResponse<T = any> {
  success: true;
  data: T;
}

export interface ApiError {
  success: false;
  error: {
    code: string;
    message: string;
    details?: any;
  };
}

export type ApiResult<T = any> = ApiResponse<T> | ApiError;

// ============================================================================
// HTTP Types
// ============================================================================

export interface HttpError extends Error {
  statusCode: number;
  code: string;
}
