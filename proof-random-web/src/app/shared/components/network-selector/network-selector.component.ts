import { Component, ElementRef, HostListener, Input, inject, signal, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { Web3Service } from '../../../core/services/web3.service';
import { POPULAR_CHAINS } from '../../../core/utils/blockchain.utils';

@Component({
  selector: 'app-network-selector',
  standalone: true,
  imports: [CommonModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: {
    class: 'block',
    '(document:keydown.escape)': 'onEscape($event)'
  },
  template: `
    <div class="relative" [style.zIndex]="isOpen() ? '85' : null">
      <button
        type="button"
        (click)="toggle()"
        [ngClass]="isMobile
          ? 'flex items-center justify-center w-[38px] h-[38px] rounded-xl bg-slate-50 dark:bg-slate-950/40 text-slate-500 dark:text-slate-400 border border-slate-200/40 dark:border-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800/50 hover:text-[var(--color-primary)] transition-all duration-200 cursor-pointer shadow-sm'
          : 'flex items-center justify-center w-[44px] h-[44px] rounded-2xl bg-slate-50 dark:bg-slate-950/40 text-slate-500 dark:text-slate-400 border border-slate-200/40 dark:border-slate-800/40 hover:bg-slate-100 dark:hover:bg-slate-800/50 hover:text-[var(--color-primary)] transition-all duration-200 cursor-pointer shadow-sm'"
        [title]="isMobile ? '' : 'Chọn mạng lưới'"
      >
        <svg [ngClass]="isMobile ? 'h-4.5 w-4.5' : 'h-5 w-5'" fill="none" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2">
          <path stroke-linecap="round" stroke-linejoin="round" d="M21 12a9 9 0 01-9 9m9-9a9 9 0 00-9-9m9 9H3m9 9a9 9 0 01-9-9m9 9c1.657 0 3-4.03 3-9s-1.343-9-3-9m0 18c-1.657 0-3-4.03-3-9s1.343-9 3-9m-9 9a9 9 0 019-9" />
        </svg>
      </button>

      <div
        *ngIf="isOpen()"
        [ngClass]="isMobile
          ? 'fixed left-4 right-4 top-[60px] w-auto p-3 rounded-[20px]'
          : 'absolute right-0 mt-2 w-72 md:w-80 p-3 rounded-2xl'"
        class="z-[85] shadow-2xl border border-slate-200/80 dark:border-slate-800/80 bg-white dark:bg-slate-900 text-slate-800 dark:text-slate-200 animate-fadeIn"
      >
        <p class="px-3 py-1.5 text-[10px] md:text-xs font-bold uppercase tracking-wider text-slate-400 dark:text-slate-500">
          Chọn mạng Blockchain
        </p>

        <div class="space-y-1 mt-1">
          <button
            *ngFor="let net of networks"
            type="button"
            (click)="selectNetwork(net.chainId)"
            class="w-full flex items-center justify-between px-3.5 py-2.5 rounded-xl text-xs md:text-sm hover:bg-[var(--color-primary)]/5 hover:text-[var(--color-primary)] transition-all text-left cursor-pointer"
            [ngClass]="{
              'bg-purple-50 dark:bg-purple-950/20 text-[var(--color-primary)] font-bold': isActive(net.chainId),
              'text-slate-700 dark:text-slate-300': !isActive(net.chainId)
            }"
          >
            <div class="flex items-center gap-2.5">
              <span class="w-2.5 h-2.5 rounded-full shrink-0" [style.backgroundColor]="net.color"></span>
              <span class="font-semibold">{{ net.name }}</span>
            </div>
            <span class="text-[10px] font-bold px-1.5 py-0.5 bg-slate-100 dark:bg-slate-800 text-slate-400 dark:text-slate-500 rounded font-mono shrink-0">
              ID: {{ net.chainId }}
            </span>
          </button>
        </div>
      </div>
    </div>
  `
})
export class NetworkSelectorComponent {
  @Input() isMobile = false;

  public readonly web3Service = inject(Web3Service);
  private readonly elementRef = inject(ElementRef);
  public readonly isOpen = signal<boolean>(false);

  public readonly networks = POPULAR_CHAINS.filter(c => c.chainId === '42161' || c.chainId === '421614');

  public isActive(chainId: string): boolean {
    const active = this.web3Service.isConnected() ? String(this.web3Service.chainId() || '') : this.web3Service.configuredChainId();
    return active === chainId;
  }

  public toggle(): void {
    this.isOpen.update(v => !v);
  }

  public async selectNetwork(chainId: string): Promise<void> {
    this.isOpen.set(false);
    await this.web3Service.switchNetwork(Number(chainId));
  }

  public onEscape(event?: Event): void {
    if (this.isOpen()) {
      event?.preventDefault();
      this.isOpen.set(false);
    }
  }

  @HostListener('document:click', ['$event'])
  public onDocumentClick(event: MouseEvent): void {
    if (this.isOpen() && !this.elementRef.nativeElement.contains(event.target)) {
      this.isOpen.set(false);
    }
  }
}
