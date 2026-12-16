const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const mainSchemas = [
  path.join(__dirname, '..', 'prisma', 'schema.prisma'),
  path.join(process.cwd(), 'prisma', 'schema.prisma'),
  path.join(process.cwd(), 'apps', 'api', 'prisma', 'schema.prisma'),
];

const consentSchemas = [
  path.join(__dirname, '..', 'prisma', 'consent', 'schema.prisma'),
  path.join(process.cwd(), 'prisma', 'consent', 'schema.prisma'),
  path.join(process.cwd(), 'apps', 'api', 'prisma', 'consent', 'schema.prisma'),
];

const mainSchema = mainSchemas.find((p) => fs.existsSync(p));
const consentSchema = consentSchemas.find((p) => fs.existsSync(p));

if (!mainSchema || !consentSchema) {
  console.error('[generate-consent-prisma] Missing schema.prisma', { mainSchema, consentSchema });
  process.exit(1);
}

console.log(`[generate-consent-prisma] Generating Data Plane client from ${mainSchema}...`);
execSync(`npx prisma generate --schema="${mainSchema}"`, { stdio: 'inherit' });

console.log(`[generate-consent-prisma] Generating Consent client from ${consentSchema}...`);
execSync(`npx prisma generate --schema="${consentSchema}"`, { stdio: 'inherit' });
