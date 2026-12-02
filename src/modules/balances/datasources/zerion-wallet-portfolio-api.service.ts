import { Inject, Injectable } from '@nestjs/common';
import { IConfigurationService } from '@/config/configuration.service.interface';
import {
  INetworkService,
  NetworkService,
} from '@/datasources/network/network.service.interface';
import { HttpErrorFactory } from '@/datasources/errors/http-error-factory';
import { getZerionHeaders } from '@/modules/balances/datasources/zerion-api.helpers';
import {
  ZerionWalletPortfolioSchema,
  type ZerionWalletPortfolio,
} from '@/modules/balances/datasources/entities/zerion-wallet-portfolio.entity';
import type { Address } from 'viem';
import { ZodError } from 'zod';
import {
  CacheService,
  ICacheService,
} from '@/datasources/cache/cache.service.interface';
import { CacheRouter } from '@/datasources/cache/cache.router';
import type { CacheDir } from '@/datasources/cache/entities/cache-dir.entity';
import { LoggingService, ILoggingService } from '@/logging/logging.interface';
import { LogType } from '@/domain/common/entities/log-type.entity';

export const IZerionWalletPortfolioApi = Symbol('IZerionWalletPortfolioApi');

export interface IZerionWalletPortfolioApi {
  /**
   * Fetches the portfolio data for a wallet from Zerion.
   * Uses the /v1/wallets/{address}/portfolio endpoint.
   *
   * @param args.address - Wallet address
   * @param args.currency - Fiat currency code (e.g., 'USD', 'EUR')
   * @param args.isTestnet - Whether the returned data is for testnets or for mainnets
   * @param args.trusted - If true, only includes trusted (non-trash) tokens (optional)
   * @param args.excludeSpam - If true, excludes spam (trash) tokens (optional)
   * @returns Portfolio data with total and per-chain breakdown
   */
  getPortfolio(args: {
    address: Address;
    currency: string;
    isTestnet: boolean;
    trusted?: boolean;
    excludeSpam?: boolean;
  }): Promise<ZerionWalletPortfolio>;
}

@Injectable()
export class ZerionWalletPortfolioApi implements IZerionWalletPortfolioApi {
  private static readonly FAILURE_COOLDOWN_MS = 5_000;
  private readonly apiKey: string | undefined;
  private readonly baseUri: string;
  private readonly portfolioLifetimeSeconds: number;
  /**
   * Lookups that have started and not finished yet, by cache entry. A Safe
   * overview asks for the same wallet once per chain at the same moment, so
   * those callers wait on one lookup. Same approach as the in-flight request
   * cache of NetworkModule.
   */
  private readonly lookupsInProgress: Record<
    string,
    Promise<ZerionWalletPortfolio>
  > = {};
  /**
   * Lookups that Zerion recently failed, by cache entry, with the failure and
   * the time until which it is handed back without asking Zerion again. Keeps
   * a rate-limited or unavailable Zerion from being called on every overview.
   * Held in memory, so each instance cools down on its own.
   */
  private readonly recentFailures: Record<
    string,
    { error: unknown; retryAfterMs: number }
  > = {};

  constructor(
    @Inject(IConfigurationService)
    private readonly configurationService: IConfigurationService,
    @Inject(NetworkService)
    private readonly networkService: INetworkService,
    private readonly httpErrorFactory: HttpErrorFactory,
    @Inject(CacheService) private readonly cacheService: ICacheService,
    @Inject(LoggingService) private readonly loggingService: ILoggingService,
  ) {
    this.apiKey = this.configurationService.get<string>(
      'balances.providers.zerion.apiKey',
    );
    this.baseUri = this.configurationService.getOrThrow<string>(
      'balances.providers.zerion.baseUri',
    );
    this.portfolioLifetimeSeconds =
      this.configurationService.getOrThrow<number>(
        'balances.providers.zerion.overviewCacheTtlSeconds',
      );
  }

  getPortfolio(args: {
    address: Address;
    currency: string;
    isTestnet: boolean;
    trusted?: boolean;
    excludeSpam?: boolean;
  }): Promise<ZerionWalletPortfolio> {
    const onlyNonTrash = Boolean(args.trusted || args.excludeSpam);
    const cacheDir = CacheRouter.getSafeOverviewPortfolioCacheDir(
      args.address,
      { currency: args.currency, isTestnet: args.isTestnet, onlyNonTrash },
    );
    const lookupId = `${cacheDir.key}/${cacheDir.field}`;

    const recentFailure = this.recentFailures[lookupId];
    if (recentFailure && Date.now() < recentFailure.retryAfterMs) {
      return Promise.reject(recentFailure.error);
    }

    if (!(lookupId in this.lookupsInProgress)) {
      this.lookupsInProgress[lookupId] = this.readCacheOrAskZerion({
        ...args,
        onlyNonTrash,
        cacheDir,
      })
        .catch((error: unknown) => {
          // A schema mismatch is not cooled down: it should surface every time
          if (!(error instanceof ZodError)) {
            this.rememberFailure(lookupId, error);
          }
          throw error;
        })
        .finally(() => {
          delete this.lookupsInProgress[lookupId];
        });
    }

    return this.lookupsInProgress[lookupId];
  }

  private rememberFailure(lookupId: string, error: unknown): void {
    const now = Date.now();
    for (const [id, failure] of Object.entries(this.recentFailures)) {
      if (failure.retryAfterMs <= now) {
        delete this.recentFailures[id];
      }
    }
    this.recentFailures[lookupId] = {
      error,
      retryAfterMs: now + ZerionWalletPortfolioApi.FAILURE_COOLDOWN_MS,
    };
  }

  private async readCacheOrAskZerion(args: {
    address: Address;
    currency: string;
    isTestnet: boolean;
    onlyNonTrash: boolean;
    cacheDir: CacheDir;
  }): Promise<ZerionWalletPortfolio> {
    const { cacheDir } = args;
    const { key, field } = cacheDir;

    const cached = await this.cacheService.hGet(cacheDir);
    if (cached != null) {
      this.loggingService.debug({ type: LogType.CacheHit, key, field });
      return ZerionWalletPortfolioSchema.parse(JSON.parse(cached));
    }

    this.loggingService.debug({ type: LogType.CacheMiss, key, field });

    const url = `${this.baseUri}/v1/wallets/${args.address}/portfolio`;

    const params: Record<string, string> = {
      currency: args.currency.toLowerCase(),
      'filter[positions]': 'no_filter',
    };

    if (args.onlyNonTrash) {
      params['filter[trash]'] = 'only_non_trash';
    }

    try {
      const { data } = await this.networkService.get<ZerionWalletPortfolio>({
        url,
        networkRequest: {
          headers: getZerionHeaders(this.apiKey, args.isTestnet),
          params,
        },
      });

      const portfolio = ZerionWalletPortfolioSchema.parse(data);

      await this.cacheService.hSet(
        cacheDir,
        JSON.stringify(portfolio),
        this.portfolioLifetimeSeconds,
      );

      return portfolio;
    } catch (error) {
      if (error instanceof ZodError) {
        throw error;
      }
      throw this.httpErrorFactory.from(error);
    }
  }
}
