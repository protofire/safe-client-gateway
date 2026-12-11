import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { get } from 'lodash';
import gatewayConfiguration from '@/config/entities/configuration';
import orgConfiguration from '@/config/org/org-configuration';

const variables = (file: string): Array<string> => [
  ...new Set(
    Array.from(
      readFileSync(join(__dirname, file), 'utf8').matchAll(
        /process\.env\.(\w+)/g,
      ),
      (match) => match[1],
    ),
  ),
];

describe('org configuration', () => {
  const saved = { ...process.env };

  afterEach(() => {
    process.env = { ...saved };
  });

  it('falls back to the gateway default for a key it does not define', () => {
    const key = 'csvExport.queue.attempts';
    process.env = {};
    const expected = get(gatewayConfiguration(), key);

    expect(expected).toBeDefined();
    expect(get(orgConfiguration(), key)).toBe(expected);
  });

  it('keeps its own value where the gateway has a different default', () => {
    expect(orgConfiguration().about.name).toBe('cgw-org');
  });

  it.each([
    'db',
    'amqp',
    'application.port',
    'application.runMigrations',
    'relay.ozRelayer.baseUri',
  ])('does not inherit the gateway connection setting %s', (key) => {
    expect(get(orgConfiguration(), key)).toBeUndefined();
  });

  it.each([
    'swaps.api',
    'balances.providers.zerion.currencies',
    'bridge.baseUri',
  ])('takes %s from the gateway', (key) => {
    expect(get(orgConfiguration(), key)).toBeDefined();
  });

  it('reads no gateway variable besides the ones named in the org configuration', () => {
    const SENTINEL = 'gateway-only-value';
    const allowed = new Set(variables('org-configuration.ts'));
    const gatewayOnly = variables('../entities/configuration.ts').filter(
      (name) => !allowed.has(name),
    );
    expect(gatewayOnly).toContain('ZERION_API_KEY');
    expect(gatewayOnly).toContain('JWT_SECRET');
    for (const name of gatewayOnly) process.env[name] = SENTINEL;

    const dump = JSON.stringify(orgConfiguration(), (_, value: unknown) =>
      typeof value === 'bigint' ? value.toString() : value,
    );

    expect(dump).not.toContain(SENTINEL);
  });
});
