import { useState, useEffect, useRef } from 'react';
import { Header } from './components/Header';
import { Sidebar, ActiveTab } from './components/Sidebar';
import { DashboardView } from './components/DashboardView';
import { TransactionTable } from './components/TransactionTable';
import { FileUploadSection } from './components/FileUploadSection';
import { KwitansiManager } from './components/KwitansiManager';
import { SpjManager, SpjSubTab } from './components/spj/SpjManager';
import { MasterDataManager } from './components/master/MasterDataManager';
import { ErrorBoundary } from './components/ErrorBoundary';
import { JsonViewerModal } from './components/JsonViewerModal';
import { UploadModal } from './components/UploadModal';
import { TwelveMonthGrid } from './components/TwelveMonthGrid';
import { initialSchoolMaster } from './data/masterData';
import {
  TransaksiBKU,
  SchoolMetadata,
  YearScopedMetadata,
  MasterGuru,
  MasterSiswa,
  MasterEskul,
  MonthlyArchive,
  RKASItem,
  SchoolRole,
  SchoolSummary,
  BkuTaxSummary
} from './types';
import {
  MONTH_NAMES_ID,
  detectMonthYearFromData,
  createMonthlyArchive
} from './utils/monthArchiveUtils';
import { ensureTransactionsClassification } from './utils/klasifikasiSpjHelper';
import { AlertCircle, CheckCircle2, Loader2, LogOut, RefreshCw, ShieldAlert } from 'lucide-react';
import { testFirestoreConnection, initAuth, connectGoogleDrive, logoutGoogle } from './lib/firebase';
import { User } from 'firebase/auth';
import { SchoolContext } from './context/SchoolContext';
import { AddFiscalYearModal } from './components/school/FiscalYearSwitcher';
import {
  DEFAULT_FISCAL_YEAR,
  extractSharedSchoolMetadata,
  extractYearScopedMetadata,
  extractYearString,
  getActiveFiscalYearLS,
  getSchoolAvailableYearsLS,
  mergeSchoolAndYearMetadata,
  migrateSchoolLocalStorageToYear,
  normalizeYearList,
  readLS,
  writeLS,
  removeLS,
  hasSchoolLocalCache,
  clearAllBospStorage,
  setActiveFiscalYearLS,
  setSchoolAvailableYearsLS
} from './lib/schoolStorage';
import {
  removeSchoolFromMyList,
  renameSchoolInRegistry,
  subscribeMyMembership,
  syncMySchoolRoleInRegistry
} from './lib/schoolRegistry';
import {
  findSchoolDatabaseFile,
  getDriveDatabaseFilename,
  loadSchoolDataFromDrive,
  saveSchoolDataToDrive,
  triggerDebouncedDriveSave,
  isExistingDriveUser,
  setSavedDriveConnected,
  clearSavedDriveConnection,
  DriveRealtimeStatus,
  GoogleDriveFileInfo,
  SchoolDatabasePayload
} from './lib/googleDriveSync';
import {
  CloudSyncStatus,
  FiscalYearCloudData,
  SchoolCloudData,
  computeSyncHash,
  createFiscalYearInCloud,
  debounceSaveToFirestore,
  debounceSaveSchoolField,
  debounceSaveChangedMonthsToYearFirestore,
  debounceSaveTeachersToFirestore,
  debounceSaveYearActiveMonthIndex,
  debounceSaveYearMetadata,
  fetchAvailableFiscalYearsFromCloud,
  fetchFiscalYearDataFromCloud,
  fetchTeachersFromFirestore,
  flushPendingSaves,
  hasPendingSaves,
  hasPendingSaveChannel,
  inferLegacyYearFromSchoolData,
  markMonthSynced,
  markSchoolFieldSynced,
  subscribeToFiscalYearCloudData,
  subscribeToSchoolCloudData,
  subscribeToTeachersData
} from './lib/firebaseSync';

export interface ExternalSchoolRename {
  schoolId: string;
  namaSekolah: string;
  npsn: string;
  version: number;
}

export interface SchoolWorkspaceProps {
  schoolId: string;
  role: SchoolRole;
  user: User;
  onSwitchSchool: (schoolId: string) => void;
  schools: SchoolSummary[];
  onOpenAddSchool: () => void;
  onOpenJoinByCode: () => void;
  onOpenManageSchools: () => void;
  canCreateSchool?: boolean;
  isSuperAdmin?: boolean;
  onOpenUserManagement?: () => void;
  externalRename?: ExternalSchoolRename | null;
}

const EMPTY_MONTHLY_STORE: Record<number, MonthlyArchive | null> = {
  1: null, 2: null, 3: null, 4: null, 5: null, 6: null,
  7: null, 8: null, 9: null, 10: null, 11: null, 12: null
};

const sanitizeTeachers = (list: any[]): MasterGuru[] => {
  return (list || []).map((t) => {
    const { tugasTambahan, golongan, noHp, noRekening, bank, ...rest } = t;
    return rest as MasterGuru;
  });
};

export function SchoolWorkspace(props: SchoolWorkspaceProps) {
  const {
    schoolId,
    role: initialRole,
    user,
    onSwitchSchool,
    schools,
    onOpenAddSchool,
    onOpenJoinByCode,
    onOpenManageSchools,
    canCreateSchool = true,
    isSuperAdmin = false,
    onOpenUserManagement,
    externalRename
  } = props;
  const [liveRole, setLiveRole] = useState<SchoolRole>(initialRole);
  const [isMembershipRevoked, setIsMembershipRevoked] = useState<boolean>(false);
  const [isRemovingRevokedEntry, setIsRemovingRevokedEntry] = useState<boolean>(false);
  const role = liveRole;
  const readOnly = role === 'viewer' || isMembershipRevoked;
  const activeSummary = schools.find((s) => s.schoolId === schoolId);

  const defaultMetadata: SchoolMetadata = {
    ...initialSchoolMaster,
    namaSekolah: activeSummary?.namaSekolah || '',
    npsn: activeSummary?.npsn || ''
  };

  // Migrasi cache lokal lama ke namespace tahun anggaran sebelum membaca state awal
  const [initialMigratedYear] = useState<string>(() => migrateSchoolLocalStorageToYear(schoolId));
  const [activeYear, setActiveYear] = useState<string>(() => getActiveFiscalYearLS(schoolId, initialMigratedYear));
  const [availableYears, setAvailableYears] = useState<string[]>(() =>
    getSchoolAvailableYearsLS(schoolId, getActiveFiscalYearLS(schoolId, initialMigratedYear))
  );
  const [legacyYear, setLegacyYear] = useState<string>(initialMigratedYear);

  // 12-Month Store: Maps month index (1 to 12) to MonthlyArchive (per schoolId + activeYear)
  const [monthlyStore, setMonthlyStore] = useState<Record<number, MonthlyArchive | null>>(() => {
    const saved = readLS<Record<number, MonthlyArchive | null> | null>(schoolId, '12months_archive_v3', null, activeYear);
    if (saved && typeof saved === 'object') {
      return { ...EMPTY_MONTHLY_STORE, ...saved };
    }
    return { ...EMPTY_MONTHLY_STORE };
  });

  // Active Month Index (1 = Januari ... 12 = Desember)
  const [activeMonthIndex, setActiveMonthIndex] = useState<number>(() => {
    const saved = readLS<number>(schoolId, 'active_month_index', 2, activeYear);
    return typeof saved === 'number' && saved >= 1 && saved <= 12 ? saved : 2;
  });

  const [data, setData] = useState<TransaksiBKU[]>(() => {
    const savedStore = readLS<Record<number, MonthlyArchive | null> | null>(schoolId, '12months_archive_v3', null, activeYear);
    const savedMonth = readLS<number>(schoolId, 'active_month_index', 2, activeYear);
    const monthNum = typeof savedMonth === 'number' && savedMonth >= 1 && savedMonth <= 12 ? savedMonth : 2;
    if (savedStore && savedStore[monthNum]?.data && Array.isArray(savedStore[monthNum]?.data)) {
      return ensureTransactionsClassification(savedStore[monthNum]!.data);
    }
    const saved = readLS<TransaksiBKU[]>(schoolId, 'bku_transactions', [], activeYear);
    return Array.isArray(saved) ? ensureTransactionsClassification(saved) : [];
  });

  const [metadata, setMetadata] = useState<SchoolMetadata>(() => {
    const sharedSaved = readLS<Partial<SchoolMetadata> | null>(schoolId, 'school_metadata', null);
    const yearSaved = readLS<YearScopedMetadata | null>(schoolId, 'year_metadata', null, activeYear);
    return mergeSchoolAndYearMetadata(defaultMetadata, sharedSaved, yearSaved, activeYear);
  });

  const [teachers, setTeachers] = useState<MasterGuru[]>(() => {
    const saved = readLS<MasterGuru[]>(schoolId, 'master_teachers', []);
    return Array.isArray(saved) ? sanitizeTeachers(saved) : [];
  });

  const [students, setStudents] = useState<MasterSiswa[]>(() => {
    const saved = readLS<MasterSiswa[]>(schoolId, 'master_students', []);
    return Array.isArray(saved) ? saved : [];
  });

  const [eskulList, setEskulList] = useState<MasterEskul[]>(() => {
    const saved = readLS<MasterEskul[]>(schoolId, 'master_eskul', []);
    return Array.isArray(saved) ? saved : [];
  });

  // Narrow focus defaults: Pengolah BKU & RKAS and LPJ ALKEB & ATK
  const [activeTab, setActiveTab] = useState<ActiveTab>('processor');
  const [activeSpjSubTab, setActiveSpjSubTab] = useState<SpjSubTab>('lpj-alkeb-atk');
  const [selectedSpjEskulId, setSelectedSpjEskulId] = useState<string | undefined>(undefined);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  const [expandedRows, setExpandedRows] = useState<Record<number, boolean>>({});
  const [isCopied, setIsCopied] = useState(false);
  const [isJsonModalOpen, setIsJsonModalOpen] = useState(false);
  const [isUploadModalOpen, setIsUploadModalOpen] = useState(false);
  const [isAddYearModalOpen, setIsAddYearModalOpen] = useState(false);

  // Cloud Database Synchronization State (Firebase Firestore)
  const [syncStatus, setSyncStatus] = useState<CloudSyncStatus>('idle');
  const [lastSyncedTime, setLastSyncedTime] = useState<Date | null>(null);
  const [isInitialCloudLoaded, setIsInitialCloudLoaded] = useState(false);

  // Tahap 3: Safe switch confirmation & shared-computer safe logout modal states
  const [pendingSwitchTargetId, setPendingSwitchTargetId] = useState<string | null>(null);
  const [pendingSwitchYear, setPendingSwitchYear] = useState<string | null>(null);
  const [isFlushingSwitch, setIsFlushingSwitch] = useState(false);
  const [isLogoutModalOpen, setIsLogoutModalOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);

  // Track last known registry namaSekolah & npsn so we don't trigger redundant registry updates
  const lastRegistryIdentityRef = useRef<{ namaSekolah: string; npsn: string }>({
    namaSekolah: (activeSummary?.namaSekolah || metadata.namaSekolah || '').trim(),
    npsn: (activeSummary?.npsn || metadata.npsn || '').trim()
  });

  // Live refs agar realtime onSnapshot listener dapat membandingkan perubahan tanpa stale closure
  const activeYearRef = useRef<string>(activeYear);
  const legacyYearRef = useRef<string>(legacyYear);
  const availableYearsRef = useRef<string[]>(availableYears);
  const activeMonthIndexRef = useRef<number>(activeMonthIndex);
  const metadataRef = useRef<SchoolMetadata>(metadata);
  const teachersRef = useRef<MasterGuru[]>(teachers);
  const studentsRef = useRef<MasterSiswa[]>(students);
  const eskulListRef = useRef<MasterEskul[]>(eskulList);
  const monthlyStoreRef = useRef<Record<number, MonthlyArchive | null>>(monthlyStore);

  useEffect(() => {
    activeYearRef.current = activeYear;
  }, [activeYear]);
  useEffect(() => {
    legacyYearRef.current = legacyYear;
  }, [legacyYear]);
  useEffect(() => {
    availableYearsRef.current = availableYears;
  }, [availableYears]);
  useEffect(() => {
    activeMonthIndexRef.current = activeMonthIndex;
  }, [activeMonthIndex]);
  useEffect(() => {
    metadataRef.current = metadata;
  }, [metadata]);
  useEffect(() => {
    teachersRef.current = teachers;
  }, [teachers]);
  useEffect(() => {
    studentsRef.current = students;
  }, [students]);
  useEffect(() => {
    eskulListRef.current = eskulList;
  }, [eskulList]);
  useEffect(() => {
    monthlyStoreRef.current = monthlyStore;
  }, [monthlyStore]);

  // Opsi 3: Google Drive Pribadi Sekolah Synchronization State
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [accessToken, setAccessToken] = useState<string | null>(null);
  const [isDriveSyncing, setIsDriveSyncing] = useState<boolean>(false);
  const [driveRealtimeStatus, setDriveRealtimeStatus] = useState<DriveRealtimeStatus>('idle');
  const [lastDriveSync, setLastDriveSync] = useState<Date | null>(null);
  const [driveFile, setDriveFile] = useState<GoogleDriveFileInfo | null>(null);
  const [isExistingUser, setIsExistingUser] = useState<boolean>(() => isExistingDriveUser());
  const [isDriveReconnecting, setIsDriveReconnecting] = useState<boolean>(false);
  const isInitialDriveLoadComplete = useRef<boolean>(false);

  const activeDisplayName = (metadata.namaSekolah || activeSummary?.namaSekolah || 'Sekolah').trim();

  // Indikator anti-salah-sekolah pada tab browser
  useEffect(() => {
    document.title = `${activeDisplayName} (TA ${activeYear}) - LPJ Revitalisasi`;
  }, [activeDisplayName, activeYear]);

  // Terima pembaruan nama/NPSN apabila sekolah aktif diubah lewat ManageSchoolsModal
  useEffect(() => {
    if (!externalRename || externalRename.schoolId !== schoolId) return;
    lastRegistryIdentityRef.current = {
      namaSekolah: externalRename.namaSekolah,
      npsn: externalRename.npsn
    };
    setMetadata((prev) => ({
      ...prev,
      namaSekolah: externalRename.namaSekolah,
      npsn: externalRename.npsn
    }));
  }, [externalRename, schoolId]);

  // Berlangganan status keanggotaan aktif (role live + deteksi pencabutan akses oleh Owner)
  useEffect(() => {
    setLiveRole(initialRole);
    setIsMembershipRevoked(false);
    const unsub = subscribeMyMembership(
      schoolId,
      user.uid,
      (member) => {
        if (!member) {
          setIsMembershipRevoked(true);
          return;
        }
        setIsMembershipRevoked(false);
        setLiveRole(member.role);
        if (member.role !== initialRole) {
          void syncMySchoolRoleInRegistry(user.uid, schoolId, member.role).catch(() => {});
        }
      },
      (err) => {
        console.warn('Gagal memantau keanggotaan sekolah aktif:', err);
      }
    );
    return () => unsub();
  }, [schoolId, user.uid, initialRole]);

  // Flush pending debounced Firestore saves for this school on unmount
  useEffect(() => {
    return () => {
      if (!readOnly) {
        void flushPendingSaves(schoolId);
      }
    };
  }, [schoolId, readOnly]);

  // Inisialisasi Auth State Google Drive & Auto-Connect untuk Pengguna Lama (hanya untuk sekolah + tahun aktif)
  useEffect(() => {
    let isMounted = true;
    const legacyNpsn = (activeSummary?.npsn || metadataRef.current.npsn || '').trim();

    const unsubscribe = initAuth(
      async (driveUser, token) => {
        if (!isMounted) return;
        setCurrentUser(driveUser);
        setAccessToken(token);
        setIsExistingUser(true);
        setIsDriveReconnecting(false);

        // Cari file database sekolah + tahun anggaran di Google Drive
        try {
          setIsDriveSyncing(true);
          setDriveRealtimeStatus('syncing');
          const found = await findSchoolDatabaseFile(
            token,
            schoolId,
            legacyNpsn,
            activeYear,
            legacyYearRef.current
          );
          if (!isMounted) return;
          if (found) {
            setDriveFile(found);
            setSavedDriveConnected(driveUser, found.id, schoolId, activeYear);
            if (!isInitialDriveLoadComplete.current) {
              const remoteData = await loadSchoolDataFromDrive(token, found.id);
              if (!isMounted) return;
              const yearMatches = !remoteData?.fiscalYear || remoteData.fiscalYear === activeYear;
              if (remoteData && (!remoteData.schoolId || remoteData.schoolId === schoolId) && yearMatches) {
                if (remoteData.metadata) {
                  setMetadata((prev) =>
                    mergeSchoolAndYearMetadata(
                      prev,
                      extractSharedSchoolMetadata(remoteData.metadata),
                      extractYearScopedMetadata(remoteData.metadata),
                      activeYear
                    )
                  );
                }
                if (Array.isArray(remoteData.teachers)) setTeachers(sanitizeTeachers(remoteData.teachers));
                if (Array.isArray(remoteData.students)) setStudents(remoteData.students);
                if (Array.isArray(remoteData.eskulList)) setEskulList(remoteData.eskulList);
                if (remoteData.monthlyStore && typeof remoteData.monthlyStore === 'object') {
                  const nextStore = { ...EMPTY_MONTHLY_STORE, ...remoteData.monthlyStore };
                  setMonthlyStore(nextStore);
                  const targetM = remoteData.activeMonthIndex || activeMonthIndexRef.current;
                  const currentMonthArchive = nextStore[targetM];
                  if (currentMonthArchive && currentMonthArchive.data) {
                    setData(ensureTransactionsClassification(currentMonthArchive.data));
                  }
                }
                if (remoteData.activeMonthIndex !== undefined) setActiveMonthIndex(remoteData.activeMonthIndex);
                setLastDriveSync(new Date(found.modifiedTime || Date.now()));
                setDriveRealtimeStatus('synced');
              }
            }
          }
        } catch (err: any) {
          console.warn('Auto fetch Google Drive error:', err);
        } finally {
          if (isMounted) {
            setIsDriveSyncing(false);
          }
          isInitialDriveLoadComplete.current = true;
        }
      },
      () => {
        if (!isMounted) return;
        setCurrentUser(null);
        setAccessToken(null);
        setDriveFile(null);
        setIsDriveReconnecting(false);
        setDriveRealtimeStatus('idle');
      },
      () => {
        if (!isMounted) return;
        setIsDriveReconnecting(true);
      }
    );
    return () => {
      isMounted = false;
      if (unsubscribe) unsubscribe();
    };
  }, [schoolId, activeYear]);

  // Realtime Autosave ke Google Drive Sekolah + Tahun Anggaran aktif setiap kali data berubah
  useEffect(() => {
    if (!currentUser || !accessToken || !isInitialDriveLoadComplete.current || !isInitialCloudLoaded || readOnly) {
      return;
    }

    const payload: SchoolDatabasePayload = {
      version: '1.0',
      app: 'SPJ & BKU BOSP',
      schoolId,
      fiscalYear: activeYear,
      npsn: metadata.npsn || 'default',
      namaSekolah: metadata.namaSekolah || 'Sekolah',
      lastUpdated: new Date().toISOString(),
      metadata,
      teachers,
      students,
      eskulList,
      monthlyStore,
      activeMonthIndex
    };

    setIsDriveSyncing(true);
    setDriveRealtimeStatus('syncing');

    triggerDebouncedDriveSave(
      accessToken,
      payload,
      driveFile?.id,
      (status, file) => {
        setDriveRealtimeStatus(status);
        if (file) {
          setDriveFile(file);
          setLastDriveSync(new Date());
        }
        if (status === 'synced') {
          setIsDriveSyncing(false);
        } else if (status === 'unauthorized') {
          setIsDriveSyncing(false);
          setAccessToken(null);
        } else if (status === 'error') {
          setIsDriveSyncing(false);
        }
      },
      1500
    );
  }, [
    data,
    teachers,
    students,
    eskulList,
    monthlyStore,
    metadata,
    activeMonthIndex,
    currentUser,
    accessToken,
    driveFile?.id,
    schoolId,
    activeYear,
    isInitialCloudLoaded,
    readOnly
  ]);

  // Handler Login Akun Google Drive Sekolah (Pengguna baru atau re-koneksi manual)
  const handleDriveLogin = async () => {
    setIsDriveSyncing(true);
    setDriveRealtimeStatus('syncing');
    try {
      const res = await connectGoogleDrive();
      if (res) {
        setCurrentUser(res.user);
        setAccessToken(res.accessToken);
        setIsExistingUser(true);
        setIsDriveReconnecting(false);

        const found = await findSchoolDatabaseFile(
          res.accessToken,
          schoolId,
          metadata.npsn || activeSummary?.npsn,
          activeYear,
          legacyYearRef.current
        );
        if (found) {
          setDriveFile(found);
          setSavedDriveConnected(res.user, found.id, schoolId, activeYear);
          const remoteData = await loadSchoolDataFromDrive(res.accessToken, found.id);
          const yearMatches = !remoteData?.fiscalYear || remoteData.fiscalYear === activeYear;
          if (remoteData && (!remoteData.schoolId || remoteData.schoolId === schoolId) && yearMatches) {
            if (remoteData.metadata) {
              setMetadata((prev) =>
                mergeSchoolAndYearMetadata(
                  prev,
                  extractSharedSchoolMetadata(remoteData.metadata),
                  extractYearScopedMetadata(remoteData.metadata),
                  activeYear
                )
              );
            }
            if (Array.isArray(remoteData.teachers)) setTeachers(sanitizeTeachers(remoteData.teachers));
            if (Array.isArray(remoteData.students)) setStudents(remoteData.students);
            if (Array.isArray(remoteData.eskulList)) setEskulList(remoteData.eskulList);
            if (remoteData.monthlyStore && typeof remoteData.monthlyStore === 'object') {
              const nextStore = { ...EMPTY_MONTHLY_STORE, ...remoteData.monthlyStore };
              setMonthlyStore(nextStore);
              const currentMonthArchive = nextStore[remoteData.activeMonthIndex || activeMonthIndex];
              if (currentMonthArchive && currentMonthArchive.data) {
                setData(ensureTransactionsClassification(currentMonthArchive.data));
              }
            }
            if (remoteData.activeMonthIndex !== undefined) setActiveMonthIndex(remoteData.activeMonthIndex);
          }
          setLastDriveSync(new Date());
          setDriveRealtimeStatus('synced');
        } else if (!readOnly) {
          const payload: SchoolDatabasePayload = {
            version: '1.0',
            app: 'SPJ & BKU BOSP',
            schoolId,
            fiscalYear: activeYear,
            npsn: metadata.npsn || 'default',
            namaSekolah: metadata.namaSekolah || 'Sekolah',
            lastUpdated: new Date().toISOString(),
            metadata,
            teachers,
            students,
            eskulList,
            monthlyStore,
            activeMonthIndex
          };
          const created = await saveSchoolDataToDrive(res.accessToken, payload, null, schoolId, activeYear);
          setDriveFile(created);
          setSavedDriveConnected(res.user, created.id, schoolId, activeYear);
          setLastDriveSync(new Date());
          setDriveRealtimeStatus('synced');
        } else {
          setSavedDriveConnected(res.user, null, schoolId, activeYear);
          setDriveRealtimeStatus('idle');
        }
        isInitialDriveLoadComplete.current = true;
      }
    } catch (err) {
      console.error('Login Drive gagal:', err);
      setDriveRealtimeStatus('error');
      throw err;
    } finally {
      setIsDriveSyncing(false);
    }
  };

  // Handler Logout Akun Google
  const handleDriveLogout = async () => {
    await logoutGoogle();
    clearSavedDriveConnection(schoolId, activeYear);
    setCurrentUser(null);
    setAccessToken(null);
    setDriveFile(null);
    setIsExistingUser(false);
    setDriveRealtimeStatus('idle');
    isInitialDriveLoadComplete.current = false;
  };

  // Handler Menyimpan State Saat Ini ke Google Drive Sekolah (Manual fallback)
  const handleSaveToDrive = async () => {
    if (readOnly) {
      throw new Error('Mode lihat saja — akses Viewer tidak dapat menyimpan perubahan ke Google Drive.');
    }
    if (!accessToken) {
      throw new Error('Silakan masuk dengan Akun Google Sekolah terlebih dahulu.');
    }
    setIsDriveSyncing(true);
    setDriveRealtimeStatus('syncing');
    try {
      const payload: SchoolDatabasePayload = {
        version: '1.0',
        app: 'SPJ & BKU BOSP',
        schoolId,
        fiscalYear: activeYear,
        npsn: metadata.npsn || 'default',
        namaSekolah: metadata.namaSekolah || 'Sekolah',
        lastUpdated: new Date().toISOString(),
        metadata,
        teachers,
        students,
        eskulList,
        monthlyStore,
        activeMonthIndex
      };

      const result = await saveSchoolDataToDrive(accessToken, payload, driveFile?.id, schoolId, activeYear);
      setDriveFile(result);
      setSavedDriveConnected(currentUser || {}, result.id, schoolId, activeYear);
      setLastDriveSync(new Date());
      setDriveRealtimeStatus('synced');
    } catch (err: any) {
      console.error('Gagal menyimpan ke Google Drive:', err);
      setDriveRealtimeStatus('error');
      if (err?.message === 'UNAUTHORIZED') {
        await handleDriveLogin();
      }
      throw err;
    } finally {
      setIsDriveSyncing(false);
    }
  };

  // Handler Memuat / Memulihkan Data dari File Database Google Drive Sekolah (Manual fallback)
  const handlePullFromDrive = async () => {
    if (!accessToken) {
      throw new Error('Silakan masuk dengan Akun Google Sekolah terlebih dahulu.');
    }
    setIsDriveSyncing(true);
    setDriveRealtimeStatus('syncing');
    try {
      let targetFile = driveFile;
      if (!targetFile) {
        targetFile = await findSchoolDatabaseFile(
          accessToken,
          schoolId,
          metadata.npsn || activeSummary?.npsn,
          activeYear,
          legacyYearRef.current
        );
      }

      if (!targetFile) {
        const expectedFilename = getDriveDatabaseFilename(schoolId, activeYear);
        throw new Error(`Belum ditemukan file database "${expectedFilename}" di Google Drive akun ini.`);
      }

      const remoteData = await loadSchoolDataFromDrive(accessToken, targetFile.id);
      if (remoteData) {
        if (remoteData.schoolId && remoteData.schoolId !== schoolId) {
          throw new Error('File database Google Drive ini milik sekolah lain dan tidak dapat dimuat ke sekolah aktif.');
        }
        if (remoteData.fiscalYear && remoteData.fiscalYear !== activeYear) {
          throw new Error(`File database Google Drive ini untuk TA ${remoteData.fiscalYear}, bukan TA ${activeYear}.`);
        }
        if (remoteData.metadata) {
          setMetadata((prev) =>
            mergeSchoolAndYearMetadata(
              prev,
              extractSharedSchoolMetadata(remoteData.metadata),
              extractYearScopedMetadata(remoteData.metadata),
              activeYear
            )
          );
        }
        if (Array.isArray(remoteData.teachers)) setTeachers(sanitizeTeachers(remoteData.teachers));
        if (Array.isArray(remoteData.students)) setStudents(remoteData.students);
        if (Array.isArray(remoteData.eskulList)) setEskulList(remoteData.eskulList);
        if (remoteData.monthlyStore && typeof remoteData.monthlyStore === 'object') {
          const nextStore = { ...EMPTY_MONTHLY_STORE, ...remoteData.monthlyStore };
          setMonthlyStore(nextStore);
          const currentMonthArchive = nextStore[remoteData.activeMonthIndex || activeMonthIndex];
          if (currentMonthArchive && currentMonthArchive.data) {
            setData(ensureTransactionsClassification(currentMonthArchive.data));
          }
        }
        if (remoteData.activeMonthIndex !== undefined) setActiveMonthIndex(remoteData.activeMonthIndex);

        setDriveFile(targetFile);
        setSavedDriveConnected(currentUser || {}, targetFile.id, schoolId, activeYear);
        setLastDriveSync(new Date());
        setDriveRealtimeStatus('synced');
      }
    } catch (err: any) {
      console.error('Gagal memuat data dari Google Drive:', err);
      setDriveRealtimeStatus('error');
      throw err;
    } finally {
      setIsDriveSyncing(false);
    }
  };

  // 1. Initial Cloud Boot + Realtime Collaboration Listener (onSnapshot) untuk schoolId + activeYear aktif
  useEffect(() => {
    if (!user) {
      setIsInitialCloudLoaded(false);
      return;
    }

    let isMounted = true;
    let unsubscribeSchool: (() => void) | null = null;
    let unsubscribeTeachers: (() => void) | null = null;
    let unsubscribeFiscalYear: (() => void) | null = null;

    const handleCloudStatus = (st: CloudSyncStatus) => {
      if (!isMounted) return;
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    };

    const applyRemoteTeachers = (incomingTeachers: MasterGuru[]) => {
      if (!isMounted || hasPendingSaveChannel(schoolId, 'teachers')) return;
      const cleanT = sanitizeTeachers(incomingTeachers);
      if (computeSyncHash(cleanT) !== computeSyncHash(teachersRef.current)) {
        markSchoolFieldSynced(schoolId, 'teachers', cleanT);
        teachersRef.current = cleanT;
        setTeachers(cleanT);
      }
    };

    const applySharedSchoolSnapshot = (cloudData: SchoolCloudData, isInitialLoad: boolean) => {
      if (!isMounted || !cloudData) return;

      if (Array.isArray(cloudData.availableYears) && cloudData.availableYears.length > 0) {
        const mergedAvail = normalizeYearList(
          [...cloudData.availableYears, ...availableYearsRef.current, activeYear],
          activeYear
        );
        if (computeSyncHash(mergedAvail) !== computeSyncHash(availableYearsRef.current)) {
          availableYearsRef.current = mergedAvail;
          setAvailableYears(mergedAvail);
          setSchoolAvailableYearsLS(schoolId, mergedAvail);
        }
      }

      if (cloudData.metadata && !hasPendingSaveChannel(schoolId, 'metadata')) {
        const incomingShared = extractSharedSchoolMetadata(cloudData.metadata);
        const currentYearMeta = extractYearScopedMetadata(metadataRef.current);
        const nextMeta = mergeSchoolAndYearMetadata(
          defaultMetadata,
          incomingShared,
          currentYearMeta,
          activeYear
        );
        const loadedName = (nextMeta.namaSekolah || '').trim();
        const loadedNpsn = (nextMeta.npsn || '').trim();
        lastRegistryIdentityRef.current = {
          namaSekolah: loadedName,
          npsn: loadedNpsn
        };
        const currentSharedHash = computeSyncHash(extractSharedSchoolMetadata(metadataRef.current));
        const incomingSharedHash = computeSyncHash(extractSharedSchoolMetadata(nextMeta));
        if (isInitialLoad || incomingSharedHash !== currentSharedHash) {
          markSchoolFieldSynced(schoolId, 'metadata', extractSharedSchoolMetadata(nextMeta));
          metadataRef.current = nextMeta;
          setMetadata(nextMeta);
        }
      }

      if (Array.isArray(cloudData.teachers)) {
        if (isInitialLoad) {
          const cleanT = sanitizeTeachers(cloudData.teachers);
          markSchoolFieldSynced(schoolId, 'teachers', cleanT);
          teachersRef.current = cleanT;
          setTeachers(cleanT);
        } else {
          applyRemoteTeachers(cloudData.teachers);
        }
      }

      if (Array.isArray(cloudData.students) && !hasPendingSaveChannel(schoolId, 'students')) {
        if (isInitialLoad || computeSyncHash(cloudData.students) !== computeSyncHash(studentsRef.current)) {
          markSchoolFieldSynced(schoolId, 'students', cloudData.students);
          studentsRef.current = cloudData.students;
          setStudents(cloudData.students);
        }
      }

      if (Array.isArray(cloudData.eskulList) && !hasPendingSaveChannel(schoolId, 'eskulList')) {
        if (isInitialLoad || computeSyncHash(cloudData.eskulList) !== computeSyncHash(eskulListRef.current)) {
          markSchoolFieldSynced(schoolId, 'eskulList', cloudData.eskulList);
          eskulListRef.current = cloudData.eskulList;
          setEskulList(cloudData.eskulList);
        }
      }
    };

    const applyFiscalYearSnapshot = (yearData: FiscalYearCloudData, isInitialLoad: boolean) => {
      if (!isMounted || !yearData) return;

      if (yearData.metadata && !hasPendingSaveChannel(schoolId, 'yearMetadata', activeYear)) {
        const incomingYearMeta = extractYearScopedMetadata(yearData.metadata as Partial<SchoolMetadata>);
        const currentShared = extractSharedSchoolMetadata(metadataRef.current);
        const nextMeta = mergeSchoolAndYearMetadata(
          defaultMetadata,
          currentShared,
          incomingYearMeta,
          activeYear
        );
        const currentYearHash = computeSyncHash(extractYearScopedMetadata(metadataRef.current));
        const incomingYearHash = computeSyncHash(extractYearScopedMetadata(nextMeta));
        if (isInitialLoad || incomingYearHash !== currentYearHash) {
          markSchoolFieldSynced(schoolId, 'yearMetadata', extractYearScopedMetadata(nextMeta), activeYear);
          metadataRef.current = nextMeta;
          setMetadata(nextMeta);
        }
      }

      if (
        typeof yearData.activeMonthIndex === 'number' &&
        yearData.activeMonthIndex >= 1 &&
        yearData.activeMonthIndex <= 12 &&
        isInitialLoad &&
        !hasPendingSaveChannel(schoolId, 'activeMonthIndex', activeYear)
      ) {
        markSchoolFieldSynced(schoolId, 'activeMonthIndex', yearData.activeMonthIndex, activeYear);
        activeMonthIndexRef.current = yearData.activeMonthIndex;
        setActiveMonthIndex(yearData.activeMonthIndex);
      }

      if (
        yearData.monthlyStore &&
        typeof yearData.monthlyStore === 'object' &&
        !hasPendingSaveChannel(schoolId, 'monthlyStore', activeYear)
      ) {
        const nextStore: Record<number, MonthlyArchive | null> = isInitialLoad
          ? { ...EMPTY_MONTHLY_STORE, ...yearData.monthlyStore }
          : { ...monthlyStoreRef.current };

        let anyMonthChanged = isInitialLoad;
        let activeMonthChanged = false;
        const currentMonth = activeMonthIndexRef.current;

        for (let m = 1; m <= 12; m++) {
          const remoteVal = yearData.monthlyStore[m] ?? null;
          const localVal = monthlyStoreRef.current[m] ?? null;
          if (isInitialLoad || computeSyncHash(remoteVal) !== computeSyncHash(localVal)) {
            markMonthSynced(schoolId, m, remoteVal, activeYear);
            nextStore[m] = remoteVal;
            anyMonthChanged = true;
            if (m === currentMonth) {
              activeMonthChanged = true;
            }
          }
        }

        if (anyMonthChanged) {
          monthlyStoreRef.current = nextStore;
          setMonthlyStore(nextStore);
          if (isInitialLoad || activeMonthChanged) {
            const activeArchive = nextStore[currentMonth];
            if (activeArchive?.data && Array.isArray(activeArchive.data)) {
              setData(ensureTransactionsClassification(activeArchive.data));
            } else if (isInitialLoad || activeMonthChanged) {
              setData([]);
            }
          }
        }
      }
    };

    async function initCloudSync() {
      if (typeof navigator !== 'undefined' && !navigator.onLine) {
        if (isMounted) {
          setSyncStatus('offline');
          setIsInitialCloudLoaded(true);
        }
        return;
      }

      setSyncStatus('syncing');
      const isConnected = await testFirestoreConnection();
      if (!isMounted) return;

      if (!isConnected) {
        setSyncStatus('offline');
        setIsInitialCloudLoaded(true);
        return;
      }

      try {
        const [yearsInfo, fyResult, cloudTeachers] = await Promise.all([
          fetchAvailableFiscalYearsFromCloud(schoolId),
          fetchFiscalYearDataFromCloud(schoolId, activeYear),
          fetchTeachersFromFirestore(schoolId)
        ]);
        if (!isMounted) return;

        const resolvedLegacyYear =
          fyResult?.legacyYear ||
          yearsInfo.legacyYear ||
          inferLegacyYearFromSchoolData(fyResult?.schoolData || yearsInfo.schoolData) ||
          initialMigratedYear;
        legacyYearRef.current = resolvedLegacyYear;
        setLegacyYear(resolvedLegacyYear);

        const mergedAvail = normalizeYearList(
          [
            ...(yearsInfo.availableYears || []),
            ...getSchoolAvailableYearsLS(schoolId, activeYear),
            activeYear
          ],
          activeYear
        );
        availableYearsRef.current = mergedAvail;
        setAvailableYears(mergedAvail);
        setSchoolAvailableYearsLS(schoolId, mergedAvail);

        const rawSchoolData = fyResult?.schoolData || yearsInfo.schoolData || null;
        const mergedSharedCloud: SchoolCloudData | null = rawSchoolData
          ? {
              ...rawSchoolData,
              teachers: Array.isArray(cloudTeachers) ? cloudTeachers : rawSchoolData.teachers
            }
          : Array.isArray(cloudTeachers)
            ? { teachers: cloudTeachers }
            : null;

        const hasSharedCloudData = Boolean(
          mergedSharedCloud &&
            (mergedSharedCloud.teachers ||
              mergedSharedCloud.students ||
              mergedSharedCloud.eskulList ||
              mergedSharedCloud.metadata)
        );

        if (hasSharedCloudData && mergedSharedCloud) {
          applySharedSchoolSnapshot(mergedSharedCloud, true);
        }

        const yearHasCloudMonthly = Boolean(
          fyResult?.yearData?.monthlyStore && Object.keys(fyResult.yearData.monthlyStore).length > 0
        );
        const yearHasCloudMeta = Boolean(
          fyResult?.yearData?.metadata &&
            Object.keys(extractYearScopedMetadata(fyResult.yearData.metadata as Partial<SchoolMetadata>)).length > 0
        );

        if (fyResult && (yearHasCloudMonthly || yearHasCloudMeta)) {
          applyFiscalYearSnapshot(fyResult.yearData, true);
          setSyncStatus('synced');
          setLastSyncedTime(new Date());
        } else if (hasSharedCloudData) {
          setSyncStatus('synced');
          setLastSyncedTime(new Date());
        }

        // Hanya unggah cache lokal tahun aktif ke cloud jika dokumen tahun ini di cloud belum memiliki monthlyStore
        if (
          !readOnly &&
          hasSchoolLocalCache(schoolId, activeYear) &&
          !yearHasCloudMonthly &&
          !fyResult?.isFromLegacy
        ) {
          debounceSaveToFirestore(
            schoolId,
            {
              metadata: metadataRef.current,
              teachers: teachersRef.current,
              students: studentsRef.current,
              eskulList: eskulListRef.current,
              monthlyStore: monthlyStoreRef.current
            },
            handleCloudStatus,
            activeYear
          );
        } else if (!hasSharedCloudData && !yearHasCloudMonthly && !yearHasCloudMeta) {
          setSyncStatus('synced');
        }

        // Pasang listener realtime untuk dokumen sekolah (master lintas-tahun), teachers_data, & subkoleksi fiscalYear aktif
        if (!unsubscribeSchool) {
          unsubscribeSchool = subscribeToSchoolCloudData(
            schoolId,
            (remoteData) => {
              applySharedSchoolSnapshot(remoteData, false);
              if (isMounted) setLastSyncedTime(new Date());
            },
            handleCloudStatus
          );
        }
        if (!unsubscribeTeachers) {
          unsubscribeTeachers = subscribeToTeachersData(
            schoolId,
            (remoteTeachers) => {
              applyRemoteTeachers(remoteTeachers);
              if (isMounted) setLastSyncedTime(new Date());
            },
            handleCloudStatus
          );
        }
        if (!unsubscribeFiscalYear) {
          unsubscribeFiscalYear = subscribeToFiscalYearCloudData(
            schoolId,
            activeYear,
            (remoteYearData) => {
              applyFiscalYearSnapshot(remoteYearData, false);
              if (isMounted) setLastSyncedTime(new Date());
            },
            handleCloudStatus
          );
        }
      } catch (err) {
        console.warn('Initial cloud sync error:', err);
        if (isMounted) setSyncStatus('offline');
      } finally {
        if (isMounted) setIsInitialCloudLoaded(true);
      }
    }

    initCloudSync();

    const handleOnline = () => {
      initCloudSync();
    };
    const handleOffline = () => {
      if (isMounted) setSyncStatus('offline');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);

    return () => {
      isMounted = false;
      if (unsubscribeSchool) unsubscribeSchool();
      if (unsubscribeTeachers) unsubscribeTeachers();
      if (unsubscribeFiscalYear) unsubscribeFiscalYear();
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
    };
  }, [user, schoolId, activeYear, readOnly]);

  // 2. Simpan ke localStorage per sekolah & per tahun anggaran sebagai cache offline cepat
  useEffect(() => {
    writeLS(schoolId, '12months_archive_v3', monthlyStore, activeYear);
  }, [schoolId, activeYear, monthlyStore]);

  useEffect(() => {
    writeLS(schoolId, 'active_month_index', activeMonthIndex, activeYear);
  }, [schoolId, activeYear, activeMonthIndex]);

  useEffect(() => {
    writeLS(schoolId, 'bku_transactions', data, activeYear);
  }, [schoolId, activeYear, data]);

  useEffect(() => {
    writeLS(schoolId, 'school_metadata', extractSharedSchoolMetadata(metadata));
    writeLS(schoolId, 'year_metadata', extractYearScopedMetadata(metadata), activeYear);
  }, [schoolId, activeYear, metadata]);

  useEffect(() => {
    writeLS(schoolId, 'master_teachers', teachers);
  }, [schoolId, teachers]);

  useEffect(() => {
    writeLS(schoolId, 'master_students', students);
  }, [schoolId, students]);

  useEffect(() => {
    writeLS(schoolId, 'master_eskul', eskulList);
  }, [schoolId, eskulList]);

  // 3. Sinkronkan otomatis ke Cloud Firestore secara granular (terpisah antara master sekolah vs data tahun anggaran)
  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    const sharedMeta = extractSharedSchoolMetadata(metadata);
    debounceSaveSchoolField(schoolId, 'metadata', sharedMeta, (st) => {
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    });
    const yearMeta = extractYearScopedMetadata(metadata);
    debounceSaveYearMetadata(schoolId, activeYear, yearMeta, (st) => {
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    });
  }, [metadata, isInitialCloudLoaded, user, schoolId, activeYear, readOnly]);

  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    debounceSaveSchoolField(schoolId, 'students', students, (st) => {
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    });
  }, [students, isInitialCloudLoaded, user, schoolId, readOnly]);

  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    debounceSaveSchoolField(schoolId, 'eskulList', eskulList, (st) => {
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    });
  }, [eskulList, isInitialCloudLoaded, user, schoolId, readOnly]);

  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    debounceSaveTeachersToFirestore(schoolId, teachers, (st) => {
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    });
  }, [teachers, isInitialCloudLoaded, user, schoolId, readOnly]);

  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    debounceSaveChangedMonthsToYearFirestore(schoolId, activeYear, monthlyStore, (st) => {
      setSyncStatus(st);
      if (st === 'synced') setLastSyncedTime(new Date());
    });
  }, [monthlyStore, isInitialCloudLoaded, user, schoolId, activeYear, readOnly]);

  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    debounceSaveYearActiveMonthIndex(schoolId, activeYear, activeMonthIndex);
  }, [activeMonthIndex, isInitialCloudLoaded, user, schoolId, activeYear, readOnly]);

  // 4. Sinkronkan perubahan nama sekolah / NPSN ke ringkasan mySchools (debounce 1.5s)
  useEffect(() => {
    if (!user || !isInitialCloudLoaded || readOnly) return;
    const nextName = (metadata.namaSekolah || '').trim();
    const nextNpsn = (metadata.npsn || '').trim();
    if (!nextName && !nextNpsn) return;

    if (
      nextName === lastRegistryIdentityRef.current.namaSekolah &&
      nextNpsn === lastRegistryIdentityRef.current.npsn
    ) {
      return;
    }

    const timer = setTimeout(async () => {
      try {
        await renameSchoolInRegistry(user.uid, schoolId, {
          namaSekolah: nextName,
          npsn: nextNpsn
        });
        lastRegistryIdentityRef.current = { namaSekolah: nextName, npsn: nextNpsn };
      } catch (err) {
        console.warn('Gagal menyinkronkan nama/NPSN sekolah ke daftar sekolah saya:', err);
      }
    }, 1500);

    return () => clearTimeout(timer);
  }, [metadata.namaSekolah, metadata.npsn, isInitialCloudLoaded, readOnly, user, schoolId]);

  // Manual trigger untuk force sync ke cloud (sesuai schoolId + activeYear)
  const handleForceCloudSync = () => {
    if (!user || readOnly) return;
    setSyncStatus('syncing');
    debounceSaveToFirestore(
      schoolId,
      {
        metadata,
        teachers,
        students,
        eskulList,
        monthlyStore,
        activeMonthIndex
      },
      (st) => {
        setSyncStatus(st);
        if (st === 'synced') setLastSyncedTime(new Date());
      },
      activeYear
    );
  };

  // Handler: Selecting a month from the 12-month calendar cards
  const handleSelectMonthIndex = (monthNum: number) => {
    setActiveMonthIndex(monthNum);
    const archive = monthlyStore[monthNum];
    if (archive && archive.data && archive.data.length > 0) {
      setData(ensureTransactionsClassification(archive.data));
      if (archive.metadata) {
        setMetadata((prev) => ({
          ...prev,
          ...archive.metadata,
          tahunAnggaran: activeYear,
          bulanTahun: archive.bulanTahun
        }));
      } else {
        setMetadata((prev) => ({
          ...prev,
          tahunAnggaran: activeYear,
          bulanTahun: archive.bulanTahun
        }));
      }
    } else {
      setData([]);
      setMetadata((prev) => ({
        ...prev,
        tahunAnggaran: activeYear,
        bulanTahun: `${MONTH_NAMES_ID[monthNum - 1]} ${activeYear}`
      }));
    }
    removeLS(schoolId, 'managed_barang_list', activeYear);
  };

  // Handler: Deleting transactions of a specific month
  const handleDeleteMonthIndex = (monthNum: number) => {
    if (readOnly) return;
    setMonthlyStore((prev) => ({
      ...prev,
      [monthNum]: null
    }));
    if (activeMonthIndex === monthNum) {
      setData([]);
    }
    removeLS(schoolId, 'managed_barang_list', activeYear);
  };

  const toggleRow = (idx: number) => {
    setExpandedRows((prev) => ({
      ...prev,
      [idx]: !prev[idx]
    }));
  };

  const areAllExpanded = data.length > 0 && data.every((_, idx) => !!expandedRows[idx]);

  const handleExpandAll = () => {
    const all: Record<number, boolean> = {};
    data.forEach((_, idx) => {
      all[idx] = true;
    });
    setExpandedRows(all);
  };

  const handleCollapseAll = () => {
    setExpandedRows({});
  };

  const handleToggleExpandAll = () => {
    if (areAllExpanded) {
      handleCollapseAll();
    } else {
      handleExpandAll();
    }
  };

  // Handler: When new BKU & RKAS data is uploaded and extracted
  const handleDataGenerated = (
    newData: TransaksiBKU[],
    newMetadata?: Partial<SchoolMetadata>,
    fileInfo?: { bkuFileName?: string; rkasFileName?: string },
    rkasItems?: RKASItem[],
    taxSummary?: BkuTaxSummary
  ) => {
    if (readOnly) return;
    const classifiedData = ensureTransactionsClassification(newData);
    const detected = detectMonthYearFromData(
      classifiedData,
      newMetadata?.bulanTahun,
      fileInfo?.bkuFileName,
      activeYear
    );
    const targetMonthIndex = detected.monthIndex || activeMonthIndex || 2;
    const newArchive = createMonthlyArchive(
      classifiedData,
      newMetadata || {},
      {
        bkuFileName: fileInfo?.bkuFileName,
        rkasFileName: fileInfo?.rkasFileName,
        rkasItems,
        fallbackYear: activeYear,
        taxSummary
      }
    );

    setMonthlyStore((prev) => ({
      ...prev,
      [targetMonthIndex]: newArchive
    }));

    setActiveMonthIndex(targetMonthIndex);
    setData(classifiedData);

    if (newMetadata) {
      setMetadata((prev) => ({
        ...prev,
        ...newMetadata,
        tahunAnggaran: activeYear,
        bulanTahun: newArchive.bulanTahun
      }));
    } else {
      setMetadata((prev) => ({
        ...prev,
        tahunAnggaran: activeYear,
        bulanTahun: newArchive.bulanTahun
      }));
    }

    removeLS(schoolId, 'managed_barang_list', activeYear);

    const newExpanded: Record<number, boolean> = {};
    newData.slice(0, 5).forEach((_, idx) => {
      newExpanded[idx] = true;
    });
    setExpandedRows(newExpanded);
  };

  const handleUpdateData = (newData: TransaksiBKU[]) => {
    if (readOnly) return;
    setData(newData);
    setMonthlyStore((prev) => {
      const current = prev[activeMonthIndex];
      if (!current) return prev;
      const nextPenerimaan = newData
        .filter((d) => d.tipe_transaksi === 'Pemasukan')
        .reduce((acc, curr) => acc + (curr.total_pemasukan_bku || 0), 0);
      const nextPengeluaran = newData
        .filter((d) => d.tipe_transaksi === 'Pengeluaran')
        .reduce((acc, curr) => {
          const rSum = curr.rincian_barang?.reduce((sub, r) => sub + (r.jumlah_transaksi || 0), 0) || 0;
          return acc + (rSum > 0 ? rSum : (curr.total_pengeluaran_bku || 0));
        }, 0);
      return {
        ...prev,
        [activeMonthIndex]: {
          ...current,
          data: newData,
          transactionCount: newData.length,
          itemCount: newData.reduce((acc, d) => acc + (d.rincian_barang ? d.rincian_barang.length : 0), 0),
          totalPengeluaran: nextPengeluaran,
          totalPenerimaan: nextPenerimaan,
          saldoAkhir: nextPenerimaan - nextPengeluaran
        }
      };
    });
  };

  const handleDeleteAll = () => {
    if (readOnly) return;
    setData([]);
    setMonthlyStore((prev) => ({
      ...prev,
      [activeMonthIndex]: null
    }));
    setExpandedRows({});
    removeLS(schoolId, 'managed_barang_list', activeYear);
  };

  const handleResetDefault = () => {
    if (readOnly) return;
    setData([]);
    setMonthlyStore({ ...EMPTY_MONTHLY_STORE });
    setMetadata((prev) => ({
      ...initialSchoolMaster,
      ...extractSharedSchoolMetadata(prev),
      tahunAnggaran: activeYear,
      bulanTahun: `Februari ${activeYear}`,
      namaSekolah: prev.namaSekolah || activeSummary?.namaSekolah || '',
      npsn: prev.npsn || activeSummary?.npsn || ''
    }));
    removeLS(schoolId, 'managed_barang_list', activeYear);
    removeLS(schoolId, 'bku_transactions', activeYear);
    removeLS(schoolId, 'year_metadata', activeYear);
    setExpandedRows({});
  };

  const handleResetAllMaster = () => {
    if (readOnly) return;
    setMetadata((prev) => ({
      ...initialSchoolMaster,
      tahunAnggaran: activeYear,
      bulanTahun: `Februari ${activeYear}`,
      namaSekolah: prev.namaSekolah || activeSummary?.namaSekolah || '',
      npsn: prev.npsn || activeSummary?.npsn || ''
    }));
    setTeachers([]);
    setStudents([]);
    setEskulList([]);
    removeLS(schoolId, 'school_metadata');
    removeLS(schoolId, 'year_metadata', activeYear);
    removeLS(schoolId, 'master_teachers');
    removeLS(schoolId, 'master_students');
    removeLS(schoolId, 'master_eskul');
    removeLS(schoolId, 'managed_personnel_tags');
    removeLS(schoolId, 'managed_barang_list', activeYear);
    removeLS(schoolId, 'unified_logistik_items');
  };

  const getCleanJsonString = () => {
    const cleanData = data.map(({ tanggal, no_bku, tipe_transaksi, total_pemasukan_bku, total_pengeluaran_bku, rincian_barang }) => ({
      tanggal,
      no_bku,
      tipe_transaksi,
      total_pemasukan_bku,
      total_pengeluaran_bku,
      rincian_barang: rincian_barang.map(({ kode_rekening, uraian_barang, volume, satuan, harga_satuan, jumlah_transaksi }) => ({
        kode_rekening,
        uraian_barang,
        volume,
        satuan,
        harga_satuan,
        jumlah_transaksi
      }))
    }));
    return JSON.stringify(cleanData, null, 2);
  };

  const handleCopyJson = () => {
    const jsonStr = getCleanJsonString();
    navigator.clipboard.writeText(jsonStr);
    setIsCopied(true);
    setTimeout(() => setIsCopied(false), 2500);
  };

  const handleDownloadJson = () => {
    const jsonStr = getCleanJsonString();
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `BKU_RKAS_BOSP_${metadata.npsn || schoolId}_TA${activeYear}.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  const kwitansiCount = data.filter((d) => d.tipe_transaksi === 'Pengeluaran' && d.no_bku !== '-').length;

  const waitForFlushWithTimeout = async (targetFiscalYear?: string) => {
    if (readOnly) return;
    await Promise.race([
      flushPendingSaves(schoolId, targetFiscalYear),
      new Promise<void>((resolve) => setTimeout(resolve, 5000))
    ]);
  };

  const performSwitchFiscalYear = (targetYear: string) => {
    const cleanYear = extractYearString(targetYear, DEFAULT_FISCAL_YEAR);
    setIsInitialCloudLoaded(false);
    isInitialDriveLoadComplete.current = false;
    setDriveFile(null);
    setActiveFiscalYearLS(schoolId, cleanYear);

    const nextStoreRaw = readLS<Record<number, MonthlyArchive | null> | null>(
      schoolId,
      '12months_archive_v3',
      null,
      cleanYear
    );
    const nextStore =
      nextStoreRaw && typeof nextStoreRaw === 'object'
        ? { ...EMPTY_MONTHLY_STORE, ...nextStoreRaw }
        : { ...EMPTY_MONTHLY_STORE };
    const savedMonth = readLS<number>(schoolId, 'active_month_index', 2, cleanYear);
    const nextMonth = typeof savedMonth === 'number' && savedMonth >= 1 && savedMonth <= 12 ? savedMonth : 2;
    let nextData: TransaksiBKU[] = [];
    if (nextStore[nextMonth]?.data && Array.isArray(nextStore[nextMonth]?.data)) {
      nextData = ensureTransactionsClassification(nextStore[nextMonth]!.data);
    } else {
      const savedBku = readLS<TransaksiBKU[]>(schoolId, 'bku_transactions', [], cleanYear);
      if (Array.isArray(savedBku)) {
        nextData = ensureTransactionsClassification(savedBku);
      }
    }

    const sharedMeta = readLS<Partial<SchoolMetadata> | null>(
      schoolId,
      'school_metadata',
      extractSharedSchoolMetadata(metadataRef.current)
    );
    const yearMeta = readLS<YearScopedMetadata | null>(schoolId, 'year_metadata', null, cleanYear);
    const nextMeta = mergeSchoolAndYearMetadata(defaultMetadata, sharedMeta, yearMeta, cleanYear);
    const nextAvail = normalizeYearList([...availableYearsRef.current, cleanYear], cleanYear);

    monthlyStoreRef.current = nextStore;
    activeMonthIndexRef.current = nextMonth;
    metadataRef.current = nextMeta;
    activeYearRef.current = cleanYear;
    availableYearsRef.current = nextAvail;

    setMonthlyStore(nextStore);
    setActiveMonthIndex(nextMonth);
    setData(nextData);
    setMetadata(nextMeta);
    setAvailableYears(nextAvail);
    setSchoolAvailableYearsLS(schoolId, nextAvail);
    setExpandedRows({});
    setActiveYear(cleanYear);
  };

  const handleRequestSelectFiscalYear = (targetYear: string) => {
    if (!targetYear || targetYear === activeYear) return;
    if (!readOnly && (syncStatus !== 'synced' || hasPendingSaves(schoolId, activeYear))) {
      setPendingSwitchYear(targetYear);
      return;
    }
    performSwitchFiscalYear(targetYear);
  };

  const handleConfirmSwitchYear = async () => {
    if (!pendingSwitchYear || isFlushingSwitch) return;
    const targetYear = pendingSwitchYear;
    setIsFlushingSwitch(true);
    try {
      await waitForFlushWithTimeout(activeYear);
    } finally {
      setIsFlushingSwitch(false);
      setPendingSwitchYear(null);
      performSwitchFiscalYear(targetYear);
    }
  };

  const handleCreateFiscalYear = async (newYear: string, copyLeaders: boolean) => {
    if (readOnly) return;
    const cleanYear = extractYearString(newYear, DEFAULT_FISCAL_YEAR);
    const initYearMeta: YearScopedMetadata = {
      tahunAnggaran: cleanYear,
      bulanTahun: `Februari ${cleanYear}`,
      sumberDana: copyLeaders
        ? metadataRef.current.sumberDana || initialSchoolMaster.sumberDana
        : initialSchoolMaster.sumberDana,
      kepalaSekolah: copyLeaders ? metadataRef.current.kepalaSekolah : '',
      nipKepalaSekolah: copyLeaders ? metadataRef.current.nipKepalaSekolah : '',
      bendahara: copyLeaders ? metadataRef.current.bendahara : '',
      nipBendahara: copyLeaders ? metadataRef.current.nipBendahara : '',
      namaBendahara: copyLeaders ? metadataRef.current.namaBendahara : '',
      kepalaSekolahList: copyLeaders
        ? (metadataRef.current.kepalaSekolahList || []).map((p) => ({ ...p }))
        : [],
      bendaharaList: copyLeaders
        ? (metadataRef.current.bendaharaList || []).map((p) => ({ ...p }))
        : []
    };

    const nextAvail = normalizeYearList([...availableYearsRef.current, cleanYear], cleanYear);
    setAvailableYears(nextAvail);
    availableYearsRef.current = nextAvail;
    setSchoolAvailableYearsLS(schoolId, nextAvail);

    writeLS(schoolId, 'year_metadata', initYearMeta, cleanYear);
    writeLS(schoolId, '12months_archive_v3', { ...EMPTY_MONTHLY_STORE }, cleanYear);
    writeLS(schoolId, 'active_month_index', 2, cleanYear);
    writeLS(schoolId, 'bku_transactions', [], cleanYear);

    await waitForFlushWithTimeout(activeYear);
    await createFiscalYearInCloud(schoolId, cleanYear, initYearMeta, nextAvail, legacyYearRef.current);
    performSwitchFiscalYear(cleanYear);
  };

  const handleRequestSelectSchool = (targetSchoolId: string) => {
    if (!targetSchoolId || targetSchoolId === schoolId) return;
    if (!readOnly && (syncStatus !== 'synced' || hasPendingSaves(schoolId))) {
      setPendingSwitchTargetId(targetSchoolId);
      return;
    }
    onSwitchSchool(targetSchoolId);
  };

  const handleConfirmSwitchSchool = async () => {
    if (!pendingSwitchTargetId || isFlushingSwitch) return;
    const targetId = pendingSwitchTargetId;
    setIsFlushingSwitch(true);
    try {
      await waitForFlushWithTimeout();
    } finally {
      setIsFlushingSwitch(false);
      setPendingSwitchTargetId(null);
      onSwitchSchool(targetId);
    }
  };

  const handleRequestLogout = () => {
    setIsLogoutModalOpen(true);
  };

  const handleConfirmLogout = async () => {
    if (isLoggingOut) return;
    setIsLoggingOut(true);
    try {
      await waitForFlushWithTimeout();
    } catch {
      // ignore flush error before logout
    }
    try {
      clearSavedDriveConnection(schoolId, activeYear);
      clearAllBospStorage();
      await logoutGoogle();
    } catch (err) {
      console.error('Gagal logout:', err);
      setIsLoggingOut(false);
    }
  };

  const pendingTargetSchool = pendingSwitchTargetId
    ? schools.find((s) => s.schoolId === pendingSwitchTargetId)
    : null;
  const hasUnsyncedChanges = !readOnly && (syncStatus !== 'synced' || hasPendingSaves(schoolId));

  // Overlay penuh selama data awal sekolah & tahun anggaran dimuat dari cloud: JANGAN merender tab data sebelum isInitialCloudLoaded true
  if (!isInitialCloudLoaded) {
    return (
      <SchoolContext.Provider value={{ schoolId, role, readOnly, fiscalYear: activeYear, availableYears }}>
        <div
          className="fixed inset-0 z-50 bg-slate-100 flex flex-col items-center justify-center p-6 text-center"
          role="status"
          aria-live="polite"
        >
          <div className="w-12 h-12 border-4 border-emerald-200 border-t-emerald-600 rounded-full animate-spin" />
          <p className="mt-4 text-base font-bold text-slate-900">
            Memuat {activeDisplayName} (TA {activeYear})...
          </p>
          <p className="mt-1 text-xs text-slate-500">
            Mengambil data terbaru sekolah &amp; tahun anggaran dari cloud
          </p>
        </div>
      </SchoolContext.Provider>
    );
  }

  return (
    <SchoolContext.Provider value={{ schoolId, role, readOnly, fiscalYear: activeYear, availableYears }}>
      <div className="min-h-screen bg-slate-100/70 text-slate-800 font-sans antialiased flex flex-col lg:flex-row print:bg-white print:min-h-0 print:block print:p-0 print:m-0">
        {/* Sidebar Navigation */}
        <Sidebar
          activeTab={activeTab}
          onTabChange={(tab) => setActiveTab(tab)}
          activeSpjSubTab={activeSpjSubTab}
          onSelectSpjSubTab={(sub) => setActiveSpjSubTab(sub)}
          metadata={metadata}
          kwitansiCount={kwitansiCount}
          onOpenUploadModal={() => !readOnly && setIsUploadModalOpen(true)}
          isOpenMobile={isMobileSidebarOpen}
          onCloseMobile={() => setIsMobileSidebarOpen(false)}
          schools={schools}
          onSelectSchool={handleRequestSelectSchool}
          onAddSchool={onOpenAddSchool}
          onJoinByCode={onOpenJoinByCode}
          onManageSchools={onOpenManageSchools}
          canCreateSchool={canCreateSchool}
          isSuperAdmin={isSuperAdmin}
          onOpenUserManagement={onOpenUserManagement}
          onRequestLogout={handleRequestLogout}
          onSelectFiscalYear={handleRequestSelectFiscalYear}
          onOpenAddFiscalYear={() => setIsAddYearModalOpen(true)}
        />

        {/* Main Content Area */}
        <div className="flex-1 flex flex-col min-w-0 print:block print:w-full print:m-0 print:p-0">
          {/* Top Header */}
          <Header
            metadata={metadata}
            activeTab={activeTab}
            onCopyJson={handleCopyJson}
            onDownloadJson={handleDownloadJson}
            isCopied={isCopied}
            onToggleExpandAll={handleToggleExpandAll}
            allExpanded={areAllExpanded}
            onOpenJsonModal={() => setIsJsonModalOpen(true)}
            onOpenUploadModal={() => !readOnly && setIsUploadModalOpen(true)}
            onToggleMobileSidebar={() => setIsMobileSidebarOpen(true)}
            syncStatus={syncStatus}
            lastSyncedTime={lastSyncedTime}
            onForceSync={handleForceCloudSync}
            currentUser={currentUser}
            accessToken={accessToken}
            isDriveSyncing={isDriveSyncing}
            driveRealtimeStatus={driveRealtimeStatus}
            lastDriveSync={lastDriveSync}
            driveFile={driveFile}
            isExistingUser={isExistingUser}
            isDriveReconnecting={isDriveReconnecting}
            onDriveLogin={handleDriveLogin}
            onDriveLogout={handleDriveLogout}
            onDriveManualSync={handleSaveToDrive}
            onDrivePull={handlePullFromDrive}
            schools={schools}
            activeSchoolId={schoolId}
            activeRole={role}
            onSelectSchool={handleRequestSelectSchool}
            onAddSchool={onOpenAddSchool}
            onJoinByCode={onOpenJoinByCode}
            onManageSchools={onOpenManageSchools}
            canCreateSchool={canCreateSchool}
            isSuperAdmin={isSuperAdmin}
            onOpenUserManagement={onOpenUserManagement}
            onRequestLogout={handleRequestLogout}
            fiscalYear={activeYear}
            availableYears={availableYears}
            onSelectFiscalYear={handleRequestSelectFiscalYear}
            onOpenAddFiscalYear={() => setIsAddYearModalOpen(true)}
            readOnly={readOnly}
          />

          {/* Tab View Contents (key=${schoolId}:${activeYear} memaksa remount penuh agar state submodul tidak bocor antar tahun) */}
          <main
            key={`${schoolId}:${activeYear}`}
            className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6 print:max-w-none print:w-full print:p-0 print:m-0 print:space-y-0"
          >
            {readOnly && (
              <div className="bg-amber-50 border border-amber-300 text-amber-900 rounded-xl px-4 py-2.5 text-xs font-semibold flex items-center gap-2 no-print">
                <AlertCircle className="w-4 h-4 text-amber-600 shrink-0" />
                <span>
                  Mode lihat saja — Anda memiliki akses Viewer, sehingga perubahan tidak dapat disimpan ke cloud.
                </span>
              </div>
            )}

            {activeTab === 'dashboard' && (
              <DashboardView
                data={data}
                metadata={metadata}
                onNavigateTab={(tab) => setActiveTab(tab)}
                onOpenUploadModal={() => !readOnly && setIsUploadModalOpen(true)}
              />
            )}

            {activeTab === 'processor' && (
              <div className="space-y-6">
                <FileUploadSection
                  currentData={data}
                  onDataGenerated={handleDataGenerated}
                  onResetDefault={handleResetDefault}
                  onClearData={handleDeleteAll}
                  monthlyStore={monthlyStore}
                  activeMonthIndex={activeMonthIndex}
                />

                <TwelveMonthGrid
                  monthlyStore={monthlyStore}
                  activeMonthIndex={activeMonthIndex}
                  onSelectMonthIndex={handleSelectMonthIndex}
                  onDeleteMonthIndex={handleDeleteMonthIndex}
                  onTriggerUploadForMonth={() => !readOnly && setIsUploadModalOpen(true)}
                />

                <TransactionTable
                  data={data}
                  expandedRows={expandedRows}
                  toggleRow={toggleRow}
                  onExpandAll={handleExpandAll}
                  onCollapseAll={handleCollapseAll}
                  onToggleExpandAll={handleToggleExpandAll}
                  onUpdateData={handleUpdateData}
                  onDeleteAll={handleDeleteAll}
                  eskulList={eskulList}
                  teachers={teachers}
                  activeMonthIndex={activeMonthIndex}
                  onNavigateToEskul={(eskulId) => {
                    setSelectedSpjEskulId(eskulId);
                    setActiveSpjSubTab('lpj-eskul');
                    setActiveTab('spj');
                  }}
                />
              </div>
            )}

            {activeTab === 'kwitansi' && (
              <KwitansiManager
                data={data}
                metadata={metadata}
                onUpdateMetadata={(newMeta) => !readOnly && setMetadata(newMeta)}
                activeMonthIndex={activeMonthIndex}
              />
            )}

            {activeTab === 'spj' && (
              <SpjManager
                data={data}
                metadata={metadata}
                eskulList={eskulList}
                teachers={teachers}
                students={students}
                currentSubTab={activeSpjSubTab}
                onSubTabChange={(sub) => setActiveSpjSubTab(sub)}
                selectedEskulId={selectedSpjEskulId}
                onUpdateEskul={(newList) => !readOnly && setEskulList(newList)}
                onUpdateMetadata={(newMeta) => !readOnly && setMetadata(newMeta)}
                onUpdateTeachers={(newTeachers) => !readOnly && setTeachers(sanitizeTeachers(newTeachers))}
                onNavigateToMaster={() => setActiveTab('master')}
                monthlyStore={monthlyStore}
                activeMonthIndex={activeMonthIndex}
                onSelectMonthIndex={handleSelectMonthIndex}
              />
            )}

            {activeTab === 'master' && (
              <ErrorBoundary
                fallbackTitle="Kendala Memuat Master Data"
                fallbackMessage="Terjadi kendala saat memuat menu Master Data. Anda dapat mencoba memuat ulang tampilan tab ini atau kembali ke ringkasan BKU."
              >
                <MasterDataManager
                  metadata={metadata}
                  teachers={teachers}
                  students={students}
                  eskulList={eskulList}
                  bkuData={data}
                  onUpdateMetadata={(newMeta) => !readOnly && setMetadata(newMeta)}
                  onUpdateTeachers={(newTeachers) => !readOnly && setTeachers(sanitizeTeachers(newTeachers))}
                  onUpdateStudents={(newStudents) => !readOnly && setStudents(newStudents)}
                  onUpdateEskul={(newList) => !readOnly && setEskulList(newList)}
                  onResetAllMaster={handleResetAllMaster}
                  onNavigateToSpj={(eskulId) => {
                    setSelectedSpjEskulId(eskulId);
                    setActiveSpjSubTab('lpj-eskul');
                    setActiveTab('spj');
                  }}
                  currentUser={currentUser}
                  accessToken={accessToken}
                  isDriveSyncing={isDriveSyncing}
                  lastDriveSync={lastDriveSync}
                  driveFile={driveFile}
                  onDriveLogin={handleDriveLogin}
                  onDriveLogout={handleDriveLogout}
                  onDriveManualSync={handleSaveToDrive}
                  onDrivePull={handlePullFromDrive}
                />
              </ErrorBoundary>
            )}

            {/* Footer info */}
            <footer className="flex flex-col sm:flex-row items-center justify-between text-xs text-slate-500 pt-6 border-t border-slate-200 no-print">
              <div>
                Sistem Pengolah Data BKU &amp; RKAS BOSP &bull; {metadata.namaSekolah} ({metadata.bulanTahun} &bull; TA {activeYear}).
              </div>
              <div className="mt-1 sm:mt-0 font-mono text-[11px]">
                Kwitansi Resmi &bull; Master Data &bull; TTD Kepala Sekolah &amp; Bendahara &bull; Rekonsiliasi Terpadu
              </div>
            </footer>
          </main>
        </div>

        {/* JSON Viewer Modal */}
        <JsonViewerModal
          key={`json-${schoolId}:${activeYear}`}
          isOpen={isJsonModalOpen}
          onClose={() => setIsJsonModalOpen(false)}
          data={data}
          onCopyJson={handleCopyJson}
          onDownloadJson={handleDownloadJson}
          isCopied={isCopied}
        />

        {/* Upload Modal */}
        <UploadModal
          key={`upload-${schoolId}:${activeYear}`}
          isOpen={isUploadModalOpen && !readOnly}
          onClose={() => setIsUploadModalOpen(false)}
          onDataGenerated={handleDataGenerated}
          monthlyStore={monthlyStore}
          activeMonthIndex={activeMonthIndex}
        />

        {/* Modal Tambah Tahun Anggaran Baru */}
        <AddFiscalYearModal
          isOpen={isAddYearModalOpen}
          onClose={() => setIsAddYearModalOpen(false)}
          existingYears={availableYears}
          activeYear={activeYear}
          schoolName={activeDisplayName}
          onCreateYear={handleCreateFiscalYear}
        />

        {/* Modal Konfirmasi Pindah Tahun Anggaran saat masih ada perubahan belum tersimpan */}
        {pendingSwitchYear && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 no-print"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 p-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                  {isFlushingSwitch ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Menyimpan data TA {activeYear} sebelum berpindah
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    Perubahan pada <strong>TA {activeYear}</strong> belum selesai tersinkron ke cloud. Sistem akan menyelesaikan penyimpanan terlebih dahulu sebelum membuka{' '}
                    <strong>TA {pendingSwitchYear}</strong>.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isFlushingSwitch}
                  onClick={() => setPendingSwitchYear(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isFlushingSwitch}
                  onClick={() => void handleConfirmSwitchYear()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {isFlushingSwitch ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Menyimpan &amp; Pindah TA...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Simpan &amp; Buka TA {pendingSwitchYear}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Konfirmasi Pindah Sekolah saat masih ada perubahan belum tersimpan */}
        {pendingSwitchTargetId && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 no-print"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 p-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 text-amber-600 flex items-center justify-center shrink-0">
                  {isFlushingSwitch ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <RefreshCw className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Perubahan sedang disimpan, tunggu sebentar
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    Data <strong>{activeDisplayName}</strong> belum selesai tersinkron ke cloud. Sistem akan menunggu penyimpanan selesai (maks. 5 detik) sebelum berpindah ke{' '}
                    <strong>{pendingTargetSchool?.namaSekolah || 'sekolah tujuan'}</strong>.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isFlushingSwitch}
                  onClick={() => setPendingSwitchTargetId(null)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isFlushingSwitch}
                  onClick={() => void handleConfirmSwitchSchool()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {isFlushingSwitch ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Menyimpan &amp; Berpindah...</span>
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      <span>Tunggu Simpan &amp; Pindah</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Konfirmasi Keluar Aman untuk Komputer Bersama */}
        {isLogoutModalOpen && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-4 no-print"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-slate-200 p-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                  {isLoggingOut ? (
                    <Loader2 className="w-5 h-5 animate-spin" />
                  ) : (
                    <LogOut className="w-5 h-5" />
                  )}
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Keluar dari Akun Google?
                  </h3>
                  {hasUnsyncedChanges ? (
                    <p className="mt-1 text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2 leading-relaxed">
                      <strong>Perhatian:</strong> Masih ada perubahan pada <strong>{activeDisplayName}</strong> yang belum tersinkron ke cloud. Sistem akan menunggu penyimpanan selesai (maks. 5 detik) sebelum keluar.
                    </p>
                  ) : (
                    <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                      Seluruh cache data sekolah lokal di browser ini akan dibersihkan secara otomatis agar aman digunakan pada komputer bersama.
                    </p>
                  )}
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={() => setIsLogoutModalOpen(false)}
                  className="px-4 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer disabled:opacity-50"
                >
                  Batal
                </button>
                <button
                  type="button"
                  disabled={isLoggingOut}
                  onClick={() => void handleConfirmLogout()}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {isLoggingOut ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      <span>Menyimpan &amp; Keluar...</span>
                    </>
                  ) : (
                    <>
                      <LogOut className="w-3.5 h-3.5" />
                      <span>{hasUnsyncedChanges ? 'Simpan & Keluar' : 'Keluar'}</span>
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Modal Pemberitahuan Akses Dicabut oleh Owner */}
        {isMembershipRevoked && (
          <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/70 backdrop-blur-xs p-4 no-print"
            role="dialog"
            aria-modal="true"
          >
            <div className="w-full max-w-md bg-white rounded-2xl shadow-2xl border border-rose-200 p-6 space-y-4">
              <div className="flex items-start gap-3">
                <div className="w-10 h-10 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 flex items-center justify-center shrink-0">
                  <ShieldAlert className="w-5 h-5" />
                </div>
                <div>
                  <h3 className="text-base font-bold text-slate-900">
                    Akses Sekolah Dicabut
                  </h3>
                  <p className="mt-1 text-xs text-slate-600 leading-relaxed">
                    Pemilik sekolah telah mengeluarkan akun Anda dari <strong>{activeDisplayName}</strong>. Anda tidak lagi memiliki akses ke data sekolah ini.
                  </p>
                </div>
              </div>

              <div className="flex items-center justify-end gap-2.5 pt-2">
                <button
                  type="button"
                  disabled={isRemovingRevokedEntry}
                  onClick={async () => {
                    if (isRemovingRevokedEntry) return;
                    setIsRemovingRevokedEntry(true);
                    try {
                      await removeSchoolFromMyList(user.uid, schoolId);
                    } catch {
                      // ignore error
                    } finally {
                      setIsRemovingRevokedEntry(false);
                    }
                  }}
                  className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-500 text-white text-xs font-semibold cursor-pointer disabled:opacity-60"
                >
                  {isRemovingRevokedEntry && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                  <span>Tutup &amp; Hapus dari Daftar</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </SchoolContext.Provider>
  );
}
