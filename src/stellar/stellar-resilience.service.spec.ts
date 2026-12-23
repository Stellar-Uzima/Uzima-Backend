import { Test, TestingModule } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import StellarSdk from 'stellar-sdk';
import {
  HORIZON_RESILIENCE_POLICY,
  StellarResilienceService,
} from './stellar-resilience.service';
import {
  ResilienceService,
  ThirdPartyApiError,
} from '../shared/resilience/resilience.service';
import {
  NETWORK_PASSPHRASES,
  TESTNET_HORIZON_URL,
} from '../config/stellar.config';

const mockAccountCall = jest.fn();
const mockAccountId = jest.fn(() => ({ call: mockAccountCall }));
const mockTransactionCall = jest.fn();
const mockTransaction = jest.fn(() => ({ call: mockTransactionCall }));
const mockSubmitTransaction = jest.fn();

const mockServer = {
  accounts: jest.fn(() => ({ accountId: mockAccountId })),
  transactions: jest.fn(() => ({ transaction: mockTransaction })),
  submitTransaction: mockSubmitTransaction,
};

jest.mock('stellar-sdk', () => ({
  __esModule: true,
  default: {
    Horizon: {
      Server: jest.fn(() => mockServer),
    },
    TransactionBuilder: {
      fromXDR: jest.fn(),
    },
  },
}));

const ACCOUNT_ID = 'GTESTACCOUNTADDRESSFORUNITTESTS';
const TX_HASH = 'a'.repeat(64);
const ENVELOPE_XDR = 'signed-envelope-xdr';
const TESTNET_PASSPHRASE = NETWORK_PASSPHRASES.testnet;

describe('StellarResilienceService', () => {
  let service: StellarResilienceService;
  let resilience: { execute: jest.Mock; withTimeout: jest.Mock };
  let configService: { get: jest.Mock };

  beforeEach(async () => {
    jest.clearAllMocks();

    resilience = {
      // Runs the operation directly so the Horizon mocks are exercised.
      execute: jest.fn((_key: string, operation: () => Promise<unknown>) =>
        operation(),
      ),
      withTimeout: jest.fn(),
    };
    configService = { get: jest.fn().mockReturnValue(undefined) };

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        StellarResilienceService,
        { provide: ResilienceService, useValue: resilience },
        { provide: ConfigService, useValue: configService },
      ],
    }).compile();

    service = module.get<StellarResilienceService>(StellarResilienceService);
  });

  describe('constructor', () => {
    it('creates the Horizon server from the default testnet URL', () => {
      expect(StellarSdk.Horizon.Server).toHaveBeenCalledWith(
        TESTNET_HORIZON_URL,
      );
    });
  });

  describe('getAccount', () => {
    it('returns the Horizon account record for the requested address', async () => {
      const record = { id: ACCOUNT_ID, sequence: '42' };
      mockAccountCall.mockResolvedValue(record);

      await expect(service.getAccount(ACCOUNT_ID)).resolves.toEqual(record);
      expect(mockAccountId).toHaveBeenCalledWith(ACCOUNT_ID);
      expect(mockAccountCall).toHaveBeenCalledTimes(1);
    });

    it('runs the call through ResilienceService under the horizon.account key and shared policy', async () => {
      mockAccountCall.mockResolvedValue({});

      await service.getAccount(ACCOUNT_ID);

      expect(resilience.execute).toHaveBeenCalledWith(
        'horizon.account',
        expect.any(Function),
        HORIZON_RESILIENCE_POLICY,
      );
    });

    it('wraps a Horizon failure in an actionable ThirdPartyApiError', async () => {
      mockAccountCall.mockRejectedValue(new Error('503 Service Unavailable'));

      const promise = service.getAccount(ACCOUNT_ID);

      await expect(promise).rejects.toBeInstanceOf(ThirdPartyApiError);
      await expect(promise).rejects.toMatchObject({
        downstream: 'horizon.account',
        attempts: 1,
        message: expect.stringContaining(
          'Stellar Horizon call "horizon.account" failed: 503 Service Unavailable',
        ),
      });
    });

    it('reports an open circuit with zero attempts and a retry hint', async () => {
      resilience.execute.mockRejectedValueOnce(
        new ThirdPartyApiError(
          'Circuit open for horizon.account',
          'horizon.account',
          0,
        ),
      );

      await expect(service.getAccount(ACCOUNT_ID)).rejects.toMatchObject({
        downstream: 'horizon.account',
        attempts: 0,
        message: expect.stringContaining('is open'),
      });
    });
  });

  describe('getTransaction', () => {
    it('returns the Horizon transaction record for the requested hash', async () => {
      const record = { hash: TX_HASH, successful: true };
      mockTransactionCall.mockResolvedValue(record);

      await expect(service.getTransaction(TX_HASH)).resolves.toEqual(record);
      expect(mockTransaction).toHaveBeenCalledWith(TX_HASH);
      expect(mockTransactionCall).toHaveBeenCalledTimes(1);
    });

    it('runs the call through ResilienceService under the horizon.transaction key and shared policy', async () => {
      mockTransactionCall.mockResolvedValue({});

      await service.getTransaction(TX_HASH);

      expect(resilience.execute).toHaveBeenCalledWith(
        'horizon.transaction',
        expect.any(Function),
        HORIZON_RESILIENCE_POLICY,
      );
    });

    it('wraps a Horizon failure in an actionable ThirdPartyApiError', async () => {
      mockTransactionCall.mockRejectedValue(new Error('connection reset'));

      await expect(service.getTransaction(TX_HASH)).rejects.toMatchObject({
        downstream: 'horizon.transaction',
        attempts: 1,
        message: expect.stringContaining(
          'Stellar Horizon call "horizon.transaction" failed: connection reset',
        ),
      });
    });
  });

  describe('submitTransaction', () => {
    it('parses the XDR with the configured passphrase and returns the accepted result', async () => {
      const parsed = { hash: TX_HASH };
      const accepted = { successful: true, hash: TX_HASH, ledger: 99 };
      const fromXDR = StellarSdk.TransactionBuilder.fromXDR as jest.Mock;
      fromXDR.mockReturnValue(parsed);
      mockSubmitTransaction.mockResolvedValue(accepted);

      await expect(service.submitTransaction(ENVELOPE_XDR)).resolves.toEqual(
        accepted,
      );
      expect(fromXDR).toHaveBeenCalledWith(ENVELOPE_XDR, TESTNET_PASSPHRASE);
      expect(mockSubmitTransaction).toHaveBeenCalledWith(parsed);
      expect(resilience.execute).toHaveBeenCalledWith(
        'horizon.submit',
        expect.any(Function),
        HORIZON_RESILIENCE_POLICY,
      );
    });

    it('rejects with an actionable error when the network rejects the envelope', async () => {
      (StellarSdk.TransactionBuilder.fromXDR as jest.Mock).mockReturnValue({
        hash: TX_HASH,
      });
      mockSubmitTransaction.mockResolvedValue({
        successful: false,
        hash: TX_HASH,
        ledger: 99,
      });

      const promise = service.submitTransaction(ENVELOPE_XDR);

      await expect(promise).rejects.toBeInstanceOf(ThirdPartyApiError);
      await expect(promise).rejects.toMatchObject({
        downstream: 'horizon.submit',
        attempts: 1,
        message: expect.stringContaining(
          `Stellar transaction ${TX_HASH} was rejected by the network (ledger 99)`,
        ),
      });
    });

    it('wraps a Horizon transport failure in an actionable ThirdPartyApiError', async () => {
      (StellarSdk.TransactionBuilder.fromXDR as jest.Mock).mockReturnValue({
        hash: TX_HASH,
      });
      mockSubmitTransaction.mockRejectedValue(new Error('timeout'));

      await expect(service.submitTransaction(ENVELOPE_XDR)).rejects.toMatchObject(
        {
          downstream: 'horizon.submit',
          attempts: 1,
          message: expect.stringContaining(
            'Stellar Horizon call "horizon.submit" failed: timeout',
          ),
        },
      );
    });
  });
});
