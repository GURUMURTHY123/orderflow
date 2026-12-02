/** End-to-end tests: need Docker Postgres AND RabbitMQ (docker compose up -d postgres rabbitmq). */
module.exports = { preset: 'ts-jest', testEnvironment: 'node', roots: ['<rootDir>/test/e2e'], testMatch: ['**/*.spec.ts'], testTimeout: 120000 };
