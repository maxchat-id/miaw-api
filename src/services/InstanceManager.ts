/**
 * Instance Manager Service
 * Manages multiple MiawClient instances
 */

import { EventEmitter } from 'events';
import { promises as fs } from 'fs';
import path from 'path';
import {
  MiawClient,
  MiawClientOptions,
  ConnectionState,
  maskProxyUrl,
  validateProxyConfig,
} from 'miaw-core';
import type { ProxyConfig } from 'miaw-core';
import pino from 'pino';
import { config } from '../config';
import {
  InstanceClientOptions,
  InstanceConfig,
  InstanceState,
  WebhookEvent,
  WebhookPayload,
} from '../types';
import {
  describeProxy,
  type EffectiveProxyInfo,
  type ProxyInput,
  type ProxyPoolService,
  type ProxySource,
} from './ProxyService';

/**
 * Client options as written to the registry file: everything except `proxy`.
 *
 * The registry is plaintext on disk and a proxy URL can carry credentials. A
 * pool-assigned proxy is re-derived on restore anyway (rendezvous hashing on
 * instanceId is deterministic), so only an explicitly pinned proxy is lost —
 * which is already the behaviour today.
 */
function persistableClientOptions(
  options?: InstanceClientOptions,
): InstanceClientOptions | undefined {
  if (!options) {
    return undefined;
  }
  const { proxy, ...rest } = options;
  void proxy;
  return Object.keys(rest).length > 0 ? rest : undefined;
}

interface InstanceManagerOptions {
  sessionPath: string;
  webhookSecret: string;
  webhookTimeout: number;
  webhookMaxRetries: number;
  webhookRetryDelay: number;
  proxyPool?: ProxyPoolService;
  /** Applied to instances that did not set `syncFullHistory` themselves. */
  defaultSyncFullHistory?: boolean;
  /** Message-store settings of every instance; an unset one keeps miaw-core's default. */
  messageStore?: Pick<
    MiawClientOptions,
    | 'maxMessagesPerChat'
    | 'maxStoredMessages'
    | 'storeMessageThumbnails'
    | 'messageStore'
    | 'messageRetentionDays'
  >;
}

interface ManagedInstance {
  config: InstanceConfig;
  client: MiawClient;
  state: InstanceState;
  disconnectTimeout?: NodeJS.Timeout;
  effectiveProxy?: ProxyInput;
  proxySource: ProxySource;
}

/**
 * Manages MiawClient instances
 */
export class InstanceManager extends EventEmitter {
  private instances: Map<string, ManagedInstance> = new Map();
  private options: InstanceManagerOptions;
  private logger: pino.Logger;
  private registryPath: string;
  private backupPath: string;
  /** Serialises registry writes; see persist(). */
  private persistQueue: Promise<void> = Promise.resolve();
  private restoreConnectCancelled = new Set<string>();
  private disposing = false;

  constructor(options: InstanceManagerOptions) {
    super();
    this.options = options;
    // LOG_LEVEL applies here too; a hardcoded level ignored the setting and
    // made the service the loudest thing in a test run.
    this.logger = pino({ level: config.logLevel });
    this.registryPath = path.join(options.sessionPath, 'instances.json');
    this.backupPath = `${this.registryPath}.bak`;
  }

  /**
   * Persist the instance registry (ids, webhook config, client options) so
   * instances survive a restart. Session auth already lives on disk; this
   * restores the list, webhook targets, and per-instance client options that
   * would otherwise be in-memory only.
   */
  private persist(): Promise<void> {
    // Serialised: callers fire this without awaiting, and two `fs.writeFile`
    // calls each open their own O_TRUNC descriptor — if one truncates while the
    // other is mid-write, the loser's tail survives and the file stops parsing.
    this.persistQueue = this.persistQueue.then(() => this.writeRegistry());
    return this.persistQueue;
  }

  private async writeRegistry(): Promise<void> {
    try {
      const registry: InstanceConfig[] = Array.from(this.instances.values()).map((m) => ({
        instanceId: m.state.instanceId,
        webhookUrl: m.state.webhookUrl,
        webhookEvents: m.state.webhookEvents,
        webhookEnabled: m.state.webhookEnabled,
        clientOptions: persistableClientOptions(m.config.clientOptions),
      }));
      await fs.mkdir(path.dirname(this.registryPath), { recursive: true });
      // Write then rename: rename is atomic within a filesystem, so a reader
      // never observes a partially written registry.
      const serialised = JSON.stringify(registry, null, 2);
      const tmpPath = `${this.registryPath}.tmp`;
      await fs.writeFile(tmpPath, serialised);
      await fs.rename(tmpPath, this.registryPath);
      // Last known good copy, so a damaged registry is recoverable without
      // reaching for whatever manual backup happens to exist.
      await fs.writeFile(this.backupPath, serialised);
    } catch (err) {
      this.logger.error({ err }, 'Failed to persist instance registry');
    }
  }

  /**
   * Recreate persisted instances on startup and reconnect them. Sessions live
   * on disk, so connect() resumes without a new QR. Connects run in the
   * background so a slow or failed one never blocks startup.
   */
  async restore(): Promise<void> {
    const registry = await this.readRegistry();
    if (!registry) {
      return; // no registry yet (first boot)
    }

    const restoredClients: Array<{ instanceId: string; client: MiawClient }> = [];
    for (const config of registry) {
      try {
        await this.createInstance(config);
        const client = this.getClient(config.instanceId);
        if (client) {
          restoredClients.push({ instanceId: config.instanceId, client });
        }
      } catch (err) {
        this.logger.error({ instanceId: config.instanceId, err }, 'Restore failed');
      }
    }
    this.logger.info({ count: registry.length }, 'Instances restored');
    void this.connectRestoredClients(restoredClients);
  }

  private async connectRestoredClients(
    restoredClients: Array<{ instanceId: string; client: MiawClient }>,
  ): Promise<void> {
    for (const { instanceId, client } of restoredClients) {
      // connect() synchronously hydrates its message store after its first
      // await. Start after restore returns, then give health requests a turn
      // between clients.
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (this.disposing) return;
      if (this.restoreConnectCancelled.has(instanceId)) continue;
      if (this.instances.get(instanceId)?.client !== client) continue;

      void Promise.resolve(client.connect()).catch((err) =>
        this.logger.error({ instanceId, err }, 'Restore connect failed'),
      );
    }
  }

  /**
   * Read the registry, falling back to the backup when the file is damaged.
   *
   * A missing file is a first boot and returns undefined. A malformed one is an
   * operator-visible fault: it is logged, the backup is tried, and if that is
   * unusable the error propagates rather than letting the process come up with
   * an empty registry and overwrite whatever is still on disk.
   */
  private async readRegistry(): Promise<InstanceConfig[] | undefined> {
    try {
      return JSON.parse(await fs.readFile(this.registryPath, 'utf8'));
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        return undefined;
      }
      this.logger.error(
        { err, registryPath: this.registryPath },
        'Instance registry is unreadable; trying the backup',
      );
      try {
        const backup: InstanceConfig[] = JSON.parse(await fs.readFile(this.backupPath, 'utf8'));
        this.logger.warn(
          { count: backup.length, backupPath: this.backupPath },
          'Recovered the instance registry from its backup',
        );
        return backup;
      } catch (backupErr) {
        this.logger.error(
          { err: backupErr, backupPath: this.backupPath },
          'Backup registry is unusable; refusing to start with an empty registry',
        );
        throw err;
      }
    }
  }

  /**
   * Create a new instance
   */
  async createInstance(config: InstanceConfig): Promise<InstanceState> {
    const { instanceId } = config;

    if (this.instances.has(instanceId)) {
      throw new Error(`Instance ${instanceId} already exists`);
    }

    this.logger.info({ instanceId }, 'Creating instance');

    const storedConfig = this.cloneConfig(config);
    const { proxy: effectiveProxy, source: proxySource } = this.resolveEffectiveProxy(storedConfig);
    const client = this.createClient(storedConfig, effectiveProxy);

    // Set up event handlers
    this.setupClientEvents(instanceId, client);

    // Create state
    const state: InstanceState = {
      instanceId,
      status: 'disconnected',
      webhookEvents: config.webhookEvents || [],
      webhookUrl: config.webhookUrl,
      webhookEnabled: !!config.webhookUrl,
      createdAt: new Date(),
      lastActivity: new Date(),
      messageRetentionDays: client.getRuntimeOptions().messageRetentionDays,
    };

    const managed: ManagedInstance = {
      config: storedConfig,
      client,
      state,
      effectiveProxy,
      proxySource,
    };

    this.instances.set(instanceId, managed);
    void this.persist();

    this.logger.info({ instanceId }, 'Instance created');

    return state;
  }

  /**
   * Get instance state
   */
  getInstance(instanceId: string): InstanceState | null {
    const managed = this.instances.get(instanceId);
    return managed ? managed.state : null;
  }

  /**
   * Connect an instance, but only from a settled-off state.
   *
   * The dashboard polls the connect endpoint every ~10s. Re-entering connect()
   * on a client that is already connected, mid-handshake, waiting on a QR, or
   * auto-reconnecting tears the socket back down and churns the state, so a
   * repeat call is a no-op here. Forcing a socket rebuild is what the restart
   * endpoint is for.
   *
   * Returns the status after the attempt, or undefined if there is no such
   * instance.
   */
  async connectIfIdle(instanceId: string): Promise<ConnectionState | undefined> {
    const managed = this.instances.get(instanceId);
    if (!managed) {
      return undefined;
    }
    if (managed.state.status === 'disconnected') {
      await managed.client.connect();
    }
    // Re-read: updateState() replaces the state object, so the reference above
    // is a stale snapshot once connect() has run.
    return this.instances.get(instanceId)?.state.status;
  }

  /**
   * List all instances
   */
  listInstances(): InstanceState[] {
    return Array.from(this.instances.values()).map((m) => m.state);
  }

  /**
   * Delete instance
   */
  async deleteInstance(instanceId: string): Promise<void> {
    const managed = this.instances.get(instanceId);

    if (!managed) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    this.logger.info({ instanceId }, 'Deleting instance');
    this.restoreConnectCancelled.add(instanceId);

    // Fully tear down the client for ANY status (clears reconnect timer, closes
    // socket, removes listeners). Deleting a still-connecting instance must stop
    // its reconnect loop — otherwise it can emit 'error' after teardown and crash
    // the whole (multi-tenant) process.
    await managed.client.dispose();

    // Delete from map
    this.instances.delete(instanceId);
    void this.persist();

    this.logger.info({ instanceId }, 'Instance deleted');
  }

  /**
   * Update an instance's webhook settings without recreating it.
   * Only the fields present in `updates` are changed; passing
   * `webhookUrl: null` clears the webhook and disables delivery.
   */
  updateWebhook(
    instanceId: string,
    updates: { webhookUrl?: string | null; webhookEvents?: WebhookEvent[] },
  ): InstanceState {
    const managed = this.instances.get(instanceId);

    if (!managed) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    const patch: Partial<InstanceState> = {};

    if ('webhookUrl' in updates) {
      const url = updates.webhookUrl || undefined;
      patch.webhookUrl = url;
      patch.webhookEnabled = !!url;
    }

    if ('webhookEvents' in updates) {
      patch.webhookEvents = updates.webhookEvents || [];
    }

    this.updateState(instanceId, patch);
    void this.persist();
    this.logger.info({ instanceId }, 'Webhook updated');

    return managed.state;
  }

  /**
   * Change how many days an instance keeps messages, on the live client and
   * in the registry, so a restart keeps the value.
   * @throws RangeError when `days` is not a whole number >= 0
   */
  setMessageRetentionDays(instanceId: string, days: number): InstanceState {
    const managed = this.instances.get(instanceId);

    if (!managed) {
      throw new Error(`Instance ${instanceId} not found`);
    }

    // Prunes in the background; a failure there is logged by miaw-core.
    void managed.client.setMessageRetentionDays(days);
    managed.config.clientOptions = { ...managed.config.clientOptions, messageRetentionDays: days };
    this.updateState(instanceId, { messageRetentionDays: days });
    void this.persist();
    this.logger.info({ instanceId, days }, 'Message retention updated');

    return managed.state;
  }

  /**
   * Get MiawClient for instance
   */
  getClient(instanceId: string): MiawClient | null {
    const managed = this.instances.get(instanceId);
    return managed ? managed.client : null;
  }

  getProxy(instanceId: string): EffectiveProxyInfo {
    const managed = this.instances.get(instanceId);
    if (!managed) throw new Error(`Instance ${instanceId} not found`);
    return describeProxy(managed.effectiveProxy, managed.proxySource);
  }

  async replaceProxy(
    instanceId: string,
    proxy?: ProxyConfig | string,
  ): Promise<EffectiveProxyInfo> {
    const managed = this.instances.get(instanceId);
    if (!managed) throw new Error(`Instance ${instanceId} not found`);
    if (managed.state.status !== 'disconnected') {
      throw new Error('Instance must be disconnected before changing its proxy');
    }
    if (proxy !== undefined && !validateProxyConfig(proxy)) {
      throw new Error(`Invalid proxy configuration: ${maskProxyUrl(proxy)}`);
    }
    this.restoreConnectCancelled.add(instanceId);

    const nextClientOptions = { ...(managed.config.clientOptions || {}) };
    if (proxy === undefined) {
      delete nextClientOptions.proxy;
    } else {
      nextClientOptions.proxy = proxy;
    }

    const nextConfig: InstanceConfig = {
      ...managed.config,
      clientOptions: nextClientOptions,
    };
    const { proxy: effectiveProxy, source: proxySource } = this.resolveEffectiveProxy(nextConfig);
    const nextClient = this.createClient(nextConfig, effectiveProxy);

    // Disposed, not only disconnected: the replaced client's message store and
    // retention timer would otherwise stay open beside the new client's.
    await managed.client.dispose();
    managed.client.removeAllListeners();
    this.setupClientEvents(instanceId, nextClient);
    managed.client = nextClient;
    managed.config = nextConfig;
    managed.effectiveProxy = effectiveProxy;
    managed.proxySource = proxySource;

    this.logger.info(
      { instanceId, proxy: describeProxy(effectiveProxy, proxySource) },
      'Instance proxy replaced',
    );
    return this.getProxy(instanceId);
  }

  /**
   * Update instance state
   */
  private updateState(instanceId: string, updates: Partial<InstanceState>): void {
    const managed = this.instances.get(instanceId);
    if (managed) {
      managed.state = { ...managed.state, ...updates, lastActivity: new Date() };
    }
  }

  private cloneConfig(config: InstanceConfig): InstanceConfig {
    return {
      ...config,
      clientOptions: config.clientOptions ? { ...config.clientOptions } : undefined,
      webhookEvents: config.webhookEvents ? [...config.webhookEvents] : undefined,
    };
  }

  private resolveEffectiveProxy(config: InstanceConfig): {
    proxy?: ProxyInput;
    source: ProxySource;
  } {
    const explicit = config.clientOptions?.proxy;
    if (explicit !== undefined) {
      if (!validateProxyConfig(explicit)) {
        throw new Error(`Invalid proxy configuration: ${maskProxyUrl(explicit)}`);
      }
      return { proxy: explicit, source: 'explicit' };
    }

    const pooled = this.options.proxyPool?.select(config.instanceId);
    return pooled ? { proxy: pooled, source: 'pool' } : { source: 'none' };
  }

  private createClient(config: InstanceConfig, proxy?: ProxyInput): MiawClient {
    // The per-instance value wins; the server-wide default only fills the gap,
    // which is what makes it reachable for instances the gateway provisions.
    const syncFullHistory =
      config.clientOptions?.syncFullHistory ?? this.options.defaultSyncFullHistory;
    const messageStore = Object.fromEntries(
      Object.entries(this.options.messageStore ?? {}).filter(([, value]) => value !== undefined),
    );
    const clientOptions: MiawClientOptions = {
      ...messageStore,
      ...config.clientOptions,
      instanceId: config.instanceId,
      sessionPath: this.options.sessionPath,
      debug: config.clientOptions?.debug ?? false,
      ...(syncFullHistory !== undefined ? { syncFullHistory } : {}),
      ...(proxy !== undefined ? { proxy } : {}),
    };
    return new MiawClient(clientOptions);
  }

  /**
   * Set up MiawClient event handlers
   */
  private setupClientEvents(instanceId: string, client: MiawClient): void {
    // Connection state changes
    client.on('connection', (state: ConnectionState) => {
      this.logger.info({ instanceId, state }, 'Connection state changed');
      this.updateState(instanceId, { status: state });

      // Emit webhook event
      this.emitWebhook(instanceId, 'connection', { state });

      if (state === 'connected') {
        // Paired now → drop the cached challenges so a pull returns empty.
        this.updateState(instanceId, { lastQr: undefined, lastPairingCode: undefined });
        const user = (client as any).socket?.user;
        if (user) {
          this.updateState(instanceId, {
            connectedAt: new Date(),
            phoneNumber: user.id?.split('@')[0],
          });
        }
        this.emitWebhook(instanceId, 'ready', {
          instanceId,
          connectedAt: Date.now(),
        });
      } else if (state === 'disconnected') {
        // A pairing code or QR dies with the socket that issued it (miaw-core#24).
        this.updateState(instanceId, { lastQr: undefined, lastPairingCode: undefined });
        this.emitWebhook(instanceId, 'disconnected', {
          reason: 'Disconnected',
        });
      }
    });

    // QR code
    client.on('qr', (qr: string) => {
      this.logger.info({ instanceId }, 'QR code received');
      this.updateState(instanceId, { status: 'qr_required', lastQr: qr });
      this.emitWebhook(instanceId, 'qr', { qr });
    });

    // The pairing code is the alternative to a QR scan and is cached the same
    // way: it expires, so a stale one is worse than none.
    client.on('pairing_code', (code: string) => {
      this.logger.info({ instanceId }, 'Pairing code received');
      this.updateState(instanceId, { status: 'qr_required', lastPairingCode: code });
      this.emitWebhook(instanceId, 'pairing_code', { code });
    });

    // Reconnecting
    client.on('reconnecting', (attempt: number) => {
      this.logger.info({ instanceId, attempt }, 'Reconnecting');
      this.updateState(instanceId, { status: 'reconnecting' });
      this.emitWebhook(instanceId, 'reconnecting', { attempt });
    });

    // Disconnected
    client.on('disconnected', (reason?: string) => {
      this.logger.info({ instanceId, reason }, 'Disconnected');
      this.updateState(instanceId, { status: 'disconnected' });
      this.emitWebhook(instanceId, 'disconnected', { reason });
    });

    // Error
    client.on('error', (error: Error) => {
      // `code` names a message store failure (MESSAGE_STORE_WRITE_FAILED, ...) for alerting.
      const { code } = error as Error & { code?: string };
      this.logger.error({ instanceId, error: error.message, code }, 'Instance error');
      this.emitWebhook(instanceId, 'error', { error: error.message });
    });

    // Message received
    client.on('message', (message: any) => {
      this.logger.debug({ instanceId, messageId: message.id }, 'Message received');
      this.emitWebhook(instanceId, 'message', message);
    });

    // Own outgoing message not sent via the API (e.g. typed on the phone)
    client.on('message_own', (message: any) => {
      this.logger.debug({ instanceId, messageId: message.id }, 'Own message');
      this.emitWebhook(instanceId, 'message_own', message);
    });

    // Message edited
    client.on('message_edit', (edit: any) => {
      this.logger.debug({ instanceId, messageId: edit.messageId }, 'Message edited');
      this.emitWebhook(instanceId, 'message_edit', edit);
    });

    // Message deleted
    client.on('message_delete', (deletion: any) => {
      this.logger.debug({ instanceId, messageId: deletion.messageId }, 'Message deleted');
      this.emitWebhook(instanceId, 'message_delete', deletion);
    });

    // Message reaction
    client.on('message_reaction', (reaction: any) => {
      this.logger.debug({ instanceId, messageId: reaction.messageId }, 'Message reaction');
      this.emitWebhook(instanceId, 'message_reaction', reaction);
    });

    // Message receipt (delivery / read / played)
    client.on('message_receipt', (receipt: any) => {
      this.logger.debug({ instanceId, messageId: receipt.messageId }, 'Message receipt');
      this.emitWebhook(instanceId, 'message_receipt', receipt);
    });

    // Presence update
    client.on('presence', (update: any) => {
      this.logger.debug({ instanceId, jid: update.jid }, 'Presence update');
      this.emitWebhook(instanceId, 'presence', update);
    });

    // Session saved
    client.on('session_saved', () => {
      this.logger.debug({ instanceId }, 'Session saved');
    });
  }

  /**
   * Emit webhook event (actual delivery handled by WebhookDispatcher)
   */
  private emitWebhook(instanceId: string, event: WebhookEvent, data: any): void {
    const managed = this.instances.get(instanceId);
    if (!managed) return;

    // Check if webhook is enabled and event is subscribed
    if (!managed.state.webhookEnabled || !managed.state.webhookUrl) {
      return;
    }

    if (managed.state.webhookEvents.length > 0 && !managed.state.webhookEvents.includes(event)) {
      return;
    }

    const payload: WebhookPayload = {
      event,
      instanceId,
      timestamp: Date.now(),
      data,
    };

    // Emit to be handled by WebhookDispatcher
    this.emit('webhook', managed.state.webhookUrl, payload);
  }

  /**
   * Cleanup all instances
   */
  async dispose(): Promise<void> {
    this.disposing = true;
    this.logger.info('Disposing InstanceManager');

    const managedInstances = Array.from(this.instances.values());
    const disposalErrors: unknown[] = [];
    let nextIndex = 0;

    const disposeNext = async (): Promise<void> => {
      while (nextIndex < managedInstances.length) {
        const managed = managedInstances[nextIndex++];
        try {
          await managed.client.dispose();
        } catch (err) {
          disposalErrors.push(err);
          this.logger.error(
            { instanceId: managed.config.instanceId, err },
            'Error disposing client',
          );
        } finally {
          managed.client.removeAllListeners();
        }
      }
    };

    try {
      const workerCount = Math.min(2, managedInstances.length);
      await Promise.all(Array.from({ length: workerCount }, () => disposeNext()));
      await this.persistQueue;

      if (disposalErrors.length > 0) {
        throw new AggregateError(disposalErrors, 'Failed to dispose one or more clients');
      }
    } finally {
      this.instances.clear();
      this.removeAllListeners();
    }
  }
}
