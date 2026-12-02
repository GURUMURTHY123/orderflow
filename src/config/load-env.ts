/**
 * Loads the project's `.env` file into process.env before anything else reads
 * configuration. Import this FIRST in every entrypoint (main.ts, seed.ts,
 * scripts). Real environment variables always win over values from the file,
 * so Docker/CI can override without editing files.
 */
import * as dotenv from 'dotenv';
import * as path from 'path';

const candidates = [
  path.resolve(__dirname, '../../.env'), // repo root when running from src/ or dist/src/
  path.resolve(__dirname, '../../../.env'), // repo root when compiled to dist/src/config/
  path.resolve(process.cwd(), '.env'),
];

for (const file of candidates) {
  dotenv.config({ path: file, override: false });
}
