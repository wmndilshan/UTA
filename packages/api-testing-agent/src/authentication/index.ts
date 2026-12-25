/**
 * Authentication module re-exports.
 */

export { AuthManager, buildProfileMap } from './tokenLifecycle.js';
export { createCredentialProvider, EnvCredentialSource, StaticCredentialSource } from './credentialProvider.js';
export type { CredentialSource, CredentialProvider } from './credentialProvider.js';
