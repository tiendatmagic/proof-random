import { Component, DestroyRef, computed, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Web3Service } from '../../../core/services/web3.service';
import { getExplorerName, getExplorerTxUrl } from '../../../core/utils/blockchain.utils';

@Component({
  selector: 'app-tx-success-modal',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div
      *ngIf="data() as modal"
      class="fixed inset-0 z-[10000] flex items-center justify-center p-4 bg-slate-950/60 backdrop-blur-sm animate-fadeIn"
      (click)="close()"
    >
      <div
        class="w-full max-w-md rounded-2xl bg-white dark:bg-slate-900 border border-slate-200/80 dark:border-slate-800/80 shadow-2xl p-6 space-y-5"
        (click)="$event.stopPropagation()"
      >
        <div class="flex flex-col items-center text-center space-y-2">
          <div class="w-12 h-12 rounded-2xl bg-emerald-500/10 text-emerald-500 flex items-center justify-center">
            <svg class="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2.5">
              <path stroke-linecap="round" stroke-linejoin="round" d="M5 13l4 4L19 7" />
            </svg>
          </div>
          <h3 class="text-lg font-extrabold text-slate-900 dark:text-white">
            {{ modal.title || 'Giao dịch đã được gửi' }}
          </h3>
          <p class="text-sm text-slate-500 dark:text-slate-400">
            {{ modal.subtitle || 'Giao dịch của bạn đang được xác nhận trên blockchain.' }}
          </p>
        </div>

        <div class="space-y-3 rounded-xl bg-slate-50 dark:bg-slate-950/60 border border-slate-200/60 dark:border-slate-800/60 p-4 text-xs">
          <div *ngIf="modal.amount" class="flex items-center justify-between gap-2">
            <span class="font-semibold text-slate-400 uppercase tracking-wider">Số lượng</span>
            <span class="font-extrabold text-slate-900 dark:text-white">
              {{ modal.amount }} {{ modal.symbol || 'ETH' }}
            </span>
          </div>
          <div class="flex items-center justify-between gap-2">
            <span class="font-semibold text-slate-400 uppercase tracking-wider">Mạng lưới</span>
            <span class="font-bold text-slate-700 dark:text-slate-200">
              {{ modal.networkName || explorerName() }}
            </span>
          </div>
          <div *ngIf="modal.toAddress" class="flex items-center justify-between gap-2">
            <span class="font-semibold text-slate-400 uppercase tracking-wider">Địa chỉ nhận</span>
            <span class="font-mono font-bold text-slate-700 dark:text-slate-200 truncate max-w-[200px]">
              {{ modal.toAddress }}
            </span>
          </div>
          <div class="pt-2 border-t border-slate-200/60 dark:border-slate-800/60 space-y-1.5">
            <span class="font-semibold text-slate-400 uppercase tracking-wider block">Mã giao dịch (Tx Hash)</span>
            <div class="flex items-center justify-between gap-2 bg-white dark:bg-slate-900 px-3 py-2 rounded-lg border border-slate-200/60 dark:border-slate-800">
              <span class="font-mono text-[11px] text-slate-700 dark:text-slate-300 truncate">{{ modal.txHash }}</span>
              <button
                type="button"
                (click)="copyHash()"
                class="shrink-0 text-[11px] font-bold text-[var(--color-primary)] hover:opacity-80 cursor-pointer"
              >
                {{ isCopied() ? 'Đã chép' : 'Sao chép' }}
              </button>
            </div>
          </div>
        </div>

        <div class="flex items-center gap-3">
          <a
            [href]="explorerUrl()"
            target="_blank"
            rel="noopener noreferrer"
            class="flex-1 inline-flex items-center justify-center gap-1.5 h-10 px-4 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-all"
          >
            Xem trên {{ explorerName() }}
          </a>
          <button
            type="button"
            (click)="close()"
            class="flex-1 h-10 px-4 rounded-xl text-xs font-bold bg-[var(--color-primary)] text-white hover:bg-[var(--color-primary-hover)] transition-all cursor-pointer"
          >
            {{ modal.confirmText || 'Đóng' }}
          </button>
        </div>
      </div>
    </div>
  `
})
export class TxSuccessModalComponent {
  private readonly web3Service = inject(Web3Service);
  private readonly destroyRef = inject(DestroyRef);
  private copiedTimer: ReturnType<typeof setTimeout> | null = null;

  public readonly data = this.web3Service.txSuccessModalData;
  public readonly isCopied = signal<boolean>(false);

  public readonly explorerUrl = computed(() => {
    const modal = this.data();
    return modal ? getExplorerTxUrl(modal.chainId, modal.txHash) : '';
  });

  public readonly explorerName = computed(() => {
    const modal = this.data();
    return getExplorerName(modal?.chainId);
  });

  constructor() {
    this.destroyRef.onDestroy(() => {
      if (this.copiedTimer !== null) {
        clearTimeout(this.copiedTimer);
        this.copiedTimer = null;
      }
    });
  }

  public close(): void {
    this.web3Service.closeTxSuccessModal();
  }

  public copyHash(): void {
    const hash = this.data()?.txHash;
    if (!hash) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      navigator.clipboard
        .writeText(hash)
        .then(() => this.triggerCopiedState())
        .catch(() => this.fallbackCopyText(hash));
    } else {
      this.fallbackCopyText(hash);
    }
  }

  private fallbackCopyText(text: string): void {
    if (typeof document === 'undefined') return;
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      this.triggerCopiedState();
    } finally {
      document.body.removeChild(textarea);
    }
  }

  private triggerCopiedState(): void {
    this.isCopied.set(true);
    if (this.copiedTimer !== null) clearTimeout(this.copiedTimer);
    this.copiedTimer = setTimeout(() => {
      this.isCopied.set(false);
      this.copiedTimer = null;
    }, 2000);
  }
}
