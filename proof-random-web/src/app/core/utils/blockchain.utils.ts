export const POPULAR_CHAINS = [
  { name: 'Arbitrum One Mainnet', chainId: '42161', rpcUrl: 'https://arb1.arbitrum.io/rpc', explorerUrl: 'https://arbiscan.io', color: '#00a3ff' },
  { name: 'Avalanche C-Chain', chainId: '43114', rpcUrl: 'https://api.avax.network/ext/bc/C/rpc', explorerUrl: 'https://snowtrace.io', color: '#E84142' },
  { name: 'BNB Smart Chain', chainId: '56', rpcUrl: 'https://bsc-rpc.publicnode.com', explorerUrl: 'https://bscscan.com', color: '#F3BA2F' },
  { name: 'Ethereum Mainnet', chainId: '1', rpcUrl: 'https://ethereum-rpc.publicnode.com', explorerUrl: 'https://etherscan.io', color: '#627EEA' },
  { name: 'Arbitrum Sepolia', chainId: '421614', rpcUrl: 'https://arbitrum-sepolia-rpc.publicnode.com', explorerUrl: 'https://sepolia.arbiscan.io', color: '#5ba4cf' },
  { name: 'Avalanche Fuji', chainId: '43113', rpcUrl: 'https://api.avax-test.network/ext/bc/C/rpc', explorerUrl: 'https://testnet.snowtrace.io', color: '#f06c6d' },
  { name: 'BSC Testnet', chainId: '97', rpcUrl: 'https://bsc-testnet-rpc.publicnode.com', explorerUrl: 'https://testnet.bscscan.com', color: '#e6a817' },
];

export function getExplorerApiUrl(chainId: string | number): string | null {
  const id = chainId.toString().trim();
  switch (id) {
    case '1': return 'https://api.etherscan.io/api';
    case '56': return 'https://api.bscscan.com/api';
    case '97': return 'https://api-testnet.bscscan.com/api';
    case '42161': return 'https://api.arbiscan.io/api';
    case '421614': return 'https://api-sepolia.arbiscan.io/api';
    case '43114': return 'https://api.snowtrace.io/api';
    case '43113': return 'https://api-testnet.snowtrace.io/api';
    default: return null;
  }
}

export function getBackupRpcUrls(chainId: string | number): string[] {
  const id = chainId.toString().trim();
  switch (id) {
    case '43114': return [
      'https://avalanche-c-chain-rpc.publicnode.com',
      'https://avalanche.drpc.org',
      'https://1rpc.io/avax/c'
    ];
    case '43113': return [
      'https://avalanche-fuji-c-chain-rpc.publicnode.com',
      'https://avalanche-fuji.drpc.org'
    ];
    case '97': return [
      'https://bsc-testnet.drpc.org',
      'https://bsc-testnet.rpc.sentio.xyz',
      'https://data-seed-prebsc-1-s1.binance.org:8545'
    ];
    case '56': return [
      'https://bsc-dataseed.binance.org',
      'https://bsc-dataseed1.defibit.io',
      'https://1rpc.io/bnb'
    ];
    case '1': return [
      'https://eth.drpc.org',
      'https://rpc.mevblocker.io',
      'https://1rpc.io/eth'
    ];
    case '42161': return [
      'https://arbitrum-one-rpc.publicnode.com',
      'https://arbitrum.drpc.org',
      'https://1rpc.io/arb'
    ];
    case '421614': return [
      'https://arbitrum-sepolia.gateway.tenderly.co',
      'https://arbitrum-sepolia.api.onfinality.io/public'
    ];
    default: return [];
  }
}

export function getAllRpcUrls(chainId: string | number): string[] {
  const id = chainId.toString().trim();
  const popular = POPULAR_CHAINS.find(c => c.chainId === id);
  const primary = popular ? [popular.rpcUrl] : [];
  const backups = getBackupRpcUrls(id);
  return Array.from(new Set([...primary, ...backups]));
}

export function getExplorerTxUrl(chainId: string | number | null | undefined, txHash: string): string {
  if (!txHash) return '';
  const id = (chainId || '42161').toString().trim();
  const chain = POPULAR_CHAINS.find(c => c.chainId === id);
  const base = chain ? chain.explorerUrl : 'https://arbiscan.io';
  return base + '/tx/' + txHash;
}

export function getExplorerName(chainId: string | number | null | undefined): string {
  const id = (chainId || '42161').toString().trim();
  switch (id) {
    case '1': return 'Etherscan';
    case '56': return 'BscScan';
    case '97': return 'BscScan Testnet';
    case '42161': return 'Arbiscan';
    case '421614': return 'Arbiscan Sepolia';
    case '43114': return 'Snowtrace';
    case '43113': return 'Snowtrace Fuji';
    default: return 'Block Explorer';
  }
}
