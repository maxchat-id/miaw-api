/**
 * Unit tests for instance registry persistence
 *
 * clientOptions must survive a restart: without them a restored instance falls
 * back to miaw-core defaults (syncFullHistory defaults to true), so anything
 * set at provisioning time is silently lost on the first restart.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { promises as fs } from 'fs';
import os from 'os';
import path from 'path';

const coreMock = vi.hoisted(() => ({
  options: [] as any[],
  onConnect: undefined as (() => Promise<void>) | undefined,
}));

vi.mock('miaw-core', () => {
  class MiawClient {
    getRuntimeOptions = vi.fn(() => ({ messageRetentionDays: 90 }));
    on = vi.fn().mockReturnThis();
    removeAllListeners = vi.fn();
    disconnect = vi.fn();
    dispose = vi.fn().mockResolvedValue(undefined);
    connect = vi.fn(() => coreMock.onConnect?.() ?? Promise.resolve());
    constructor(opts: unknown) {
      coreMock.options.push(opts);
    }
  }
  return {
    MiawClient,
    validateProxyConfig: () => true,
    maskProxyUrl: (proxy: string) => proxy,
  };
});

import { InstanceManager } from '../../../src/services/InstanceManager';

let sessionPath: string;

function makeManager(): InstanceManager {
  return new InstanceManager({
    sessionPath,
    webhookSecret: 'test-secret',
    webhookTimeout: 1000,
    webhookMaxRetries: 3,
    webhookRetryDelay: 1000,
  });
}

async function readRegistry(): Promise<any[]> {
  return JSON.parse(await fs.readFile(path.join(sessionPath, 'instances.json'), 'utf8'));
}

describe('instance registry persistence', () => {
  beforeEach(async () => {
    coreMock.options.length = 0;
    coreMock.onConnect = undefined;
    sessionPath = await fs.mkdtemp(path.join(os.tmpdir(), 'miaw-registry-'));
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    // restore() leaves background connects/persists in flight, which can
    // recreate files mid-teardown; retry rather than fail on ENOTEMPTY.
    await fs.rm(sessionPath, { recursive: true, force: true, maxRetries: 5, retryDelay: 20 });
  });

  it('persists clientOptions so they survive a restart', async () => {
    const manager = makeManager();
    await manager.createInstance({
      instanceId: 'bot',
      clientOptions: { syncFullHistory: false, autoReconnect: false },
    });

    const registry = await vi.waitFor(readRegistry);

    expect(registry[0].clientOptions).toEqual({
      syncFullHistory: false,
      autoReconnect: false,
    });
  });

  it('omits proxy from the registry file', async () => {
    const manager = makeManager();
    await manager.createInstance({
      instanceId: 'bot',
      clientOptions: {
        syncFullHistory: false,
        proxy: 'http://user:hunter2@proxy.test:8080',
      },
    });

    const registry = await vi.waitFor(readRegistry);

    expect(registry[0].clientOptions).toEqual({ syncFullHistory: false });
    expect(JSON.stringify(registry)).not.toContain('hunter2');
  });

  it('leaves clientOptions undefined when the instance set none', async () => {
    const manager = makeManager();
    await manager.createInstance({ instanceId: 'bot' });

    const registry = await vi.waitFor(readRegistry);

    expect(registry[0].clientOptions).toBeUndefined();
  });

  it('restores the persisted clientOptions onto the rebuilt client', async () => {
    const manager = makeManager();
    await manager.createInstance({
      instanceId: 'bot',
      clientOptions: { syncFullHistory: false },
    });
    await vi.waitFor(readRegistry);

    coreMock.options.length = 0;
    await makeManager().restore();

    expect(coreMock.options).toHaveLength(1);
    expect(coreMock.options[0]).toMatchObject({
      instanceId: 'bot',
      syncFullHistory: false,
    });
  });

  it('rebuilds with core defaults when nothing was persisted (regression guard)', async () => {
    await fs.writeFile(
      path.join(sessionPath, 'instances.json'),
      JSON.stringify([{ instanceId: 'bot', webhookEnabled: false }]),
    );

    await makeManager().restore();

    // No syncFullHistory key at all — miaw-core then defaults it to true.
    expect(coreMock.options[0].syncFullHistory).toBeUndefined();
  });

  it('yields to health checks between restored client connects', async () => {
    await fs.writeFile(
      path.join(sessionPath, 'instances.json'),
      JSON.stringify([{ instanceId: 'bot-a' }, { instanceId: 'bot-b' }, { instanceId: 'bot-c' }]),
    );
    const events: string[] = [];
    let connectCount = 0;
    coreMock.onConnect = async () => {
      events.push(`connect-${++connectCount}`);
      if (connectCount === 1) {
        setImmediate(() => events.push('health'));
      }
    };

    await makeManager().restore();

    expect(events).toEqual([]);
    await vi.waitFor(() => {
      expect(events).toEqual(['connect-1', 'health', 'connect-2', 'connect-3']);
    });
  });

  it('cancels background restore connects when disposal begins', async () => {
    await fs.writeFile(
      path.join(sessionPath, 'instances.json'),
      JSON.stringify([{ instanceId: 'bot-a' }, { instanceId: 'bot-b' }]),
    );
    const connects: string[] = [];
    coreMock.onConnect = async () => {
      connects.push('connected');
    };
    const manager = makeManager();

    await manager.restore();
    await manager.dispose();
    await new Promise((resolve) => setImmediate(resolve));

    expect(connects).toEqual([]);
  });

  it('drains queued registry writes before clearing shutdown state', async () => {
    const manager = makeManager();
    const rename = fs.rename.bind(fs);
    let releaseRename!: () => void;
    let markRenameStarted!: () => void;
    const renameStarted = new Promise<void>((resolve) => {
      markRenameStarted = resolve;
    });
    const renameGate = new Promise<void>((resolve) => {
      releaseRename = resolve;
    });

    vi.spyOn(fs, 'rename').mockImplementationOnce(async (oldPath, newPath) => {
      markRenameStarted();
      await renameGate;
      return rename(oldPath, newPath);
    });

    await manager.createInstance({ instanceId: 'bot-a' });
    await renameStarted;
    await manager.createInstance({ instanceId: 'bot-b' });

    const disposal = manager.dispose();
    await new Promise((resolve) => setImmediate(resolve));
    releaseRename();
    await disposal;

    await vi.waitFor(async () => {
      expect((await readRegistry()).map((entry) => entry.instanceId)).toEqual(['bot-a', 'bot-b']);
    });
  });
});
