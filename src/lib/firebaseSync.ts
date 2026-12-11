import {
  doc,
  getDoc,
  getDocs,
  collection,
  query,
  limit,
  setDoc,
  updateDoc,
  deleteField,
  FieldPath,
  onSnapshot,
  serverTimestamp,
  DocumentReference
} from 'firebase/firestore';
import { db } from './firebase';
import {
  SchoolMetadata,
  YearScopedMetadata,
  MasterGuru,
  MasterSiswa,
  MasterEskul,
  MonthlyArchive,
  MonthLogistikData,
  MonthPerbaikanData,
  MonthEskulRecord,
  EskulAnggota
} from '../types';
import {
  DEFAULT_FISCAL_YEAR,
  extractSharedSchoolMetadata,
  extractYearScopedMetadata,
  extractYearString,
  normalizeYearList,
  readLS
} from './schoolStorage';

export type CloudSyncStatus = 'idle' | 'syncing' | 'synced' | 'offline' | 'error' | 'quota_exceeded';

let isQuotaExceededGlobal = false;

// Hash terakhir per sekolah/tahun/channel untuk deduplikasi write
const lastSavedHashes = new Map<string, string>();

// Cache legacy year per schoolId untuk mencegah kebocoran data lama ke tahun anggaran baru
const legacyYearCache = new Map<string, string>();

// Peta timer & payload tertunda per (schoolId + fiscalYear + channel)
interface PendingSaveEntry {
  schoolId: string;
  fiscalYear?: string;
  timer: ReturnType<typeof setTimeout>;
  flush: () => Promise<void>;
}
const pendingSaves = new Map<string, PendingSaveEntry>();

function makeSyncKey(schoolDocId: string, channel: string, fiscalYear?: string): string {
  if (fiscalYear && /^20\d{2}$/.test(fiscalYear.trim())) {
    return `${schoolDocId}:y${fiscalYear.trim()}:${channel}`;
  }
  return `${schoolDocId}:${channel}`;
}

export function isValidFiscalYear(year?: string | null): year is string {
  return typeof year === 'string' && /^20\d{2}$/.test(year.trim());
}

/**
 * Validasi ID dokumen sekolah sebelum membaca/menulis ke Firestore.
 * Menolak string kosong, tipe non-string, dan ID default lama 'sekolah_bosp_utama'.
 */
export function isValidSchoolId(schoolId?: string | null): schoolId is string {
  if (typeof schoolId !== 'string') return false;
  const trimmed = schoolId.trim();
  if (!trimmed || trimmed === 'sekolah_bosp_utama' || trimmed === 'default' || trimmed === 'default-school') {
    return false;
  }
  return /^[a-zA-Z0-9_-]{1,128}$/.test(trimmed);
}

function rejectInvalidSchoolId(fnName: string, schoolId: unknown): false {
  console.error(`[firebaseSync.${fnName}] Penulisan ditolak: schoolId tidak valid ->`, schoolId);
  return false;
}

/**
 * Mengirimkan seluruh tulisan tertunda (debounced) milik schoolId (dan opsional fiscalYear) secara langsung.
 * Dipanggil sebelum berpindah sekolah atau berpindah tahun anggaran.
 */
export async function flushPendingSaves(schoolId: string, fiscalYear?: string): Promise<void> {
  if (!isValidSchoolId(schoolId)) return;

  const entriesToFlush: PendingSaveEntry[] = [];
  for (const [key, entry] of pendingSaves.entries()) {
    if (entry.schoolId === schoolId) {
      if (!fiscalYear || !entry.fiscalYear || entry.fiscalYear === fiscalYear) {
        clearTimeout(entry.timer);
        pendingSaves.delete(key);
        entriesToFlush.push(entry);
      }
    }
  }

  if (entriesToFlush.length === 0) return;

  await Promise.all(
    entriesToFlush.map(async (entry) => {
      try {
        await entry.flush();
      } catch (err) {
        console.warn(`[firebaseSync.flushPendingSaves] Gagal flush untuk ${schoolId}:`, err);
      }
    })
  );
}

/**
 * Mengecek apakah masih ada tulisan tertunda (debounced) untuk sekolah (dan tahun) tertentu.
 */
export function hasPendingSaves(schoolId?: string, fiscalYear?: string): boolean {
  if (!schoolId) return pendingSaves.size > 0;
  for (const entry of pendingSaves.values()) {
    if (entry.schoolId === schoolId) {
      if (!fiscalYear || !entry.fiscalYear || entry.fiscalYear === fiscalYear) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Mengecek apakah channel tertentu pada sekolah & tahun aktif sedang menunggu debounce save.
 */
export function hasPendingSaveChannel(schoolId: string, channel: string, fiscalYear?: string): boolean {
  if (!schoolId || !channel) return false;
  return pendingSaves.has(makeSyncKey(schoolId, channel, fiscalYear));
}

/**
 * Menghasilkan hash deterministik untuk mendeteksi perubahan data nyata
 * dan mencegah echo-loop saat pembaruan datang dari onSnapshot.
 */
export function computeSyncHash(val: unknown): string {
  try {
    return JSON.stringify(sanitizeForFirestore(val === undefined ? null : val));
  } catch {
    return String(Date.now());
  }
}

export function markSchoolFieldSynced(
  schoolDocId: string,
  channel: string,
  value: unknown,
  fiscalYear?: string
): void {
  if (!isValidSchoolId(schoolDocId)) return;
  lastSavedHashes.set(makeSyncKey(schoolDocId, channel, fiscalYear), computeSyncHash(value));
}

export function markMonthSynced(
  schoolDocId: string,
  monthIndex: number,
  archive: MonthlyArchive | null | undefined,
  fiscalYear?: string
): void {
  if (!isValidSchoolId(schoolDocId)) return;
  lastSavedHashes.set(
    makeSyncKey(schoolDocId, `month:${monthIndex}`, fiscalYear),
    computeSyncHash(archive ?? null)
  );
}

function computeLogistikMonthHash(monthData?: MonthLogistikData | null): string {
  if (!monthData) return '';
  return computeSyncHash({
    barangList: monthData.barangList || [],
    config: monthData.config || null,
    printSettings: monthData.printSettings || null
  });
}

export function markLogistikMonthSynced(
  schoolDocId: string,
  monthIndex: number,
  monthData: MonthLogistikData | null | undefined,
  fiscalYear?: string
): void {
  if (!isValidSchoolId(schoolDocId)) return;
  lastSavedHashes.set(
    makeSyncKey(schoolDocId, `logistik_m${monthIndex}`, fiscalYear),
    computeLogistikMonthHash(monthData)
  );
}

async function withFirestoreTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = 10000,
  operationLabel: string = 'Operasi Firestore'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const err: any = new Error(`${operationLabel} melebihi batas waktu (${timeoutMs}ms) - koneksi offline atau lambat`);
      err.code = 'unavailable';
      reject(err);
    }, timeoutMs);
  });

  try {
    return await Promise.race([promise, timeoutPromise]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function isDocNotFoundError(err: any): boolean {
  const code = String(err?.code || '').toLowerCase();
  const msg = String(err?.message || '').toLowerCase();
  return code === 'not-found' || msg.includes('no document to update') || msg.includes('not-found');
}

async function upsertSchoolFields(
  schoolDocId: string,
  fields: Record<string, any>
): Promise<void> {
  const docRef = doc(db, 'schools', schoolDocId);
  const cleanFields = sanitizeForFirestore({
    ...fields,
    lastUpdated: serverTimestamp()
  });
  try {
    await updateDoc(docRef, cleanFields);
  } catch (err: any) {
    if (isDocNotFoundError(err)) {
      await setDoc(docRef, { id: schoolDocId, ...cleanFields }, { merge: true });
    } else {
      throw err;
    }
  }
}

async function upsertFiscalYearFields(
  schoolDocId: string,
  fiscalYear: string,
  fields: Record<string, any>
): Promise<void> {
  const docRef = doc(db, 'schools', schoolDocId, 'fiscalYears', fiscalYear);
  const cleanFields = sanitizeForFirestore({
    year: fiscalYear,
    ...fields,
    lastUpdated: serverTimestamp()
  });
  try {
    await updateDoc(docRef, cleanFields);
  } catch (err: any) {
    if (isDocNotFoundError(err)) {
      await setDoc(
        docRef,
        sanitizeForFirestore({
          year: fiscalYear,
          createdAt: new Date().toISOString(),
          ...cleanFields
        }),
        { merge: true }
      );
    } else {
      throw err;
    }
  }
}

async function upsertMapEntry(
  docRef: DocumentReference,
  baseDocMeta: Record<string, any>,
  mapField: string,
  entryKey: string,
  cleanValue: unknown,
  isDelete: boolean = false
): Promise<void> {
  const nowIso = new Date().toISOString();
  try {
    await withFirestoreTimeout(
      updateDoc(
        docRef,
        new FieldPath(mapField, String(entryKey)),
        isDelete ? deleteField() : cleanValue,
        new FieldPath('updatedAt'),
        nowIso,
        new FieldPath('lastUpdated'),
        serverTimestamp()
      ),
      10000,
      'updateDoc'
    );
  } catch (err: any) {
    if (isDocNotFoundError(err)) {
      if (isDelete) return;
      await withFirestoreTimeout(
        setDoc(
          docRef,
          sanitizeForFirestore({
            ...baseDocMeta,
            [mapField]: { [String(entryKey)]: cleanValue },
            updatedAt: nowIso,
            lastUpdated: serverTimestamp()
          }),
          { merge: true }
        ),
        10000,
        'setDoc'
      );
    } else {
      throw err;
    }
  }
}

function getModuleDocRef(
  schoolDocId: string,
  moduleId: 'logistik' | 'perbaikan' | 'eskul' | 'kombel',
  fiscalYear?: string
): DocumentReference {
  if (isValidFiscalYear(fiscalYear)) {
    return doc(db, 'schools', schoolDocId, 'fiscalYears', fiscalYear.trim(), 'modules', moduleId);
  }
  const legacyCollection =
    moduleId === 'logistik'
      ? 'logistik_data'
      : moduleId === 'perbaikan'
      ? 'perbaikan_data'
      : moduleId === 'eskul'
      ? 'eskul_data'
      : 'kombel_data';
  return doc(db, legacyCollection, schoolDocId);
}

export function isQuotaError(err: any): boolean {
  if (!err) return false;
  const msg = (err.message || err.toString() || '').toLowerCase();
  const code = (err.code || '').toLowerCase();
  return (
    code === 'resource-exhausted' ||
    msg.includes('quota limit exceeded') ||
    msg.includes('quota exceeded') ||
    msg.includes('resource-exhausted')
  );
}

/**
 * Mendeteksi apakah error disebabkan oleh kondisi offline atau jaringan terputus
 */
export function isOfflineError(err: any): boolean {
  if (!err) return false;
  if (isQuotaError(err)) return true;
  const msg = (err.message || err.toString() || '').toLowerCase();
  const code = (err.code || '').toLowerCase();
  return (
    code === 'unavailable' ||
    code === 'failed-precondition' ||
    msg.includes('client is offline') ||
    msg.includes('the client is offline') ||
    msg.includes('offline') ||
    msg.includes('network') ||
    msg.includes('could not reach') ||
    msg.includes('failed to get document') ||
    (typeof navigator !== 'undefined' && !navigator.onLine)
  );
}

export interface SchoolCloudData {
  id?: string;
  ownerUid?: string;
  metadata?: Partial<SchoolMetadata>;
  teachers?: MasterGuru[];
  students?: MasterSiswa[];
  eskulList?: MasterEskul[];
  availableYears?: string[];
  legacyYear?: string;
  defaultYear?: string;
  monthlyStore?: Record<number, MonthlyArchive | null>;
  activeMonthIndex?: number;
  logistikStore?: Record<number, MonthLogistikData>;
  perbaikanStore?: Record<number, MonthPerbaikanData>;
  eskulStore?: Record<string, MonthEskulRecord>;
  masterSiswaEskul?: Record<string, EskulAnggota[]>;
  lastUpdated?: any;
}

export interface FiscalYearCloudData {
  year: string;
  metadata?: YearScopedMetadata;
  monthlyStore?: Record<number, MonthlyArchive | null>;
  activeMonthIndex?: number;
  createdAt?: string;
  lastUpdated?: any;
}

export function inferLegacyYearFromSchoolData(schoolData?: Partial<SchoolCloudData> | null): string {
  if (!schoolData) return DEFAULT_FISCAL_YEAR;
  if (schoolData.legacyYear && /^20\d{2}$/.test(schoolData.legacyYear)) {
    return schoolData.legacyYear;
  }
  if (schoolData.metadata?.tahunAnggaran) {
    const y = extractYearString(schoolData.metadata.tahunAnggaran, '');
    if (y) return y;
  }
  if (schoolData.metadata?.bulanTahun) {
    const y = extractYearString(schoolData.metadata.bulanTahun, '');
    if (y) return y;
  }
  if (schoolData.monthlyStore && typeof schoolData.monthlyStore === 'object') {
    for (const arc of Object.values(schoolData.monthlyStore)) {
      if (arc && (arc.tahun || arc.bulanTahun)) {
        const y = extractYearString(arc.tahun || arc.bulanTahun, '');
        if (y) return y;
      }
    }
  }
  return DEFAULT_FISCAL_YEAR;
}

async function resolveLegacyYear(schoolDocId: string): Promise<string> {
  const cached = legacyYearCache.get(schoolDocId);
  if (cached) return cached;

  const lsMigrated = readLS<string | null>(schoolDocId, 'year_migrated_v1', null);
  if (lsMigrated && /^20\d{2}$/.test(lsMigrated)) {
    legacyYearCache.set(schoolDocId, lsMigrated);
    return lsMigrated;
  }

  try {
    const snap = await getDoc(doc(db, 'schools', schoolDocId));
    if (snap.exists()) {
      const inferred = inferLegacyYearFromSchoolData(snap.data() as SchoolCloudData);
      legacyYearCache.set(schoolDocId, inferred);
      return inferred;
    }
  } catch {
    // ignore offline
  }

  return DEFAULT_FISCAL_YEAR;
}

/**
 * @deprecated Hanya digunakan untuk migrasi data lama (Tahap 4).
 * Jangan dipakai di modul operasional — gunakan `schoolId` dari `useSchool()`.
 */
export function getSchoolDocId(npsn?: string): string {
  if (!npsn || npsn.trim() === '') {
    return 'sekolah_bosp_utama';
  }
  const sanitized = npsn.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  return `sekolah_${sanitized}`;
}

/**
 * Membersihkan objek secara rekursif sebelum dikirim ke Firebase Firestore.
 * Menghapus semua properti bernilai `undefined` dan mengonversi `undefined` dalam array menjadi `null`.
 */
export function sanitizeForFirestore<T>(val: T): T {
  if (val === undefined) {
    return null as any;
  }
  if (val === null || typeof val !== 'object') {
    return val;
  }
  if (val instanceof Date) {
    return val;
  }
  if (
    typeof (val as any).isEqual === 'function' ||
    (val as any)?._methodName !== undefined ||
    (val as any)?.constructor?.name === 'FieldValue'
  ) {
    return val;
  }
  if (Array.isArray(val)) {
    return val.map((item) => (item === undefined ? null : sanitizeForFirestore(item))) as any;
  }
  const cleanObj: Record<string, any> = {};
  for (const [key, value] of Object.entries(val as Record<string, any>)) {
    if (value !== undefined) {
      cleanObj[key] = sanitizeForFirestore(value);
    }
  }
  return cleanObj as any;
}

function handleSchoolWriteError(err: any, onStatusChange?: (status: CloudSyncStatus) => void): void {
  if (isQuotaError(err)) {
    isQuotaExceededGlobal = true;
    console.warn('Quota harian Firestore terlampaui (Free Tier). Mengalihkan ke mode offline.');
    if (onStatusChange) onStatusChange('quota_exceeded');
  } else if (err?.code === 'permission-denied') {
    console.warn('Firestore sync dilewati karena permission rules:', err.message);
    if (onStatusChange) onStatusChange('offline');
  } else if (isOfflineError(err)) {
    console.warn('Firestore sync ditunda (mode offline):', err?.message || err);
    if (onStatusChange) onStatusChange('offline');
  } else {
    console.error('Gagal sinkronisasi data ke Firebase Firestore:', err);
    if (onStatusChange) onStatusChange('error');
  }
}

// ==========================================
// FISCAL YEAR SUBCOLLECTION OPERATIONS
// ==========================================

export async function fetchAvailableFiscalYearsFromCloud(schoolDocId: string): Promise<{
  availableYears: string[];
  legacyYear: string;
  defaultYear: string;
  schoolData: SchoolCloudData | null;
}> {
  if (!isValidSchoolId(schoolDocId)) {
    return {
      availableYears: normalizeYearList([DEFAULT_FISCAL_YEAR]),
      legacyYear: DEFAULT_FISCAL_YEAR,
      defaultYear: DEFAULT_FISCAL_YEAR,
      schoolData: null
    };
  }

  let schoolData: SchoolCloudData | null = null;
  const subYears: string[] = [];

  try {
    const [schoolSnap, fySnap] = await Promise.all([
      getDoc(doc(db, 'schools', schoolDocId)),
      getDocs(query(collection(db, 'schools', schoolDocId, 'fiscalYears'), limit(20)))
    ]);

    if (schoolSnap.exists()) {
      schoolData = schoolSnap.data() as SchoolCloudData;
    }
    fySnap.docs.forEach((d) => {
      if (isValidFiscalYear(d.id)) {
        subYears.push(d.id);
      }
    });
  } catch (err: any) {
    if (!isOfflineError(err) && err?.code !== 'permission-denied') {
      console.warn('Gagal mengambil daftar tahun anggaran dari cloud:', err);
    }
  }

  const legacyYear = inferLegacyYearFromSchoolData(schoolData);
  legacyYearCache.set(schoolDocId, legacyYear);

  const combined = normalizeYearList(
    [
      ...(Array.isArray(schoolData?.availableYears) ? schoolData!.availableYears! : []),
      ...subYears,
      legacyYear
    ],
    legacyYear
  );

  const defaultYear =
    schoolData?.defaultYear && isValidFiscalYear(schoolData.defaultYear)
      ? schoolData.defaultYear
      : legacyYear;

  return {
    availableYears: combined,
    legacyYear,
    defaultYear,
    schoolData
  };
}

export async function fetchFiscalYearDataFromCloud(
  schoolDocId: string,
  fiscalYear: string
): Promise<{
  yearData: FiscalYearCloudData;
  isFromLegacy: boolean;
  schoolData: SchoolCloudData | null;
  legacyYear: string;
} | null> {
  if (!isValidSchoolId(schoolDocId) || !isValidFiscalYear(fiscalYear)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  try {
    const [schoolSnap, fySnap] = await Promise.all([
      getDoc(doc(db, 'schools', schoolDocId)),
      getDoc(doc(db, 'schools', schoolDocId, 'fiscalYears', fiscalYear))
    ]);

    const schoolData = schoolSnap.exists() ? (schoolSnap.data() as SchoolCloudData) : null;
    const legacyYear = inferLegacyYearFromSchoolData(schoolData);
    legacyYearCache.set(schoolDocId, legacyYear);

    if (fySnap.exists()) {
      const fyData = fySnap.data() as FiscalYearCloudData;
      return {
        yearData: {
          year: fiscalYear,
          metadata: fyData.metadata || { tahunAnggaran: fiscalYear },
          monthlyStore: fyData.monthlyStore || {},
          activeMonthIndex: fyData.activeMonthIndex ?? 2,
          createdAt: fyData.createdAt,
          lastUpdated: fyData.lastUpdated
        },
        isFromLegacy: false,
        schoolData,
        legacyYear
      };
    }

    // Fallback ke data lama pada dokumen root sekolah HANYA jika fiscalYear === legacyYear
    if (fiscalYear === legacyYear && schoolData) {
      return {
        yearData: {
          year: fiscalYear,
          metadata: extractYearScopedMetadata(schoolData.metadata),
          monthlyStore: schoolData.monthlyStore || {},
          activeMonthIndex: schoolData.activeMonthIndex ?? 2
        },
        isFromLegacy: true,
        schoolData,
        legacyYear
      };
    }

    return {
      yearData: {
        year: fiscalYear,
        metadata: { tahunAnggaran: fiscalYear },
        monthlyStore: {},
        activeMonthIndex: 2
      },
      isFromLegacy: false,
      schoolData,
      legacyYear
    };
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore fiscalYear fetch dilewati karena permission rules:', err.message);
    } else if (isOfflineError(err)) {
      console.warn('Firestore offline saat membaca tahun anggaran:', err?.message || err);
    } else {
      console.error('Error membaca data tahun anggaran dari Firestore:', err);
    }
    return null;
  }
}

export function subscribeToFiscalYearCloudData(
  schoolDocId: string,
  fiscalYear: string,
  onUpdate: (data: FiscalYearCloudData) => void,
  onStatusChange?: (status: CloudSyncStatus) => void
) {
  if (!isValidSchoolId(schoolDocId) || !isValidFiscalYear(fiscalYear)) {
    return () => {};
  }
  const docRef = doc(db, 'schools', schoolDocId, 'fiscalYears', fiscalYear);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        onUpdate(snap.data() as FiscalYearCloudData);
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isQuotaError(error)) {
        isQuotaExceededGlobal = true;
        if (onStatusChange) onStatusChange('quota_exceeded');
      } else if (isOfflineError(error)) {
        console.warn('Realtime listener fiscalYear offline:', error.message);
        if (onStatusChange) onStatusChange('offline');
      } else {
        console.warn('Realtime listener fiscalYear error:', error);
        if (onStatusChange) onStatusChange('error');
      }
    }
  );
}

export async function createFiscalYearInCloud(
  schoolDocId: string,
  year: string,
  initialYearMeta?: YearScopedMetadata,
  updatedAvailableYears?: string[],
  legacyYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId) || !isValidFiscalYear(year)) {
    return false;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return false;
  }

  try {
    const cleanMeta = sanitizeForFirestore({
      tahunAnggaran: year,
      bulanTahun: `Februari ${year}`,
      ...(initialYearMeta || {})
    });

    const fyRef = doc(db, 'schools', schoolDocId, 'fiscalYears', year);
    const existingFy = await getDoc(fyRef);
    if (!existingFy.exists()) {
      await setDoc(
        fyRef,
        sanitizeForFirestore({
          year,
          metadata: cleanMeta,
          monthlyStore: {},
          activeMonthIndex: 2,
          createdAt: new Date().toISOString(),
          lastUpdated: serverTimestamp()
        }),
        { merge: true }
      );
    }

    const schoolPatch: Record<string, any> = {};
    if (updatedAvailableYears && updatedAvailableYears.length > 0) {
      schoolPatch.availableYears = normalizeYearList(updatedAvailableYears, year);
    }
    if (legacyYear && isValidFiscalYear(legacyYear)) {
      schoolPatch.legacyYear = legacyYear;
    }
    if (Object.keys(schoolPatch).length > 0) {
      await upsertSchoolFields(schoolDocId, schoolPatch);
    }

    return true;
  } catch (err) {
    console.warn('Gagal membuat dokumen tahun anggaran baru di Firestore:', err);
    return false;
  }
}

export async function saveYearMetadataToFirestore(
  schoolDocId: string,
  fiscalYear: string,
  yearMeta: YearScopedMetadata,
  onStatusChange?: (status: CloudSyncStatus) => void
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId) || !isValidFiscalYear(fiscalYear)) {
    return false;
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  const hashKey = makeSyncKey(schoolDocId, 'yearMetadata', fiscalYear);
  const currentHash = computeSyncHash(yearMeta);
  if (lastSavedHashes.get(hashKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) onStatusChange('synced');
    return true;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const cleanMeta = sanitizeForFirestore({
      ...yearMeta,
      tahunAnggaran: fiscalYear
    });
    await upsertFiscalYearFields(schoolDocId, fiscalYear, { metadata: cleanMeta });
    lastSavedHashes.set(hashKey, currentHash);
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) onStatusChange('synced');
    return true;
  } catch (err: any) {
    handleSchoolWriteError(err, onStatusChange);
    return false;
  }
}

export function debounceSaveYearMetadata(
  schoolDocId: string,
  fiscalYear: string,
  yearMeta: YearScopedMetadata,
  onStatusChange?: (status: CloudSyncStatus) => void,
  delay: number = 1000
): boolean {
  if (!isValidSchoolId(schoolDocId) || !isValidFiscalYear(fiscalYear)) {
    return false;
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const hashKey = makeSyncKey(schoolDocId, 'yearMetadata', fiscalYear);
  const currentHash = computeSyncHash(yearMeta);
  if (lastSavedHashes.get(hashKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) onStatusChange('synced');
    return true;
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = hashKey;
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      await saveYearMetadataToFirestore(schoolDocId, fiscalYear, yearMeta, onStatusChange);
    } catch {
      // handled
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, delay);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export function debounceSaveChangedMonthsToYearFirestore(
  schoolDocId: string,
  fiscalYear: string,
  monthlyStore: Record<number, MonthlyArchive | null>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  delay: number = 1200
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveChangedMonthsToYearFirestore', schoolDocId);
  }
  if (!isValidFiscalYear(fiscalYear)) {
    return debounceSaveChangedMonthsToFirestore(schoolDocId, monthlyStore, onStatusChange, delay);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const changedMonths: Array<{ month: number; hash: string; value: MonthlyArchive | null }> = [];
  for (let m = 1; m <= 12; m++) {
    const val = monthlyStore[m] ?? null;
    const hash = computeSyncHash(val);
    if (lastSavedHashes.get(makeSyncKey(schoolDocId, `month:${m}`, fiscalYear)) !== hash) {
      changedMonths.push({ month: m, hash, value: val });
    }
  }

  if (changedMonths.length === 0) {
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) onStatusChange('synced');
    return true;
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = makeSyncKey(schoolDocId, 'monthlyStore', fiscalYear);
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      const docRef = doc(db, 'schools', schoolDocId, 'fiscalYears', fiscalYear);
      const args: any[] = [];
      const fallbackMonthly: Record<string, any> = {};

      for (const item of changedMonths) {
        const cleanVal = item.value ? sanitizeForFirestore(item.value) : null;
        args.push(new FieldPath('monthlyStore', String(item.month)), cleanVal);
        fallbackMonthly[String(item.month)] = cleanVal;
      }
      args.push('year', fiscalYear, 'lastUpdated', serverTimestamp());

      try {
        await (updateDoc as any)(docRef, ...args);
      } catch (err: any) {
        if (isDocNotFoundError(err)) {
          await setDoc(
            docRef,
            sanitizeForFirestore({
              year: fiscalYear,
              monthlyStore: fallbackMonthly,
              createdAt: new Date().toISOString(),
              lastUpdated: serverTimestamp()
            }),
            { merge: true }
          );
        } else {
          throw err;
        }
      }

      for (const item of changedMonths) {
        lastSavedHashes.set(makeSyncKey(schoolDocId, `month:${item.month}`, fiscalYear), item.hash);
      }
      if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) onStatusChange('synced');
    } catch (err: any) {
      handleSchoolWriteError(err, onStatusChange);
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, delay);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export function debounceSaveYearActiveMonthIndex(
  schoolDocId: string,
  fiscalYear: string,
  activeMonthIndex: number,
  delay: number = 1200
): boolean {
  if (!isValidSchoolId(schoolDocId) || !isValidFiscalYear(fiscalYear)) return false;
  if (isQuotaExceededGlobal) return false;

  const hashKey = makeSyncKey(schoolDocId, 'activeMonthIndex', fiscalYear);
  const currentHash = computeSyncHash(activeMonthIndex);
  if (lastSavedHashes.get(hashKey) === currentHash) return true;

  const pendingKey = hashKey;
  const existing = pendingSaves.get(pendingKey);
  if (existing) clearTimeout(existing.timer);

  const flush = async () => {
    try {
      await upsertFiscalYearFields(schoolDocId, fiscalYear, { activeMonthIndex });
      lastSavedHashes.set(hashKey, currentHash);
    } catch {
      // ignore non-critical month index write error
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, delay);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

/**
 * Menyimpan SATU field spesifik pada dokumen schools/{schoolDocId} secara debounced + granular
 */
export function debounceSaveSchoolField<
  K extends 'metadata' | 'students' | 'eskulList' | 'availableYears' | 'legacyYear' | 'defaultYear'
>(
  schoolDocId: string,
  field: K,
  value: SchoolCloudData[K],
  onStatusChange?: (status: CloudSyncStatus) => void,
  delay: number = 1000
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveSchoolField', schoolDocId);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const hashKey = `${schoolDocId}:${field}`;
  const currentHash = computeSyncHash(value);
  if (lastSavedHashes.get(hashKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    return true;
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = `${schoolDocId}:${field}`;
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      const cleanVal = sanitizeForFirestore(value);
      await upsertSchoolFields(schoolDocId, { [field]: cleanVal });
      lastSavedHashes.set(hashKey, currentHash);
      if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    } catch (err: any) {
      handleSchoolWriteError(err, onStatusChange);
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, delay);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    timer,
    flush
  });

  return true;
}

/**
 * Legacy fallback: Menyimpan bulan pada monthlyStore di dokumen root schools/{schoolDocId}
 */
export function debounceSaveChangedMonthsToFirestore(
  schoolDocId: string,
  monthlyStore: Record<number, MonthlyArchive | null>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  delay: number = 1200
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveChangedMonthsToFirestore', schoolDocId);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const changedMonths: Array<{ month: number; hash: string; value: MonthlyArchive | null }> = [];
  for (let m = 1; m <= 12; m++) {
    const val = monthlyStore[m] ?? null;
    const hash = computeSyncHash(val);
    if (lastSavedHashes.get(`${schoolDocId}:month:${m}`) !== hash) {
      changedMonths.push({ month: m, hash, value: val });
    }
  }

  if (changedMonths.length === 0) {
    if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    return true;
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = `${schoolDocId}:monthlyStore`;
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      const docRef = doc(db, 'schools', schoolDocId);
      const args: any[] = [];
      const fallbackMonthly: Record<string, any> = {};

      for (const item of changedMonths) {
        const cleanVal = item.value ? sanitizeForFirestore(item.value) : null;
        args.push(new FieldPath('monthlyStore', String(item.month)), cleanVal);
        fallbackMonthly[String(item.month)] = cleanVal;
      }
      args.push('lastUpdated', serverTimestamp());

      try {
        await (updateDoc as any)(docRef, ...args);
      } catch (err: any) {
        if (isDocNotFoundError(err)) {
          await setDoc(
            docRef,
            sanitizeForFirestore({
              id: schoolDocId,
              monthlyStore: fallbackMonthly,
              lastUpdated: serverTimestamp()
            }),
            { merge: true }
          );
        } else {
          throw err;
        }
      }

      for (const item of changedMonths) {
        lastSavedHashes.set(`${schoolDocId}:month:${item.month}`, item.hash);
      }
      if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    } catch (err: any) {
      handleSchoolWriteError(err, onStatusChange);
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, delay);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    timer,
    flush
  });

  return true;
}

export function debounceSaveToFirestore(
  schoolDocId: string,
  data: Partial<SchoolCloudData>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveToFirestore', schoolDocId);
  }

  let ok = true;
  if (data.metadata !== undefined) {
    if (isValidFiscalYear(fiscalYear)) {
      const sharedMeta = extractSharedSchoolMetadata(data.metadata);
      const yearMeta = extractYearScopedMetadata(data.metadata);
      if (Object.keys(sharedMeta).length > 0) {
        ok = debounceSaveSchoolField(schoolDocId, 'metadata', sharedMeta, onStatusChange) && ok;
      }
      if (Object.keys(yearMeta).length > 0) {
        ok = debounceSaveYearMetadata(schoolDocId, fiscalYear, yearMeta, onStatusChange) && ok;
      }
    } else {
      ok = debounceSaveSchoolField(schoolDocId, 'metadata', data.metadata, onStatusChange) && ok;
    }
  }
  if (data.students !== undefined) {
    ok = debounceSaveSchoolField(schoolDocId, 'students', data.students, onStatusChange) && ok;
  }
  if (data.eskulList !== undefined) {
    ok = debounceSaveSchoolField(schoolDocId, 'eskulList', data.eskulList, onStatusChange) && ok;
  }
  if (data.teachers !== undefined) {
    ok = debounceSaveTeachersToFirestore(schoolDocId, data.teachers, onStatusChange) && ok;
  }
  if (data.monthlyStore !== undefined) {
    ok = isValidFiscalYear(fiscalYear)
      ? debounceSaveChangedMonthsToYearFirestore(schoolDocId, fiscalYear, data.monthlyStore, onStatusChange) && ok
      : debounceSaveChangedMonthsToFirestore(schoolDocId, data.monthlyStore, onStatusChange) && ok;
  }
  return ok;
}

// Mengambil data lengkap sekolah dari Firestore sekali jalan
export async function fetchSchoolDataFromCloud(schoolDocId: string): Promise<SchoolCloudData | null> {
  if (!isValidSchoolId(schoolDocId)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  try {
    const docRef = doc(db, 'schools', schoolDocId);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data() as SchoolCloudData;
      legacyYearCache.set(schoolDocId, inferLegacyYearFromSchoolData(data));
      return data;
    }
    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore fetch dilewati karena izin akses dokumen:', err.message);
    } else if (isOfflineError(err)) {
      console.warn('Firestore offline saat membaca data sekolah:', err?.message || err);
    } else {
      console.error('Error membaca data dari Cloud Firestore:', err);
    }
    return null;
  }
}

// ==========================================
// LOGISTIK (ATK / ALKEB) YEAR-AWARE SYNC
// ==========================================

export async function saveLogistikMonthToFirestore(
  schoolDocId: string,
  monthIndex: number,
  monthData: MonthLogistikData,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string,
  force: boolean = false
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveLogistikMonthToFirestore', schoolDocId);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const hashKey = makeSyncKey(schoolDocId, `logistik_m${monthIndex}`, fiscalYear);
  const currentHash = computeLogistikMonthHash(monthData);
  if (!force && lastSavedHashes.get(hashKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) {
      onStatusChange('synced');
    }
    return true;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const logistikDocRef = getModuleDocRef(schoolDocId, 'logistik', fiscalYear);
    const cleanMonth = sanitizeForFirestore(monthData);
    const baseMeta = isValidFiscalYear(fiscalYear)
      ? { id: schoolDocId, year: fiscalYear }
      : { id: schoolDocId };
    await upsertMapEntry(logistikDocRef, baseMeta, 'months', String(monthIndex), cleanMonth, false);
    lastSavedHashes.set(hashKey, currentHash);
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) {
      onStatusChange('synced');
    }
    return true;
  } catch (err: any) {
    if (isQuotaError(err)) {
      isQuotaExceededGlobal = true;
      if (onStatusChange) onStatusChange('quota_exceeded');
    } else if (err?.code === 'permission-denied') {
      console.warn('Firestore logistik sync dilewati karena permission rules');
      if (onStatusChange) onStatusChange('offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore logistik sync ditunda (mode offline/timeout):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal sinkronisasi data logistik ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export function debounceSaveLogistikMonthToFirestore(
  schoolDocId: string,
  monthIndex: number,
  monthData: MonthLogistikData,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveLogistikMonthToFirestore', schoolDocId);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const pendingKey = makeSyncKey(schoolDocId, `logistik_m${monthIndex}`, fiscalYear);
  const currentHash = computeLogistikMonthHash(monthData);
  const existingPending = pendingSaves.get(pendingKey);

  // Lewati write jika data identik dengan yang terakhir tersinkron & tidak ada antrean tertunda
  if (!existingPending && lastSavedHashes.get(pendingKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) {
      onStatusChange('synced');
    }
    return true;
  }

  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    pendingSaves.delete(pendingKey);
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');

  const flush = async () => {
    try {
      await saveLogistikMonthToFirestore(schoolDocId, monthIndex, monthData, onStatusChange, fiscalYear);
    } catch {
      // Handled inside saveLogistikMonthToFirestore
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, 450);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export async function saveLogistikToFirestore(
  schoolDocId: string,
  logistikStore: Record<number, MonthLogistikData>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveLogistikToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const logistikDocRef = getModuleDocRef(schoolDocId, 'logistik', fiscalYear);
    const cleanLogistik = sanitizeForFirestore({
      id: schoolDocId,
      ...(isValidFiscalYear(fiscalYear) ? { year: fiscalYear } : {}),
      months: logistikStore,
      updatedAt: new Date().toISOString(),
      lastUpdated: serverTimestamp()
    });
    await setDoc(logistikDocRef, cleanLogistik, { merge: true });

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore logistik sync dilewati karena permission rules');
      if (onStatusChange) onStatusChange('offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore logistik sync ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal sinkronisasi data logistik ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export function subscribeToLogistikData(
  schoolDocId: string,
  onUpdate: (months: Record<number, MonthLogistikData>) => void,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = getModuleDocRef(schoolDocId, 'logistik', fiscalYear);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.months) {
          const months = data.months as Record<number, MonthLogistikData>;
          Object.entries(months).forEach(([mKey, mVal]) => {
            const num = Number(mKey);
            if (Number.isFinite(num) && mVal && !hasPendingSaveChannel(schoolDocId, `logistik_m${num}`, fiscalYear)) {
              markLogistikMonthSynced(schoolDocId, num, mVal, fiscalYear);
            }
          });
          onUpdate(months);
        }
        if (onStatusChange && !hasPendingSaves(schoolDocId, fiscalYear)) {
          onStatusChange('synced');
        }
      }
    },
    (error) => {
      if (isQuotaError(error)) {
        isQuotaExceededGlobal = true;
        if (onStatusChange) onStatusChange('quota_exceeded');
      } else if (isOfflineError(error)) {
        console.warn('Realtime logistik listener offline:', error.message);
        if (onStatusChange) onStatusChange('offline');
      } else {
        console.warn('Realtime logistik listener error:', error);
        if (onStatusChange) onStatusChange('error');
      }
    }
  );
}

export function debounceSaveLogistikToFirestore(
  schoolDocId: string,
  logistikStore: Record<number, MonthLogistikData>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveLogistikToFirestore', schoolDocId);
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = makeSyncKey(schoolDocId, 'logistik', fiscalYear);
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      await saveLogistikToFirestore(schoolDocId, logistikStore, onStatusChange, fiscalYear);
    } catch {
      // Handled inside saveLogistikToFirestore
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, 1000);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export async function fetchLogistikFromFirestore(
  schoolDocId: string,
  fiscalYear?: string
): Promise<Record<number, MonthLogistikData> | null> {
  if (!isValidSchoolId(schoolDocId)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  const markFetchedMonths = (months: Record<number, MonthLogistikData>) => {
    Object.entries(months).forEach(([mKey, mVal]) => {
      const num = Number(mKey);
      if (Number.isFinite(num) && mVal) {
        markLogistikMonthSynced(schoolDocId, num, mVal, fiscalYear);
      }
    });
    return months;
  };

  try {
    // 1. Baca dari subkoleksi tahun anggaran bila fiscalYear valid
    if (isValidFiscalYear(fiscalYear)) {
      const yearLogistikRef = getModuleDocRef(schoolDocId, 'logistik', fiscalYear);
      const yearSnap = await withFirestoreTimeout(getDoc(yearLogistikRef), 8000, 'fetchLogistik');
      if (yearSnap.exists()) {
        const data = yearSnap.data();
        if (data && data.months) {
          return markFetchedMonths(data.months as Record<number, MonthLogistikData>);
        }
      }

      const legacyYear = await withFirestoreTimeout(resolveLegacyYear(schoolDocId), 6000, 'resolveLegacyYear');
      if (fiscalYear !== legacyYear) {
        return null;
      }
    }

    // 2. Fallback dokumen lama hanya untuk tahun legacy
    const logistikDocRef = doc(db, 'logistik_data', schoolDocId);
    const snap = await withFirestoreTimeout(getDoc(logistikDocRef), 8000, 'fetchLegacyLogistik');
    if (snap.exists()) {
      const data = snap.data();
      if (data && data.months) {
        return markFetchedMonths(data.months as Record<number, MonthLogistikData>);
      }
    }

    const schoolDocRef = doc(db, 'schools', schoolDocId);
    const schoolSnap = await withFirestoreTimeout(getDoc(schoolDocRef), 8000, 'fetchSchoolLogistik');
    if (schoolSnap.exists()) {
      const schoolData = schoolSnap.data() as SchoolCloudData;
      if (schoolData && schoolData.logistikStore) {
        return markFetchedMonths(schoolData.logistikStore);
      }
    }

    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore logistik fetch dilewati karena permission rules atau mode offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore logistik fetch ditunda (mode offline/timeout):', err?.message || err);
    } else {
      console.error('Error mengambil data logistik dari Firestore:', err);
    }
    return null;
  }
}

// ==========================================
// KOMBEL LPJ YEAR-AWARE SYNC
// ==========================================

export async function saveKombelRecordToFirestore(
  schoolDocId: string,
  recordKey: string,
  record: any,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveKombelRecordToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const kombelDocRef = getModuleDocRef(schoolDocId, 'kombel', fiscalYear);
    const cleanRec = sanitizeForFirestore(record);
    const baseMeta = isValidFiscalYear(fiscalYear)
      ? { id: schoolDocId, year: fiscalYear }
      : { id: schoolDocId };
    await upsertMapEntry(kombelDocRef, baseMeta, 'records', recordKey, cleanRec, false);
    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    console.error('Gagal menyimpan Kombel ke Firestore:', err);
    if (onStatusChange) onStatusChange('error');
    return false;
  }
}

export async function saveKombelToFirestore(
  schoolDocId: string,
  kombelStore: Record<string, any>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveKombelToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const kombelDocRef = getModuleDocRef(schoolDocId, 'kombel', fiscalYear);
    const cleanKombel = sanitizeForFirestore({
      id: schoolDocId,
      ...(isValidFiscalYear(fiscalYear) ? { year: fiscalYear } : {}),
      records: kombelStore,
      updatedAt: new Date().toISOString(),
      lastUpdated: serverTimestamp()
    });
    await setDoc(kombelDocRef, cleanKombel, { merge: true });

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    console.error('Gagal menyimpan Kombel ke Firestore:', err);
    if (onStatusChange) onStatusChange('error');
    return false;
  }
}

export async function fetchKombelFromFirestore(
  schoolDocId: string,
  fiscalYear?: string
): Promise<Record<string, any> | null> {
  if (!isValidSchoolId(schoolDocId)) return null;
  if (typeof navigator !== 'undefined' && !navigator.onLine) return null;
  try {
    if (isValidFiscalYear(fiscalYear)) {
      const yearKombelRef = getModuleDocRef(schoolDocId, 'kombel', fiscalYear);
      const yearSnap = await getDoc(yearKombelRef);
      if (yearSnap.exists() && yearSnap.data()?.records) {
        return yearSnap.data().records;
      }

      const legacyYear = await resolveLegacyYear(schoolDocId);
      if (fiscalYear !== legacyYear) {
        return null;
      }
    }

    const kombelDocRef = doc(db, 'kombel_data', schoolDocId);
    const snap = await getDoc(kombelDocRef);
    if (snap.exists() && snap.data()?.records) {
      return snap.data().records;
    }
    const schoolDocRef = doc(db, 'schools', schoolDocId);
    const sSnap = await getDoc(schoolDocRef);
    if (sSnap.exists() && (sSnap.data() as any)?.kombelStore) {
      return (sSnap.data() as any).kombelStore;
    }
    return null;
  } catch (err) {
    console.warn('Gagal membaca data Kombel dari Firestore:', err);
    return null;
  }
}

export function subscribeToKombelData(
  schoolDocId: string,
  onUpdate: (records: Record<string, any>) => void,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = getModuleDocRef(schoolDocId, 'kombel', fiscalYear);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.records) {
          onUpdate(data.records as Record<string, any>);
        }
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isQuotaError(error)) {
        isQuotaExceededGlobal = true;
        if (onStatusChange) onStatusChange('quota_exceeded');
      } else if (isOfflineError(error)) {
        console.warn('Realtime listener kombel offline:', error.message);
        if (onStatusChange) onStatusChange('offline');
      } else {
        console.warn('Realtime listener kombel error:', error);
        if (onStatusChange) onStatusChange('error');
      }
    }
  );
}

// Langganan pembaruan realtime dokumen sekolah utama (master & shared metadata)
export function subscribeToSchoolCloudData(
  schoolDocId: string,
  onUpdate: (data: SchoolCloudData) => void,
  onStatusChange?: (status: CloudSyncStatus) => void
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = doc(db, 'schools', schoolDocId);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        onUpdate(snap.data() as SchoolCloudData);
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isQuotaError(error)) {
        isQuotaExceededGlobal = true;
        if (onStatusChange) onStatusChange('quota_exceeded');
      } else if (isOfflineError(error)) {
        console.warn('Realtime listener Firestore offline:', error.message);
        if (onStatusChange) onStatusChange('offline');
      } else {
        console.warn('Realtime listener error:', error);
        if (onStatusChange) onStatusChange('error');
      }
    }
  );
}

// ==========================================
// MASTER GURU / GTK FIREBASE SYNC (LINTAS TAHUN)
// ==========================================

export async function saveTeachersToFirestore(
  schoolDocId: string,
  teachers: MasterGuru[],
  onStatusChange?: (status: CloudSyncStatus) => void
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveTeachersToFirestore', schoolDocId);
  }
  const hashKey = `${schoolDocId}:teachers`;
  const currentHash = computeSyncHash(teachers || []);
  if (lastSavedHashes.get(hashKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    return true;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');

  try {
    const cleanTeachers = sanitizeForFirestore(teachers || []);

    const teachersDocRef = doc(db, 'teachers_data', schoolDocId);
    await setDoc(
      teachersDocRef,
      {
        id: schoolDocId,
        teachers: cleanTeachers,
        updatedAt: new Date().toISOString(),
        lastUpdated: serverTimestamp()
      },
      { merge: true }
    );

    await upsertSchoolFields(schoolDocId, { teachers: cleanTeachers });

    lastSavedHashes.set(hashKey, currentHash);
    if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore teachers sync dilewati karena permission rules');
      if (onStatusChange) onStatusChange('offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore teachers sync ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal sinkronisasi data guru ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export function debounceSaveTeachersToFirestore(
  schoolDocId: string,
  teachers: MasterGuru[],
  onStatusChange?: (status: CloudSyncStatus) => void
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveTeachersToFirestore', schoolDocId);
  }

  const hashKey = `${schoolDocId}:teachers`;
  const currentHash = computeSyncHash(teachers || []);
  if (lastSavedHashes.get(hashKey) === currentHash) {
    if (onStatusChange && !hasPendingSaves(schoolDocId)) onStatusChange('synced');
    return true;
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = `${schoolDocId}:teachers`;
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      await saveTeachersToFirestore(schoolDocId, teachers, onStatusChange);
    } catch {
      // Handled inside saveTeachersToFirestore
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, 800);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    timer,
    flush
  });

  return true;
}

export async function fetchTeachersFromFirestore(
  schoolDocId: string
): Promise<MasterGuru[] | null> {
  if (!isValidSchoolId(schoolDocId)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  try {
    const teachersDocRef = doc(db, 'teachers_data', schoolDocId);
    const snap = await getDoc(teachersDocRef);
    if (snap.exists()) {
      const data = snap.data();
      if (data && Array.isArray(data.teachers)) {
        return data.teachers as MasterGuru[];
      }
    }

    const schoolDocRef = doc(db, 'schools', schoolDocId);
    const schoolSnap = await getDoc(schoolDocRef);
    if (schoolSnap.exists()) {
      const schoolData = schoolSnap.data() as SchoolCloudData;
      if (schoolData && Array.isArray(schoolData.teachers)) {
        return schoolData.teachers;
      }
    }

    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore teachers fetch dilewati karena permission rules');
    } else if (isOfflineError(err)) {
      console.warn('Firestore teachers fetch ditunda (mode offline):', err?.message || err);
    } else {
      console.error('Error membaca data guru dari Firestore:', err);
    }
    return null;
  }
}

export function subscribeToTeachersData(
  schoolDocId: string,
  onUpdate: (teachers: MasterGuru[]) => void,
  onStatusChange?: (status: CloudSyncStatus) => void
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = doc(db, 'teachers_data', schoolDocId);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data && Array.isArray(data.teachers)) {
          onUpdate(data.teachers as MasterGuru[]);
        }
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isOfflineError(error)) {
        console.warn('Realtime teachers listener offline:', error.message);
      } else {
        console.warn('Realtime teachers listener error:', error);
      }
      if (onStatusChange) onStatusChange('offline');
    }
  );
}

// ==========================================
// PERBAIKAN SAPRAS LPJ YEAR-AWARE SYNC
// ==========================================

export async function savePerbaikanMonthToFirestore(
  schoolDocId: string,
  monthIndex: number,
  monthData: MonthPerbaikanData | null,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('savePerbaikanMonthToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const perbaikanDocRef = getModuleDocRef(schoolDocId, 'perbaikan', fiscalYear);
    const cleanMonth = monthData ? sanitizeForFirestore(monthData) : null;
    const baseMeta = isValidFiscalYear(fiscalYear)
      ? { id: schoolDocId, year: fiscalYear }
      : { id: schoolDocId };
    await upsertMapEntry(
      perbaikanDocRef,
      baseMeta,
      'months',
      String(monthIndex),
      cleanMonth,
      monthData === null
    );
    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore perbaikan sync dilewati karena permission rules');
      if (onStatusChange) onStatusChange('offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore perbaikan sync ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal sinkronisasi data perbaikan ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export function debounceSavePerbaikanMonthToFirestore(
  schoolDocId: string,
  monthIndex: number,
  monthData: MonthPerbaikanData | null,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSavePerbaikanMonthToFirestore', schoolDocId);
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = makeSyncKey(schoolDocId, `perbaikan_m${monthIndex}`, fiscalYear);
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      await savePerbaikanMonthToFirestore(schoolDocId, monthIndex, monthData, onStatusChange, fiscalYear);
    } catch {
      // Handled inside savePerbaikanMonthToFirestore
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, 1000);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export async function savePerbaikanToFirestore(
  schoolDocId: string,
  perbaikanStore: Record<number, MonthPerbaikanData>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('savePerbaikanToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');
  try {
    const perbaikanDocRef = getModuleDocRef(schoolDocId, 'perbaikan', fiscalYear);
    const cleanPerbaikan = sanitizeForFirestore({
      id: schoolDocId,
      ...(isValidFiscalYear(fiscalYear) ? { year: fiscalYear } : {}),
      months: perbaikanStore,
      updatedAt: new Date().toISOString(),
      lastUpdated: serverTimestamp()
    });
    await setDoc(perbaikanDocRef, cleanPerbaikan, { merge: true });

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore perbaikan sync dilewati karena permission rules');
      if (onStatusChange) onStatusChange('offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore perbaikan sync ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal sinkronisasi data perbaikan ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export function debounceSavePerbaikanToFirestore(
  schoolDocId: string,
  perbaikanStore: Record<number, MonthPerbaikanData>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSavePerbaikanToFirestore', schoolDocId);
  }

  if (onStatusChange) onStatusChange('syncing');

  const pendingKey = makeSyncKey(schoolDocId, 'perbaikan', fiscalYear);
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  const flush = async () => {
    try {
      await savePerbaikanToFirestore(schoolDocId, perbaikanStore, onStatusChange, fiscalYear);
    } catch {
      // Handled inside savePerbaikanToFirestore
    }
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, 1000);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export async function fetchPerbaikanFromFirestore(
  schoolDocId: string,
  fiscalYear?: string
): Promise<Record<number, MonthPerbaikanData> | null> {
  if (!isValidSchoolId(schoolDocId)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  try {
    if (isValidFiscalYear(fiscalYear)) {
      const yearPerbaikanRef = getModuleDocRef(schoolDocId, 'perbaikan', fiscalYear);
      const yearSnap = await getDoc(yearPerbaikanRef);
      if (yearSnap.exists()) {
        const data = yearSnap.data();
        if (data && data.months) {
          return data.months as Record<number, MonthPerbaikanData>;
        }
      }

      const legacyYear = await resolveLegacyYear(schoolDocId);
      if (fiscalYear !== legacyYear) {
        return null;
      }
    }

    const perbaikanDocRef = doc(db, 'perbaikan_data', schoolDocId);
    const snap = await getDoc(perbaikanDocRef);
    if (snap.exists()) {
      const data = snap.data();
      if (data && data.months) {
        return data.months as Record<number, MonthPerbaikanData>;
      }
    }

    const schoolDocRef = doc(db, 'schools', schoolDocId);
    const schoolSnap = await getDoc(schoolDocRef);
    if (schoolSnap.exists()) {
      const schoolData = schoolSnap.data() as SchoolCloudData;
      if (schoolData && schoolData.perbaikanStore) {
        return schoolData.perbaikanStore;
      }
    }

    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore perbaikan fetch dilewati karena permission rules atau offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore perbaikan fetch ditunda (mode offline):', err?.message || err);
    } else {
      console.error('Error mengambil data perbaikan dari Firestore:', err);
    }
    return null;
  }
}

export function subscribeToPerbaikanData(
  schoolDocId: string,
  onUpdate: (data: Record<number, MonthPerbaikanData>) => void,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = getModuleDocRef(schoolDocId, 'perbaikan', fiscalYear);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.months) {
          onUpdate(data.months as Record<number, MonthPerbaikanData>);
        }
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isOfflineError(error)) {
        console.warn('Realtime perbaikan listener offline:', error.message);
      } else {
        console.warn('Realtime perbaikan listener error:', error);
      }
      if (onStatusChange) onStatusChange('offline');
    }
  );
}

// ==========================================
// ESKUL LPJ, HONOR & PRESENSI YEAR-AWARE SYNC
// ==========================================

export async function saveEskulRecordToFirestore(
  schoolDocId: string,
  recordKey: string,
  record: MonthEskulRecord,
  masterSiswaEskul?: Record<string, EskulAnggota[]>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveEskulRecordToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  try {
    if (onStatusChange) onStatusChange('syncing');
    const eskulDocRef = getModuleDocRef(schoolDocId, 'eskul', fiscalYear);
    const cleanRecord = sanitizeForFirestore(record);
    const baseMeta = isValidFiscalYear(fiscalYear)
      ? { id: schoolDocId, year: fiscalYear }
      : { id: schoolDocId };
    await upsertMapEntry(eskulDocRef, baseMeta, 'records', recordKey, cleanRecord, false);

    if (masterSiswaEskul) {
      const cleanMaster = sanitizeForFirestore(masterSiswaEskul);
      await setDoc(
        eskulDocRef,
        {
          masterSiswaEskul: cleanMaster,
          updatedAt: new Date().toISOString(),
          lastServerSync: serverTimestamp()
        },
        { merge: true }
      );
    }

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore eskul save dilewati karena permission rules atau offline');
      if (onStatusChange) onStatusChange('synced');
    } else if (isOfflineError(err)) {
      console.warn('Firestore eskul save ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Error menyimpan data eskul ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export async function saveEskulMasterSiswaToFirestore(
  schoolDocId: string,
  masterSiswaEskul: Record<string, EskulAnggota[]>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveEskulMasterSiswaToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  try {
    if (onStatusChange) onStatusChange('syncing');
    const eskulDocRef = getModuleDocRef(schoolDocId, 'eskul', fiscalYear);
    const cleanMaster = sanitizeForFirestore(masterSiswaEskul || {});
    await setDoc(
      eskulDocRef,
      {
        id: schoolDocId,
        ...(isValidFiscalYear(fiscalYear) ? { year: fiscalYear } : {}),
        masterSiswaEskul: cleanMaster,
        updatedAt: new Date().toISOString(),
        lastServerSync: serverTimestamp()
      },
      { merge: true }
    );
    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    console.warn('Gagal menyimpan master siswa eskul:', err);
    if (onStatusChange) onStatusChange('error');
    return false;
  }
}

export async function saveEskulToFirestore(
  schoolDocId: string,
  records: Record<string, MonthEskulRecord>,
  masterSiswaEskul?: Record<string, EskulAnggota[]>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveEskulToFirestore', schoolDocId);
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  try {
    if (onStatusChange) onStatusChange('syncing');

    const cleanRecords = sanitizeForFirestore(records || {});
    const cleanMasterSiswa = sanitizeForFirestore(masterSiswaEskul || {});

    const eskulPayload = {
      id: schoolDocId,
      ...(isValidFiscalYear(fiscalYear) ? { year: fiscalYear } : {}),
      records: cleanRecords,
      masterSiswaEskul: cleanMasterSiswa,
      updatedAt: new Date().toISOString(),
      lastServerSync: serverTimestamp()
    };

    const eskulDocRef = getModuleDocRef(schoolDocId, 'eskul', fiscalYear);
    await setDoc(eskulDocRef, eskulPayload, { merge: true });

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore eskul save dilewati karena permission rules atau offline');
      if (onStatusChange) onStatusChange('synced');
    } else if (isOfflineError(err)) {
      console.warn('Firestore eskul save ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Error menyimpan data eskul ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export function debounceSaveEskulToFirestore(
  schoolDocId: string,
  records: Record<string, MonthEskulRecord>,
  masterSiswaEskul?: Record<string, EskulAnggota[]>,
  onStatusChange?: (status: CloudSyncStatus) => void,
  delay: number = 1000,
  fiscalYear?: string
): boolean {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('debounceSaveEskulToFirestore', schoolDocId);
  }

  const pendingKey = makeSyncKey(schoolDocId, 'eskul', fiscalYear);
  const existingPending = pendingSaves.get(pendingKey);
  if (existingPending) {
    clearTimeout(existingPending.timer);
  }

  if (onStatusChange) {
    onStatusChange('syncing');
  }

  const flush = async () => {
    await saveEskulToFirestore(schoolDocId, records, masterSiswaEskul, onStatusChange, fiscalYear);
  };

  const timer = setTimeout(async () => {
    pendingSaves.delete(pendingKey);
    await flush();
  }, delay);

  pendingSaves.set(pendingKey, {
    schoolId: schoolDocId,
    fiscalYear,
    timer,
    flush
  });

  return true;
}

export async function fetchEskulFromFirestore(
  schoolDocId: string,
  fiscalYear?: string
): Promise<{
  records: Record<string, MonthEskulRecord>;
  masterSiswaEskul?: Record<string, EskulAnggota[]>;
} | null> {
  if (!isValidSchoolId(schoolDocId)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  try {
    if (isValidFiscalYear(fiscalYear)) {
      const yearEskulRef = getModuleDocRef(schoolDocId, 'eskul', fiscalYear);
      const yearSnap = await getDoc(yearEskulRef);
      if (yearSnap.exists()) {
        const data = yearSnap.data();
        if (data && (data.records || data.masterSiswaEskul)) {
          return {
            records: (data.records || {}) as Record<string, MonthEskulRecord>,
            masterSiswaEskul: (data.masterSiswaEskul || {}) as Record<string, EskulAnggota[]>
          };
        }
      }

      const legacyYear = await resolveLegacyYear(schoolDocId);
      if (fiscalYear !== legacyYear) {
        return null;
      }
    }

    const eskulDocRef = doc(db, 'eskul_data', schoolDocId);
    const snap = await getDoc(eskulDocRef);
    if (snap.exists()) {
      const data = snap.data();
      if (data && data.records) {
        return {
          records: data.records as Record<string, MonthEskulRecord>,
          masterSiswaEskul: (data.masterSiswaEskul || {}) as Record<string, EskulAnggota[]>
        };
      }
    }

    const schoolDocRef = doc(db, 'schools', schoolDocId);
    const schoolSnap = await getDoc(schoolDocRef);
    if (schoolSnap.exists()) {
      const schoolData = schoolSnap.data() as SchoolCloudData;
      if (schoolData && schoolData.eskulStore) {
        return {
          records: schoolData.eskulStore,
          masterSiswaEskul: schoolData.masterSiswaEskul || {}
        };
      }
    }

    return null;
  } catch (err: any) {
    if (err?.code === 'permission-denied') {
      console.warn('Firestore eskul fetch dilewati karena permission rules atau offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore eskul fetch ditunda (mode offline):', err?.message || err);
    } else {
      console.error('Error mengambil data eskul dari Firestore:', err);
    }
    return null;
  }
}

export function subscribeToEskulData(
  schoolDocId: string,
  onUpdate: (payload: {
    records: Record<string, MonthEskulRecord>;
    masterSiswaEskul?: Record<string, EskulAnggota[]>;
  }) => void,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = getModuleDocRef(schoolDocId, 'eskul', fiscalYear);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data && (data.records || data.masterSiswaEskul)) {
          onUpdate({
            records: (data.records || {}) as Record<string, MonthEskulRecord>,
            masterSiswaEskul: (data.masterSiswaEskul || {}) as Record<string, EskulAnggota[]>
          });
        }
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isOfflineError(error)) {
        console.warn('Realtime eskul listener offline:', error.message);
      } else {
        console.warn('Realtime eskul listener error:', error);
      }
      if (onStatusChange) onStatusChange('offline');
    }
  );
}

// ==========================================
// SCHOOL METADATA & UNIFIED MASTER DATA SYNC
// ==========================================

export async function saveSchoolMetadataToFirestore(
  schoolDocId: string,
  metadata: SchoolMetadata,
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveSchoolMetadataToFirestore', schoolDocId);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  const sharedMeta = extractSharedSchoolMetadata(metadata);
  const yearMeta = extractYearScopedMetadata(metadata);

  const metaHash = JSON.stringify(isValidFiscalYear(fiscalYear) ? sharedMeta : metadata);
  const metaKey = `${schoolDocId}_meta`;
  const sharedUnchanged = lastSavedHashes.get(metaKey) === metaHash;

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');

  try {
    if (!sharedUnchanged) {
      const docRef = doc(db, 'schools', schoolDocId);
      const cleanMeta = sanitizeForFirestore({
        metadata: isValidFiscalYear(fiscalYear) ? sharedMeta : metadata,
        lastUpdated: serverTimestamp()
      });
      await setDoc(docRef, cleanMeta, { merge: true });
      lastSavedHashes.set(metaKey, metaHash);
    }

    if (isValidFiscalYear(fiscalYear) && Object.keys(yearMeta).length > 0) {
      await saveYearMetadataToFirestore(schoolDocId, fiscalYear, yearMeta, onStatusChange);
    }

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (isQuotaError(err)) {
      isQuotaExceededGlobal = true;
      console.warn('Quota harian Firestore terlampaui saat menyimpan metadata sekolah.');
      if (onStatusChange) onStatusChange('quota_exceeded');
    } else if (isOfflineError(err)) {
      console.warn('Simpan metadata sekolah ditunda (offline):', err.message);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal menyimpan data sekolah ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}

export async function fetchSchoolMetadataFromFirestore(
  schoolDocId: string
): Promise<SchoolMetadata | null> {
  if (!isValidSchoolId(schoolDocId)) {
    return null;
  }
  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    return null;
  }

  try {
    const docRef = doc(db, 'schools', schoolDocId);
    const snap = await getDoc(docRef);
    if (snap.exists()) {
      const data = snap.data();
      if (data && data.metadata) {
        lastSavedHashes.set(`${schoolDocId}_meta`, JSON.stringify(data.metadata));
        return data.metadata as SchoolMetadata;
      }
    }
    return null;
  } catch (err: any) {
    if (isQuotaError(err)) {
      isQuotaExceededGlobal = true;
    } else if (isOfflineError(err)) {
      console.warn('Fetch metadata sekolah offline:', err.message);
    } else {
      console.error('Error mengambil metadata sekolah dari Firestore:', err);
    }
    return null;
  }
}

export function subscribeToSchoolMetadata(
  schoolDocId: string,
  onUpdate: (metadata: SchoolMetadata) => void,
  onStatusChange?: (status: CloudSyncStatus) => void
) {
  if (!isValidSchoolId(schoolDocId)) {
    return () => {};
  }
  const docRef = doc(db, 'schools', schoolDocId);
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.metadata.hasPendingWrites) return;
      if (snap.exists()) {
        const data = snap.data();
        if (data && data.metadata) {
          markSchoolFieldSynced(schoolDocId, 'metadata', data.metadata);
          lastSavedHashes.set(`${schoolDocId}_meta`, JSON.stringify(data.metadata));
          onUpdate(data.metadata as SchoolMetadata);
        }
        if (onStatusChange) onStatusChange('synced');
      }
    },
    (error) => {
      if (isQuotaError(error)) {
        isQuotaExceededGlobal = true;
        if (onStatusChange) onStatusChange('quota_exceeded');
      } else if (isOfflineError(error)) {
        console.warn('Realtime listener metadata sekolah offline:', error.message);
        if (onStatusChange) onStatusChange('offline');
      } else {
        console.warn('Realtime listener metadata sekolah error:', error);
        if (onStatusChange) onStatusChange('error');
      }
    }
  );
}

export async function saveAllMasterDataToFirestore(
  schoolDocId: string,
  payload: {
    metadata?: Partial<SchoolMetadata>;
    teachers?: MasterGuru[];
    students?: MasterSiswa[];
    eskulList?: MasterEskul[];
  },
  onStatusChange?: (status: CloudSyncStatus) => void,
  fiscalYear?: string
): Promise<boolean> {
  if (!isValidSchoolId(schoolDocId)) {
    return rejectInvalidSchoolId('saveAllMasterDataToFirestore', schoolDocId);
  }
  if (isQuotaExceededGlobal) {
    if (onStatusChange) onStatusChange('quota_exceeded');
    return false;
  }

  if (typeof navigator !== 'undefined' && !navigator.onLine) {
    if (onStatusChange) onStatusChange('offline');
    return false;
  }

  if (onStatusChange) onStatusChange('syncing');

  try {
    const updateObj: Record<string, any> = {
      lastUpdated: serverTimestamp()
    };

    if (payload.metadata) {
      updateObj.metadata = sanitizeForFirestore(
        isValidFiscalYear(fiscalYear)
          ? extractSharedSchoolMetadata(payload.metadata)
          : payload.metadata
      );
    }
    if (payload.teachers) {
      updateObj.teachers = sanitizeForFirestore(payload.teachers);
    }
    if (payload.students) {
      updateObj.students = sanitizeForFirestore(payload.students);
    }
    if (payload.eskulList) {
      updateObj.eskulList = sanitizeForFirestore(payload.eskulList);
    }

    const schoolDocRef = doc(db, 'schools', schoolDocId);
    await setDoc(schoolDocRef, updateObj, { merge: true });

    if (payload.metadata) {
      markSchoolFieldSynced(
        schoolDocId,
        'metadata',
        isValidFiscalYear(fiscalYear) ? extractSharedSchoolMetadata(payload.metadata) : payload.metadata
      );
      if (isValidFiscalYear(fiscalYear)) {
        const yearMeta = extractYearScopedMetadata(payload.metadata);
        if (Object.keys(yearMeta).length > 0) {
          await saveYearMetadataToFirestore(schoolDocId, fiscalYear, yearMeta, onStatusChange);
        }
      }
    }
    if (payload.teachers) {
      markSchoolFieldSynced(schoolDocId, 'teachers', payload.teachers);
    }
    if (payload.students) {
      markSchoolFieldSynced(schoolDocId, 'students', payload.students);
    }
    if (payload.eskulList) {
      markSchoolFieldSynced(schoolDocId, 'eskulList', payload.eskulList);
    }

    if (payload.teachers && payload.teachers.length > 0) {
      const teachersDocRef = doc(db, 'teachers_data', schoolDocId);
      await setDoc(
        teachersDocRef,
        {
          id: schoolDocId,
          teachers: sanitizeForFirestore(payload.teachers),
          updatedAt: new Date().toISOString(),
          lastUpdated: serverTimestamp()
        },
        { merge: true }
      );
    }

    if (payload.students && payload.students.length > 0) {
      const studentsDocRef = doc(db, 'students_data', schoolDocId);
      await setDoc(
        studentsDocRef,
        {
          id: schoolDocId,
          students: sanitizeForFirestore(payload.students),
          updatedAt: new Date().toISOString(),
          lastUpdated: serverTimestamp()
        },
        { merge: true }
      );
    }

    if (onStatusChange) onStatusChange('synced');
    return true;
  } catch (err: any) {
    if (isQuotaError(err)) {
      isQuotaExceededGlobal = true;
      if (onStatusChange) onStatusChange('quota_exceeded');
    } else if (err?.code === 'permission-denied') {
      console.warn('Firestore master sync dilewati karena permission rules');
      if (onStatusChange) onStatusChange('offline');
    } else if (isOfflineError(err)) {
      console.warn('Firestore master sync ditunda (mode offline):', err?.message || err);
      if (onStatusChange) onStatusChange('offline');
    } else {
      console.error('Gagal sinkronisasi data master ke Firestore:', err);
      if (onStatusChange) onStatusChange('error');
    }
    return false;
  }
}
