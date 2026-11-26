import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import type { IConfigurationService } from '@/config/configuration.service.interface';
import type { IPasskeysRepository } from '@/modules/passkeys/domain/passkeys.repository.interface';
import { PasskeysService } from '@/modules/passkeys/routes/passkeys.service';
import {
  createPasskeyDtoBuilder,
  PASSKEY_VECTORS,
} from '@/modules/passkeys/routes/entities/__tests__/create-passkey.dto.builder';

const mockPasskeysRepository = {
  insertOrGet: jest.fn(),
  findOne: jest.fn(),
  findRawIdsBySigner: jest.fn(),
} as jest.MockedObjectDeep<IPasskeysRepository>;

const mockConfigurationService = {
  getOrThrow: jest.fn(),
} as jest.MockedObjectDeep<IConfigurationService>;

describe('PasskeysService', () => {
  let service: PasskeysService;

  beforeEach(() => {
    jest.resetAllMocks();
    mockConfigurationService.getOrThrow.mockImplementation((key) => {
      if (key === 'passkeys.allowedRpIds') return ['localhost'];
      throw new Error(`Unexpected key ${key}`);
    });
    service = new PasskeysService(
      mockPasskeysRepository,
      mockConfigurationService,
    );
  });

  describe('create', () => {
    it('should return created for a new passkey', async () => {
      const dto = createPasskeyDtoBuilder().build();
      const stored = { ...dto, createdAt: new Date() };
      mockPasskeysRepository.insertOrGet.mockResolvedValue({
        created: true,
        passkey: stored,
      });

      await expect(service.create(dto)).resolves.toEqual({
        created: true,
        passkey: stored,
      });
      expect(mockPasskeysRepository.insertOrGet).toHaveBeenCalledWith(dto);
    });

    it('should return the stored record for an identical repeat', async () => {
      const dto = createPasskeyDtoBuilder().build();
      const stored = { ...dto, createdAt: new Date() };
      mockPasskeysRepository.insertOrGet.mockResolvedValue({
        created: false,
        passkey: stored,
      });

      await expect(service.create(dto)).resolves.toEqual({
        created: false,
        passkey: stored,
      });
    });

    it.each([
      ['signerAddress', PASSKEY_VECTORS[1].signerAddress],
      ['x', PASSKEY_VECTORS[1].x],
      ['y', PASSKEY_VECTORS[1].y],
      ['verifiers', '0x1'],
    ])(
      'should throw a conflict if the stored %s differs',
      async (key, value) => {
        const dto = createPasskeyDtoBuilder().build();
        mockPasskeysRepository.insertOrGet.mockResolvedValue({
          created: false,
          passkey: { ...dto, [key]: value, createdAt: new Date() },
        });

        await expect(service.create(dto)).rejects.toThrow(ConflictException);
      },
    );

    it('should reject an rpId that is not allowed', async () => {
      const dto = createPasskeyDtoBuilder().with('rpId', 'evil.com').build();

      await expect(service.create(dto)).rejects.toThrow(
        new BadRequestException('Unsupported rpId'),
      );
      expect(mockPasskeysRepository.insertOrGet).not.toHaveBeenCalled();
    });

    it('should reject every rpId when the allowlist is empty', async () => {
      mockConfigurationService.getOrThrow.mockReturnValue([]);
      service = new PasskeysService(
        mockPasskeysRepository,
        mockConfigurationService,
      );

      await expect(
        service.create(createPasskeyDtoBuilder().build()),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('get', () => {
    it('should return a known passkey', async () => {
      const dto = createPasskeyDtoBuilder().build();
      const stored = { ...dto, createdAt: new Date() };
      mockPasskeysRepository.findOne.mockResolvedValue(stored);

      await expect(
        service.get({ rpId: dto.rpId, rawId: dto.rawId }),
      ).resolves.toEqual(stored);
      expect(mockPasskeysRepository.findOne).toHaveBeenCalledWith({
        rpId: dto.rpId,
        rawId: dto.rawId,
      });
    });

    it('should throw not found for an unknown passkey', async () => {
      mockPasskeysRepository.findOne.mockResolvedValue(null);

      await expect(
        service.get({ rpId: 'localhost', rawId: 'AQ' }),
      ).rejects.toThrow(NotFoundException);
    });

    it('should reject an rpId that is not allowed', async () => {
      await expect(
        service.get({ rpId: 'evil.com', rawId: 'AQ' }),
      ).rejects.toThrow(BadRequestException);
      expect(mockPasskeysRepository.findOne).not.toHaveBeenCalled();
    });
  });

  describe('getRawIdsBySigner', () => {
    const { signerAddress } = PASSKEY_VECTORS[0];

    it('should return every credential id of the passkey signer', async () => {
      mockPasskeysRepository.findRawIdsBySigner.mockResolvedValue(['AQ', 'Ag']);

      await expect(
        service.getRawIdsBySigner({ rpId: 'localhost', signerAddress }),
      ).resolves.toEqual({ rawIds: ['AQ', 'Ag'] });
      expect(mockPasskeysRepository.findRawIdsBySigner).toHaveBeenCalledWith({
        rpId: 'localhost',
        signerAddress,
      });
    });

    it('should return an empty list when nothing is stored', async () => {
      mockPasskeysRepository.findRawIdsBySigner.mockResolvedValue([]);

      await expect(
        service.getRawIdsBySigner({ rpId: 'localhost', signerAddress }),
      ).resolves.toEqual({ rawIds: [] });
    });

    it('should reject an rpId that is not allowed', async () => {
      await expect(
        service.getRawIdsBySigner({ rpId: 'evil.com', signerAddress }),
      ).rejects.toThrow(new BadRequestException('Unsupported rpId'));
      expect(mockPasskeysRepository.findRawIdsBySigner).not.toHaveBeenCalled();
    });
  });
});
