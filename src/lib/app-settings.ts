'use client';

// Pengaturan biaya platform di sisi klien.
// Logika pemotongan token (deductAiUsageFee) ada di
// src/lib/server/app-settings.ts dan hanya berjalan di server.
// Tipe TransactionFeeSettings didefinisikan satu kali di src/lib/types.ts.

import type { TransactionFeeSettings } from './types';

export type { TransactionFeeSettings };

export const defaultFeeSettings: TransactionFeeSettings = {
  tokenValueRp: 1000,
  feePercentage: 0.005,
  minFeeRp: 500,
  maxFeeRp: 2500,
  aiUsageFee: 1,
  newStoreBonusTokens: 50,
  aiBusinessPlanFee: 25,
  aiSessionFee: 5,
  aiSessionDurationMinutes: 30,
  catalogMonthlyFee: 150,
  catalogSixMonthFee: 800,
  catalogYearlyFee: 1500,
  catalogTrialFee: 0,
  catalogTrialDurationMonths: 1,
  taxPercentage: 0,
  serviceFeePercentage: 0,
};
