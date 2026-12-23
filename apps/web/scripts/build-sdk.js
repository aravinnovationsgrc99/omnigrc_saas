const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const sdkDir = path.join(__dirname, '..', 'public', 'sdk');
const srcPath = path.join(sdkDir, 'consent.js');
const content = fs.readFileSync(srcPath);

const versionMatch = content.toString('utf8').match(/SDK_VERSION\s*=\s*'([^']+)'/);
if (!versionMatch) {
  throw new Error('Could not detect SDK_VERSION in public/sdk/consent.js');
}
const version = versionMatch[1];
const versionedFilename = `consent.v${version}.js`;
const versionedPath = path.join(sdkDir, versionedFilename);

fs.writeFileSync(versionedPath, content);

const sha384 = crypto.createHash('sha384').update(content).digest('base64');
const integrity = `sha384-${sha384}`;

const manifest = {
  version,
  file: `/sdk/${versionedFilename}`,
  latestFile: '/sdk/consent.js',
  integrity,
  latestIntegrity: integrity,
  bytes: content.length,
  generatedAt: new Date().toISOString(),
};

fs.writeFileSync(path.join(sdkDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`[build-sdk] Published ${versionedFilename} (${content.length} bytes) SRI=${integrity}`);
