import { faker } from '@faker-js/faker';
import { getAddress } from 'viem';
import type { ILoggingService } from '@/logging/logging.interface';
import type { SanctionsListService } from '@/modules/relay/domain/sanctions/sanctions-list.service';
import { AddressScreeningService } from '@/modules/relay/domain/sanctions/address-screening.service';
import {
  AddressSanctionedError,
  AddressScreeningUnavailableError,
} from '@/modules/relay/domain/errors/address-screening.error';

const mockList = jest.mocked({
  isEnabled: jest.fn(),
  check: jest.fn(),
} as jest.MockedObjectDeep<SanctionsListService>);
const mockLogging = jest.mocked({
  info: jest.fn(),
  warn: jest.fn(),
} as jest.MockedObjectDeep<ILoggingService>);

describe('AddressScreeningService', () => {
  const payer = getAddress(faker.finance.ethereumAddress());
  const safe = getAddress(faker.finance.ethereumAddress());
  const args = {
    chainId: '42161',
    addresses: [payer, safe, payer],
    source: 'safenet-check',
  };
  const list = {
    sourceSha256: 'a'.repeat(64),
    sourcePublishDate: 'x',
    checkedAt: '2026-11-30T11:00:00.000Z',
  };
  let target: AddressScreeningService;

  beforeEach(() => {
    jest.resetAllMocks();
    mockList.isEnabled.mockReturnValue(true);
    target = new AddressScreeningService(mockList, mockLogging);
  });

  it('returns disabled without checking or logging when screening is off', () => {
    mockList.isEnabled.mockReturnValue(false);
    expect(target.screen(args)).toEqual({ result: 'disabled' });
    expect(mockList.check).not.toHaveBeenCalled();
    expect(mockLogging.info).not.toHaveBeenCalled();
    expect(mockLogging.warn).not.toHaveBeenCalled();
  });

  it('checks unique addresses and logs a clear audit event', () => {
    mockList.check.mockReturnValue({ result: 'clear', matches: [], list });
    expect(target.screen(args)).toEqual({ result: 'clear', list });
    expect(mockList.check).toHaveBeenCalledWith([payer, safe]);
    expect(mockLogging.info).toHaveBeenCalledWith({
      type: 'SANCTIONS_SCREENING',
      chainId: '42161',
      source: 'safenet-check',
      screened: [
        { address: payer, role: 'requested' },
        { address: safe, role: 'requested' },
      ],
      result: 'clear',
      matches: [],
      list,
      at: expect.any(String),
    });
    expect(mockLogging.warn).not.toHaveBeenCalled();
  });

  it('throws 403 SANCTIONED on a hit and keeps the matches in the warn event', () => {
    mockList.check.mockReturnValue({ result: 'hit', matches: [safe], list });
    expect(() => target.screen(args)).toThrow(AddressSanctionedError);
    expect(mockLogging.warn).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'SANCTIONS_SCREENING',
        source: 'safenet-check',
        chainId: '42161',
        result: 'hit',
        matches: [safe],
      }),
    );
    expect(mockLogging.info).not.toHaveBeenCalled();
  });

  it('does not name the matched address in the error', () => {
    mockList.check.mockReturnValue({ result: 'hit', matches: [safe], list });
    try {
      target.screen(args);
      fail('expected a throw');
    } catch (error) {
      expect(error).toBeInstanceOf(AddressSanctionedError);
      const body = (error as AddressSanctionedError).getResponse();
      expect(body).toEqual({
        code: 'SANCTIONED',
        message: expect.any(String),
      });
      expect(JSON.stringify(body).toLowerCase()).not.toContain(
        safe.toLowerCase(),
      );
    }
  });

  it('throws 503 SCREENING_UNAVAILABLE when the list is unavailable', () => {
    mockList.check.mockReturnValue({
      result: 'unavailable',
      matches: [],
      list: null,
    });
    expect(() => target.screen(args)).toThrow(AddressScreeningUnavailableError);
    expect(mockLogging.warn).toHaveBeenCalledWith(
      expect.objectContaining({ result: 'unavailable', list: null }),
    );
  });
});
