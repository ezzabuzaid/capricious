import { ErrorScope } from '@zukhruf/errors';

// Not exported from the package: another package could brand a class with its
// keys.
export const errors = new ErrorScope('@capricious/assessor');
