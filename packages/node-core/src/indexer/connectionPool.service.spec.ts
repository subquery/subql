// Copyright 2020-2025 SubQuery Pte Ltd authors & contributors
// SPDX-License-Identifier: GPL-3.0

import {delay} from '@subql/common';
import {ApiErrorType, ConnectionPoolStateManager, getLogger, IApiConnectionSpecific, NodeConfig} from '..';
import {ConnectionPoolService} from './connectionPool.service';

async function waitFor(conditionFn: () => boolean, timeout = 50000, interval = 100): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const startTime = Date.now();
    const checkCondition = () => {
      if (conditionFn()) {
        resolve();
      } else if (Date.now() - startTime > timeout) {
        reject(new Error(`Timed out waiting for ${conditionFn.name} after ${timeout}ms`));
      } else {
        setTimeout(checkCondition, interval);
      }
    };
    checkCondition();
  });
}

const mockApiConnection: IApiConnectionSpecific = {
  apiConnect: jest.fn(),
  apiDisconnect: jest.fn(),
  handleError: jest.fn(),
  safeApi: jest.fn(),
  unsafeApi: jest.fn(),
  fetchBlocks: jest.fn(),
  networkMeta: {
    chain: '',
    specName: '',
    genesisHash: '',
  },
};

const TEST_URL = 'https://example.com/api';

describe('ConnectionPoolService', () => {
  let connectionPoolService: ConnectionPoolService<typeof mockApiConnection>;
  let stateManager: ConnectionPoolStateManager<typeof mockApiConnection>;
  const nodeConfig: NodeConfig = new NodeConfig({
    batchSize: 1,
    subquery: 'example',
  });
  const allConnectionsRemoved = jest.fn(() => {
    /* nothing*/
  });

  beforeEach(async () => {
    stateManager = new ConnectionPoolStateManager(allConnectionsRemoved);
    connectionPoolService = new ConnectionPoolService<typeof mockApiConnection>(nodeConfig, stateManager);
    await connectionPoolService.addToConnections(mockApiConnection, TEST_URL);
  });

  afterEach(async () => {
    // Clean up timeouts/intervals
    await Promise.all([stateManager.onApplicationShutdown(), connectionPoolService.onApplicationShutdown()]);
    jest.clearAllMocks();
  });

  describe('handleApiDisconnects', () => {
    it('should handle successful reconnection on the first attempt', async () => {
      (mockApiConnection.apiConnect as any).mockImplementation(() => Promise.resolve());
      const apiConnectSpy = jest.spyOn(mockApiConnection, 'apiConnect');

      (connectionPoolService as any).handleApiDisconnects(TEST_URL);

      await waitFor(() => (mockApiConnection.apiConnect as any).mock.calls.length === 1);
      expect(apiConnectSpy).toHaveBeenCalledTimes(1);
      expect(connectionPoolService.numConnections).toBe(1);
    }, 10000);

    it('should handle successful reconnection after multiple attempts', async () => {
      (mockApiConnection.apiConnect as any)
        .mockImplementationOnce(() => Promise.reject(new Error('Reconnection failed')))
        .mockImplementationOnce(() => Promise.reject(new Error('Reconnection failed')))
        .mockImplementation(() => Promise.resolve());

      const apiConnectSpy = jest.spyOn(mockApiConnection, 'apiConnect');

      (connectionPoolService as any).handleApiDisconnects(TEST_URL);

      await waitFor(() => (mockApiConnection.apiConnect as any).mock.calls.length === 3);
      expect(apiConnectSpy).toHaveBeenCalledTimes(3);
      expect(connectionPoolService.numConnections).toBe(1);
    }, 20000);

    it('should handle failed reconnection after max attempts', async () => {
      (mockApiConnection.apiConnect as any).mockImplementation(() => Promise.reject(new Error('Reconnection failed')));
      const apiConnectSpy = jest.spyOn(mockApiConnection, 'apiConnect');

      (connectionPoolService as any).handleApiDisconnects(TEST_URL);

      await waitFor(() => (mockApiConnection.apiConnect as any).mock.calls.length === 5);
      expect(apiConnectSpy).toHaveBeenCalledTimes(5);
      expect(connectionPoolService.numConnections).toBe(0);

      // Application would exit under normal circumstances as there is only one connection
      expect(allConnectionsRemoved).toHaveBeenCalledTimes(1);
    }, 50000);

    it('should call handleApiDisconnects only once when multiple connection errors are triggered', async () => {
      // Create another connection to remove a special case, TODO fix this weird behaviour
      await connectionPoolService.addToConnections(mockApiConnection, `${TEST_URL}/2`);
      // Mock apiConnection.apiConnect() to not resolve for a considerable time
      (mockApiConnection.apiConnect as any).mockImplementation(() => delay(10));

      const handleApiDisconnectsSpy = jest.spyOn(connectionPoolService as any, 'handleApiDisconnects');

      // Trigger handleApiError with connection issue twice
      void connectionPoolService.handleApiError(TEST_URL, {
        name: 'ConnectionError',
        errorType: ApiErrorType.Connection,
        message: 'Connection error',
      });
      void connectionPoolService.handleApiError(TEST_URL, {
        name: 'ConnectionError',
        errorType: ApiErrorType.Connection,
        message: 'Connection error',
      });

      // Wait for a while to see if handleApiDisconnects gets called multiple times
      await delay(5);

      expect(handleApiDisconnectsSpy).toHaveBeenCalledTimes(1);
    }, 15000);
  });

  describe('Rate limit endpoint delay', () => {
    it('call delay', async () => {
      const logger = getLogger('connection-pool');
      const consoleSpy = jest.spyOn(logger, 'info');

      await connectionPoolService.addToConnections(mockApiConnection, TEST_URL);
      await connectionPoolService.addToConnections(mockApiConnection, `${TEST_URL}/2`);
      await connectionPoolService.handleApiError(TEST_URL, {
        name: 'timeout',
        errorType: ApiErrorType.Timeout,
        message: 'timeout error',
      });
      await connectionPoolService.handleApiError(`${TEST_URL}/2`, {
        name: 'DefaultError',
        errorType: ApiErrorType.Default,
        message: 'Default error',
      });
      await (connectionPoolService as any).flushResultCache();

      await connectionPoolService.api.fetchBlocks([34365]);

      expect(consoleSpy).toHaveBeenCalledWith('throtling on ratelimited endpoint 10s');
      consoleSpy.mockRestore();
    }, 30000);
  });
});

describe('ConnectionPoolService.readHead', () => {
  const primary = 'https://primary.example';
  const backup = 'https://backup.example';
  const timeout = new Error('request timed out');
  const config = new NodeConfig({subquery: 'example', batchSize: 100, primaryNetworkEndpoint: [primary, {}]});
  const connection = (endpoint: string): IApiConnectionSpecific<string> => ({
    ...mockApiConnection,
    unsafeApi: endpoint,
    handleError: (error) => ({
      name: error.name,
      message: error.message,
      errorType: error === timeout ? ApiErrorType.Timeout : ApiErrorType.Default,
    }),
  });
  let state: ConnectionPoolStateManager<IApiConnectionSpecific<string>>;
  let pool: ConnectionPoolService<IApiConnectionSpecific<string>>;

  beforeEach(async () => {
    state = new ConnectionPoolStateManager();
    pool = new ConnectionPoolService(config, state);
    await pool.addToConnections(connection(primary), primary);
  });

  afterEach(async () => {
    await state.onApplicationShutdown();
    jest.useRealTimers();
  });

  it('moves the next poll to a healthy peer without waiting for a block batch', async () => {
    await pool.addToConnections(connection(backup), backup);
    const read = jest.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(42);

    await expect(pool.readHead(read)).rejects.toBe(timeout);
    await expect(pool.readHead(read)).resolves.toBe(42);
    expect(read.mock.calls).toEqual([[primary], [backup]]);
  });

  it('attributes concurrent timeouts to the original endpoint only once', async () => {
    await pool.addToConnections(connection(backup), backup);
    let fail!: (error: Error) => void;
    const lookup = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const pending = pool.readHead(() => lookup);

    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);
    expect(pool.api.unsafeApi).toBe(backup);
    fail(timeout);
    await expect(pending).rejects.toBe(timeout);
    expect(await state.getFieldValue(primary, 'failureCount')).toBe(1);
    expect(await state.getFieldValue(backup, 'failureCount')).toBe(0);
  });

  it('returns to the recovered primary during head-only polling and can suspend it again', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);
    jest.advanceTimersByTime(10000);
    expect(await state.getFieldValue(primary, 'rateLimited')).toBe(false);
    await expect(pool.readHead((client) => Promise.resolve(client))).resolves.toBe(backup);
    expect(pool.api.unsafeApi).toBe(primary);
    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);
    expect(pool.api.unsafeApi).toBe(backup);
  });

  it('can suspend a previously rate-limited primary without removing its throttle', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    await state.handleApiError(primary, ApiErrorType.RateLimit);
    jest.advanceTimersByTime(10000);
    await pool.handleConnectionStateChange();
    expect(pool.api.unsafeApi).toBe(primary);

    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);
    expect(pool.api.unsafeApi).toBe(backup);
    jest.advanceTimersByTime(20000);
    expect(await state.getFieldValue(primary, 'rateLimited')).toBe(true);
  });

  it('preserves the error if the timed-out endpoint has already been removed', async () => {
    await pool.addToConnections(connection(backup), backup);
    await pool.addToConnections(connection('https://third.example'), 'https://third.example');
    const pending = pool.readHead(async () => {
      await state.removeFromConnections(primary);
      throw timeout;
    });
    await expect(pending).rejects.toBe(timeout);
    expect(pool.api.unsafeApi).not.toBe(primary);
  });

  it('preserves each read outcome when selection or timeout reporting fails', async () => {
    const read = jest.fn().mockResolvedValueOnce(42).mockRejectedValueOnce(timeout);
    jest.spyOn(state, 'getNextConnectedEndpoint').mockRejectedValueOnce(new Error('selection failed'));
    jest.spyOn(state, 'handleBatchApiError').mockRejectedValueOnce(new Error('reporting failed'));

    await expect(pool.readHead(read)).resolves.toBe(42);
    await expect(pool.readHead(read)).rejects.toBe(timeout);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it('preserves a rate limit received during timeout backoff without penalizing the peer twice', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    await state.handleBatchApiError([
      {endpoint: primary, errorType: ApiErrorType.Timeout},
      {endpoint: primary, errorType: ApiErrorType.RateLimit},
    ]);
    jest.advanceTimersByTime(10000);
    expect(await state.getFieldValue(primary, 'backoffDelay')).toBe(0);
    expect(await state.getFieldValue(primary, 'failureCount')).toBe(1);
    expect(await state.getFieldValue(primary, 'rateLimited')).toBe(true);
  });

  it('does not leave a recovery timer when removal overlaps timeout reporting', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    const report = state.handleApiError(primary, ApiErrorType.Timeout);
    await state.removeFromConnections(primary);
    await report;
    expect(jest.getTimerCount()).toBe(0);
  });

  it('cancels pending recovery when an endpoint is removed', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    await state.handleApiError(primary, ApiErrorType.Timeout);
    await state.removeFromConnections(primary);
    expect(jest.getTimerCount()).toBe(0);
    jest.advanceTimersByTime(10000);
    expect(await state.getNextConnectedEndpoint()).toBe(backup);
  });

  it('does not let an old timer end a new suspension on a replacement connection', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    await state.handleApiError(primary, ApiErrorType.Timeout);
    jest.advanceTimersByTime(5000);
    await pool.addToConnections(connection(primary), primary);
    await state.handleApiError(primary, ApiErrorType.Timeout);
    jest.advanceTimersByTime(5000);
    expect(await state.getNextConnectedEndpoint()).toBe(backup);
    jest.advanceTimersByTime(5000);
    expect(await state.getNextConnectedEndpoint()).toBe(primary);
  });

  it('keeps a worker on its local connection when the host primary recovers', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);

    // This worker shares the host state but only has a client for the backup.
    const worker = new ConnectionPoolService(config, state);
    const fetchBlocks = jest.fn().mockResolvedValue([]);
    await worker.addToConnections({...connection(backup), fetchBlocks}, backup);
    expect(worker.api.unsafeApi).toBe(backup);

    jest.advanceTimersByTime(10000);
    await worker.api.fetchBlocks([10]);
    await worker.api.fetchBlocks([11]);
    expect(fetchBlocks.mock.calls).toEqual([[[10]], [[11]]]);
    expect(await state.getNextConnectedEndpoint()).toBe(primary);
    await worker.onApplicationShutdown();
  });

  it('can select a recovered peer after repeated timeouts exhaust its score', async () => {
    jest.useFakeTimers();
    await pool.addToConnections(connection(backup), backup);
    for (let i = 0; i < 10; i++) {
      await state.handleApiError(backup, ApiErrorType.Timeout);
      jest.advanceTimersByTime(320000);
    }
    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);
    expect(pool.api.unsafeApi).toBe(backup);
  });

  it('keeps the only endpoint available after a timeout', async () => {
    await expect(pool.readHead(() => Promise.reject(timeout))).rejects.toBe(timeout);
    expect(pool.api.unsafeApi).toBe(primary);
  });

  it('does not penalize endpoints for unrelated read errors', async () => {
    await pool.addToConnections(connection(backup), backup);
    const error = new Error('invalid header');
    await expect(pool.readHead(() => Promise.reject(error))).rejects.toBe(error);
    expect(await state.getFieldValue(primary, 'failureCount')).toBe(0);
    expect(pool.api.unsafeApi).toBe(primary);
  });
});
