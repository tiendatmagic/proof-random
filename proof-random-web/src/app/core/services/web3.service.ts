import { Injectable, signal, computed, effect, inject } from '@angular/core';
import { BrowserProvider, Contract, JsonRpcProvider, formatEther, parseEther, hexlify, toUtf8Bytes, isAddress, Interface, solidityPackedKeccak256 } from 'ethers';
import { createAppKit, type AppKit } from '@reown/appkit';
import { EthersAdapter } from '@reown/appkit-adapter-ethers';
import { arbitrum, arbitrumSepolia } from '@reown/appkit/networks';
import { ModalController, RouterController } from '@reown/appkit-controllers';
import { WEB3_CONFIG } from '../config/web3.config';
import { PROOF_RANDOM_ABI } from './proof-random-abi';
import { POPULAR_CHAINS, getAllRpcUrls } from '../utils/blockchain.utils';
import { ThemeService } from './theme.service';
import { ToastService } from './toast.service';
import { TxSuccessModalData } from '../../shared/components/tx-success-modal/tx-success-modal.types';

const VRF_COORDINATOR_ABI = [
  'function getSubscription(uint256 subId) view returns (uint96 balance, uint96 nativeBalance, uint64 reqCount, address owner, address[] consumers)'
];

export interface DashboardStats {
  totalSessions: number;
  totalDraws: number;
  linkBalance: string;
  subscriptionId: string;
  recentDraws: any[];
}

export interface ExecuteTxOptions {
  title?: string;
  subtitle?: string;
  amount?: string;
  symbol?: string;
  toAddress?: string | null;
  confirmText?: string;
  chainId?: number | string;
  networkName?: string;
  skipSuccessModal?: boolean;
  skipErrorToast?: boolean;
  onSuccess?: (receipt: any) => void;
  onError?: (error: any) => void;
}

class CustomEthersAdapter extends EthersAdapter {
  constructor(private readonly service: Web3Service) {
    super();
  }

  override async connect(params: any): Promise<any> {
    if (params?.provider) {
      this.service.wrapProviderAutoAdd(params.provider);
    }
    const connectors = (this as any).connectors as any[] | undefined;
    const connector = connectors?.find((c: any) => c.id === params?.id);
    if (connector?.provider) {
      this.service.wrapProviderAutoAdd(connector.provider);
    }
    if (typeof window !== 'undefined' && (window as any).ethereum) {
      this.service.wrapProviderAutoAdd((window as any).ethereum);
    }

    try {
      return await super.connect(params);
    } catch (err: any) {
      const errStr = (err?.message || err?.reason || '').toLowerCase();
      if (
        errStr.includes('switch network failed') ||
        errStr.includes('4902') ||
        errStr.includes('unrecognized')
      ) {
        const targetId = params?.chainId;
        const prov =
          params?.provider ||
          connector?.provider ||
          (typeof window !== 'undefined' ? (window as any).ethereum : null);
        if (targetId && prov) {
          const added = await this.service.addNetworkToWallet(targetId, prov);
          if (added) {
            return await super.connect(params);
          }
        }
      }
      throw err;
    }
  }
}

@Injectable({
  providedIn: 'root'
})
export class Web3Service {
  private modal!: AppKit;
  private readonly themeService = inject(ThemeService);
  private readonly toastService = inject(ToastService);

  public readonly address = signal<string | null>(
    (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('proof_random_last_address')) || null
  );
  public readonly chainId = signal<number | null>(null);
  public readonly isConnected = signal<boolean>(
    typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('proof_random_was_connected') === 'true'
  );
  public readonly balance = signal<string>('0.0000');
  public readonly isBalanceLoading = signal<boolean>(false);
  public readonly chainSymbol = signal<string>('ETH');
  public readonly networkName = signal<string>('Unknown Network');
  public readonly isWrongChain = signal<boolean>(false);
  public readonly txSpeed = signal<'default' | 'fast' | 'custom'>('default');
  public readonly gasMultiplier = signal<number>(2);
  public readonly showWrongChainModal = signal<boolean>(false);
  public readonly txSuccessModalData = signal<TxSuccessModalData | null>(null);

  public readonly walletConnected = computed(() => this.isConnected());
  public readonly currentAccount = computed(() => this.address() || '');
  public readonly walletBalance = computed(() => this.balance());
  public readonly isInitializing = signal<boolean>(false);
  public readonly walletError = signal<string>('');
  public readonly gasMode = this.txSpeed;

  public readonly configuredChainId = signal<string>(
    (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && localStorage.getItem('proof_random_configured_chain_id')) || WEB3_CONFIG.defaultChainId
  );

  public readonly POPULAR_CHAINS = POPULAR_CHAINS;

  public readonly supportedChains = [arbitrum, arbitrumSepolia].map(chain => {
    const popular = POPULAR_CHAINS.find(c => Number(c.chainId) === Number(chain.id));
    const rpcList = getAllRpcUrls(chain.id);
    if (popular) {
      return {
        ...chain,
        rpcUrls: {
          ...chain.rpcUrls,
          default: { http: rpcList.length > 0 ? rpcList : [popular.rpcUrl] }
        },
        blockExplorers: {
          ...chain.blockExplorers,
          default: { name: popular.name, url: popular.explorerUrl }
        }
      };
    }
    return chain;
  });

  public readonly activeNetwork = computed(() => {
    const id = this.configuredChainId();
    return id === '42161' ? 'arbitrum' : 'arbitrumSepolia';
  });

  public readonly contractAddress = computed(() => {
    const id = this.configuredChainId();
    return WEB3_CONFIG.contracts[id] || '0x0000000000000000000000000000000000000000';
  });

  public readonly rpcUrl = computed(() => {
    const id = this.configuredChainId();
    const urls = getAllRpcUrls(id);
    return urls[0] || WEB3_CONFIG.rpcs[id] || WEB3_CONFIG.rpcs[WEB3_CONFIG.defaultChainId];
  });

  public readonly explorerUrl = computed(() => {
    const id = this.configuredChainId();
    return WEB3_CONFIG.explorers[id] || WEB3_CONFIG.explorers[WEB3_CONFIG.defaultChainId];
  });

  public readonly shortAddress = computed(() => {
    const addr = this.address();
    if (!addr) return '';
    return `${addr.substring(0, 6)}...${addr.substring(addr.length - 4)}`;
  });

  public readonly networkSymbol = computed(() => this.chainSymbol());

  private hasConfirmedConnectionInCurrentSession = false;
  private sessionRestoreTimeout: any = null;
  private balanceRequestSeq = 0;
  private balanceChainId = signal<number | null>(null);
  private inFlightBalanceKey: string | null = null;
  private inFlightBalancePromise: Promise<void> | null = null;
  private boundProviders = new WeakSet<object>();
  private isSwitchingNetwork = false;
  private isSyncingSavedNetwork = false;

  private _allDrawsCache: Record<string, any[]> = {};
  private _hasFullScan: Record<string, boolean> = {};
  private _drawSessionDetailsCache: Record<string, Record<string, any>> = {};
  private _dashboardStatsCache: Record<string, { stats: DashboardStats; timestamp: number }> = {};
  private _paginatedDrawsCache: Record<string, Record<number, { draws: any[], total: number, timestamp: number }>> = {};

  private _readOnlyProviders: Record<string, JsonRpcProvider> = {};
  private _latestBlockCache: Record<string, { number: number; timestamp: number; fetchedAt: number }> = {};
  private _blockTimestampCache: Record<string, Map<number, number>> = {};

  public get historyCacheDraws(): any[] {
    const id = this.configuredChainId().toString();
    return this._allDrawsCache[id] || [];
  }

  public get historyHasFullScan(): boolean {
    const id = this.configuredChainId().toString();
    return !!this._hasFullScan[id];
  }

  constructor() {
    this.loadGasSettings();
    this.initAppKit();
    this.setupThemeSync();

    effect(() => {
      const isConn = this.isConnected();
      const addr = this.address();
      if (isConn && addr) {
        this.closeConnectModalIfOpen();
      }
    });

    effect(() => {
      const isConn = this.isConnected();
      const confId = this.configuredChainId();
      if (!isConn) {
        const popular = POPULAR_CHAINS.find(c => c.chainId === confId);
        this.networkName.set(popular ? popular.name : 'Unknown Network');
        this.chainSymbol.set(this.getChainSymbol(Number(confId)));
      }
    });

    effect(() => {
      this.configuredChainId();
      this.loadCacheFromSessionStorage();
    });

    effect(() => {
      const chain = this.configuredChainId();
      if (typeof window !== 'undefined' && typeof localStorage !== 'undefined' && chain) {
        localStorage.setItem('proof_random_configured_chain_id', chain);
        localStorage.setItem('@appkit/active_caip_network_id', `eip155:${chain}`);
      }
    });

    if (typeof window !== 'undefined' && this.isConnected()) {
      this.sessionRestoreTimeout = setTimeout(() => {
        if (!this.hasConfirmedConnectionInCurrentSession) {
          this.clearConnectionState(false);
        }
      }, 2500);
    }
  }

  public closeTxSuccessModal(): void {
    this.txSuccessModalData.set(null);
  }

  public wrapProviderAutoAdd(provider: any): void {
    if (!provider || typeof provider.request !== 'function' || provider.__chainAutoAddWrapped) {
      return;
    }

    const originalRequest = provider.request.bind(provider);
    provider.__chainAutoAddWrapped = true;

    provider.request = async (args: { method: string; params?: any[] }) => {
      if (args?.method === 'wallet_switchEthereumChain') {
        try {
          return await originalRequest(args);
        } catch (switchErr: any) {
          const isUnrecognized =
            switchErr?.code === 4902 ||
            switchErr?.info?.error?.code === 4902 ||
            switchErr?.data?.originalError?.code === 4902 ||
            switchErr?.cause?.code === 4902 ||
            switchErr?.message?.toLowerCase().includes('unrecognized') ||
            switchErr?.message?.toLowerCase().includes('try adding the chain') ||
            switchErr?.message?.toLowerCase().includes('wallet_addethereumchain');

          if (isUnrecognized) {
            const hexChainId = args.params?.[0]?.chainId;
            const targetId = hexChainId ? parseInt(hexChainId, 16) : null;
            if (targetId) {
              const added = await this.addNetworkToWallet(targetId, provider);
              if (added) {
                return await originalRequest(args);
              }
            }
          }
          throw switchErr;
        }
      }
      return await originalRequest(args);
    };

    if (Array.isArray(provider.providers)) {
      provider.providers.forEach((p: any) => this.wrapProviderAutoAdd(p));
    }
  }

  private clearConnectionState(showToast = false): void {
    this.balanceRequestSeq++;
    this.inFlightBalanceKey = null;
    this.inFlightBalancePromise = null;
    this.balanceChainId.set(null);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.removeItem('proof_random_last_address');
      localStorage.removeItem('proof_random_was_connected');
    }
    this.address.set(null);
    this.isConnected.set(false);
    this.balance.set('0.0000');
    this.isBalanceLoading.set(false);
    this.chainId.set(null);
    this.networkName.set('Unknown Network');
    this.isWrongChain.set(false);
    this.showWrongChainModal.set(false);

    if (showToast) {
      this.toastService.showToast('Đã ngắt kết nối ví.', 'error');
    }
  }

  private persistConfiguredChainId(chainId: number | string): void {
    const idStr = chainId.toString();
    this.configuredChainId.set(idStr);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.setItem('proof_random_configured_chain_id', idStr);
      localStorage.setItem('@appkit/active_caip_network_id', `eip155:${idStr}`);
    }
  }

  private withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`Timeout after ${timeoutMs}ms`)), timeoutMs);
      promise.then(
        value => {
          clearTimeout(timer);
          resolve(value);
        },
        err => {
          clearTimeout(timer);
          reject(err);
        }
      );
    });
  }

  private parseHexBigInt(raw: unknown): bigint | null {
    if (typeof raw === 'bigint') return raw;
    if (typeof raw === 'string') {
      const trimmed = raw.trim();
      if (/^0x[0-9a-fA-F]+$/.test(trimmed)) return BigInt(trimmed);
      if (/^\d+$/.test(trimmed)) return BigInt(trimmed);
    }
    return null;
  }

  public getChainSymbol(chainId: number | string | null | undefined): string {
    const idNum = Number(chainId);
    if (!Number.isFinite(idNum) || idNum <= 0) return 'ETH';
    const supported = this.supportedChains.find(c => Number(c.id) === idNum);
    const nativeSymbol = (supported as any)?.nativeCurrency?.symbol;
    if (nativeSymbol) return nativeSymbol;
    if (idNum === 97) return 'tBNB';
    if (idNum === 56) return 'BNB';
    if (idNum === 43114 || idNum === 43113) return 'AVAX';
    return 'ETH';
  }

  private getChainNativeCurrency(chainId: number): { name: string; symbol: string; decimals: number } {
    const supported = this.supportedChains.find(c => Number(c.id) === chainId);
    const native = (supported as any)?.nativeCurrency;
    if (native?.symbol && native?.name) {
      return { name: native.name, symbol: native.symbol, decimals: native.decimals || 18 };
    }
    if (chainId === 97) return { name: 'BNB', symbol: 'tBNB', decimals: 18 };
    if (chainId === 56) return { name: 'BNB', symbol: 'BNB', decimals: 18 };
    if (chainId === 43114) return { name: 'Avalanche', symbol: 'AVAX', decimals: 18 };
    if (chainId === 43113) return { name: 'Avalanche Fuji', symbol: 'AVAX', decimals: 18 };
    return { name: 'Ether', symbol: 'ETH', decimals: 18 };
  }

  private async readProviderChainId(provider: any, timeoutMs = 2000): Promise<number | null> {
    if (!provider || typeof provider.request !== 'function') return null;
    try {
      const raw = await this.withTimeout(provider.request({ method: 'eth_chainId' }), timeoutMs);
      const parsed = this.parseProviderChainId(raw);
      return parsed && parsed > 0 ? parsed : null;
    } catch {
      return null;
    }
  }

  private async waitForProviderChain(provider: any, targetChainId: number, maxWaitMs = 2000): Promise<number | null> {
    const deadline = Date.now() + maxWaitMs;
    let current = await this.readProviderChainId(provider);
    while (current !== targetChainId && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 150));
      current = await this.readProviderChainId(provider);
    }
    return current;
  }

  private bindProviderEvents(provider: any): void {
    if (!provider || typeof provider !== 'object' || typeof provider.on !== 'function') return;
    if (this.boundProviders.has(provider)) return;
    this.boundProviders.add(provider);

    provider.on('chainChanged', (rawChainId: unknown) => {
      if (this.isSwitchingNetwork) return;
      const nextChainId = this.parseProviderChainId(rawChainId);
      if (!nextChainId || nextChainId <= 0 || !this.isConnected()) return;
      this.persistConfiguredChainId(nextChainId);
      this.checkAndUpdateNetworkState(nextChainId, true);
      void this.updateBalanceAndNetwork(nextChainId);
    });

    provider.on('accountsChanged', (accounts: unknown) => {
      if (!Array.isArray(accounts)) return;
      if (accounts.length === 0) {
        if (this.hasConfirmedConnectionInCurrentSession) {
          this.hasConfirmedConnectionInCurrentSession = false;
          this.clearConnectionState(true);
        }
        return;
      }
      const nextAddress = typeof accounts[0] === 'string' ? accounts[0] : null;
      if (nextAddress && nextAddress !== this.address()) {
        this.address.set(nextAddress);
        this.balanceChainId.set(null);
        this.isBalanceLoading.set(true);
        if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
          localStorage.setItem('proof_random_last_address', nextAddress);
        }
        void this.updateBalanceAndNetwork();
      }
    });
  }

  public async handleAppKitNetworkChange(networkState: { chainId?: number | string | null }): Promise<void> {
    if (this.isSwitchingNetwork) return;

    if (this.isConnected()) {
      const walletProvider = this.modal?.getWalletProvider();
      if (!walletProvider) return;
      this.wrapProviderAutoAdd(walletProvider);
      this.bindProviderEvents(walletProvider);

      const providerChainId = await this.readProviderChainId(walletProvider);
      if (providerChainId === null) return;

      const prevChainId = this.chainId();
      this.checkAndUpdateNetworkState(providerChainId, prevChainId !== null && prevChainId !== providerChainId);
      this.persistConfiguredChainId(providerChainId);
      void this.updateBalanceAndNetwork(providerChainId);
      return;
    }

    const appKitChainId = networkState.chainId ? Number(networkState.chainId) : null;
    const savedChainId = Number(this.configuredChainId()) || Number(WEB3_CONFIG.defaultChainId) || 42161;
    if (appKitChainId && appKitChainId !== savedChainId) {
      const savedNetwork = this.supportedChains.find(c => Number(c.id) === savedChainId);
      if (savedNetwork && this.modal && !this.isSyncingSavedNetwork) {
        this.isSyncingSavedNetwork = true;
        try {
          await this.modal.switchNetwork(savedNetwork as any);
        } catch {
        } finally {
          this.isSyncingSavedNetwork = false;
        }
      }
    }
  }

  private async fetchBalanceFromRpcUrls(chainId: number, address: string, timeoutMs = 3500): Promise<bigint | null> {
    if (typeof fetch !== 'function') return null;
    const rpcUrls = getAllRpcUrls(chainId);
    if (rpcUrls.length === 0) return null;

    const controllers = rpcUrls.map(() => new AbortController());
    const timers = controllers.map(controller => setTimeout(() => {
      try { controller.abort(); } catch {}
    }, timeoutMs));

    const requests = rpcUrls.map(async (rpcUrl, index) => {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'eth_getBalance', params: [address, 'latest'] }),
        signal: controllers[index].signal
      });
      if (!response.ok) throw new Error(`RPC HTTP ${response.status}`);
      const payload = await response.json();
      const parsed = this.parseHexBigInt(payload?.result);
      if (parsed !== null) return parsed;
      throw new Error('Invalid RPC balance response');
    });

    try {
      return await new Promise<bigint | null>(resolve => {
        let settled = false;
        let failedCount = 0;
        requests.forEach(req => {
          req.then(
            val => {
              if (!settled) { settled = true; resolve(val); }
            },
            () => {
              failedCount++;
              if (!settled && failedCount === requests.length) { settled = true; resolve(null); }
            }
          );
        });
      });
    } finally {
      timers.forEach(timer => clearTimeout(timer));
      controllers.forEach(controller => {
        try { controller.abort(); } catch {}
      });
    }
  }

  private async fetchBalanceForChain(address: string, chainId: number, walletProvider: any): Promise<bigint | null> {
    const rpcBalance = await this.fetchBalanceFromRpcUrls(chainId, address);
    if (rpcBalance !== null) return rpcBalance;

    if (walletProvider && typeof walletProvider.request === 'function') {
      const beforeChainId = await this.readProviderChainId(walletProvider);
      if (beforeChainId !== null && beforeChainId !== chainId) return null;
      try {
        const raw = await this.withTimeout(
          walletProvider.request({ method: 'eth_getBalance', params: [address, 'latest'] }),
          3500
        );
        const afterChainId = await this.readProviderChainId(walletProvider);
        if (afterChainId !== null && afterChainId !== chainId) return null;
        const parsed = this.parseHexBigInt(raw);
        if (parsed !== null) return parsed;
      } catch {
        try {
          const ethersProvider = new BrowserProvider(walletProvider as any);
          const balanceVal = await this.withTimeout(ethersProvider.getBalance(address), 3500);
          const afterChainId = await this.readProviderChainId(walletProvider);
          if (afterChainId !== null && afterChainId !== chainId) return null;
          return balanceVal;
        } catch (err) {
          console.warn('[Web3] Error reading balance from wallet provider:', err);
        }
      }
    }
    return null;
  }

  private setupThemeSync(): void {
    effect(() => {
      const isDark = this.themeService.isDarkMode();
      if (this.modal) {
        try {
          this.modal.setThemeMode(isDark ? 'dark' : 'light');
        } catch (e) {
          console.warn('[Web3] Failed to sync theme mode to AppKit:', e);
        }
      }
    });
  }

  public closeConnectModalIfOpen(): void {
    try {
      if (typeof window === 'undefined') return;
      if (ModalController.state.open) {
        const view = RouterController.state.view;
        if (!view || view.startsWith('Connect') || view === 'AllWallets') {
          ModalController.close();
          this.modal?.close();
        }
      }
    } catch (e) {
      console.warn('[Web3] Error closing connect modal:', e);
    }
  }

  public getOrderedAppKitNetworks(chainId: number | string = this.configuredChainId()): any[] {
    const targetId = Number(chainId) || Number(WEB3_CONFIG.defaultChainId) || 42161;
    const defaultChain = this.supportedChains.find(c => Number(c.id) === targetId) || this.supportedChains[0];
    return [
      defaultChain,
      ...this.supportedChains.filter(c => Number(c.id) !== Number(defaultChain.id))
    ];
  }

  private async clearWalletConnectStorage(): Promise<void> {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && (key.startsWith('wc@2') || key.startsWith('@w3m') || key.startsWith('@appkit'))) {
          if (key.includes('proposal') || key.includes('request') || key.includes('pending')) {
            keysToRemove.push(key);
          }
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch {}
  }

  private async initAppKit(): Promise<void> {
    if (typeof window === 'undefined') return;

    if ((window as any).ethereum) {
      this.wrapProviderAutoAdd((window as any).ethereum);
    }
    window.addEventListener('eip6963:announceProvider', (event: any) => {
      if (event?.detail?.provider) {
        this.wrapProviderAutoAdd(event.detail.provider);
      }
    });

    const projectId = WEB3_CONFIG.walletConnectProjectId;
    if (!projectId) {
      console.warn('[Web3] walletConnectProjectId is missing.');
      return;
    }

    const isDark = this.themeService.isDarkMode();
    const currentConfiguredId = Number(this.configuredChainId()) || Number(WEB3_CONFIG.defaultChainId) || 42161;
    const orderedNetworks = this.getOrderedAppKitNetworks(currentConfiguredId);
    const defaultChain = orderedNetworks[0];

    if (typeof localStorage !== 'undefined') {
      localStorage.setItem('@appkit/active_caip_network_id', `eip155:${Number(defaultChain.id)}`);
    }

    this.modal = createAppKit({
      adapters: [new CustomEthersAdapter(this)],
      networks: orderedNetworks as any,
      defaultNetwork: defaultChain as any,
      allowUnsupportedChain: true,
      metadata: {
        name: 'ProofRandom',
        description: 'Transparent verifiable random draws with Chainlink VRF',
        url: window.location.origin,
        icons: [window.location.origin + '/assets/logo.png']
      },
      projectId,
      themeMode: isDark ? 'dark' : 'light',
      themeVariables: {
        '--w3m-accent': '#ff00dd',
        '--w3m-border-radius-master': '15px'
      },
      allWallets: 'SHOW',
      features: {
        email: false,
        socials: false,
        analytics: false,
        reownAuthentication: false
      },
      enableCoinbase: false
    } as any);

    this.modal.subscribeAccount(async (accountState) => {
      const hasAddress = !!accountState.address;

      if (hasAddress && accountState.isConnected) {
        if (this.sessionRestoreTimeout) {
          clearTimeout(this.sessionRestoreTimeout);
          this.sessionRestoreTimeout = null;
        }
        this.hasConfirmedConnectionInCurrentSession = true;

        const nextAddress = accountState.address || null;
        const addressChanged = nextAddress !== this.address();
        this.address.set(nextAddress);
        this.isConnected.set(true);

        if (addressChanged) {
          this.balanceChainId.set(null);
          this.isBalanceLoading.set(true);
        }

        if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
          localStorage.setItem('proof_random_last_address', nextAddress || '');
          localStorage.setItem('proof_random_was_connected', 'true');
        }

        const walletProvider = this.modal?.getWalletProvider();
        if (walletProvider) {
          this.wrapProviderAutoAdd(walletProvider);
          this.bindProviderEvents(walletProvider);
        }

        this.closeConnectModalIfOpen();
        void this.updateBalanceAndNetwork();
      } else if (!hasAddress) {
        if (this.hasConfirmedConnectionInCurrentSession) {
          this.hasConfirmedConnectionInCurrentSession = false;
          this.clearConnectionState(true);
        } else if (!this.isConnected()) {
          this.clearConnectionState(false);
        }
      }
    });

    this.modal.subscribeNetwork((networkState) => {
      void this.handleAppKitNetworkChange(networkState);
    });

    RouterController.subscribeKey('view', (view) => {
      if (this.isConnected() && this.address()) {
        if (view && (view.startsWith('Connect') || view === 'AllWallets')) {
          this.closeConnectModalIfOpen();
        }
      }
    });

    this.modal.subscribeEvents(async (event: any) => {
      const eventName = event.data?.event;
      if (eventName === 'CONNECT_SUCCESS') {
        this.closeConnectModalIfOpen();
      }
      const errorMsg = event.data?.properties?.message || event.data?.error || '';
      const isConnectionError =
        eventName === 'CONNECT_ERROR' ||
        errorMsg.toString().toLowerCase().includes('declined') ||
        errorMsg.toString().toLowerCase().includes('active');

      if (isConnectionError) {
        console.warn('[Web3] Connection error or session stall detected in AppKit:', errorMsg || eventName);
        try {
          await this.clearWalletConnectStorage();
          if (errorMsg.toString().toLowerCase().includes('session') || errorMsg.toString().toLowerCase().includes('proposal')) {
            await this.modal.disconnect();
          }
        } catch {}
      }
    });
  }

  private checkAndUpdateNetworkState(chainId: number, showToastAlert = true): void {
    const prevChainId = this.chainId();
    const prevWrongChain = this.isWrongChain();

    this.chainId.set(chainId);

    const isChainChanged = prevChainId !== null && prevChainId !== chainId;
    const isBalanceStaleForChain = this.balanceChainId() !== null && this.balanceChainId() !== chainId;
    if (isChainChanged || isBalanceStaleForChain) {
      this.balanceChainId.set(null);
      this.isBalanceLoading.set(true);
    }

    const supportedChain = this.supportedChains.find(c => Number(c.id) === chainId);
    const isSupported = !!supportedChain;
    this.isWrongChain.set(!isSupported);

    if (isSupported) {
      this.networkName.set(supportedChain.name);
      this.chainSymbol.set(this.getChainSymbol(chainId));
      this.showWrongChainModal.set(false);
      if (prevWrongChain) {
        try { this.modal.close(); } catch {}
      }
      if (showToastAlert && isChainChanged) {
        this.toastService.showToast(`Đã chuyển sang mạng ${supportedChain.name}`, 'success');
      }

      const isTestnet = !!supportedChain.testnet || supportedChain.name.toLowerCase().includes('sepolia') || supportedChain.name.toLowerCase().includes('testnet');
      this.txSpeed.set(isTestnet ? 'fast' : 'default');
    } else {
      const popular = POPULAR_CHAINS.find(c => Number(c.chainId) === chainId);
      this.networkName.set(popular ? popular.name : 'Unknown Network');
      this.chainSymbol.set(this.getChainSymbol(chainId));
      if (this.isConnected()) {
        this.showWrongChainModal.set(true);
        if (showToastAlert && (!prevWrongChain || isChainChanged)) {
          this.toastService.showToast('Mạng hiện tại chưa được hỗ trợ.', 'error');
        }
      } else {
        this.showWrongChainModal.set(false);
      }

      const isTestnet = popular
        ? popular.name.toLowerCase().includes('sepolia') || popular.name.toLowerCase().includes('testnet')
        : (chainId === 421614 || chainId === 97 || chainId === 43113 || chainId === 11155111);
      this.txSpeed.set(isTestnet ? 'fast' : 'default');
    }
  }

  public async updateBalanceAndNetwork(expectedChainId?: number): Promise<void> {
    const currentAddress = this.address();
    if (!currentAddress) {
      this.balanceRequestSeq++;
      this.inFlightBalanceKey = null;
      this.inFlightBalancePromise = null;
      this.balanceChainId.set(null);
      this.balance.set('0.0000');
      this.isBalanceLoading.set(false);
      return;
    }

    const preliminaryChainId = expectedChainId || this.chainId() || Number(this.configuredChainId()) || null;
    if (preliminaryChainId && this.inFlightBalanceKey === `${currentAddress.toLowerCase()}:${preliminaryChainId}` && this.inFlightBalancePromise) {
      return this.inFlightBalancePromise;
    }

    const requestId = ++this.balanceRequestSeq;
    const run = async (): Promise<void> => {
      try {
        const walletProvider = this.modal?.getWalletProvider();
        if (walletProvider) {
          this.wrapProviderAutoAdd(walletProvider);
          this.bindProviderEvents(walletProvider);
        }

        const providerChainId = walletProvider ? await this.readProviderChainId(walletProvider) : null;
        if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;

        const fallbackChainId = expectedChainId || this.chainId() || Number(this.configuredChainId()) || null;
        const effectiveChainId = providerChainId ?? fallbackChainId;
        if (!effectiveChainId || effectiveChainId <= 0) return;

        this.inFlightBalanceKey = `${currentAddress.toLowerCase()}:${effectiveChainId}`;
        if (providerChainId !== null || this.chainId() === null) {
          this.checkAndUpdateNetworkState(effectiveChainId, false);
        }
        if (this.balanceChainId() !== effectiveChainId) {
          this.isBalanceLoading.set(true);
        }

        let balanceVal = await this.fetchBalanceForChain(currentAddress, effectiveChainId, walletProvider);
        if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;

        if (balanceVal === null) {
          await new Promise(r => setTimeout(r, 600));
          if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;
          balanceVal = await this.fetchBalanceForChain(currentAddress, effectiveChainId, walletProvider);
          if (requestId !== this.balanceRequestSeq || this.address() !== currentAddress) return;
        }

        const currentActiveChain = this.chainId();
        if (currentActiveChain !== null && currentActiveChain !== effectiveChainId) return;

        if (balanceVal !== null) {
          this.balance.set(parseFloat(formatEther(balanceVal)).toFixed(4));
          this.balanceChainId.set(effectiveChainId);
          this.chainSymbol.set(this.getChainSymbol(effectiveChainId));
        } else if (this.balanceChainId() !== effectiveChainId) {
          this.balance.set('--');
          this.chainSymbol.set(this.getChainSymbol(effectiveChainId));
        }
        this.isBalanceLoading.set(false);
      } catch (error) {
        console.error('[Web3] Error updating balance or network:', error);
        if (requestId === this.balanceRequestSeq) {
          if (this.balanceChainId() !== this.chainId()) this.balance.set('--');
          this.isBalanceLoading.set(false);
        }
      } finally {
        if (requestId === this.balanceRequestSeq) {
          this.inFlightBalanceKey = null;
          this.inFlightBalancePromise = null;
        }
      }
    };

    const promise = run();
    if (preliminaryChainId) {
      this.inFlightBalanceKey = `${currentAddress.toLowerCase()}:${preliminaryChainId}`;
    }
    this.inFlightBalancePromise = promise;
    return promise;
  }

  public async connectWallet(): Promise<void> {
    if (!this.modal) return;
    if (this.isConnected() && this.address()) {
      this.closeConnectModalIfOpen();
      return;
    }
    try {
      await this.modal.open();
    } catch (error: any) {
      console.error('[Web3] Wallet connection error:', error);
      if (error?.message?.includes('declined') || error?.message?.includes('active')) {
        try {
          await this.modal.disconnect();
          await this.modal.open();
        } catch {}
      }
    }
  }

  public async connect(): Promise<void> {
    await this.connectWallet();
  }

  public async openWalletModal(): Promise<void> {
    try {
      await this.modal?.open({ view: 'Account' });
    } catch (e) {
      console.error('[Web3] Error opening account modal:', e);
    }
  }

  public async openAccountModal(): Promise<void> {
    await this.openWalletModal();
  }

  public async openNetworkModal(): Promise<void> {
    try {
      await this.modal?.open({ view: 'Networks' });
    } catch (e) {
      console.error('[Web3] Error opening network modal:', e);
    }
  }

  public async disconnectWallet(): Promise<void> {
    try {
      if (this.sessionRestoreTimeout) {
        clearTimeout(this.sessionRestoreTimeout);
        this.sessionRestoreTimeout = null;
      }
      const wasConnected = this.hasConfirmedConnectionInCurrentSession || this.isConnected();
      this.hasConfirmedConnectionInCurrentSession = false;
      this.clearConnectionState(wasConnected);
      await this.modal?.disconnect();
    } catch (error) {
      console.error('[Web3] Wallet disconnect error:', error);
    }
  }

  public async disconnect(): Promise<void> {
    await this.disconnectWallet();
  }

  public async addNetworkToWallet(chainId: number | string, provider?: any): Promise<boolean> {
    const walletProvider: any = provider || this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
    if (!walletProvider?.request) return false;

    const idNum = Number(chainId);
    const idStr = idNum.toString();
    const hexChainId = '0x' + idNum.toString(16);

    const chainInfo = this.POPULAR_CHAINS.find(c => c.chainId === idStr);
    if (!chainInfo) {
      console.warn(`[Web3] Network info not found in POPULAR_CHAINS for chainId: ${chainId}`);
      return false;
    }

    const allUrls = getAllRpcUrls(idStr);
    const rpcList = allUrls.length > 0 ? allUrls : [chainInfo.rpcUrl];

    try {
      await walletProvider.request({
        method: 'wallet_addEthereumChain',
        params: [{
          chainId: hexChainId,
          chainName: chainInfo.name,
          nativeCurrency: this.getChainNativeCurrency(idNum),
          rpcUrls: rpcList,
          blockExplorerUrls: [chainInfo.explorerUrl]
        }]
      });
      return true;
    } catch (e) {
      console.warn('[Web3] Failed to add network to wallet:', e);
      return false;
    }
  }

  public syncDefaultChainToProvider(chainId: number | string): void {
    const walletProvider: any = this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
    if (!walletProvider) return;
    const idNum = Number(chainId);
    if (!idNum) return;
    if (typeof walletProvider.setDefaultChain === 'function') {
      try {
        walletProvider.setDefaultChain(`eip155:${idNum}`);
        walletProvider.setDefaultChain(idNum.toString());
      } catch (e) {
        console.warn('[Web3] Error syncing default chain to provider:', e);
      }
    }
  }

  public formatWeb3Error(err: any, context: 'tx' | 'sign' = 'tx'): string {
    if (!err) {
      return context === 'sign' ? 'Ký tin nhắn thất bại.' : 'Giao dịch thất bại.';
    }

    const errStr = (typeof err === 'string' ? err : (err?.message || err?.reason || JSON.stringify(err))).toLowerCase();

    if (
      err?.code === 4001 ||
      err?.code === 'ACTION_REJECTED' ||
      errStr.includes('user rejected') ||
      errStr.includes('user cancelled') ||
      errStr.includes('user denied') ||
      errStr.includes('transaction rejected')
    ) {
      return context === 'sign'
        ? 'Bạn đã hủy yêu cầu ký tin nhắn trên ví.'
        : 'Bạn đã hủy yêu cầu giao dịch trên ví.';
    }

    if (
      err?.code === 5300 ||
      errStr.includes('5300') ||
      errStr.includes('invalid session properties') ||
      errStr.includes('session properties requested') ||
      errStr.includes('unsupported namespace')
    ) {
      return 'Phiên kết nối ví chưa đồng bộ mạng lưới. Vui lòng kết nối lại ví.';
    }

    if (
      err?.code === 'INSUFFICIENT_FUNDS' ||
      errStr.includes('insufficient funds') ||
      errStr.includes('exceeds balance')
    ) {
      return 'Số dư không đủ để thanh toán giá trị và phí gas.';
    }

    if (
      err?.code === 4100 ||
      err?.info?.error?.code === 4100 ||
      errStr.includes('not been authorized') ||
      errStr.includes('unauthorized')
    ) {
      return 'Tài khoản ví chưa được cấp quyền hoặc ví đang bị khóa. Vui lòng mở khóa ví và kết nối lại.';
    }

    if (err?.code === 5201 || errStr.includes('unknown method')) {
      return 'Ví hiện tại không hỗ trợ mạng hoặc phương thức yêu cầu.';
    }

    if (errStr.includes('could not coalesce error')) {
      const msgMatch = err?.message?.match(/"message"\s*:\s*"([^"]+)"/);
      if (msgMatch?.[1]) {
        const innerMsg = msgMatch[1];
        if (innerMsg.toLowerCase().includes('invalid session properties')) {
          return 'Phiên kết nối ví chưa đồng bộ mạng lưới. Vui lòng kết nối lại ví.';
        }
        if (innerMsg.toLowerCase().includes('unknown method')) {
          return 'Ví hiện tại không hỗ trợ mạng hoặc phương thức yêu cầu.';
        }
        return innerMsg;
      }
    }

    return err?.reason || err?.shortMessage || err?.message || 'Giao dịch thất bại.';
  }

  public async switchNetwork(targetChainId: string | number): Promise<void> {
    const chainId = Number(targetChainId);
    const chainIdStr = chainId.toString();

    if (this.isConnected()) {
      this.isSwitchingNetwork = true;
      try {
        const hexChainId = '0x' + chainId.toString(16);
        const walletProvider: any = this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
        let switchSucceeded = false;

        if (walletProvider?.request) {
          this.wrapProviderAutoAdd(walletProvider);
          this.bindProviderEvents(walletProvider);
          try {
            await walletProvider.request({
              method: 'wallet_switchEthereumChain',
              params: [{ chainId: hexChainId }]
            });
            switchSucceeded = true;
          } catch (switchErr: any) {
            const isUnrecognized =
              switchErr?.code === 4902 ||
              switchErr?.info?.error?.code === 4902 ||
              switchErr?.data?.originalError?.code === 4902 ||
              switchErr?.cause?.code === 4902 ||
              switchErr?.message?.toLowerCase().includes('unrecognized') ||
              switchErr?.message?.toLowerCase().includes('try adding the chain') ||
              switchErr?.message?.toLowerCase().includes('wallet_addethereumchain');

            if (isUnrecognized && !walletProvider.__chainAutoAddWrapped) {
              const added = await this.addNetworkToWallet(chainId, walletProvider);
              if (added) {
                await walletProvider.request({
                  method: 'wallet_switchEthereumChain',
                  params: [{ chainId: hexChainId }]
                });
                switchSucceeded = true;
              }
            } else {
              throw switchErr;
            }
          }

          const verifiedChainId = await this.waitForProviderChain(walletProvider, chainId, 6000);
          if (verifiedChainId !== chainId) {
            if (verifiedChainId) {
              this.persistConfiguredChainId(verifiedChainId);
              this.checkAndUpdateNetworkState(verifiedChainId, false);
              await this.updateBalanceAndNetwork(verifiedChainId);
            }
            this.toastService.showToast('Không thể xác minh chuyển mạng trên ví.', 'warning');
            return;
          }
        }

        if (switchSucceeded || !walletProvider?.request) {
          this.persistConfiguredChainId(chainIdStr);
          this.syncDefaultChainToProvider(chainId);
          this.checkAndUpdateNetworkState(chainId, true);

          const network = this.supportedChains.find(c => Number(c.id) === chainId);
          if (network && this.modal) {
            try { await this.modal.switchNetwork(network as any); } catch {}
          }
          await this.updateBalanceAndNetwork(chainId);
        }
      } catch (error: any) {
        console.warn('[Web3] Error switching to chain:', chainId, error);
        const walletProvider: any = this.modal?.getWalletProvider() || (typeof window !== 'undefined' ? (window as any).ethereum : null);
        const actualChainId = await this.readProviderChainId(walletProvider);
        if (actualChainId) {
          this.persistConfiguredChainId(actualChainId);
          this.checkAndUpdateNetworkState(actualChainId, false);
          await this.updateBalanceAndNetwork(actualChainId);
        }
        this.toastService.showToast(this.formatWeb3Error(error), 'error');
      } finally {
        this.isSwitchingNetwork = false;
      }
    } else {
      this.persistConfiguredChainId(chainIdStr);
      this.syncDefaultChainToProvider(chainId);

      const network = this.supportedChains.find(c => Number(c.id) === chainId);
      if (network && this.modal) {
        try { await this.modal.switchNetwork(network as any); } catch {}
      }
      const popular = POPULAR_CHAINS.find(c => Number(c.chainId) === chainId);
      if (popular) {
        this.networkName.set(popular.name);
        this.chainSymbol.set(this.getChainSymbol(chainId));
        this.toastService.showToast(`Đã chọn mạng ${popular.name}`, 'success');
      }
    }
  }

  public async getWalletProviderWithRetry(maxWaitMs = 3000): Promise<any> {
    const startTime = Date.now();
    while (Date.now() - startTime < maxWaitMs) {
      let provider: any = null;
      if (this.modal) {
        try { provider = this.modal.getWalletProvider(); } catch {}
      }
      if (!provider && typeof window !== 'undefined' && (window as any).ethereum) {
        provider = (window as any).ethereum;
      }
      if (provider) return provider;
      await new Promise(r => setTimeout(r, 200));
    }
    return null;
  }

  public parseProviderChainId(value: unknown): number | null {
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'string' || !value) return null;
    const parsed = value.toLowerCase().startsWith('0x') ? parseInt(value, 16) : Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  public async ensureProviderChain(provider: any, targetChainId: number): Promise<void> {
    if (!provider || typeof provider.request !== 'function') {
      throw new Error('Wallet provider does not support EIP-1193 requests');
    }

    this.wrapProviderAutoAdd(provider);
    this.bindProviderEvents(provider);

    const activeChainId = await this.readProviderChainId(provider);
    if (activeChainId !== null && activeChainId !== targetChainId) {
      const chainIdHex = '0x' + targetChainId.toString(16);
      try {
        await provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: chainIdHex }]
        });
      } catch (error: any) {
        const isNotAdded =
          error?.code === 4902 ||
          error?.info?.error?.code === 4902 ||
          error?.data?.originalError?.code === 4902 ||
          error?.cause?.code === 4902 ||
          error?.message?.toLowerCase().includes('unrecognized') ||
          error?.message?.toLowerCase().includes('try adding the chain') ||
          error?.message?.toLowerCase().includes('wallet_addethereumchain');

        if (!isNotAdded || provider.__chainAutoAddWrapped || !(await this.addNetworkToWallet(targetChainId, provider))) {
          throw error;
        }
        await provider.request({
          method: 'wallet_switchEthereumChain',
          params: [{ chainId: chainIdHex }]
        });
      }
    }

    const verifiedChainId = await this.waitForProviderChain(provider, targetChainId, 6000);
    if (verifiedChainId !== targetChainId) {
      throw new Error(`Wallet is on chain ${verifiedChainId ?? 'unknown'}, expected chain ${targetChainId}`);
    }

    this.persistConfiguredChainId(targetChainId);
    this.syncDefaultChainToProvider(targetChainId);
    this.checkAndUpdateNetworkState(targetChainId, false);
  }

  private isUnauthorizedError(err: any): boolean {
    const code = err?.code ?? err?.info?.error?.code ?? err?.data?.originalError?.code ?? err?.cause?.code;
    if (code === 4100) return true;
    const msg = (err?.message || err?.reason || '').toLowerCase();
    return msg.includes('not been authorized') || msg.includes('unauthorized');
  }

  private async reauthorizeWalletPermissions(provider: any): Promise<void> {
    if (!provider || typeof provider.request !== 'function') return;
    try {
      await provider.request({ method: 'wallet_requestPermissions', params: [{ eth_accounts: {} }] });
    } catch (permErr: any) {
      const code = permErr?.code ?? permErr?.info?.error?.code;
      const msg = (permErr?.message || '').toLowerCase();
      if (code === 4001 || code === 'ACTION_REJECTED' || msg.includes('user rejected') || msg.includes('user denied')) {
        throw permErr;
      }
    }
  }

  private async ensureAuthorizedAccount(provider: any, preferredAddress?: string | null): Promise<string> {
    if (!provider || typeof provider.request !== 'function') {
      if (preferredAddress) return preferredAddress;
      throw new Error('Ví chưa được kết nối.');
    }

    const pickAccount = (accounts: unknown): string | null => {
      if (!Array.isArray(accounts) || accounts.length === 0) return null;
      const valid = accounts.filter((a): a is string => typeof a === 'string' && a.length > 0);
      if (valid.length === 0) return null;
      if (preferredAddress) {
        const matched = valid.find(a => a.toLowerCase() === preferredAddress.toLowerCase());
        if (matched) return matched;
      }
      return valid[0];
    };

    try {
      const existing = await this.withTimeout<unknown>(provider.request({ method: 'eth_accounts' }), 3000);
      const matchedExisting = pickAccount(existing);
      if (matchedExisting && (!preferredAddress || matchedExisting.toLowerCase() === preferredAddress.toLowerCase())) {
        return matchedExisting;
      }
    } catch {}

    try {
      const requested = await provider.request({ method: 'eth_requestAccounts' });
      const authorized = pickAccount(requested);
      if (authorized) {
        if (authorized.toLowerCase() !== (this.address() || '').toLowerCase()) {
          this.address.set(authorized);
          if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
            localStorage.setItem('proof_random_last_address', authorized);
          }
        }
        return authorized;
      }
    } catch (reqErr: any) {
      const code = reqErr?.code ?? reqErr?.info?.error?.code;
      const msg = (reqErr?.message || '').toLowerCase();
      if (code === 4001 || code === 'ACTION_REJECTED' || msg.includes('user rejected') || msg.includes('user denied')) {
        throw reqErr;
      }
      if (preferredAddress) return preferredAddress;
      throw reqErr;
    }

    if (preferredAddress) return preferredAddress;
    throw new Error('Ví chưa được kết nối.');
  }

  public async getSigner(targetChainIdParam?: number | string) {
    const walletProvider: any = await this.getWalletProviderWithRetry(3000);
    if (!walletProvider) {
      throw new Error('Ví chưa được kết nối.');
    }

    const targetChainId = Number(targetChainIdParam || this.configuredChainId() || this.chainId() || 42161);
    this.syncDefaultChainToProvider(targetChainId);

    const authorizedAddress = await this.ensureAuthorizedAccount(walletProvider, this.address());
    const ethersProvider = new BrowserProvider(walletProvider as any, 'any');
    const originalSend = ethersProvider.send.bind(ethersProvider);

    ethersProvider.send = async (method: string, params: any[]) => {
      if ((method === 'eth_requestAccounts' || method === 'eth_accounts') && authorizedAddress) {
        return [authorizedAddress];
      }
      return await originalSend(method, params);
    };

    return await ethersProvider.getSigner(authorizedAddress || undefined);
  }

  public async signMessage(message: string): Promise<string> {
    const userAddress = this.address();
    if (!this.isConnected() || !userAddress) {
      throw new Error('Ví chưa được kết nối.');
    }

    const walletProvider: any = await this.getWalletProviderWithRetry(3000);
    if (!walletProvider) {
      throw new Error('Ví chưa được kết nối.');
    }

    const activeChainId = (await this.readProviderChainId(walletProvider)) || this.chainId() || Number(this.configuredChainId()) || 42161;
    this.syncDefaultChainToProvider(activeChainId);

    if (typeof walletProvider.request === 'function') {
      const authorizedAddress = await this.ensureAuthorizedAccount(walletProvider, userAddress);
      const hexMessage = hexlify(toUtf8Bytes(message));
      try {
        const signature = await walletProvider.request({
          method: 'personal_sign',
          params: [hexMessage, authorizedAddress]
        });
        if (typeof signature === 'string' && signature.length > 0) return signature;
      } catch (signErr: any) {
        if (this.isUnauthorizedError(signErr)) {
          await this.reauthorizeWalletPermissions(walletProvider);
          const reauthorized = await walletProvider.request({ method: 'eth_requestAccounts' });
          const nextAccount = Array.isArray(reauthorized) && typeof reauthorized[0] === 'string'
            ? reauthorized[0]
            : authorizedAddress;
          if (nextAccount.toLowerCase() !== (this.address() || '').toLowerCase()) {
            this.address.set(nextAccount);
            if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
              localStorage.setItem('proof_random_last_address', nextAccount);
            }
          }
          const retrySignature = await walletProvider.request({
            method: 'personal_sign',
            params: [hexMessage, nextAccount]
          });
          if (typeof retrySignature === 'string' && retrySignature.length > 0) return retrySignature;
        }
        throw signErr;
      }
    }

    const signer = await this.getSigner(activeChainId);
    return await signer.signMessage(message);
  }

  public async sendNativeTransaction(
    to: string,
    amountEth: string,
    targetChainId?: number,
    gasOverrides?: { gasPrice?: bigint | number | string; maxFeePerGas?: bigint | number | string; maxPriorityFeePerGas?: bigint | number | string }
  ): Promise<{ hash: string }> {
    const userAddress = this.address();
    if (!this.isConnected() || !userAddress) throw new Error('Ví chưa được kết nối.');
    if (!isAddress(to)) throw new Error('Invalid recipient address');

    const valBigInt = parseEther(amountEth);
    if (valBigInt <= BigInt(0)) throw new Error('Transfer amount must be greater than 0');

    const chainId = Number(targetChainId || this.configuredChainId() || this.chainId() || 42161);
    const walletProvider = await this.getWalletProviderWithRetry(3000);
    if (!walletProvider) throw new Error('Wallet provider is not available');

    const authorizedAddress = await this.ensureAuthorizedAccount(walletProvider, userAddress);
    await this.ensureProviderChain(walletProvider, chainId);

    const txParams: any = {
      from: authorizedAddress,
      to,
      value: '0x' + valBigInt.toString(16),
      data: '0x'
    };

    if (chainId === 56 || chainId === 97) txParams.gas = '0x5208';
    if (gasOverrides) {
      if (gasOverrides.gasPrice !== undefined && gasOverrides.gasPrice !== null) {
        txParams.gasPrice = '0x' + BigInt(gasOverrides.gasPrice).toString(16);
      } else if (gasOverrides.maxFeePerGas !== undefined && gasOverrides.maxFeePerGas !== null) {
        txParams.maxFeePerGas = '0x' + BigInt(gasOverrides.maxFeePerGas).toString(16);
        if (gasOverrides.maxPriorityFeePerGas !== undefined && gasOverrides.maxPriorityFeePerGas !== null) {
          txParams.maxPriorityFeePerGas = '0x' + BigInt(gasOverrides.maxPriorityFeePerGas).toString(16);
        }
      }
    }

    try {
      const txHash = await walletProvider.request({ method: 'eth_sendTransaction', params: [txParams] });
      return { hash: txHash };
    } catch (txErr: any) {
      if (this.isUnauthorizedError(txErr)) {
        await this.reauthorizeWalletPermissions(walletProvider);
        const reauthorized = await walletProvider.request({ method: 'eth_requestAccounts' });
        const nextAccount = Array.isArray(reauthorized) && typeof reauthorized[0] === 'string' ? reauthorized[0] : authorizedAddress;
        txParams.from = nextAccount;
        const retryHash = await walletProvider.request({ method: 'eth_sendTransaction', params: [txParams] });
        return { hash: retryHash };
      }
      throw txErr;
    }
  }

  public getReadonlyProvider(chainId?: number | string): JsonRpcProvider {
    const cid = (chainId || this.configuredChainId() || WEB3_CONFIG.defaultChainId).toString();
    if (!this._readOnlyProviders[cid]) {
      const rpcUrls = getAllRpcUrls(cid);
      const primaryUrl = rpcUrls[0] || WEB3_CONFIG.rpcs[cid] || WEB3_CONFIG.rpcs[WEB3_CONFIG.defaultChainId];
      this._readOnlyProviders[cid] = new JsonRpcProvider(primaryUrl, Number(cid), { staticNetwork: true });
    }
    return this._readOnlyProviders[cid];
  }

  private getReadOnlyProvider(chainId?: string): JsonRpcProvider {
    return this.getReadonlyProvider(chainId);
  }

  public getProvider(): BrowserProvider | JsonRpcProvider {
    const walletProvider = this.modal?.getWalletProvider();
    if (walletProvider) {
      return new BrowserProvider(walletProvider as any, 'any');
    }
    return this.getReadonlyProvider();
  }

  public async getGasOverrides(signer?: any, targetChainIdParam?: number | string): Promise<any> {
    const overrides: any = {};
    try {
      const targetChainId = Number(targetChainIdParam || this.configuredChainId() || this.chainId() || 42161);
      const isBscChain = targetChainId === 56 || targetChainId === 97;
      let provider = signer?.provider;
      if (!provider) {
        provider = this.getReadonlyProvider(targetChainId);
      }

      const feeData = await this.withTimeout<any>(provider.getFeeData(), 3000);
      const speed = this.txSpeed();
      const multiplier = speed === 'fast' ? 1.5 : (speed === 'custom' ? this.gasMultiplier() : 1.0);
      const factor = BigInt(Math.round(multiplier * 100));
      const hundred = BigInt(100);
      const minBscGas = BigInt('3000000000');

      if (isBscChain) {
        overrides.type = 0;
        let baseGasPrice = feeData.gasPrice || minBscGas;
        if (targetChainId === 97 && baseGasPrice < minBscGas) baseGasPrice = minBscGas;
        overrides.gasPrice = (baseGasPrice * factor) / hundred;
        if (targetChainId === 97 && overrides.gasPrice < minBscGas) overrides.gasPrice = minBscGas;
        delete overrides.maxFeePerGas;
        delete overrides.maxPriorityFeePerGas;
      } else if (speed !== 'default') {
        if (feeData.maxFeePerGas) {
          overrides.maxFeePerGas = (feeData.maxFeePerGas * factor) / hundred;
          if (feeData.maxPriorityFeePerGas) {
            overrides.maxPriorityFeePerGas = (feeData.maxPriorityFeePerGas * factor) / hundred;
          }
          delete overrides.gasPrice;
        } else if (feeData.gasPrice) {
          overrides.gasPrice = (feeData.gasPrice * factor) / hundred;
          delete overrides.maxFeePerGas;
          delete overrides.maxPriorityFeePerGas;
        }
      }
    } catch (err) {
      console.warn('[Web3] Unable to fetch fee data for gas overrides:', err);
    }
    return overrides;
  }

  public async executeContractTx(
    txPromiseOrFn: Promise<any> | ((overrides: any) => Promise<any>),
    options?: ExecuteTxOptions
  ): Promise<any> {
    try {
      const targetChainId = options?.chainId ? Number(options.chainId) : (this.configuredChainId() ? Number(this.configuredChainId()) : null);
      if (targetChainId && this.isConnected()) {
        this.syncDefaultChainToProvider(targetChainId);
        const walletProvider = await this.getWalletProviderWithRetry(3000);
        if (!walletProvider) {
          throw new Error('Ví chưa được kết nối.');
        }
        await this.ensureProviderChain(walletProvider, targetChainId);
      }

      let txPromise: Promise<any>;
      if (typeof txPromiseOrFn === 'function') {
        const overrides = await this.getGasOverrides(undefined, targetChainId || undefined);
        txPromise = txPromiseOrFn(overrides);
      } else {
        txPromise = txPromiseOrFn;
      }

      const tx = await txPromise;
      const txHash = tx?.hash || (typeof tx === 'string' ? tx : null);

      if (txHash && !options?.skipSuccessModal) {
        this.txSuccessModalData.set({
          txHash,
          title: options?.title || 'Giao dịch đã được gửi',
          subtitle: options?.subtitle || 'Giao dịch của bạn đang được xác nhận trên blockchain.',
          amount: options?.amount,
          symbol: options?.symbol || this.chainSymbol() || 'ETH',
          toAddress: options?.toAddress || undefined,
          confirmText: options?.confirmText,
          chainId: targetChainId || this.chainId(),
          networkName: options?.networkName || this.networkName(),
        });
      }

      const handleReceipt = async (receipt: any) => {
        if (!receipt) return;
        await this.updateBalanceAndNetwork(targetChainId || undefined);
        if (receipt.status === 1) {
          this.toastService.showToast('Giao dịch đã được xác nhận trên blockchain!', 'success');
          options?.onSuccess?.(receipt);
        } else if (receipt.status === 0) {
          const revertErr = new Error('Transaction reverted on-chain');
          this.toastService.showToast('Giao dịch thất bại: ' + revertErr.message, 'error');
          options?.onError?.(revertErr);
        }
      };

      if (tx && typeof tx.wait === 'function') {
        tx.wait().then(handleReceipt).catch((waitErr: any) => {
          console.warn('[Web3] Error background waiting for tx receipt:', waitErr);
        });
      } else if (txHash) {
        const provider = this.getReadonlyProvider(targetChainId || undefined);
        provider.waitForTransaction(txHash).then(handleReceipt).catch((waitErr: any) => {
          console.warn('[Web3] Error background waiting for tx receipt by hash:', waitErr);
        });
      }

      return tx;
    } catch (err: any) {
      console.error('[Web3] Error executing contract transaction:', err);
      if (!options?.skipErrorToast) {
        this.toastService.showToast(this.formatWeb3Error(err, 'tx'), 'error');
      }
      options?.onError?.(err);
      throw err;
    }
  }

  public getContract(withSigner: boolean = false): Contract {
    const address = this.contractAddress();
    if (!address || address === '0x0000000000000000000000000000000000000000') {
      throw new Error('Smart contract address is not configured.');
    }
    if (withSigner) {
      const walletProvider = this.modal?.getWalletProvider();
      if (walletProvider) {
        const browserProvider = new BrowserProvider(walletProvider as any);
        return new Contract(address, PROOF_RANDOM_ABI, browserProvider.getSigner() as any);
      }
    }
    return new Contract(address, PROOF_RANDOM_ABI, this.getReadonlyProvider());
  }

  public async getContractWithSigner(): Promise<Contract> {
    const signer = await this.getSigner();
    return new Contract(this.contractAddress(), PROOF_RANDOM_ABI, signer);
  }

  private loadGasSettings(): void {
    if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
    try {
      const mode = localStorage.getItem('proof_random_gas_mode') as 'default' | 'fast' | 'custom' | null;
      if (mode) this.txSpeed.set(mode);
      const mult = localStorage.getItem('proof_random_gas_multiplier');
      if (mult) this.gasMultiplier.set(parseFloat(mult));
    } catch (e) {
      console.warn('[Web3] Unable to read gas settings from localStorage:', e);
    }
  }

  public setGasMode(mode: 'default' | 'fast' | 'custom'): void {
    this.txSpeed.set(mode);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.setItem('proof_random_gas_mode', mode);
    }
  }

  public setGasMultiplier(mult: number): void {
    this.gasMultiplier.set(mult);
    if (typeof window !== 'undefined' && typeof localStorage !== 'undefined') {
      localStorage.setItem('proof_random_gas_multiplier', mult.toString());
    }
  }

  public async requestDraw(
    drawType: number,
    param1: number,
    param2: number,
    eventName: string,
    participants: string[]
  ): Promise<string> {
    if (!this.isConnected()) {
      throw new Error('Vui lòng kết nối ví trước khi thực hiện.');
    }

    try {
      const targetChainId = Number(this.configuredChainId());
      const contract = await this.getContractWithSigner();
      const tx = await this.executeContractTx(
        async (overrides) => {
          const finalOverrides: any = { ...overrides };
          if (this.gasMode() !== 'default') {
            try {
              const mult = this.gasMode() === 'fast' ? 1.5 : this.gasMultiplier();
              const multBig = BigInt(Math.round(mult * 100));
              const readOnlyContract = this.getContract(false);
              const estimatedGas = await readOnlyContract['requestDraw'].estimateGas(
                drawType,
                param1,
                param2,
                eventName,
                participants,
                { from: this.address() }
              );
              finalOverrides.gasLimit = (estimatedGas * multBig) / 100n;
            } catch (e) {
              console.warn('[Web3] Unable to estimate gasLimit via public RPC:', e);
            }
          }
          return await contract['requestDraw'](drawType, param1, param2, eventName, participants, finalOverrides);
        },
        {
          chainId: targetChainId,
          toAddress: this.contractAddress(),
          title: 'Đã gửi yêu cầu bốc thăm',
          subtitle: 'Giao dịch đang được xác nhận trên blockchain.',
          skipErrorToast: true
        }
      );

      const receipt = await tx.wait();
      let requestId = '';
      const iface = new Interface(PROOF_RANDOM_ABI);
      for (const log of receipt.logs) {
        try {
          const parsed = iface.parseLog({ topics: [...log.topics], data: log.data });
          if (parsed && parsed.name === 'DrawRequested') {
            requestId = parsed.args['requestId'].toString();
            break;
          }
        } catch {}
      }

      return requestId || receipt.hash;
    } catch (err: any) {
      console.error('[Web3] requestDraw failed:', err);
      throw new Error(this.formatWeb3Error(err, 'tx'));
    }
  }

  public getContractForChain(chainId: string): Contract | null {
    const address = WEB3_CONFIG.contracts[chainId];
    if (!address || address === '0x0000000000000000000000000000000000000000') {
      return null;
    }
    return new Contract(address, PROOF_RANDOM_ABI, this.getReadOnlyProvider(chainId));
  }

  public async detectAndSwitchChain(query: string): Promise<string | null> {
    if (!query) return null;
    const cleanQuery = query.trim();
    const chains = Object.keys(WEB3_CONFIG.contracts);

    if (cleanQuery.startsWith('0x') && cleanQuery.length === 66) {
      for (const cid of chains) {
        try {
          const rpcUrl = WEB3_CONFIG.rpcs[cid];
          if (!rpcUrl) continue;
          const provider = new JsonRpcProvider(rpcUrl);
          const tx = await provider.getTransaction(cleanQuery);
          if (tx) {
            this.configuredChainId.set(cid);
            return cid;
          }
        } catch (e) {}
      }
    } else {
      for (const cid of chains) {
        try {
          const contract = this.getContractForChain(cid);
          if (!contract) continue;
          const session = await contract['sessions'](cleanQuery);
          if (session && session.creator !== '0x0000000000000000000000000000000000000000') {
            this.configuredChainId.set(cid);
            return cid;
          }
        } catch (e) {}
      }
    }
    return null;
  }

  public async getDrawSession(requestId: string): Promise<any> {
    try {
      const contract = this.getContract(false);
      const session = await contract['sessions'](requestId);
      if (session.creator === '0x0000000000000000000000000000000000000000') {
        return null;
      }
      const parsed = this.parseEventNameAndSkin(session.eventName);
      return {
        requestId: session.requestId.toString(),
        creator: session.creator,
        drawType: Number(session.drawType),
        param1: Number(session.param1),
        param2: Number(session.param2),
        randomWord: session.randomWord.toString(),
        timestamp: Number(session.timestamp),
        eventName: parsed.eventName,
        skin: parsed.skin,
        result: session.result,
        fulfilled: session.fulfilled
      };
    } catch (err) {
      console.error('[Web3] Lấy session lỗi:', err);
      return null;
    }
  }

  private async withRpcRetry<T>(fn: () => Promise<T>, retries = 2): Promise<T> {
    let lastError: any;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fn();
      } catch (err: any) {
        lastError = err;
        const msg = (err?.message || err?.toString() || '').toLowerCase();
        const isRateLimit = msg.includes('429') || msg.includes('too many requests') || msg.includes('rate limit');
        if (!isRateLimit || attempt === retries) {
          throw err;
        }
        await new Promise(resolve => setTimeout(resolve, 400 * (attempt + 1)));
      }
    }
    throw lastError;
  }

  private async runWithConcurrency<T, R>(
    items: T[],
    limit: number,
    worker: (item: T) => Promise<R>
  ): Promise<R[]> {
    const results: R[] = new Array(items.length);
    let nextIndex = 0;
    const workerCount = Math.max(1, Math.min(limit, items.length));

    const runners = Array.from({ length: workerCount }, async () => {
      while (nextIndex < items.length) {
        const currentIndex = nextIndex++;
        results[currentIndex] = await worker(items[currentIndex]);
      }
    });

    await Promise.all(runners);
    return results;
  }

  private async getLatestBlockInfo(provider: any, chainId: string): Promise<{ number: number; timestamp: number }> {
    const cached = this._latestBlockCache[chainId];
    if (cached && Date.now() - cached.fetchedAt < 30000) {
      return { number: cached.number, timestamp: cached.timestamp };
    }

    const latest = await this.withRpcRetry<any>(() => provider.getBlock('latest'));
    const info = {
      number: Number(latest.number),
      timestamp: Number(latest.timestamp),
      fetchedAt: Date.now()
    };
    this._latestBlockCache[chainId] = info;

    if (!this._blockTimestampCache[chainId]) {
      this._blockTimestampCache[chainId] = new Map<number, number>();
    }
    this._blockTimestampCache[chainId].set(info.number, info.timestamp);

    return { number: info.number, timestamp: info.timestamp };
  }

  private async getBlockTimestampCached(provider: any, blockNumber: number, chainId: string): Promise<number> {
    if (!this._blockTimestampCache[chainId]) {
      this._blockTimestampCache[chainId] = new Map<number, number>();
    }
    const cache = this._blockTimestampCache[chainId];
    const hit = cache.get(blockNumber);
    if (hit !== undefined) return hit;

    const block = await this.withRpcRetry<any>(() => provider.getBlock(blockNumber));
    const ts = Number(block.timestamp);
    cache.set(blockNumber, ts);
    return ts;
  }

  private async findBlockNearTimestamp(provider: any, targetTimestamp: number, chainId: string): Promise<number> {
    const latest = await this.getLatestBlockInfo(provider, chainId);
    if (!targetTimestamp || targetTimestamp <= 0 || targetTimestamp >= latest.timestamp) {
      return latest.number;
    }

    const deployBlock = WEB3_CONFIG.deployBlocks[chainId] || 0;
    let rate = (chainId === '42161' || chainId === '421614') ? 0.25 : 2;
    let refBlock = latest.number;
    let refTime = latest.timestamp;

    for (let i = 0; i < 4; i++) {
      const timeDiff = refTime - targetTimestamp;
      const estimatedDiff = Math.round(timeDiff / rate);
      const guess = Math.max(deployBlock, Math.min(latest.number, refBlock - estimatedDiff));

      if (guess === refBlock) {
        return guess;
      }

      const guessTime = await this.getBlockTimestampCached(provider, guess, chainId);
      if (Math.abs(guessTime - targetTimestamp) <= 1500) {
        return guess;
      }

      const blockDelta = refBlock - guess;
      const timeDelta = refTime - guessTime;
      if (blockDelta !== 0 && timeDelta !== 0) {
        const nextRate = timeDelta / blockDelta;
        if (nextRate > 0) {
          rate = Math.max(0.1, Math.min(15, nextRate));
        }
      }

      refBlock = guess;
      refTime = guessTime;
    }

    return refBlock;
  }

  private async findDrawCreatedEventsForSessions(
    contract: Contract,
    sessions: Array<{ requestId: string; timestamp: number }>,
    chainId: string
  ): Promise<Record<string, { participants: string[]; txHash: string; blockNumber: number }>> {
    const result: Record<string, { participants: string[]; txHash: string; blockNumber: number }> = {};
    if (!sessions.length) return result;

    const provider = contract.runner?.provider;
    if (!provider) return result;

    const latest = await this.getLatestBlockInfo(provider, chainId);
    const chunkSize = WEB3_CONFIG.maxLogBlockRange[chainId] || 45000;
    const deployBlock = WEB3_CONFIG.deployBlocks[chainId] || 0;
    const targetIds = new Set(sessions.map(s => s.requestId.toString()));

    const sessionsWithTs = sessions.filter(s => s.timestamp && s.timestamp > 0);
    const fallbackIds = new Set(
      sessions.filter(s => !s.timestamp || s.timestamp <= 0).map(s => s.requestId.toString())
    );

    if (sessionsWithTs.length > 0) {
      const estimated = await this.runWithConcurrency(
        sessionsWithTs,
        2,
        async s => ({
          requestId: s.requestId.toString(),
          block: await this.findBlockNearTimestamp(provider, s.timestamp, chainId)
        })
      );

      estimated.sort((a, b) => a.block - b.block);

      const maxClusterSpan = Math.floor(chunkSize * 0.65);
      const clusters: Array<{ minBlock: number; maxBlock: number; ids: string[] }> = [];

      for (const item of estimated) {
        const last = clusters[clusters.length - 1];
        if (!last || item.block - last.minBlock > maxClusterSpan) {
          clusters.push({ minBlock: item.block, maxBlock: item.block, ids: [item.requestId] });
        } else {
          last.maxBlock = Math.max(last.maxBlock, item.block);
          last.ids.push(item.requestId);
        }
      }

      const padding = Math.min(10000, Math.floor(chunkSize * 0.2));
      const ranges: Array<{ fromBlock: number; toBlock: number }> = [];

      for (const cluster of clusters) {
        let fromBlock = Math.max(deployBlock, cluster.minBlock - padding);
        const clusterEnd = Math.min(latest.number, cluster.maxBlock + padding);

        while (fromBlock <= clusterEnd) {
          const toBlock = Math.min(clusterEnd, fromBlock + chunkSize - 1);
          ranges.push({ fromBlock, toBlock });
          if (toBlock >= clusterEnd) break;
          fromBlock = toBlock + 1;
        }
      }

      const allFilter = contract['filters']['DrawCreated']();
      await this.runWithConcurrency(ranges, 2, async range => {
        try {
          const logs = await this.withRpcRetry(() =>
            contract.queryFilter(allFilter, range.fromBlock, range.toBlock)
          );
          for (const ev of logs as any[]) {
            const reqId = ev.args?.requestId?.toString();
            if (reqId && targetIds.has(reqId) && !result[reqId]) {
              result[reqId] = {
                participants: ev.args.participants,
                txHash: ev.transactionHash,
                blockNumber: ev.blockNumber
              };
            }
          }
        } catch (err) {
          console.warn(`[Web3] Lỗi quét cluster block ${range.fromBlock}-${range.toBlock}:`, err);
        }
      });

      for (const s of sessionsWithTs) {
        const id = s.requestId.toString();
        if (!result[id]) {
          fallbackIds.add(id);
        }
      }
    }

    if (fallbackIds.size > 0) {
      await this.runWithConcurrency(Array.from(fallbackIds), 2, async reqId => {
        try {
          const filter = contract['filters']['DrawCreated'](reqId);
          const events = await this.queryFilterSafe(contract, filter, {
            stopOnFirstMatch: true,
            maxChunks: 3,
            chainId
          });
          if (events.length > 0) {
            const ev = events[0] as any;
            result[reqId] = {
              participants: ev.args.participants,
              txHash: ev.transactionHash,
              blockNumber: ev.blockNumber
            };
          }
        } catch (logErr) {
          console.warn(`[Web3] Fallback lấy event DrawCreated thất bại cho ${reqId}:`, logErr);
        }
      });
    }

    return result;
  }

  /**
   * Quét event logs an toàn theo từng chunk block để tránh vượt giới hạn eth_getLogs của RPC
   */
  public async queryFilterSafe(
    contract: Contract,
    filter: any,
    options?: { stopOnFirstMatch?: boolean; maxChunks?: number; chainId?: string }
  ): Promise<any[]> {
    const chainId = options?.chainId || this.configuredChainId().toString();
    const provider = contract.runner?.provider;
    if (!provider) return [];

    const latestBlock = await this.withRpcRetry(() => provider.getBlockNumber());
    const chunkSize = WEB3_CONFIG.maxLogBlockRange[chainId] || 45000;
    const deployBlock = WEB3_CONFIG.deployBlocks[chainId] || 0;
    const maxChunks = options?.maxChunks ?? 20;

    let allLogs: any[] = [];
    let toBlock = latestBlock;

    for (let i = 0; i < maxChunks && toBlock >= deployBlock; i++) {
      const fromBlock = Math.max(deployBlock, toBlock - chunkSize + 1);
      const logs = await this.withRpcRetry(() => contract.queryFilter(filter, fromBlock, toBlock));

      if (options?.stopOnFirstMatch && logs.length > 0) {
        return logs;
      }

      if (logs.length > 0) {
        allLogs = [...logs, ...allLogs];
      }

      if (fromBlock <= deployBlock) {
        break;
      }
      toBlock = fromBlock - 1;
    }

    return allLogs;
  }

  public async getAllDrawSessionsFromEvents(forceRefresh = false): Promise<any[]> {
    try {
      const chainId = this.configuredChainId().toString();

      if (!this._allDrawsCache[chainId]) {
        this._allDrawsCache[chainId] = [];
        this._hasFullScan[chainId] = false;
        this._drawSessionDetailsCache[chainId] = {};
      }

      if (this._allDrawsCache[chainId].length === 0 && !this._hasFullScan[chainId]) {
        this.loadCacheFromSessionStorage();
      }

      if (this._hasFullScan[chainId] && !forceRefresh) {
        return this._allDrawsCache[chainId];
      }

      const contract = this.getContract(false);
      const filter = contract['filters']['DrawCreated']();
      const events = await this.queryFilterSafe(contract, filter, { maxChunks: 25 });

      const draws: any[] = [];
      for (const event of events) {
        const args = (event as any).args;
        const parsed = this.parseEventNameAndSkin(args.eventName);
        const reqIdStr = args.requestId.toString();
        const cachedDetail = this._drawSessionDetailsCache[chainId]?.[reqIdStr];

        draws.push({
          requestId: reqIdStr,
          creator: args.creator,
          eventName: parsed.eventName,
          skin: parsed.skin,
          drawType: Number(args.drawType),
          participants: args.participants,
          param1: Number(args.param1),
          param2: Number(args.param2),
          txHash: event.transactionHash,
          blockNumber: event.blockNumber,
          fulfilled: cachedDetail ? cachedDetail.fulfilled : false,
          randomWord: cachedDetail ? cachedDetail.randomWord : '0',
          result: cachedDetail ? cachedDetail.result : []
        });
      }

      const reversedDraws = draws.reverse();
      this._allDrawsCache[chainId] = reversedDraws;
      this._hasFullScan[chainId] = true;

      for (const draw of reversedDraws) {
        const reqId = draw.requestId;
        if (!this._drawSessionDetailsCache[chainId][reqId]) {
          this._drawSessionDetailsCache[chainId][reqId] = { ...draw };
        }
      }

      this.saveCacheToSessionStorage();
      return reversedDraws;
    } catch (err) {
      console.error('[Web3] Lấy danh sách draw từ event logs lỗi:', err);
      const chainId = this.configuredChainId().toString();
      return this._allDrawsCache[chainId] || [];
    }
  }

  public async getDrawSessionDetails(requestId: string, forceRefresh = false): Promise<any> {
    try {
      const chainId = this.configuredChainId().toString();
      if (!this._drawSessionDetailsCache[chainId]) {
        this._drawSessionDetailsCache[chainId] = {};
      }

      if (Object.keys(this._drawSessionDetailsCache[chainId]).length === 0) {
        this.loadCacheFromSessionStorage();
      }

      const cached = this._drawSessionDetailsCache[chainId][requestId];
      if (cached && cached.fulfilled && cached.blockNumber > 0 && cached.txHash && !forceRefresh) {
        return cached;
      }

      const sessionData = await this.getDrawSession(requestId);
      if (!sessionData) return null;

      let participants: string[] = [];
      let txHash = '';
      let blockNumber = 0;

      try {
        const contract = this.getContract(false);
        const eventMap = await this.findDrawCreatedEventsForSessions(contract, [sessionData], chainId);
        const ev = eventMap[requestId.toString()];

        if (ev) {
          participants = ev.participants;
          txHash = ev.txHash;
          blockNumber = ev.blockNumber;
        }
      } catch (logErr) {
        console.warn('[Web3] Không thể lấy event DrawCreated cho session:', logErr);
      }

      const detailedData = {
        ...sessionData,
        participants,
        txHash,
        blockNumber
      };

      this._drawSessionDetailsCache[chainId][requestId] = detailedData;

      if (this._allDrawsCache[chainId]) {
        const idx = this._allDrawsCache[chainId].findIndex(d => d.requestId === requestId);
        if (idx !== -1) {
          this._allDrawsCache[chainId][idx] = {
            ...this._allDrawsCache[chainId][idx],
            fulfilled: detailedData.fulfilled,
            randomWord: detailedData.randomWord,
            result: detailedData.result
          };
        }
      }

      this.saveCacheToSessionStorage();
      return detailedData;
    } catch (err) {
      console.error('[Web3] Lấy chi tiết bốc thăm lỗi:', err);
      const chainId = this.configuredChainId().toString();
      const cached = this._drawSessionDetailsCache[chainId]?.[requestId];
      if (cached) {
        return cached;
      }
      return null;
    }
  }

  public async getDrawSessionsPaginated(page: number, limit: number, forceRefresh = false): Promise<{ draws: any[], total: number }> {
    try {
      const chainId = this.configuredChainId().toString();
      if (!this._paginatedDrawsCache[chainId]) {
        this._paginatedDrawsCache[chainId] = {};
      }

      const cache = this._paginatedDrawsCache[chainId][page];
      const CACHE_DURATION = 180000;
      const isCacheValid =
        cache &&
        !forceRefresh &&
        Date.now() - cache.timestamp < CACHE_DURATION &&
        cache.draws.every(d => !d.fulfilled || (d.blockNumber > 0 && !!d.txHash));

      if (isCacheValid) {
        return { draws: cache.draws, total: cache.total };
      }

      if (!this._drawSessionDetailsCache[chainId]) {
        this._drawSessionDetailsCache[chainId] = {};
      }
      if (Object.keys(this._drawSessionDetailsCache[chainId]).length === 0) {
        this.loadCacheFromSessionStorage();
      }

      const contract = this.getContract(false);
      const totalBig = await this.withRpcRetry(() => contract['getSessionsCount']());
      const total = Number(totalBig);

      if (total === 0) {
        return { draws: [], total: 0 };
      }

      const startIndex = total - 1 - (page - 1) * limit;
      const endIndex = Math.max(0, startIndex - limit + 1);

      const indices: number[] = [];
      for (let i = startIndex; i >= endIndex; i--) {
        indices.push(i);
      }

      const requestIdsBig = await this.runWithConcurrency(indices, 5, idx =>
        this.withRpcRetry(() => contract['requestIds'](idx))
      );
      const requestIds = requestIdsBig.map(reqId => reqId.toString());

      const detailById: Record<string, any> = {};
      const missingIds: string[] = [];

      for (const reqId of requestIds) {
        const cachedDetail = this._drawSessionDetailsCache[chainId][reqId];
        if (cachedDetail && cachedDetail.fulfilled && cachedDetail.blockNumber > 0 && cachedDetail.txHash && !forceRefresh) {
          detailById[reqId] = cachedDetail;
        } else {
          missingIds.push(reqId);
        }
      }

      if (missingIds.length > 0) {
        const fetchedSessions = (
          await this.runWithConcurrency(missingIds, 4, id => this.getDrawSession(id))
        ).filter(Boolean);

        const eventMap = await this.findDrawCreatedEventsForSessions(contract, fetchedSessions, chainId);

        for (const sessionData of fetchedSessions) {
          const ev = eventMap[sessionData.requestId.toString()];
          const detailedData = {
            ...sessionData,
            participants: ev ? ev.participants : [],
            txHash: ev ? ev.txHash : '',
            blockNumber: ev ? ev.blockNumber : 0
          };
          detailById[sessionData.requestId.toString()] = detailedData;
          this._drawSessionDetailsCache[chainId][sessionData.requestId.toString()] = detailedData;
        }
      }

      const draws: any[] = [];
      for (const reqId of requestIds) {
        if (detailById[reqId]) {
          draws.push(detailById[reqId]);
        }
      }

      this._paginatedDrawsCache[chainId][page] = {
        draws,
        total,
        timestamp: Date.now()
      };
      this.saveCacheToSessionStorage();

      return { draws, total };
    } catch (err) {
      console.error('[Web3] Lấy danh sách phân trang lỗi:', err);
      return { draws: [], total: 0 };
    }
  }

  public calculateResultClientSide(
    drawType: number,
    param1: number,
    param2: number,
    randomWord: string,
    participants: string[]
  ): any {
    if (!randomWord || randomWord === '0') return null;

    const seed = BigInt(randomWord);

    if (drawType === 1) {
      const min = BigInt(param1);
      const max = BigInt(param2);
      const resultVal = min + (seed % (max - min + 1n));
      return {
        result: resultVal.toString(),
        winners: [resultVal.toString()]
      };
    }
    else if (drawType === 2) {
      const idx = Number(seed % BigInt(param1));
      const winnerName = participants && participants[idx] ? participants[idx] : `Index: ${idx}`;
      return {
        result: idx.toString(),
        winners: [winnerName]
      };
    }
    else if (drawType === 3) {
      const total = param1;
      const k = param2;
      const winners: string[] = [];
      const winnerIndices: number[] = [];

      let tempRandom = seed;

      for (let i = 0; i < k; i++) {
        const hashHex = this.solidityKeccak256(['uint256', 'uint256'], [tempRandom.toString(), i.toString()]);
        tempRandom = BigInt(hashHex);
        let candidate = Number(tempRandom % BigInt(total));

        let duplicate = winnerIndices.includes(candidate);
        if (duplicate) {
          let attempt = 0;
          while (duplicate && attempt < 30) {
            const retryHash = this.solidityKeccak256(['uint256', 'uint256'], [tempRandom.toString(), (attempt + 100).toString()]);
            tempRandom = BigInt(retryHash);
            candidate = Number(tempRandom % BigInt(total));
            duplicate = winnerIndices.includes(candidate);
            attempt++;
          }
        }
        winnerIndices.push(candidate);
        const name = participants && participants[candidate] ? participants[candidate] : `Index: ${candidate}`;
        winners.push(name);
      }

      return {
        result: winnerIndices.join(','),
        winners: winners
      };
    }
    else if (drawType === 4) {
      const res = seed % 2n === 0n ? 'Heads' : 'Tails';
      return { result: res, winners: [res] };
    }
    else if (drawType === 5) {
      const sides = BigInt(param1);
      const resVal = 1n + (seed % sides);
      return { result: resVal.toString(), winners: [`Mặt ${resVal}`] };
    }
    else if (drawType === 6) {
      const res = seed % 2n === 0n ? 'Even' : 'Odd';
      return { result: res, winners: [res] };
    }
    else if (drawType === 7) {
      const hashHex = this.solidityKeccak256(['uint256'], [seed.toString()]);
      const byte31 = hashHex.substring(hashHex.length - 2);
      const byte30 = hashHex.substring(hashHex.length - 4, hashHex.length - 2);
      const byte29 = hashHex.substring(hashHex.length - 6, hashHex.length - 4);
      const color = ('#' + byte31 + byte30 + byte29).toUpperCase();
      return { result: color, winners: [color] };
    }
    else if (drawType === 8) {
      const letters = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
      const idx = Number(seed % 26n);
      const letter = letters[idx];
      return { result: letter, winners: [letter] };
    }
    else if (drawType === 9) {
      const total = param1;
      const numTeams = param2;
      const teams: { name: string; members: string[] }[] = [];

      for (let t = 0; t < numTeams; t++) {
        teams.push({ name: `Team ${String.fromCharCode(65 + t)}`, members: [] });
      }

      const indices = Array.from({ length: total }, (_, i) => i);
      let tempRandom = seed;

      for (let i = total - 1; i > 0; i--) {
        const hashHex = this.solidityKeccak256(['uint256', 'uint256'], [tempRandom.toString(), i.toString()]);
        tempRandom = BigInt(hashHex);
        const swapIdx = Number(tempRandom % BigInt(i + 1));

        const temp = indices[i];
        indices[i] = indices[swapIdx];
        indices[swapIdx] = temp;
      }

      for (let i = 0; i < total; i++) {
        const memberIdx = indices[i];
        const memberName = participants && participants[memberIdx] ? participants[memberIdx] : `Index: ${memberIdx}`;
        const teamIdx = i % numTeams;
        teams[teamIdx].members.push(memberName);
      }

      return {
        result: 'Teams Assigned',
        teams: teams
      };
    }

    return null;
  }

  public async getLinkSubscriptionBalance(): Promise<{ balance: string; subscriptionId: string } | null> {
    try {
      const rpcProvider = this.getReadOnlyProvider();
      const proofContract = new Contract(this.contractAddress(), PROOF_RANDOM_ABI, rpcProvider);

      const [subId, coordinatorAddress]: [bigint, string] = await Promise.all([
        proofContract['s_subscriptionId'](),
        proofContract['s_vrfCoordinator']()
      ]);

      if (!subId || subId === 0n) return null;
      if (!coordinatorAddress || coordinatorAddress === '0x0000000000000000000000000000000000000000') return null;

      const coordinator = new Contract(coordinatorAddress, VRF_COORDINATOR_ABI, rpcProvider);
      const subInfo = await coordinator['getSubscription'](subId);

      const balanceJuels: bigint = subInfo.balance ?? subInfo[0];
      const balanceLink = parseFloat(formatEther(balanceJuels)).toFixed(4);
      return { balance: balanceLink, subscriptionId: subId.toString() };
    } catch (err) {
      console.error('[Web3] Lấy số dư LINK subscription lỗi:', err);
      return null;
    }
  }

  public parseEventNameAndSkin(rawEventName: string): { eventName: string; skin: string } {
    if (!rawEventName) return { eventName: '', skin: '' };
    const match = rawEventName.match(/^\[Skin:([^\]]+)\]\s*(.*)/);
    if (match) {
      return {
        skin: match[1],
        eventName: match[2]
      };
    }
    return {
      skin: '',
      eventName: rawEventName
    };
  }

  public async getDashboardStats(forceRefresh = false): Promise<DashboardStats | null> {
    try {
      const chainId = this.configuredChainId().toString();
      const cache = this._dashboardStatsCache[chainId];
      const CACHE_DURATION = 180000;

      if (cache && !forceRefresh && (Date.now() - cache.timestamp < CACHE_DURATION)) {
        return cache.stats;
      }

      const contract = this.getContract(false);
      const totalSessionsBig = await contract['getSessionsCount']();
      const totalSessionsCount = Number(totalSessionsBig);

      let draws = await this.getAllDrawSessionsFromEvents(forceRefresh);

      if (draws.length < totalSessionsCount) {
        draws = await this.getAllDrawSessionsFromEvents(true);
      }

      const recent = [];
      const limit = Math.min(draws.length, 5);

      for (let i = 0; i < limit; i++) {
        const d = draws[i];
        const status = await this.getDrawSession(d.requestId);
        recent.push({
          ...d,
          fulfilled: status ? status.fulfilled : false,
          result: status ? status.result : '',
          timestamp: status ? status.timestamp : 0
        });
      }

      let completedCount = 0;
      try {
        const filter = contract['filters']['DrawFulfilled']();
        const fulfilledEvents = await this.queryFilterSafe(contract, filter, { maxChunks: 25 });
        completedCount = fulfilledEvents.length;
      } catch (err) {
        completedCount = recent.filter(r => r.fulfilled).length;
      }

      if (completedCount > totalSessionsCount) {
        completedCount = totalSessionsCount;
      }

      let balanceStr = 'N/A';
      let subscriptionIdStr = '';
      const linkInfo = await this.getLinkSubscriptionBalance();
      if (linkInfo) {
        balanceStr = linkInfo.balance;
        subscriptionIdStr = linkInfo.subscriptionId;
      }

      const stats: DashboardStats = {
        totalSessions: totalSessionsCount,
        totalDraws: completedCount,
        linkBalance: balanceStr,
        subscriptionId: subscriptionIdStr,
        recentDraws: recent
      };

      this._dashboardStatsCache[chainId] = {
        stats,
        timestamp: Date.now()
      };
      this.saveCacheToSessionStorage();

      return stats;
    } catch (err) {
      console.error('[Web3] Tải dashboard stats lỗi:', err);
      const chainId = this.configuredChainId().toString();
      return this._dashboardStatsCache[chainId]?.stats || null;
    }
  }

  public clearDashboardStatsCache(chainId?: string) {
    if (chainId) {
      delete this._dashboardStatsCache[chainId];
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(`proof_random_dashboard_stats_${chainId}`);
      }
    } else {
      this._dashboardStatsCache = {};
      if (typeof window !== 'undefined') {
        const keys = Object.keys(sessionStorage);
        for (const key of keys) {
          if (key.startsWith('proof_random_dashboard_stats_')) {
            sessionStorage.removeItem(key);
          }
        }
      }
    }
  }

  public clearHistoryCache(chainId?: string) {
    if (chainId) {
      this._allDrawsCache[chainId] = [];
      this._hasFullScan[chainId] = false;
      this._paginatedDrawsCache[chainId] = {};
      this._drawSessionDetailsCache[chainId] = {};
      if (typeof window !== 'undefined') {
        sessionStorage.removeItem(`proof_random_history_cache_${chainId}`);
        sessionStorage.removeItem(`proof_random_has_full_scan_${chainId}`);
        sessionStorage.removeItem(`proof_random_session_details_${chainId}`);
      }
    } else {
      this._allDrawsCache = {};
      this._hasFullScan = {};
      this._paginatedDrawsCache = {};
      this._drawSessionDetailsCache = {};
      if (typeof window !== 'undefined') {
        const keys = Object.keys(sessionStorage);
        for (const key of keys) {
          if (key.startsWith('proof_random_history_cache_') ||
              key.startsWith('proof_random_has_full_scan_') ||
              key.startsWith('proof_random_session_details_')) {
            sessionStorage.removeItem(key);
          }
        }
      }
    }
  }

  public hasPaginatedDrawsCache(page: number, limit: number): boolean {
    const chainId = this.configuredChainId().toString();
    const cache = this._paginatedDrawsCache[chainId]?.[page];
    const CACHE_DURATION = 180000;
    return !!(cache && (Date.now() - cache.timestamp < CACHE_DURATION) && cache.draws.length > 0);
  }

  public solidityKeccak256(types: string[], values: any[]): string {
    return solidityPackedKeccak256(types, values);
  }

  private saveCacheToSessionStorage() {
    if (typeof window === 'undefined') return;
    try {
      const chainId = this.configuredChainId().toString();
      sessionStorage.setItem(`proof_random_history_cache_${chainId}`, JSON.stringify(this._allDrawsCache[chainId] || []));
      sessionStorage.setItem(`proof_random_has_full_scan_${chainId}`, JSON.stringify(!!this._hasFullScan[chainId]));
      sessionStorage.setItem(`proof_random_session_details_${chainId}`, JSON.stringify(this._drawSessionDetailsCache[chainId] || {}));
      if (this._dashboardStatsCache[chainId]) {
        sessionStorage.setItem(`proof_random_dashboard_stats_${chainId}`, JSON.stringify(this._dashboardStatsCache[chainId]));
      }
    } catch (e) {}
  }

  private loadCacheFromSessionStorage() {
    if (typeof window === 'undefined') return;
    try {
      const chainId = this.configuredChainId().toString();
      const rawHistory = sessionStorage.getItem(`proof_random_history_cache_${chainId}`);
      if (rawHistory) this._allDrawsCache[chainId] = JSON.parse(rawHistory);
      const rawFullScan = sessionStorage.getItem(`proof_random_has_full_scan_${chainId}`);
      if (rawFullScan) this._hasFullScan[chainId] = JSON.parse(rawFullScan);
      const rawDetails = sessionStorage.getItem(`proof_random_session_details_${chainId}`);
      if (rawDetails) this._drawSessionDetailsCache[chainId] = JSON.parse(rawDetails);
      const rawStats = sessionStorage.getItem(`proof_random_dashboard_stats_${chainId}`);
      if (rawStats) this._dashboardStatsCache[chainId] = JSON.parse(rawStats);
    } catch (e) {}
  }
}