/**
 * Laptop-only Ed25519 licence keypair generator.
 * Writes the private key ONLY to the path specified by --private-out (mode 0600).
 * NEVER prints the private key to stdout or stderr.
 *
 * Usage:
 *   npx ts-node -P apps/api/tsconfig.json scripts/gen-licence-keys.ts --private-out ./licence-private.pem
 */
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';

function parseArg(flag: string): string | null {
  const idx = process.argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= process.argv.length) return null;
  return process.argv[idx + 1];
}

function main() {
  const privateOut = parseArg('--private-out');
  if (!privateOut) {
    console.error('Usage: gen-licence-keys.ts --private-out <path-for-private-key.pem> [--public-out <path>]');
    process.exit(1);
  }
  const publicOut = parseArg('--public-out');
  const resolvedPriv = path.resolve(privateOut);

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
  const pubPem = publicKey.export({ type: 'spki', format: 'pem' }).toString();

  fs.mkdirSync(path.dirname(resolvedPriv), { recursive: true });
  fs.writeFileSync(resolvedPriv, privPem, { mode: 0o600, encoding: 'utf8' });

  if (publicOut) {
    const resolvedPub = path.resolve(publicOut);
    fs.mkdirSync(path.dirname(resolvedPub), { recursive: true });
    fs.writeFileSync(resolvedPub, pubPem, { mode: 0o644, encoding: 'utf8' });
    console.log(`Public key written to: ${resolvedPub}`);
  }

  console.log(`Private key written securely (mode 0600) to: ${resolvedPriv} (never printed to stdout).`);
  console.log('LICENSE_VERIFICATION_PUBLIC_KEY=' + JSON.stringify(pubPem));
}

main();
