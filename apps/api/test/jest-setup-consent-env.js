if (!process.env.CONSENT_HMAC_KEY || !/^[0-9a-fA-F]{64}$/.test(process.env.CONSENT_HMAC_KEY)) {
  process.env.CONSENT_HMAC_KEY = Buffer.from('omnigrc-jest-consent-hmac-key-01', 'utf8').toString('hex');
}
if (!process.env.CONSENT_SECRET_ENC_KEY || !/^[0-9a-fA-F]{64}$/.test(process.env.CONSENT_SECRET_ENC_KEY)) {
  process.env.CONSENT_SECRET_ENC_KEY = Buffer.from('omnigrc-jest-consent-enc-key-002', 'utf8').toString('hex');
}
if (!process.env.CONSENT_SUBJECT_TOKEN_SECRET) {
  process.env.CONSENT_SUBJECT_TOKEN_SECRET = 'jest-test-consent-subject-token-2026';
}
if (!process.env.SCHEDULER_ENABLED) {
  process.env.SCHEDULER_ENABLED = 'false';
}
