import { readFileSync } from 'fs';
import { resolve } from 'path';
import { parse } from 'dotenv';
import {
  envValidationSchema,
  KNOWN_INSECURE_JWT_SECRETS,
} from './env.validation';
import {
  AUTH_LOGIN_THROTTLE,
  AUTH_REFRESH_THROTTLE,
} from '../auth/auth-rate-limit';
import { CLIENT_ERROR_THROTTLE } from '../client-errors/client-errors-rate-limit';
import { defaultThrottleLimit } from '../common/throttler/default-throttle';

const baseEnv = {
  POSTGRES_HOST: 'localhost',
  POSTGRES_PORT: '5432',
  POSTGRES_USER: 'u',
  POSTGRES_PASSWORD: 'p',
  POSTGRES_DB: 'db',
  JWT_SECRET: 'x'.repeat(32),
  REDIS_HOST: 'localhost',
  REDIS_PORT: '6379',
  MQTT_HOST: 'localhost',
  MQTT_PORT: '1883',
  MQTT_BACKEND_PASSWORD: 'mqtt-backend-test-password',
};

describe('envValidationSchema — AI insights', () => {
  it('defaults to disabled and needs no GROQ_API_KEY', () => {
    const { error, value } = envValidationSchema.validate(baseEnv);
    expect(error).toBeUndefined();
    expect(value.AI_INSIGHTS_ENABLED).toBe(false);
    expect(value.GROQ_MODEL).toBe('llama-3.1-8b-instant');
    expect(value.AI_INSIGHTS_TIMEOUT_MS).toBe(4000);
  });

  it('accepts an empty GROQ_API_KEY while disabled', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      AI_INSIGHTS_ENABLED: 'false',
      GROQ_API_KEY: '',
    });
    expect(error).toBeUndefined();
  });

  it('fails at boot when enabled without a GROQ_API_KEY', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      AI_INSIGHTS_ENABLED: 'true',
      GROQ_API_KEY: '',
    });
    expect(error).toBeDefined();
    expect(error?.message).toContain('GROQ_API_KEY');
  });

  it('passes when enabled with a key', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      AI_INSIGHTS_ENABLED: 'true',
      GROQ_API_KEY: 'gsk_test',
    });
    expect(error).toBeUndefined();
  });
});

describe('envValidationSchema — MQTT auth', () => {
  it('fails to boot without MQTT_BACKEND_PASSWORD (no default — the broker denies anonymous connections)', () => {
    const { MQTT_BACKEND_PASSWORD: _omit, ...withoutPassword } = baseEnv;
    const { error } = envValidationSchema.validate(withoutPassword);
    expect(error).toBeDefined();
    expect(error?.message).toContain('MQTT_BACKEND_PASSWORD');
  });

  it('fails to boot with a blank MQTT_BACKEND_PASSWORD', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      MQTT_BACKEND_PASSWORD: '',
    });
    expect(error).toBeDefined();
  });

  it('boots with MQTT_BACKEND_PASSWORD set', () => {
    const { error } = envValidationSchema.validate(baseEnv);
    expect(error).toBeUndefined();
  });
});

describe('envValidationSchema — MQTT_BACKEND_CLIENT_ID (BJM-3)', () => {
  it('is optional: the backend falls back to its default stable client id', () => {
    const { error, value } = envValidationSchema.validate(baseEnv);
    expect(error).toBeUndefined();
    expect(value.MQTT_BACKEND_CLIENT_ID).toBeUndefined();
  });

  it('accepts a blank value (an unset line copied from .env.example)', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      MQTT_BACKEND_CLIENT_ID: '',
    });
    expect(error).toBeUndefined();
  });

  it('accepts a custom id', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      MQTT_BACKEND_CLIENT_ID: 'maintelic-backend-prod_1.eu',
    });
    expect(error).toBeUndefined();
  });

  it.each(['has space', 'slash/ed', 'ünïcode', 'a'.repeat(129)])(
    'rejects an unusable id (%s) at boot instead of at the broker',
    (clientId) => {
      const { error } = envValidationSchema.validate({
        ...baseEnv,
        MQTT_BACKEND_CLIENT_ID: clientId,
      });
      expect(error).toBeDefined();
      expect(error?.message).toContain('MQTT_BACKEND_CLIENT_ID');
    },
  );
});

describe('envValidationSchema — production JWT_SECRET boot check', () => {
  it('fails to boot in production with a secret shorter than 32 characters', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      NODE_ENV: 'production',
      JWT_SECRET: 'x'.repeat(31),
    });
    expect(error).toBeDefined();
    expect(error?.message).toContain('JWT_SECRET');
  });

  it.each(KNOWN_INSECURE_JWT_SECRETS)(
    'fails to boot in production with the known placeholder value %p',
    (placeholder) => {
      const { error } = envValidationSchema.validate({
        ...baseEnv,
        NODE_ENV: 'production',
        JWT_SECRET: placeholder,
      });
      expect(error).toBeDefined();
    },
  );

  it('rejects a known placeholder in production even when it is 32+ characters on its own (not just caught by the length rule)', () => {
    const longPlaceholder = 'example-secret-key-change-in-production';
    expect(longPlaceholder.length).toBeGreaterThanOrEqual(32);
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      NODE_ENV: 'production',
      JWT_SECRET: longPlaceholder,
    });
    expect(error).toBeDefined();
    expect(error?.message).toContain('placeholder');
  });

  it('allows a known placeholder value outside production as long as it is 32+ characters (existing dev behavior preserved)', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      NODE_ENV: 'development',
      JWT_SECRET: 'example-secret-key-change-in-production',
    });
    expect(error).toBeUndefined();
  });

  it('boots in production with a long, unique secret', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      NODE_ENV: 'production',
      JWT_SECRET: 'a-sufficiently-long-and-unique-production-secret',
    });
    expect(error).toBeUndefined();
  });

  it('still enforces the 32-character minimum outside production (existing behavior preserved)', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      NODE_ENV: 'development',
      JWT_SECRET: 'x'.repeat(31),
    });
    expect(error).toBeDefined();
  });
});

describe('envValidationSchema — admin seed variables', () => {
  it('does not inject default admin credentials', () => {
    const { value } = envValidationSchema.validate(baseEnv);
    expect(value.DEFAULT_ADMIN_EMAIL).toBeUndefined();
    expect(value.DEFAULT_ADMIN_PASSWORD).toBeUndefined();
  });

  it('still boots when the seed variables are present but blank', () => {
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      DEFAULT_ADMIN_EMAIL: '',
      DEFAULT_ADMIN_PASSWORD: '',
    });
    expect(error).toBeUndefined();
  });
});

describe('envValidationSchema — rate-limit variables', () => {
  // Each variable paired with the runtime reader that supplies its default
  // when the value is unset or blank.
  const rateLimits = [
    ['AUTH_LOGIN_RATE_LIMIT', () => AUTH_LOGIN_THROTTLE.limit(), 5],
    ['AUTH_REFRESH_RATE_LIMIT', () => AUTH_REFRESH_THROTTLE.limit(), 10],
    ['CLIENT_ERROR_RATE_LIMIT', () => CLIENT_ERROR_THROTTLE.limit(), 20],
    ['DEFAULT_RATE_LIMIT', () => defaultThrottleLimit(), 60],
  ] as const;
  const names = rateLimits.map(([name]) => name);

  describe.each(rateLimits)('%s', (name, readLimit, productionDefault) => {
    const saved = process.env[name];
    afterEach(() => {
      if (saved === undefined) delete process.env[name];
      else process.env[name] = saved;
    });

    it('is optional: unset passes validation and stays unset', () => {
      const { error, value } = envValidationSchema.validate(baseEnv);
      expect(error).toBeUndefined();
      expect(value[name]).toBeUndefined();
    });

    it('accepts a blank value (an unset line copied from .env.example) and leaves it blank', () => {
      const { error, value } = envValidationSchema.validate({
        ...baseEnv,
        [name]: '',
      });
      expect(error).toBeUndefined();
      expect(value[name]).toBe('');
    });

    it('treats blank and unset identically at runtime: both give the production default', () => {
      delete process.env[name];
      expect(readLimit()).toBe(productionDefault);
      process.env[name] = '';
      expect(readLimit()).toBe(productionDefault);
    });

    it('still accepts an explicit positive integer, converted to a number, and the runtime uses it', () => {
      const { error, value } = envValidationSchema.validate({
        ...baseEnv,
        [name]: '1000',
      });
      expect(error).toBeUndefined();
      expect(value[name]).toBe(1000);
      process.env[name] = '1000';
      expect(readLimit()).toBe(1000);
    });

    it.each(['abc', '0', '-1', '1.5', ' ', '5x'])(
      'still rejects the non-empty invalid value %p',
      (bad) => {
        const { error } = envValidationSchema.validate({
          ...baseEnv,
          [name]: bad,
        });
        expect(error).toBeDefined();
        expect(error?.message).toContain(name);
      },
    );
  });

  it('accepts every rate-limit line exactly as written in .env.example', () => {
    const example = parse(
      readFileSync(resolve(__dirname, '../../../.env.example')),
    );
    const fromExample = Object.fromEntries(
      names
        .filter((name) => name in example)
        .map((name) => [name, example[name]]),
    );
    // Guard against the check silently covering nothing.
    expect(Object.keys(fromExample).length).toBeGreaterThan(0);
    const { error } = envValidationSchema.validate({
      ...baseEnv,
      ...fromExample,
    });
    expect(error).toBeUndefined();
  });
});
