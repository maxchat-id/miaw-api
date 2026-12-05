/**
 * Environment configuration
 */

import type { MiawClientOptions, ProxyRotationStrategy } from 'miaw-core';

// Default values that indicate insecure configuration
const DEFAULT_API_KEY = 'miaw-api-key';
const DEFAULT_WEBHOOK_SECRET = 'webhook-secret';
const PROXY_STRATEGIES = new Set<ProxyRotationStrategy>([
  'deterministic',
  'round-robin',
  'random',
  'weighted',
]);

interface Config {
  // API Configuration
  port: number;
  host: string;
  apiKey: string;
  webhookSecret: string;

  // Public base URL shown in API docs (supports `{subdomain}` template)
  publicServerUrl: string;
  publicServerSubdomain: string;

  // CORS
  corsOrigin: string;

  // Session Storage
  sessionPath: string;

  // Graceful shutdown
  shutdownTimeout: number;

  // Default `syncFullHistory` for instances that do not set one themselves.
  // Undefined leaves miaw-core's own default (full sync on) in place.
  defaultSyncFullHistory?: boolean;

  // Message-store limits for every instance. Undefined leaves miaw-core's own
  // defaults in place (500 per chat, 10000 per instance, no thumbnails).
  maxMessagesPerChat?: number;
  maxStoredMessages?: number;
  storeMessageThumbnails?: boolean;
  // Where every instance keeps its messages, and for how many days the sqlite
  // store keeps them. Undefined leaves miaw-core's defaults (memory, 90 days).
  messageStore?: MiawClientOptions['messageStore'];
  messageRetentionDays?: number;

  // Proxy Pool
  proxyFile?: string;
  proxyStrategy: ProxyRotationStrategy;

  // Webhook Configuration
  webhookTimeout: number;
  webhookMaxRetries: number;
  webhookRetryDelay: number;
  // Hosts (or host:port) exempt from the webhook SSRF address check
  webhookSsrfAllowlist: string[];

  // Logging
  logLevel: string;
}

function parseShutdownTimeout(value: string | undefined): number {
  const timeout = Number(value || '10000');
  if (!Number.isInteger(timeout) || timeout <= 0 || timeout > 2_147_483_647) {
    throw new Error(`Invalid SHUTDOWN_TIMEOUT_MS "${value}". Expected a positive integer.`);
  }
  return timeout;
}

function loadConfig(): Config {
  const config: Config = {
    port: parseInt(process.env.PORT || '3000', 10),
    host: process.env.HOST || '0.0.0.0',
    publicServerUrl: process.env.PUBLIC_SERVER_URL || '',
    publicServerSubdomain: process.env.PUBLIC_SERVER_SUBDOMAIN || 'api',
    apiKey: process.env.API_KEY || DEFAULT_API_KEY,
    webhookSecret: process.env.WEBHOOK_SECRET || DEFAULT_WEBHOOK_SECRET,
    corsOrigin: process.env.CORS_ORIGIN || '*',
    sessionPath: process.env.SESSION_PATH || './sessions',
    shutdownTimeout: parseShutdownTimeout(process.env.SHUTDOWN_TIMEOUT_MS),
    defaultSyncFullHistory: parseOptionalBoolean(
      'MIAW_SYNC_FULL_HISTORY',
      process.env.MIAW_SYNC_FULL_HISTORY,
    ),
    maxMessagesPerChat: parseOptionalCount(
      'MIAW_MAX_MESSAGES_PER_CHAT',
      process.env.MIAW_MAX_MESSAGES_PER_CHAT,
    ),
    maxStoredMessages: parseOptionalCount(
      'MIAW_MAX_STORED_MESSAGES',
      process.env.MIAW_MAX_STORED_MESSAGES,
    ),
    storeMessageThumbnails: parseOptionalBoolean(
      'MIAW_STORE_MESSAGE_THUMBNAILS',
      process.env.MIAW_STORE_MESSAGE_THUMBNAILS,
    ),
    messageStore: parseMessageStore(process.env.MESSAGE_STORE),
    messageRetentionDays: parseOptionalCount(
      'MESSAGE_RETENTION_DAYS',
      process.env.MESSAGE_RETENTION_DAYS,
    ),
    proxyFile: process.env.MIAW_PROXY_FILE || undefined,
    proxyStrategy: parseProxyStrategy(process.env.MIAW_PROXY_STRATEGY),
    webhookTimeout: parseInt(process.env.WEBHOOK_TIMEOUT_MS || '10000', 10),
    webhookMaxRetries: parseInt(process.env.WEBHOOK_MAX_RETRIES || '6', 10),
    webhookRetryDelay: parseInt(process.env.WEBHOOK_RETRY_DELAY_MS || '60000', 10),
    webhookSsrfAllowlist: (process.env.WEBHOOK_SSRF_ALLOWLIST || '')
      .split(',')
      .map((h) => h.trim())
      .filter(Boolean),
    logLevel: process.env.LOG_LEVEL || 'info',
  };

  // Validate configuration and log warnings
  validateConfig(config);

  return config;
}

function parseOptionalBoolean(name: string, value: string | undefined): boolean | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const normalised = value.trim().toLowerCase();
  if (normalised === 'true') {
    return true;
  }
  if (normalised === 'false') {
    return false;
  }
  throw new Error(`Invalid ${name} "${value}". Expected "true" or "false".`);
}

/** A whole number from 0 up; 0 switches the limit off. */
function parseOptionalCount(name: string, value: string | undefined): number | undefined {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const count = Number(value);
  if (!Number.isInteger(count) || count < 0) {
    throw new Error(`Invalid ${name} "${value}". Expected a whole number, 0 or more.`);
  }
  return count;
}

function parseMessageStore(value: string | undefined): MiawClientOptions['messageStore'] {
  if (value === undefined || value.trim() === '') {
    return undefined;
  }
  const kind = value.trim();
  if (kind !== 'memory' && kind !== 'sqlite') {
    throw new Error(`Invalid MESSAGE_STORE "${value}". Expected "memory" or "sqlite".`);
  }
  return kind;
}

function parseProxyStrategy(value: string | undefined): ProxyRotationStrategy {
  const strategy = value || 'deterministic';
  if (!PROXY_STRATEGIES.has(strategy as ProxyRotationStrategy)) {
    throw new Error(
      `Invalid MIAW_PROXY_STRATEGY "${strategy}". Expected one of: ${Array.from(PROXY_STRATEGIES).join(', ')}`,
    );
  }
  return strategy as ProxyRotationStrategy;
}

/**
 * Validate configuration and log security warnings
 */
function validateConfig(config: Config): void {
  const warnings: string[] = [];

  // Check for insecure defaults
  if (config.apiKey === DEFAULT_API_KEY) {
    warnings.push('Using default API key. Set API_KEY environment variable for production.');
  }

  if (config.webhookSecret === DEFAULT_WEBHOOK_SECRET) {
    warnings.push(
      'Using default webhook secret. Set WEBHOOK_SECRET environment variable for production.',
    );
  }

  // Validate port range
  if (config.port < 1 || config.port > 65535) {
    warnings.push(
      `Invalid port ${config.port}. Port must be between 1 and 65535. Defaulting to 3000.`,
    );
    config.port = 3000;
  }

  // Check for open CORS in non-development
  if (config.corsOrigin === '*' && process.env.NODE_ENV === 'production') {
    warnings.push(
      'CORS origin is set to "*" in production. Consider restricting to specific origins.',
    );
  }

  // Log all warnings
  if (warnings.length > 0) {
    console.warn('\n⚠️  Configuration Warnings:');
    warnings.forEach((warning) => {
      console.warn(`   - ${warning}`);
    });
    console.warn('');
  }
}

export const config = loadConfig();
