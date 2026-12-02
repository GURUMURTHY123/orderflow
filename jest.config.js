/** Unit tests: fast, no database, no RabbitMQ. */
module.exports = { preset: 'ts-jest', testEnvironment: 'node', roots: ['<rootDir>/src'], testMatch: ['**/*.spec.ts'] };
