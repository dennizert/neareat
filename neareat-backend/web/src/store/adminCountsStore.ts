/** Admin yan menü rozetleri: bekleyen başvuru (#553) ve bekleyen şikâyet (#554) sayısı. */
import { create } from 'zustand';
import { getPendingApplicationCount, getPendingReportCount } from '../api/admin';

interface AdminCountsState {
  pendingApplications: number | null;
  pendingReports: number | null;
  /** Yoklama: oturumu uzatmayan istekle (`noTouch`). */
  refresh: () => Promise<void>;
  setPendingApplications: (n: number) => void;
  setPendingReports: (n: number) => void;
  decrement: (key: 'pendingApplications' | 'pendingReports') => void;
  reset: () => void;
}

export const useAdminCountsStore = create<AdminCountsState>((set, get) => ({
  pendingApplications: null,
  pendingReports: null,
  async refresh() {
    const [a, r] = await Promise.allSettled([getPendingApplicationCount(), getPendingReportCount()]);
    set({
      pendingApplications: a.status === 'fulfilled' ? a.value : get().pendingApplications,
      pendingReports: r.status === 'fulfilled' ? r.value : get().pendingReports,
    });
  },
  setPendingApplications: (pendingApplications) => set({ pendingApplications }),
  setPendingReports: (pendingReports) => set({ pendingReports }),
  decrement(key) {
    const n = get()[key];
    if (n != null) set({ [key]: Math.max(0, n - 1) } as Partial<AdminCountsState>);
  },
  reset: () => set({ pendingApplications: null, pendingReports: null }),
}));
