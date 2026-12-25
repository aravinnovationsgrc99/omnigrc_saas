import { Logger } from '@nestjs/common';
import { EvidenceScanStatus } from '@omnigrc/shared';
import { EvidenceScannerService } from './evidence-scanner.service';

describe('EvidenceScannerService fail-closed behaviour (consent-only default)', () => {
  const prevScanner = process.env.ENABLE_MALWARE_SCANNER;

  afterEach(() => {
    if (prevScanner === undefined) delete process.env.ENABLE_MALWARE_SCANNER;
    else process.env.ENABLE_MALWARE_SCANNER = prevScanner;
    jest.restoreAllMocks();
  });

  it('fails closed with PENDING_SCAN and explicit warning when ENABLE_MALWARE_SCANNER=false', async () => {
    process.env.ENABLE_MALWARE_SCANNER = 'false';
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const scanner = new EvidenceScannerService();

    const status = await scanner.scanFile('org-consent/logo.png', Buffer.from('not-scanned'));

    expect(status).toBe(EvidenceScanStatus.PENDING_SCAN);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Fail-Closed Scanner'),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      expect.stringContaining('Processing blocked until verified'),
    );
  });
});
