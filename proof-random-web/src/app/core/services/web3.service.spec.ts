import { TestBed } from '@angular/core/testing';
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { Web3Service } from './web3.service';

describe('Web3Service', () => {
  let service: Web3Service;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [Web3Service]
    });
    service = TestBed.inject(Web3Service);
  });

  it('should be created', () => {
    expect(service).toBeTruthy();
  });

  it('should intercept unrecognized chain error 4902 and call addNetworkToWallet', async () => {
    let callCount = 0;
    const mockRequest = vi.fn().mockImplementation(async (args: { method: string }) => {
      if (args.method === 'wallet_switchEthereumChain') {
        callCount++;
        if (callCount === 1) {
          const err: any = new Error('Unrecognized chain ID "0x61".');
          err.code = 4902;
          throw err;
        }
        return null;
      }
      return null;
    });
    const provider = { request: mockRequest };
    const addSpy = vi.spyOn(service, 'addNetworkToWallet').mockResolvedValue(true);

    service.wrapProviderAutoAdd(provider);
    await provider.request({ method: 'wallet_switchEthereumChain', params: [{ chainId: '0x61' }] });

    expect(addSpy).toHaveBeenCalledWith(97, provider);
    expect(callCount).toBe(2);
  });

  it('should return legacy type 0 with min 3 gwei for BSC Testnet gas overrides', async () => {
    service.txSpeed.set('fast');
    const mockSigner = {
      provider: {
        getFeeData: vi.fn().mockResolvedValue({ gasPrice: 1000000000n })
      }
    };
    const overrides = await service.getGasOverrides(mockSigner, 97);
    expect(overrides.type).toBe(0);
    expect(overrides.gasPrice).toBe(4500000000n);
    expect(overrides.maxFeePerGas).toBeUndefined();
  });

  it('should multiply EIP-1559 fees by 1.5x in fast mode on Arbitrum', async () => {
    service.txSpeed.set('fast');
    const mockSigner = {
      provider: {
        getFeeData: vi.fn().mockResolvedValue({
          maxFeePerGas: 1000000000n,
          maxPriorityFeePerGas: 100000000n
        })
      }
    };
    const overrides = await service.getGasOverrides(mockSigner, 42161);
    expect(overrides.maxFeePerGas).toBe(1500000000n);
    expect(overrides.maxPriorityFeePerGas).toBe(150000000n);
  });

  it('should format user rejection error differently for sign vs tx context', () => {
    const err = { code: 4001, message: 'User rejected the request.' };
    expect(service.formatWeb3Error(err, 'sign')).not.toBe(service.formatWeb3Error(err, 'tx'));
  });

  it('should sign message via personal_sign and retry on 4100 unauthorized', async () => {
    let signCalls = 0;
    const mockRequest = vi.fn().mockImplementation(async ({ method }: { method: string }) => {
      if (method === 'eth_chainId') return '0xa4b1';
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') {
        return ['0x7a52000000000000000000000000000000002222'];
      }
      if (method === 'wallet_requestPermissions') return [];
      if (method === 'personal_sign') {
        signCalls++;
        if (signCalls === 1) {
          const e: any = new Error('The requested method and/or account has not been authorized by the user.');
          e.code = 4100;
          throw e;
        }
        return '0xsig_ok';
      }
      return null;
    });
    const mockProvider = { request: mockRequest, on: vi.fn() };
    (service as any).modal = {
      getWalletProvider: () => mockProvider,
      switchNetwork: vi.fn().mockResolvedValue(undefined),
      close: vi.fn()
    };
    service.address.set('0x7a52000000000000000000000000000000002222');
    service.isConnected.set(true);

    const sig = await service.signMessage('Hello');
    expect(sig).toBe('0xsig_ok');
    expect(signCalls).toBe(2);
    expect(mockRequest).toHaveBeenCalledWith({
      method: 'wallet_requestPermissions',
      params: [{ eth_accounts: {} }]
    });
  });

  it('should executeContractTx and populate txSuccessModalData', async () => {
    const mockProvider = {
      request: vi.fn().mockImplementation(async ({ method }: { method: string }) => {
        if (method === 'eth_chainId') return '0xa4b1';
        return null;
      }),
      on: vi.fn()
    };
    (service as any).modal = {
      getWalletProvider: () => mockProvider,
      switchNetwork: vi.fn().mockResolvedValue(undefined),
      close: vi.fn()
    };
    service.isConnected.set(true);
    service.configuredChainId.set('42161');

    const tx = await service.executeContractTx(
      async () => ({ hash: '0xabc123', wait: async () => ({ status: 1 }) }),
      { chainId: 42161, title: 'OK' }
    );
    expect(tx.hash).toBe('0xabc123');
    expect(service.txSuccessModalData()?.txHash).toBe('0xabc123');
  });
});
