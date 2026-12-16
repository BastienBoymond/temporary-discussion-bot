import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readConfig, readRegistrationConfig } from '../src/config.js';
import { safeError } from '../src/errors.js';

test('requires a token and validates cleanup polling without exposing secrets', () => {
  assert.throws(() => readConfig({}), /Set DISCORD_TOKEN/);
  for (const value of ['0', 'NaN', '1.5', '301', '']) {
    assert.throws(
      () =>
        readConfig({
          DISCORD_TOKEN: 'test-secret',
          CLEANUP_POLL_SECONDS: value,
        }),
      /between 5 and 300/,
    );
  }
  assert.equal(readConfig({ DISCORD_TOKEN: 'test-secret' }).pollMs, 30_000);
});

test('registration requires an application ID and rejects invalid provided IDs', () => {
  assert.throws(
    () => readRegistrationConfig({ DISCORD_TOKEN: 'test-secret' }),
    /DISCORD_APPLICATION_ID/,
  );
  assert.throws(
    () =>
      readRegistrationConfig({
        DISCORD_TOKEN: 'test-secret',
        DISCORD_APPLICATION_ID: 'not-an-id',
        DISCORD_GUILD_ID: '123456789012345678',
      }),
    /must be a Discord ID/,
  );
  assert.throws(
    () =>
      readRegistrationConfig({
        DISCORD_TOKEN: 'test-secret',
        DISCORD_APPLICATION_ID: '123456789012345678',
        DISCORD_GUILD_ID: 'not-an-id',
      }),
    /guildId must be a Discord ID/,
  );
});

test('registration defaults to global commands without a server ID', () => {
  for (const guildId of [undefined, '', '   ']) {
    const config = readRegistrationConfig({
      DISCORD_TOKEN: 'test-secret',
      DISCORD_APPLICATION_ID: '123456789012345678',
      ...(guildId === undefined ? {} : { DISCORD_GUILD_ID: guildId }),
    });
    assert.equal(config.guildId, undefined);
    assert.equal(config.applicationId, '123456789012345678');
  }
});

test('registration preserves an optional server ID for targeted testing', () => {
  const config = readRegistrationConfig({
    DISCORD_TOKEN: 'test-secret',
    DISCORD_APPLICATION_ID: '123456789012345678',
    DISCORD_GUILD_ID: ' 234567890123456789 ',
  });
  assert.equal(config.guildId, '234567890123456789');
});

test('safe errors never log Discord request objects or arbitrary exception messages', () => {
  assert.equal(
    safeError({ code: 50013, requestBody: { token: 'test-secret' } }),
    'Request failed (code 50013).',
  );
  assert.ok(!safeError(new Error('test-secret')).includes('test-secret'));
});
