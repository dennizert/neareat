/** Admin yan menü rozetleri: bekleyen başvuru, şikâyet ve yer talebi (`GET /admin/badge-counts`). */
import { create } from 'zustand';
import { getBadgeCounts, getMfaSummary } from '../api/admin';

type CountKey = 'pendingApplications' | 'pendingReports' | 'pendingPlaceRequests';

interface AdminCountsState {
  pendingApplications: number | null;
  pendingReports: number | null;
  pendingPlaceRequests: number | null;
  /** Kalan kurtarma kodu (`GET /admin/mfa`); bilinmiyorsa `null`. */
  recoveryCodesRemaining: number | null;
  loadMfaSummary: () => Promise<void>;
  setRecoveryCodesRemaining: (n: number | null) => void;
  /** Yoklama: tek istek, oturumu uzatmaz (`noTouch`, sunucuda NO_TOUCH). */
  refresh: () => Promise<void>;
  setPendingApplications: (n: number) => void;
  setPendingReports: (n: number) => void;
  setPendingPlaceRequests: (n: number) => void;
  decrement: (key: CountKey) => void;
  reset: () => void;
}

export const useAdminCountsStore = create<AdminCountsState>((set, get) => ({
  pendingApplications: null,
  pendingReports: null,
  pendingPlaceRequests: null,
  recoveryCodesRemaining: null,
  async loadMfaSummary() {
    try {
      set({ recoveryCodesRemaining: (await getMfaSummary()).recoveryCodesRemaining });
    } catch {}
  },
  setRecoveryCodesRemaining: (recoveryCodesRemaining) => set({ recoveryCodesRemaining }),
  async refresh() {
    try {
      const c = await getBadgeCounts();
      set({ pendingApplications: c.pendingRestaurants, pendingReports: c.pendingReports, pendingPlaceRequests: c.pendingPlaceRequests });
    } catch {}
  },
  setPendingApplications: (pendingApplications) => set({ pendingApplications }),
  setPendingReports: (pendingReports) => set({ pendingReports }),
  setPendingPlaceRequests: (pendingPlaceRequests) => set({ pendingPlaceRequests }),
  decrement(key) {
    const n = get()[key];
    if (n != null) set({ [key]: Math.max(0, n - 1) } as Partial<AdminCountsState>);
  },
  reset: () => set({ pendingApplications: null, pendingReports: null, pendingPlaceRequests: null, recoveryCodesRemaining: null }),
}));
