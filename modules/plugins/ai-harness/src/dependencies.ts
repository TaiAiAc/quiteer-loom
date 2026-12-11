import { createRequire } from 'node:module';

// The packaged plugin and toolchain are siblings. Resolve the shared runtime
// libraries from the same production dependency tree in both layouts.
export const toolchainRequire = createRequire(new URL('../../../toolchain/package.json', import.meta.url));
