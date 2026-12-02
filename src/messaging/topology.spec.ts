import { loadConfig } from '../config/app.config';
import { Queues, retryDelayFor, retryQueueName } from './topology';

describe('retry schedule', () => {
  const delays = [1000, 5000, 20000];

  it('walks the configured delays then dead-letters', () => {
    expect(retryDelayFor(0, delays)).toBe(1000);
    expect(retryDelayFor(1, delays)).toBe(5000);
    expect(retryDelayFor(2, delays)).toBe(20000);
    expect(retryDelayFor(3, delays)).toBeNull(); // 4th failure -> DLQ
  });

  it('names retry queues per origin queue and delay', () => {
    expect(retryQueueName(Queues.inventory.name, 5000)).toBe('inventory.order-created.retry.5000ms');
  });

  it('parses RETRY_DELAYS_MS from the environment, ignoring junk', () => {
    expect(loadConfig({ RETRY_DELAYS_MS: '200, 400,abc,0,800' } as NodeJS.ProcessEnv).retryDelaysMs).toEqual([200, 400, 800]);
    expect(loadConfig({} as NodeJS.ProcessEnv).retryDelaysMs).toEqual([1000, 5000, 20000]);
  });

  it('every consumer queue has at least one binding and unique names', () => {
    const names = Object.values(Queues).map((q) => q.name);
    expect(new Set(names).size).toBe(names.length);
    for (const q of Object.values(Queues)) expect(q.bindings.length).toBeGreaterThan(0);
  });
});
