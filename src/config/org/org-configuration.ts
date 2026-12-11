import gatewayConfiguration from '@/config/entities/configuration';
import {
  isLoopbackUrl,
  parseCreateAllowlist,
} from '@/config/org/org-configuration.schema';

const int = (value: string | undefined, fallback: number): number =>
  value === undefined || value === '' ? fallback : parseInt(value);

const flag = (name: string): boolean =>
  process.env[name]?.toLowerCase() === 'true';

/**
 * Secrets read by reused gateway code, besides the ORG_* ones (allowlist):
 * TX_SERVICE_API_KEY, ETHERSCAN_API_KEY, ORG_PRICES_PROVIDER_API_KEY,
 * ORG_INFURA_API_KEY and the BLOCKLIST_* values. Nothing else, in particular not ZERION_API_KEY.
 *
 * Configuration of cgw-org. Every key is read from an ORG_* variable (or a
 * shared compliance variable), never from the gateway's secrets. The `redis`,
 * `circuitBreaker`, `httpClient`, `log` ... keys below exist because reused
 * gateway modules call getOrThrow on exactly these names. Any other key
 * falls back to the gateway default (see the export at the bottom).
 */
// eslint-disable-next-line @typescript-eslint/explicit-function-return-type
const orgConfiguration = () => ({
  about: {
    name: 'cgw-org',
    version: process.env.APPLICATION_VERSION || 'unknown',
    buildNumber: process.env.APPLICATION_BUILD_NUMBER,
  },
  org: {
    application: { port: int(process.env.ORG_APPLICATION_PORT, 3001) },
    // Kept as a string: configureOrgApp rejects anything but a non-negative integer
    trustProxyHops: process.env.ORG_TRUST_PROXY_HOPS ?? '1',
    publicAppUrl: process.env.ORG_PUBLIC_APP_URL,
    db: {
      host: process.env.ORG_DB_HOST,
      port: int(process.env.ORG_DB_PORT, 5432),
      database: process.env.ORG_DB_NAME,
      ssl: process.env.ORG_DB_SSL?.toLowerCase() === 'true',
      app: {
        username: process.env.ORG_DB_APP_USERNAME,
        password: process.env.ORG_DB_APP_PASSWORD,
      },
    },
    amqp: {
      url: process.env.ORG_AMQP_URL,
      exchange: process.env.ORG_AMQP_EXCHANGE_NAME,
      queue: process.env.ORG_AMQP_QUEUE,
    },
    session: {
      idleTtlSeconds: int(process.env.ORG_SESSION_IDLE_TTL_SECONDS, 12 * 3600),
      absoluteTtlSeconds: int(
        process.env.ORG_SESSION_ABSOLUTE_TTL_SECONDS,
        7 * 24 * 3600,
      ),
      strongAuthWindowSeconds: int(
        process.env.ORG_STRONG_AUTH_WINDOW_SECONDS,
        30 * 60,
      ),
    },
    encryption: { keys: process.env.ORG_ENCRYPTION_KEYS },
    emailHashKey: process.env.ORG_EMAIL_HASH_KEY,
    createAllowlist: parseCreateAllowlist(process.env.ORG_CREATE_ALLOWLIST),
    emailOtp: {
      // circuit breaker over all addresses: sends stop (error log) above this
      maxSendsPerHour: int(process.env.ORG_EMAIL_OTP_MAX_SENDS_PER_HOUR, 200),
    },
    oidc: {
      issuer: process.env.ORG_OIDC_ISSUER,
      clientId: process.env.ORG_OIDC_CLIENT_ID,
      clientSecret: process.env.ORG_OIDC_CLIENT_SECRET,
      redirectUri: process.env.ORG_OIDC_REDIRECT_URI,
      postLoginRedirect: process.env.ORG_OIDC_POST_LOGIN_REDIRECT,
    },
    mail: {
      apiKey: process.env.ORG_MAIL_API_KEY,
      from: process.env.ORG_MAIL_FROM,
      baseUrl: process.env.ORG_MAIL_BASE_URL,
      // opt-in; the schema refuses it in production, the guard here is defence in depth
      logLinks:
        flag('ORG_MAIL_LOG_LINKS') &&
        isLoopbackUrl(process.env.ORG_PUBLIC_APP_URL) &&
        process.env.NODE_ENV !== 'production' &&
        process.env.CGW_ENV !== 'production',
    },
  },
  // ---- keys read by reused gateway modules ----
  application: {
    isDevelopment: process.env.NODE_ENV !== 'production',
    isProduction: process.env.CGW_ENV === 'production',
  },
  contracts: {
    trustedForDelegateCall: {
      maxSequentialPages: int(
        process.env.TRUSTED_CONTRACTS_MAX_SEQUENTIAL_PAGES,
        3,
      ),
    },
  },
  etherscan: {
    baseUri:
      process.env.ETHERSCAN_BASE_URI || 'https://api.etherscan.io/v2/api',
    apiKey: process.env.ETHERSCAN_API_KEY,
    gasPriceCacheTtlSeconds: int(
      process.env.ETHERSCAN_GAS_PRICE_CACHE_TTL_SECONDS,
      10,
    ),
  },
  owners: { ownersTtlSeconds: int(process.env.OWNERS_TTL_SECONDS, 0) },
  safeDataDecoder: {
    baseUri:
      process.env.SAFE_DATA_DECODER_BASE_URI ||
      'https://safe-decoder.safe.global',
  },
  safeConfig: {
    baseUri:
      process.env.SAFE_CONFIG_BASE_URI || 'https://safe-config.safe.global/',
    chains: {
      maxSequentialPages: int(
        process.env.SAFE_CONFIG_CHAINS_MAX_SEQUENTIAL_PAGES,
        3,
      ),
    },
    safes: {
      maxSequentialPages: int(
        process.env.SAFE_CONFIG_SAFES_MAX_SEQUENTIAL_PAGES,
        10,
      ),
    },
  },
  safeTransaction: {
    useVpcUrl: process.env.USE_TX_SERVICE_VPC_URL?.toLowerCase() === 'true',
    apiKey: process.env.TX_SERVICE_API_KEY,
  },
  auth: { nonceTtlSeconds: int(process.env.AUTH_NONCE_TTL_SECONDS, 5 * 60) },
  balances: {
    providers: {
      safe: {
        prices: {
          baseUri:
            process.env.PRICES_PROVIDER_API_BASE_URI ||
            'https://api.coingecko.com/api/v3',
          apiKey: process.env.ORG_PRICES_PROVIDER_API_KEY,
          pricesTtlSeconds: int(process.env.PRICES_TTL_SECONDS, 300),
          nativeCoinPricesTtlSeconds: int(
            process.env.NATIVE_COINS_PRICES_TTL_SECONDS,
            100,
          ),
          notFoundPriceTtlSeconds: int(
            process.env.NOT_FOUND_PRICE_TTL_SECONDS,
            72 * 60 * 60,
          ),
          highRefreshRateTokens:
            process.env.HIGH_REFRESH_RATE_TOKENS?.split(',') ?? [],
          highRefreshRateTokensTtlSeconds: int(
            process.env.HIGH_REFRESH_RATE_TOKENS_TTL_SECONDS,
            30,
          ),
        },
      },
      // Zerion stays off (features.zerionBalancesEnabled); the keys exist because the reused module reads them
      zerion: {
        apiKey: undefined, // Zerion is disabled: its key is never read
        baseUri: process.env.ZERION_BASE_URI || 'https://api.zerion.io',
        currencies: [
          'USD',
          'EUR',
          'ETH',
          'AUD',
          'BTC',
          'CAD',
          'CHF',
          'CNY',
          'GBP',
          'INR',
          'JPY',
          'KRW',
          'NZD',
          'RUB',
          'TRY',
          'ZAR',
        ],
        limitPeriodSeconds: int(
          process.env.ZERION_RATE_LIMIT_PERIOD_SECONDS,
          10,
        ),
        limitCalls: int(process.env.ZERION_RATE_LIMIT_CALLS_BY_PERIOD, 2),
        overviewCacheTtlSeconds: int(
          process.env.SAFE_OVERVIEW_ZERION_CACHE_TTL_SECONDS,
          10,
        ),
      },
    },
  },
  blockchain: {
    blocklistEnabled: process.env.BLOCKLIST_ENABLED?.toLowerCase() !== 'false',
    blocklistSecretData: process.env.BLOCKLIST_ENCRYPTED_DATA,
    blocklistSecretKey: process.env.BLOCKLIST_SECRET_KEY,
    blocklistSecretSalt: process.env.BLOCKLIST_SECRET_SALT,
    // only appended to Infura RPC URIs of the chain config (payout run simulation)
    infura: { apiKey: process.env.ORG_INFURA_API_KEY ?? '' },
  },
  // ---- keys read by the reused transaction mappers (TransactionMappersModule) ----
  bridge: {
    baseUri: 'https://li.quest',
    // optional: the LI.FI mapper stays off (features.lifiTransactionsMapping); '' keeps getOrThrow from failing the boot
    apiKey: process.env.ORG_BRIDGE_API_KEY ?? '',
  },
  earn: {
    testnet: {
      baseUri:
        process.env.STAKING_TESTNET_API_BASE_URI ||
        'https://api.testnet.kiln.fi',
      apiKey: process.env.EARN_TESTNET_API_KEY,
    },
    mainnet: {
      baseUri: process.env.STAKING_API_BASE_URI || 'https://api.kiln.fi',
      apiKey: process.env.EARN_MAINNET_API_KEY,
    },
  },
  staking: {
    testnet: {
      baseUri:
        process.env.STAKING_TESTNET_API_BASE_URI ||
        'https://api.testnet.kiln.fi',
      apiKey: process.env.STAKING_TESTNET_API_KEY,
    },
    mainnet: {
      baseUri: process.env.STAKING_API_BASE_URI || 'https://api.kiln.fi',
      apiKey: process.env.STAKING_API_KEY,
    },
  },
  mappings: {
    imitation: {
      lookupDistance: int(process.env.IMITATION_LOOKUP_DISTANCE, 3),
      prefixLength: int(process.env.IMITATION_PREFIX_LENGTH, 3),
      suffixLength: int(process.env.IMITATION_SUFFIX_LENGTH, 4),
      valueTolerance: BigInt(process.env.IMITATION_VALUE_TOLERANCE ?? 1),
      echoLimit: BigInt(process.env.IMITATION_ECHO_LIMIT ?? 10),
    },
    history: { maxNestedTransfers: int(process.env.MAX_NESTED_TRANSFERS, 100) },
    transactionData: {
      maxTokenInfoIndexSize: int(process.env.MAX_TOKEN_INFO, 100),
    },
  },
  swaps: {
    api: {
      1: 'https://api.cow.fi/mainnet',
      56: 'https://api.cow.fi/bnb',
      100: 'https://api.cow.fi/xdai',
      137: 'https://api.cow.fi/polygon',
      8453: 'https://api.cow.fi/base',
      232: 'https://api.cow.fi/lens',
      42161: 'https://api.cow.fi/arbitrum_one',
      43114: 'https://api.cow.fi/avalanche',
      11155111: 'https://api.cow.fi/sepolia',
      59144: 'https://api.cow.fi/linea',
      9745: 'https://api.cow.fi/plasma',
    },
    explorerBaseUri:
      process.env.SWAPS_EXPLORER_URI || 'https://explorer.cow.fi/',
    restrictApps: flag('SWAPS_RESTRICT_APPS'),
    allowedApps: process.env.SWAPS_ALLOWED_APPS?.split(',') || [],
    maxNumberOfParts: int(process.env.SWAPS_MAX_NUMBER_OF_PARTS, 11),
  },
  circuitBreaker: {
    failureThreshold: int(process.env.CIRCUIT_BREAKER_FAILURE_THRESHOLD, 20),
    successThreshold: int(process.env.CIRCUIT_BREAKER_SUCCESS_THRESHOLD, 10),
    timeout: int(process.env.CIRCUIT_BREAKER_TIMEOUT, 30_000),
    rollingWindow: int(process.env.CIRCUIT_BREAKER_ROLLING_WINDOW, 60_000),
    halfOpenMaxRequests: int(
      process.env.CIRCUIT_BREAKER_HALF_OPEN_MAX_REQUESTS,
      10,
    ),
  },
  expirationTimeInSeconds: {
    deviatePercent: int(process.env.EXPIRATION_DEVIATE_PERCENT, 10),
    default: int(process.env.EXPIRATION_TIME_DEFAULT_SECONDS, 60),
    rpc: int(process.env.EXPIRATION_TIME_RPC_SECONDS, 15),
    hoodi: int(process.env.HOODI_EXPIRATION_TIME_SECONDS, 60),
    indexing: int(process.env.EXPIRATION_TIME_INDEXING_SECONDS, 5),
    staking: int(process.env.EXPIRATION_TIME_STAKING_SECONDS, 60),
    notFound: {
      default: int(process.env.DEFAULT_NOT_FOUND_EXPIRE_TIME_SECONDS, 30),
      contract: int(process.env.CONTRACT_NOT_FOUND_EXPIRE_TIME_SECONDS, 60),
      token: int(process.env.TOKEN_NOT_FOUND_EXPIRE_TIME_SECONDS, 60),
    },
  },
  express: { jsonLimit: process.env.EXPRESS_JSON_LIMIT ?? '1mb' },
  features: {
    cacheInFlightRequests:
      process.env.HTTP_CLIENT_CACHE_IN_FLIGHT_REQUESTS?.toLowerCase() ===
      'true',
    debugLogs: process.env.FF_DEBUG_LOGS?.toLowerCase() === 'true',
    configHooksDebugLogs:
      process.env.FF_CONFIG_HOOKS_DEBUG_LOGS?.toLowerCase() === 'true',
    // Zerion and counterfactual balances are out of scope for the org process
    zerionBalancesEnabled: false,
    counterfactualBalances: false,
    // Read by the reused TransactionVerifierHelper; same names as the gateway, off by default
    hashVerification: {
      api: flag('FF_HASH_VERIFICATION_API'),
      proposal: flag('FF_HASH_VERIFICATION_PROPOSAL'),
    },
    signatureVerification: {
      api: flag('FF_SIGNATURE_VERIFICATION_API'),
      proposal: flag('FF_SIGNATURE_VERIFICATION_PROPOSAL'),
    },
    filterValueParsing: flag('FF_FILTER_VALUE_PARSING'),
    vaultTransactionsMapping: flag('FF_VAULT_TRANSACTIONS_MAPPING'),
    lifiTransactionsMapping: flag('FF_LIFITRANSACTIONS_MAPPING'),
    improvedAddressPoisoning: flag('FF_IMPROVED_ADDRESS_POISONING'),
    ethSign: flag('FF_ETH_SIGN'),
    trustedDelegateCall: flag('FF_TRUSTED_DELEGATE_CALL'),
    trustedForDelegateCallContractsList: flag(
      'FF_TRUSTED_FOR_DELEGATE_CALL_CONTRACTS_LIST',
    ),
  },
  httpClient: {
    requestTimeout: int(
      process.env.HTTP_CLIENT_REQUEST_TIMEOUT_MILLISECONDS,
      5_000,
    ),
    ownersTimeout: int(
      process.env.HTTP_CLIENT_REQUEST_TIMEOUT_MILLISECONDS_OWNERS,
      5_000,
    ),
  },
  log: {
    level: process.env.LOG_LEVEL || 'info',
    silent: process.env.LOG_SILENT?.toLowerCase() === 'true',
    prettyColorize: process.env.LOG_PRETTY_COLORIZE?.toLowerCase() === 'true',
  },
  // ORG_REDIS_* mapped onto the names CacheModule reads
  redis: {
    user: process.env.ORG_REDIS_USER,
    pass: process.env.ORG_REDIS_PASS,
    host: process.env.ORG_REDIS_HOST || 'localhost',
    port: process.env.ORG_REDIS_PORT || '6379',
    disableOfflineQueue:
      process.env.REDIS_DISABLE_OFFLINE_QUEUE?.toLowerCase() === 'true',
    connectTimeout: int(process.env.REDIS_CONNECT_TIMEOUT, 10_000),
    keepAlive: int(process.env.REDIS_KEEP_ALIVE, 30_000),
  },
});

type Tree = Record<string, unknown>;
const isTree = (value: unknown): value is Tree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

// Keys present in `top` win, an explicit undefined included; only plain objects are merged
const overlay = (base: Tree, top: Tree): Tree => {
  const result = { ...base };
  for (const [key, value] of Object.entries(top)) {
    const below = result[key];
    result[key] =
      isTree(value) && isTree(below) ? overlay(below, value) : value;
  }
  return result;
};

// The gateway configuration evaluated with an empty environment: defaults only, no gateway variable (secrets included) is read
const gatewayDefaults = (): Tree => {
  const env = process.env;
  process.env = {};
  try {
    return gatewayConfiguration();
  } finally {
    process.env = env;
  }
};

/**
 * The org configuration on top of the gateway defaults: a key a reused gateway
 * module starts reading is found here without a matching edit of this file.
 */
export default (): ReturnType<typeof orgConfiguration> =>
  overlay(gatewayDefaults(), orgConfiguration()) as ReturnType<
    typeof orgConfiguration
  >;
