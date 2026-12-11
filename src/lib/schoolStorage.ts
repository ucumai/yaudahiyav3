import { SchoolMetadata, YearScopedMetadata } from '../types';

export const DEFAULT_FISCAL_YEAR = '2026';

export const YEAR_SCOPED_DATA_KEYS = [
  '12months_archive_v3',
  'active_month_index',
  'bku_transactions',
  'managed_barang_list',
  'monthly_logistik_store',
  'logistik_config',
  'print_preview_settings',
  'opname_print_settings_v1',
  'perbaikan_store_v2',
  'eskul_store',
  'master_siswa_eskul_map',
  'kombel_store_v2',
  'kombel_group_prefs_v1',
  'gdrive_file_id',
  'gdrive_last_sync',
  'year_metadata'
] as const;

export const SHARED_SCHOOL_METADATA_KEYS: ReadonlyArray<keyof SchoolMetadata> = [
  'namaSekolah',
  'npsn',
  'desaKecamatan',
  'kabupatenKota',
  'provinsi',
  'komiteSekolah',
  'alamatLengkap',
  'emailSekolah',
  'teleponSekolah',
  'bankNama',
  'bankNoRek',
  'bankAtasNama',
  'logoUrl',
  'logoKananUrl',
  'logoSizePx'
];

export const YEAR_SCOPED_METADATA_KEYS: ReadonlyArray<keyof YearScopedMetadata> = [
  'tahunAnggaran',
  'bulanTahun',
  'sumberDana',
  'kepalaSekolah',
  'nipKepalaSekolah',
  'bendahara',
  'nipBendahara',
  'namaBendahara',
  'kepalaSekolahList',
  'bendaharaList'
];

export function extractYearString(raw: unknown, fallback: string = DEFAULT_FISCAL_YEAR): string {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    const str = String(Math.floor(raw));
    if (/^20\d{2}$/.test(str)) return str;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (/^20\d{2}$/.test(trimmed)) return trimmed;
    const matches = trimmed.match(/\b(20\d{2})\b/g);
    if (matches && matches.length > 0) {
      return matches[matches.length - 1];
    }
  }
  return fallback;
}

export function normalizeYearList(years: Array<string | number | null | undefined>, ensureYear?: string): string[] {
  const set = new Set<string>();
  for (const y of years) {
    const clean = typeof y === 'number' ? String(Math.floor(y)) : String(y || '').trim();
    if (/^20\d{2}$/.test(clean)) {
      set.add(clean);
    }
  }
  if (ensureYear && /^20\d{2}$/.test(ensureYear.trim())) {
    set.add(ensureYear.trim());
  }
  if (set.size === 0) {
    set.add('2025');
    set.add(DEFAULT_FISCAL_YEAR);
  }
  // Ensure at least 2 years are available by default (current year + previous year)
  if (set.size === 1) {
    const only = Array.from(set)[0];
    const prev = String(Number(only) - 1);
    if (/^20\d{2}$/.test(prev)) {
      set.add(prev);
    } else {
      set.add('2025');
    }
  }
  return Array.from(set).sort((a, b) => Number(b) - Number(a));
}

export function extractSharedSchoolMetadata(meta: Partial<SchoolMetadata> | null | undefined): Partial<SchoolMetadata> {
  if (!meta || typeof meta !== 'object') return {};
  const shared: Partial<SchoolMetadata> = {};
  for (const key of SHARED_SCHOOL_METADATA_KEYS) {
    if (meta[key] !== undefined) {
      (shared as Record<string, unknown>)[key] = meta[key];
    }
  }
  return shared;
}

export function extractYearScopedMetadata(meta: Partial<SchoolMetadata> | null | undefined): YearScopedMetadata {
  if (!meta || typeof meta !== 'object') return {};
  const scoped: YearScopedMetadata = {};
  for (const key of YEAR_SCOPED_METADATA_KEYS) {
    if (meta[key] !== undefined) {
      (scoped as Record<string, unknown>)[key] = meta[key];
    }
  }
  return scoped;
}

export function mergeSchoolAndYearMetadata(
  baseDefaults: SchoolMetadata,
  sharedMeta: Partial<SchoolMetadata> | null | undefined,
  yearMeta: Partial<YearScopedMetadata> | null | undefined,
  fiscalYear: string
): SchoolMetadata {
  const safeYear = extractYearString(fiscalYear, DEFAULT_FISCAL_YEAR);
  const sharedClean = extractSharedSchoolMetadata(sharedMeta);
  const yearClean = extractYearScopedMetadata(yearMeta as Partial<SchoolMetadata>);

  // Replace year in bulanTahun if needed so month name stays intact but year matches fiscalYear
  const rawBulanTahun = yearClean.bulanTahun || baseDefaults.bulanTahun || `Februari ${safeYear}`;
  const monthWordMatch = rawBulanTahun.trim().match(/^([A-Za-z]+)/);
  const normalizedBulanTahun = monthWordMatch
    ? `${monthWordMatch[1]} ${safeYear}`
    : `Februari ${safeYear}`;

  return {
    ...baseDefaults,
    ...sharedClean,
    ...yearClean,
    tahunAnggaran: safeYear,
    bulanTahun: normalizedBulanTahun
  };
}

export function sk(schoolId: string, name: string, fiscalYear?: string): string {
  if (fiscalYear && /^20\d{2}$/.test(fiscalYear.trim())) {
    return `bosp:${schoolId}:y${fiscalYear.trim()}:${name}`;
  }
  return `bosp:${schoolId}:${name}`;
}

export function readLS<T>(schoolId: string, name: string, fallback: T, fiscalYear?: string): T {
  if (!schoolId || typeof window === 'undefined') {
    return fallback;
  }
  try {
    const raw = localStorage.getItem(sk(schoolId, name, fiscalYear));
    if (raw === null) {
      return fallback;
    }
    const parsed = JSON.parse(raw);
    return parsed === undefined ? fallback : (parsed as T);
  } catch {
    return fallback;
  }
}

export function writeLS<T>(schoolId: string, name: string, value: T, fiscalYear?: string): void {
  if (!schoolId || typeof window === 'undefined') {
    return;
  }
  try {
    localStorage.setItem(sk(schoolId, name, fiscalYear), JSON.stringify(value));
  } catch (e) {
    console.warn(`Gagal menulis localStorage untuk kunci ${sk(schoolId, name, fiscalYear)}:`, e);
  }
}

export function removeLS(schoolId: string, name: string, fiscalYear?: string): void {
  if (!schoolId || typeof window === 'undefined') {
    return;
  }
  try {
    localStorage.removeItem(sk(schoolId, name, fiscalYear));
  } catch {
    // ignore
  }
}

export function getActiveFiscalYearLS(schoolId: string, fallback: string = DEFAULT_FISCAL_YEAR): string {
  const raw = readLS<string>(schoolId, 'active_year', fallback);
  return extractYearString(raw, fallback);
}

export function setActiveFiscalYearLS(schoolId: string, year: string): void {
  const clean = extractYearString(year, DEFAULT_FISCAL_YEAR);
  writeLS(schoolId, 'active_year', clean);
}

export function getSchoolAvailableYearsLS(schoolId: string, ensureYear?: string): string[] {
  const stored = readLS<string[]>(schoolId, 'available_years', []);
  return normalizeYearList(Array.isArray(stored) ? stored : [], ensureYear);
}

export function setSchoolAvailableYearsLS(schoolId: string, years: string[]): void {
  writeLS(schoolId, 'available_years', normalizeYearList(years));
}

export function hasSchoolLocalCache(schoolId: string, fiscalYear?: string): boolean {
  if (!schoolId || typeof window === 'undefined') {
    return false;
  }
  try {
    if (fiscalYear && /^20\d{2}$/.test(fiscalYear.trim())) {
      return (
        localStorage.getItem(sk(schoolId, '12months_archive_v3', fiscalYear)) !== null ||
        localStorage.getItem(sk(schoolId, 'year_metadata', fiscalYear)) !== null ||
        localStorage.getItem(sk(schoolId, 'bku_transactions', fiscalYear)) !== null
      );
    }
    return (
      localStorage.getItem(sk(schoolId, '12months_archive_v3')) !== null ||
      localStorage.getItem(sk(schoolId, 'master_teachers')) !== null ||
      localStorage.getItem(sk(schoolId, 'year_migrated_v1')) !== null
    );
  } catch {
    return false;
  }
}

/**
 * Memigrasikan cache lokal lama per-sekolah (`bosp:${schoolId}:${key}`)
 * ke format tahun anggaran (`bosp:${schoolId}:y${detectedYear}:${key}`) secara idempoten.
 * Mengembalikan tahun anggaran hasil migrasi agar data eksisting tidak pernah hilang.
 */
export function migrateSchoolLocalStorageToYear(schoolId: string, preferredYear?: string): string {
  if (!schoolId || typeof window === 'undefined') {
    return extractYearString(preferredYear, DEFAULT_FISCAL_YEAR);
  }
  try {
    const alreadyMigrated = readLS<string | null>(schoolId, 'year_migrated_v1', null);
    if (alreadyMigrated && /^20\d{2}$/.test(alreadyMigrated)) {
      return alreadyMigrated;
    }

    // Deteksi tahun lama dari metadata atau archive bulan
    let detectedYear = preferredYear ? extractYearString(preferredYear, '') : '';
    if (!detectedYear) {
      const legacyMeta = readLS<Partial<SchoolMetadata> | null>(schoolId, 'school_metadata', null);
      if (legacyMeta?.tahunAnggaran) {
        detectedYear = extractYearString(legacyMeta.tahunAnggaran, '');
      }
      if (!detectedYear && legacyMeta?.bulanTahun) {
        detectedYear = extractYearString(legacyMeta.bulanTahun, '');
      }
    }
    if (!detectedYear) {
      const legacyStore = readLS<Record<number, { tahun?: string; bulanTahun?: string } | null> | null>(
        schoolId,
        '12months_archive_v3',
        null
      );
      if (legacyStore && typeof legacyStore === 'object') {
        for (const arc of Object.values(legacyStore)) {
          if (arc && (arc.tahun || arc.bulanTahun)) {
            detectedYear = extractYearString(arc.tahun || arc.bulanTahun, '');
            if (detectedYear) break;
          }
        }
      }
    }
    const targetYear = extractYearString(detectedYear, DEFAULT_FISCAL_YEAR);

    // Pindahkan kunci year-scoped lama ke namespace `y${targetYear}`
    for (const keyName of YEAR_SCOPED_DATA_KEYS) {
      if (keyName === 'year_metadata') continue;
      const oldFullKey = sk(schoolId, keyName);
      const newFullKey = sk(schoolId, keyName, targetYear);
      const oldRaw = localStorage.getItem(oldFullKey);
      if (oldRaw !== null) {
        if (localStorage.getItem(newFullKey) === null) {
          localStorage.setItem(newFullKey, oldRaw);
        }
        localStorage.removeItem(oldFullKey);
      }
    }

    // Ekstrak metadata khusus tahun dari `school_metadata` bila belum ada `year_metadata`
    const legacyMeta = readLS<Partial<SchoolMetadata> | null>(schoolId, 'school_metadata', null);
    if (legacyMeta && typeof legacyMeta === 'object') {
      const existingYearMeta = readLS<YearScopedMetadata | null>(schoolId, 'year_metadata', null, targetYear);
      if (!existingYearMeta) {
        const yearScoped = extractYearScopedMetadata(legacyMeta);
        if (Object.keys(yearScoped).length > 0) {
          writeLS(schoolId, 'year_metadata', yearScoped, targetYear);
        }
      }
      // Bersihkan `school_metadata` agar hanya menyisakan atribut sekolah lintas-tahun
      const sharedOnly = extractSharedSchoolMetadata(legacyMeta);
      writeLS(schoolId, 'school_metadata', sharedOnly);
    }

    writeLS(schoolId, 'year_migrated_v1', targetYear);
    if (localStorage.getItem(sk(schoolId, 'active_year')) === null) {
      setActiveFiscalYearLS(schoolId, targetYear);
    }
    const existingAvail = readLS<string[] | null>(schoolId, 'available_years', null);
    if (!existingAvail || existingAvail.length === 0) {
      setSchoolAvailableYearsLS(schoolId, normalizeYearList([targetYear]));
    }

    return targetYear;
  } catch (err) {
    console.warn('Gagal memigrasikan localStorage sekolah ke format multi-tahun:', err);
    return extractYearString(preferredYear, DEFAULT_FISCAL_YEAR);
  }
}

/**
 * Menghapus seluruh cache aplikasi di localStorage yang diawali 'bosp:'
 * (termasuk riwayat sekolah terakhir 'bosp:lastSchool:<uid>' dan cache per sekolah).
 */
export function clearAllBospStorage(): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('bosp:')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // ignore
  }
}

export interface LegacySchoolMetadataPreview {
  namaSekolah?: string;
  npsn?: string;
}

/**
 * Membaca metadata sekolah dari kunci global lama `bosp_school_metadata` bila ada.
 */
export function readLegacySchoolMetadata(): LegacySchoolMetadataPreview | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = localStorage.getItem('bosp_school_metadata');
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object') {
      return {
        namaSekolah: typeof parsed.namaSekolah === 'string' ? parsed.namaSekolah.trim() : undefined,
        npsn: typeof parsed.npsn === 'string' || typeof parsed.npsn === 'number'
          ? String(parsed.npsn).trim()
          : undefined
      };
    }
    return null;
  } catch {
    return null;
  }
}

const LEGACY_GLOBAL_STORAGE_MAP: ReadonlyArray<{
  oldKey: string;
  newName: string;
  backupKey: string;
}> = [
  { oldKey: 'bosp_12months_archive_v3', newName: '12months_archive_v3', backupKey: 'bosp_legacy_backup_12months_archive_v3' },
  { oldKey: 'bosp_active_month_index', newName: 'active_month_index', backupKey: 'bosp_legacy_backup_active_month_index' },
  { oldKey: 'bosp_bku_transactions', newName: 'bku_transactions', backupKey: 'bosp_legacy_backup_bku_transactions' },
  { oldKey: 'bosp_school_metadata', newName: 'school_metadata', backupKey: 'bosp_legacy_backup_school_metadata' },
  { oldKey: 'bosp_master_teachers', newName: 'master_teachers', backupKey: 'bosp_legacy_backup_master_teachers' },
  { oldKey: 'bosp_master_students', newName: 'master_students', backupKey: 'bosp_legacy_backup_master_students' },
  { oldKey: 'bosp_master_eskul', newName: 'master_eskul', backupKey: 'bosp_legacy_backup_master_eskul' },
  { oldKey: 'bosp_managed_barang_list', newName: 'managed_barang_list', backupKey: 'bosp_legacy_backup_managed_barang_list' },
  { oldKey: 'bosp_managed_personnel_tags', newName: 'managed_personnel_tags', backupKey: 'bosp_legacy_backup_managed_personnel_tags' },
  { oldKey: 'bosp_unified_logistik_items', newName: 'unified_logistik_items', backupKey: 'bosp_legacy_backup_unified_logistik_items' },
  { oldKey: 'bosp_kombel_store_v2', newName: 'kombel_store_v2', backupKey: 'bosp_legacy_backup_kombel_store_v2' },
  { oldKey: 'bosp_perbaikan_store_v2', newName: 'perbaikan_store_v2', backupKey: 'bosp_legacy_backup_perbaikan_store_v2' },
  { oldKey: 'bosp_logistik_config', newName: 'logistik_config', backupKey: 'bosp_legacy_backup_logistik_config' },
  { oldKey: 'bosp_print_preview_settings', newName: 'print_preview_settings', backupKey: 'bosp_legacy_backup_print_preview_settings' },
  { oldKey: 'bosp_pramuka_proker_config', newName: 'pramuka_proker_config', backupKey: 'bosp_legacy_backup_pramuka_proker_config' },
  { oldKey: 'opname_print_settings_v1', newName: 'opname_print_settings_v1', backupKey: 'bosp_legacy_backup_opname_print_settings_v1' },
  { oldKey: 'bosp_gdrive_file_id', newName: 'gdrive_file_id', backupKey: 'bosp_legacy_backup_gdrive_file_id' }
];

export type LegacyMigrationStatus = 'migrated' | 'npsn_mismatch' | 'nothing_to_migrate';

export interface LegacyMigrationResult {
  status: LegacyMigrationStatus;
  copiedCount: number;
  localNpsn?: string;
}

function copyLegacyKeyToSchool(
  schoolId: string,
  oldKey: string,
  newName: string,
  backupKey: string
): boolean {
  const raw = localStorage.getItem(oldKey);
  if (raw === null) return false;

  let valueToStore = raw;
  try {
    JSON.parse(raw);
  } catch {
    valueToStore = JSON.stringify(raw);
  }

  localStorage.setItem(sk(schoolId, newName), valueToStore);
  localStorage.setItem(backupKey, raw);
  localStorage.removeItem(oldKey);
  return true;
}

/**
 * Memigrasikan cache lokal lama (`bosp_*` global & per-ID lama) ke format `bosp:{schoolId}:{nama}`
 * jika NPSN pada `bosp_school_metadata` cocok dengan NPSN sekolah yang dipulihkan,
 * lalu mengganti nama kunci lama menjadi `bosp_legacy_backup_<nama>`.
 */
export function migrateLegacyLocalStorage(
  schoolId: string,
  restoredNpsn: string
): LegacyMigrationResult {
  if (!schoolId || typeof window === 'undefined') {
    return { status: 'nothing_to_migrate', copiedCount: 0 };
  }

  try {
    const cleanRestoredNpsn = restoredNpsn.trim();
    const legacyMeta = readLegacySchoolMetadata();
    const localNpsn = (legacyMeta?.npsn || '').trim();

    if (legacyMeta && localNpsn && localNpsn !== cleanRestoredNpsn) {
      return {
        status: 'npsn_mismatch',
        copiedCount: 0,
        localNpsn
      };
    }

    let copiedCount = 0;

    // 1. Kunci global lama disalin bila bosp_school_metadata memiliki NPSN yang sama
    if (legacyMeta && localNpsn === cleanRestoredNpsn) {
      for (const entry of LEGACY_GLOBAL_STORAGE_MAP) {
        if (copyLegacyKeyToSchool(schoolId, entry.oldKey, entry.newName, entry.backupKey)) {
          copiedCount++;
        }
      }
    }

    // 2. Kunci lama yang sudah memuat ID (`legacyId` === `schoolId`) ikut disalin bila belum diblokir mismatch
    const idScopedEntries = [
      {
        oldKey: `bosp_monthly_logistik_store_${schoolId}`,
        newName: 'monthly_logistik_store',
        backupKey: `bosp_legacy_backup_monthly_logistik_store_${schoolId}`
      },
      {
        oldKey: `bosp_eskul_store_${schoolId}`,
        newName: 'eskul_store',
        backupKey: `bosp_legacy_backup_eskul_store_${schoolId}`
      }
    ];

    for (const entry of idScopedEntries) {
      if (copyLegacyKeyToSchool(schoolId, entry.oldKey, entry.newName, entry.backupKey)) {
        copiedCount++;
      }
    }

    // Pindahkan juga ke namespace tahun anggaran bila ada hasil migrasi
    if (copiedCount > 0) {
      removeLS(schoolId, 'year_migrated_v1');
      migrateSchoolLocalStorageToYear(schoolId);
    }

    return {
      status: copiedCount > 0 ? 'migrated' : 'nothing_to_migrate',
      copiedCount,
      localNpsn: localNpsn || undefined
    };
  } catch (err) {
    console.warn('Gagal memigrasikan cache lokal lama:', err);
    return { status: 'nothing_to_migrate', copiedCount: 0 };
  }
}

export function countLegacyBackupKeys(): number {
  if (typeof window === 'undefined') return 0;
  try {
    let count = 0;
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('bosp_legacy_backup_')) {
        count++;
      }
    }
    return count;
  } catch {
    return 0;
  }
}

export function clearLegacyBackupKeys(): number {
  if (typeof window === 'undefined') return 0;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (key && key.startsWith('bosp_legacy_backup_')) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
    return keysToRemove.length;
  } catch {
    return 0;
  }
}
