/** تنظیمات نمایش تب «تخصیص و کرایه» — فقط UI داشبورد ترابری */

export type FreightOpsUiPrefs = {
  /** جداول توزیع کرایه واحد + تن‌کیلومتر/کارتن‌کیلومتر */
  hideUnitAndWorkKmTables: boolean;
  /** نمودارهای ریال/تن و ریال/کارتن */
  hideRialPerUnitCharts: boolean;
  /** نمودارهای تن‌کیلومتر و کارتن‌کیلومتر */
  hideTonCartonKmCharts: boolean;
  /** ستون حجم در جدول جزئیات کرایه */
  hideDetailVolumeColumn: boolean;
};

export const FREIGHT_OPS_UI_PREFS_KEY = 'transport-dashboard-freight-ops-ui-v1';

/** پیش‌فرض: همه مخفی (تیک «مخفی» روشن) تا آمار پایدار شود */
export const DEFAULT_FREIGHT_OPS_UI_PREFS: FreightOpsUiPrefs = {
  hideUnitAndWorkKmTables: true,
  hideRialPerUnitCharts: true,
  hideTonCartonKmCharts: true,
  hideDetailVolumeColumn: true,
};

export function loadFreightOpsUiPrefs(): FreightOpsUiPrefs {
  try {
    const raw = localStorage.getItem(FREIGHT_OPS_UI_PREFS_KEY);
    if (!raw) return { ...DEFAULT_FREIGHT_OPS_UI_PREFS };
    const parsed = JSON.parse(raw) as Partial<FreightOpsUiPrefs>;
    return { ...DEFAULT_FREIGHT_OPS_UI_PREFS, ...parsed };
  } catch {
    return { ...DEFAULT_FREIGHT_OPS_UI_PREFS };
  }
}

export function saveFreightOpsUiPrefs(prefs: FreightOpsUiPrefs) {
  localStorage.setItem(FREIGHT_OPS_UI_PREFS_KEY, JSON.stringify(prefs));
}