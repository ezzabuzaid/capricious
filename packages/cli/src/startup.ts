import { z } from 'zod';

// The lock's code fingerprints follow the --conditions of NODE_OPTIONS.
const env = z.object({ NODE_OPTIONS: z.string().optional() });

env.parse(process.env);
