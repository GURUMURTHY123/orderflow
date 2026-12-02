/** Integration tests: need Docker Postgres (docker compose up -d postgres). No RabbitMQ. */
module.exports = { preset: 'ts-jest', testEnvironment: 'node', roots: ['<rootDir>/test/integration'], testMatch: ['**/*.spec.ts'], testTimeout: 60000 };
