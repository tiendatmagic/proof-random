import { Component, inject, ChangeDetectionStrategy } from '@angular/core';
import { CommonModule } from '@angular/common';
import { FormsModule } from '@angular/forms';
import { Web3Service } from '../../../core/services/web3.service';

@Component({
  selector: 'app-tx-speed-selector',
  standalone: true,
  imports: [CommonModule, FormsModule],
  changeDetection: ChangeDetectionStrategy.OnPush,
  host: { class: 'block' },
  template: `
    <div class="space-y-2 pb-2 border-b border-slate-100 dark:border-slate-800/50">
      <div class="flex items-center justify-between">
        <span class="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest">
          Tốc độ giao dịch
        </span>
        <span
          *ngIf="web3Service.txSpeed() !== 'default'"
          class="text-[9px] font-extrabold px-1.5 py-0.5 rounded bg-purple-50 dark:bg-purple-950/30 text-[var(--color-primary)] font-mono"
        >
          {{ web3Service.txSpeed() === 'fast' ? '1.5' : web3Service.gasMultiplier() }}x Phí
        </span>
      </div>

      <div class="flex items-center justify-between bg-slate-100 dark:bg-slate-950 p-1 rounded-xl border border-slate-200/40 dark:border-slate-800/40">
        <button
          type="button"
          (click)="onModeChange('default')"
          [ngClass]="{
            'bg-white dark:bg-slate-900 text-slate-800 dark:text-white shadow-sm font-bold': web3Service.txSpeed() === 'default'
          }"
          class="flex-1 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-all text-center cursor-pointer"
        >
          Mặc định
        </button>
        <button
          type="button"
          (click)="onModeChange('fast')"
          [ngClass]="{
            'bg-white dark:bg-slate-900 text-[var(--color-primary)] font-bold shadow-sm': web3Service.txSpeed() === 'fast'
          }"
          class="flex-1 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-all text-center cursor-pointer"
        >
          Nhanh
        </button>
        <button
          type="button"
          (click)="onModeChange('custom')"
          [ngClass]="{
            'bg-white dark:bg-slate-900 text-slate-800 dark:text-white shadow-sm font-bold': web3Service.txSpeed() === 'custom'
          }"
          class="flex-1 py-1 rounded-lg text-xs font-semibold text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 transition-all text-center cursor-pointer"
        >
          Tùy chọn
        </button>
      </div>

      <div
        *ngIf="web3Service.txSpeed() === 'custom'"
        class="flex items-center gap-2 p-1.5 bg-slate-50 dark:bg-slate-950/40 rounded-xl border border-slate-200/40 dark:border-slate-800/40 animate-fadeIn"
      >
        <span class="text-[10px] font-bold text-slate-400 dark:text-slate-500 uppercase tracking-widest pl-1 shrink-0">
          Hệ số nhân:
        </span>
        <div class="relative flex-1 flex items-center">
          <input
            type="number"
            step="0.1"
            min="1.0"
            max="10.0"
            [ngModel]="web3Service.gasMultiplier()"
            (ngModelChange)="onMultiplierChange($event)"
            class="w-full bg-transparent text-xs font-mono font-extrabold text-slate-700 dark:text-slate-300 pr-4 outline-none border-none text-right"
            placeholder="2.0"
          />
          <span class="absolute right-0 text-[10px] font-bold text-slate-400 dark:text-slate-500 pr-1 select-none pointer-events-none">
            x
          </span>
        </div>
      </div>
    </div>
  `
})
export class TxSpeedSelectorComponent {
  public readonly web3Service = inject(Web3Service);

  public onModeChange(mode: 'default' | 'fast' | 'custom'): void {
    this.web3Service.setGasMode(mode);
  }

  public onMultiplierChange(val: string | number | null | undefined): void {
    const parsed = Number(val);
    if (Number.isFinite(parsed) && parsed >= 1.0 && parsed <= 10.0) {
      this.web3Service.setGasMultiplier(parsed);
    }
  }
}
