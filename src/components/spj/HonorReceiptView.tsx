import React, { useState, useMemo, useEffect } from 'react';
import {
  TransaksiBKU,
  SchoolMetadata,
  MasterEskul,
  MasterGuru,
  MonthPerbaikanData
} from '../../types';
import { KopSuratResmi } from '../common/KopSuratResmi';
import { PrintConfigToolbar } from '../common/PrintConfigToolbar';
import { formatRupiah } from '../SummaryCards';
import { findCorrelatedMasterEskul } from '../../utils/klasifikasiSpjHelper';
import {
  extractTukangFromPerbaikanStore,
  isLaborPerbaikanTransaction
} from '../../utils/honorHelper';
import { getCoachesFromEskul } from '../master/EskulMasterTab';
import { useSchool } from '../../context/SchoolContext';
import { readLS, writeLS } from '../../lib/schoolStorage';
import { fetchPerbaikanFromFirestore } from '../../lib/firebaseSync';
import { resolvePejabatForMonth } from '../../utils/pejabatHelper';
import { Download, Users, UserCheck, Hammer, Trophy } from 'lucide-react';

interface HonorReceiptViewProps {
  data: TransaksiBKU[];
  metadata: SchoolMetadata;
  eskulList: MasterEskul[];
  teachers: MasterGuru[];
  activeMonthIndex?: number;
}

type HonorCategory = 'guru' | 'eskul' | 'tukang';

interface HonorItemRow {
  id: string;
  noBku: string;
  tanggal: string;
  namaPenerima: string;
  jabatan: string;
  golongan: string;
  npwp: string;
  uraianTugas: string;
  volume: number;
  satuan: string;
  tarif: number;
  bruto: number;
  persenPph: number;
  potonganPph: number;
  netto: number;
  noRekening: string;
  bank: string;
  kategori: HonorCategory;
  isUntaggedFallback?: boolean;
}

function getDefaultTanggalDokumen(bulanTahun?: string, fallbackYear: string = '2026'): string {
  const raw = (bulanTahun || '').trim();
  const safeFallback = /^20\d{2}$/.test(fallbackYear.trim()) ? fallbackYear.trim() : '2026';
  if (!raw) return `28 Februari ${safeFallback}`;
  const lower = raw.toLowerCase();
  const yearMatch = raw.match(/\b(20\d{2})\b/);
  const year = yearMatch ? Number(yearMatch[1]) : Number(safeFallback);
  const bulanMap: Array<[string, number, string]> = [
    ['januari', 31, 'Januari'],
    ['februari', year % 4 === 0 ? 29 : 28, 'Februari'],
    ['maret', 31, 'Maret'],
    ['april', 30, 'April'],
    ['mei', 31, 'Mei'],
    ['juni', 30, 'Juni'],
    ['juli', 31, 'Juli'],
    ['agustus', 31, 'Agustus'],
    ['september', 30, 'September'],
    ['oktober', 31, 'Oktober'],
    ['november', 30, 'November'],
    ['desember', 31, 'Desember']
  ];
  for (const [key, lastDay, label] of bulanMap) {
    if (lower.includes(key)) {
      return `${lastDay} ${label} ${year}`;
    }
  }
  return `Akhir ${raw}`;
}

export const HonorReceiptView: React.FC<HonorReceiptViewProps> = ({
  data,
  metadata,
  eskulList,
  teachers,
  activeMonthIndex
}) => {
  const { schoolId, fiscalYear } = useSchool();

  const [judulKegiatan, setJudulKegiatan] = useState(
    'HONORARIUM JASA PELATIH EKSTRAKURIKULER, GURU & UPAH PERBAIKAN'
  );
  const [tanggalDokumen, setTanggalDokumen] = useState(() =>
    getDefaultTanggalDokumen(metadata.bulanTahun, fiscalYear)
  );
  const [pphSetting, setPphSetting] = useState<'otomatis' | 'nol' | 'lima_persen'>('otomatis');
  const [categoryFilter, setCategoryFilter] = useState<'all' | HonorCategory>('all');

  useEffect(() => {
    setTanggalDokumen(getDefaultTanggalDokumen(metadata.bulanTahun, fiscalYear));
  }, [metadata.bulanTahun, fiscalYear]);

  const pejabat = useMemo(
    () => resolvePejabatForMonth(metadata, tanggalDokumen, activeMonthIndex),
    [metadata, tanggalDokumen, activeMonthIndex]
  );

  const [perbaikanStore, setPerbaikanStore] = useState<Record<number, MonthPerbaikanData>>(() => {
    const saved = readLS<Record<number, MonthPerbaikanData>>(schoolId, 'perbaikan_store_v2', {}, fiscalYear);
    return saved && typeof saved === 'object' ? saved : {};
  });

  useEffect(() => {
    let mounted = true;
    const saved = readLS<Record<number, MonthPerbaikanData>>(schoolId, 'perbaikan_store_v2', {}, fiscalYear);
    if (saved && typeof saved === 'object' && Object.keys(saved).length > 0) {
      setPerbaikanStore(saved);
    }
    fetchPerbaikanFromFirestore(schoolId, fiscalYear)
      .then((remote) => {
        if (!mounted || !remote || typeof remote !== 'object') return;
        setPerbaikanStore(remote);
        writeLS(schoolId, 'perbaikan_store_v2', remote, fiscalYear);
      })
      .catch(() => {});
    return () => {
      mounted = false;
    };
  }, [schoolId, fiscalYear]);

  const tukangList = useMemo(
    () => extractTukangFromPerbaikanStore(perbaikanStore, activeMonthIndex),
    [perbaikanStore, activeMonthIndex]
  );

  // Compute honor rows from BKU (tagged recipients, correlated eskul, & perbaikan wages)
  const honorRows: HonorItemRow[] = useMemo(() => {
    const list: HonorItemRow[] = [];
    const handledBkuNos = new Set<string>();
    const matchedEskulIds = new Set<string>();

    const getPphRate = (): number => {
      if (pphSetting === 'lima_persen') return 5;
      if (pphSetting === 'nol') return 0;
      return 0; // Otomatis: Non-ASN / PTKP default 0%
    };

    const persenPph = getPphRate();

    // 1. Iterasi transaksi BKU Pengeluaran pada bulan aktif
    (data || []).forEach((tx, txIdx) => {
      if (tx.tipe_transaksi !== 'Pengeluaran') return;
      const firstItem = tx.rincian_barang?.[0];

      // PRIORITAS A: Transaksi sudah di-tag penerimanya (Honor Guru / Upah Perbaikan / Manual)
      if (Array.isArray(tx.penerimaList) && tx.penerimaList.length > 0) {
        handledBkuNos.add(tx.no_bku);

        tx.penerimaList.forEach((rec, recIdx) => {
          const liveTeacher =
            rec.sumber === 'guru'
              ? (teachers || []).find(
                  (t) =>
                    t.id === rec.id ||
                    (t.nama || '').trim().toLowerCase() === (rec.nama || '').trim().toLowerCase()
                )
              : undefined;

          const kategori: HonorCategory =
            tx.penerimaTagTipe === 'tukang' || rec.sumber === 'tukang'
              ? 'tukang'
              : rec.sumber === 'pelatih'
              ? 'eskul'
              : 'guru';

          const bruto =
            typeof rec.nominal === 'number' && rec.nominal > 0
              ? rec.nominal
              : tx.penerimaList!.length === 1
              ? tx.total_pengeluaran_bku
              : Math.round(tx.total_pengeluaran_bku / tx.penerimaList!.length);

          const volume = Number(rec.volume) || 1;
          const satuan = rec.satuan || firstItem?.satuan || 'orang / bln';
          const tarif =
            Number(rec.tarif) > 0
              ? Number(rec.tarif)
              : volume > 0
              ? Math.round(bruto / volume)
              : bruto;

          const potonganPph = Math.round((bruto * persenPph) / 100);
          const netto = bruto - potonganPph;

          list.push({
            id: `bku-${tx.no_bku}-rec-${rec.id || recIdx}-${txIdx}`,
            noBku: tx.no_bku,
            tanggal: tx.tanggal,
            namaPenerima: liveTeacher?.nama || rec.nama,
            jabatan:
              rec.jabatan ||
              liveTeacher?.jabatan ||
              (kategori === 'tukang' ? 'Tukang / Pekerja Perbaikan' : 'Guru / Tenaga Pendidik'),
            golongan: liveTeacher?.statusKepegawaian || rec.golongan || 'Non-ASN',
            npwp: '-',
            uraianTugas:
              firstItem?.uraian_barang || tx.keterangan || 'Honorarium / Upah Pelaksana',
            volume,
            satuan,
            tarif,
            bruto,
            persenPph,
            potonganPph,
            netto,
            noRekening: rec.noRekening || '-',
            bank: rec.bank || (kategori === 'tukang' ? 'Tunai' : 'Bank BJB'),
            kategori
          });
        });
        return;
      }

      // PRIORITAS B: Transaksi terkorelasi dengan Master Eskul (mendukung multi-pelatih lewat tx.pelatihNama)
      const correlatedEskul = findCorrelatedMasterEskul(tx, eskulList || []);
      const isEskulCategory =
        Boolean(tx.eskulId) ||
        tx.klasifikasi === 'Ekstrakurikuler' ||
        /eskul|ekstrakulikuler|ekstrakurikuler|pelatih|pramuka|drumband|tari|futsal|bulutangkis/i.test(
          `${tx.keterangan || ''} ${firstItem?.uraian_barang || ''}`
        );

      if (correlatedEskul && isEskulCategory) {
        handledBkuNos.add(tx.no_bku);
        matchedEskulIds.add(correlatedEskul.id);

        const coaches = getCoachesFromEskul(correlatedEskul);
        const matchedCoach = tx.pelatihNama
          ? coaches.find(
              (c) => c.nama.trim().toLowerCase() === tx.pelatihNama?.trim().toLowerCase()
            )
          : coaches[0];

        const namaPenerima =
          tx.pelatihNama ||
          matchedCoach?.nama ||
          correlatedEskul.namaPelatih ||
          'Pelatih Ekstrakurikuler';
        const jabatan = matchedCoach?.peran
          ? `${matchedCoach.peran} (${correlatedEskul.namaEskul})`
          : `Pelatih ${correlatedEskul.namaEskul}`;

        const volume = firstItem?.volume || 4;
        const satuan = firstItem?.satuan || 'kegiatan';
        const tarif =
          firstItem?.harga_satuan ||
          matchedCoach?.honorPerKegiatan ||
          correlatedEskul.honorPerKegiatan ||
          75000;
        const bruto = tx.total_pengeluaran_bku;
        const potonganPph = Math.round((bruto * persenPph) / 100);
        const netto = bruto - potonganPph;

        list.push({
          id: `bku-eskul-${tx.no_bku}-${correlatedEskul.id}-${txIdx}`,
          noBku: tx.no_bku,
          tanggal: tx.tanggal,
          namaPenerima,
          jabatan,
          golongan: 'Non-ASN',
          npwp: '-',
          uraianTugas:
            firstItem?.uraian_barang ||
            `Honorarium Instruktur/Pelatih Ekstrakurikuler ${correlatedEskul.namaEskul}`,
          volume,
          satuan,
          tarif,
          bruto,
          persenPph,
          potonganPph,
          netto,
          noRekening: matchedCoach?.noRekening || correlatedEskul.noRekeningPelatih || '-',
          bank: matchedCoach?.bank || correlatedEskul.bankPelatih || 'Bank BJB',
          kategori: 'eskul'
        });
        return;
      }

      // PRIORITAS C: Transaksi Honorarium atau Upah Perbaikan yang belum ditag secara eksplisit
      const combinedText = `${tx.keterangan || ''} ${firstItem?.uraian_barang || ''}`;
      const isHonorTx =
        tx.klasifikasi === 'Honorarium' ||
        tx.klasifikasi === 'Ekstrakurikuler' ||
        /\b(honor|honorarium|jasa|pelatih|insentif)\b/i.test(combinedText) ||
        (tx.rincian_barang || []).some(
          (r) =>
            (r.kode_rekening || '').includes('0029') || (r.kode_rekening || '').includes('0013')
        );
      const isPerbaikanLaborTx =
        tx.klasifikasi === 'Perbaikan' && isLaborPerbaikanTransaction(tx);

      if (isHonorTx || isPerbaikanLaborTx) {
        handledBkuNos.add(tx.no_bku);

        const lowerCombined = combinedText.toLowerCase();
        // Auto-match ringan jika nama guru atau nama tukang tertulis langsung di uraian/keterangan
        const autoMatchedTeacher = (teachers || []).find(
          (t) =>
            t.nama &&
            t.nama.trim().length >= 4 &&
            lowerCombined.includes(t.nama.trim().toLowerCase())
        );
        const autoMatchedTukang = !autoMatchedTeacher
          ? tukangList.find(
              (tk) =>
                tk.nama &&
                tk.nama.trim().length >= 4 &&
                lowerCombined.includes(tk.nama.trim().toLowerCase())
            )
          : undefined;

        const volume = firstItem?.volume || 1;
        const satuan =
          firstItem?.satuan || (isPerbaikanLaborTx ? 'hari' : 'orang / bln');
        const tarif = firstItem?.harga_satuan || tx.total_pengeluaran_bku;
        const bruto = tx.total_pengeluaran_bku;
        const potonganPph = Math.round((bruto * persenPph) / 100);
        const netto = bruto - potonganPph;

        const kategori: HonorCategory = isPerbaikanLaborTx
          ? 'tukang'
          : autoMatchedTukang
          ? 'tukang'
          : 'guru';

        const namaPenerima = autoMatchedTeacher
          ? autoMatchedTeacher.nama
          : autoMatchedTukang
          ? autoMatchedTukang.nama
          : isPerbaikanLaborTx
          ? 'Pekerja / Tukang Perbaikan'
          : 'Penerima Honor Jasa Terkait';

        const jabatan = autoMatchedTeacher
          ? autoMatchedTeacher.jabatan || 'Guru / Tenaga Pendidik'
          : autoMatchedTukang
          ? autoMatchedTukang.peran || 'Tukang Perbaikan'
          : isPerbaikanLaborTx
          ? 'Tenaga Kerja / Tukang Perbaikan'
          : 'Tenaga Ahli / Instruktur';

        list.push({
          id: `bku-${tx.no_bku}-${txIdx}`,
          noBku: tx.no_bku,
          tanggal: tx.tanggal,
          namaPenerima,
          jabatan,
          golongan: autoMatchedTeacher?.statusKepegawaian || 'Non-ASN',
          npwp: '-',
          uraianTugas:
            firstItem?.uraian_barang || tx.keterangan || 'Honorarium Jasa Pelaksana',
          volume,
          satuan,
          tarif,
          bruto,
          persenPph,
          potonganPph,
          netto,
          noRekening: '-',
          bank: kategori === 'tukang' ? 'Tunai' : 'BJB',
          kategori,
          isUntaggedFallback: !autoMatchedTeacher && !autoMatchedTukang
        });
      }
    });

    // 2. Fallback Master Eskul yang belum punya transaksi matching pada bulan aktif (menjaga kompatibilitas alur lama)
    (eskulList || []).forEach((eskul, idx) => {
      if (matchedEskulIds.has(eskul.id)) return;
      if (eskul.noBkuTerkait && handledBkuNos.has(eskul.noBkuTerkait)) return;

      const volume = 4;
      const satuan = 'kegiatan';
      const tarif = eskul?.honorPerKegiatan || 75000;
      const bruto = volume * tarif;
      const potonganPph = Math.round((bruto * persenPph) / 100);
      const netto = bruto - potonganPph;

      list.push({
        id: `eskul-${eskul.id}`,
        noBku: eskul.noBkuTerkait || `BNU-0${idx + 3}`,
        tanggal: '-',
        namaPenerima: eskul.namaPelatih || 'Pelatih Ekstrakurikuler',
        jabatan: `Pelatih ${eskul.namaEskul}`,
        golongan: 'Non-ASN',
        npwp: '-',
        uraianTugas: `Honorarium Instruktur/Pelatih Ekstrakurikuler ${eskul.namaEskul}`,
        volume,
        satuan,
        tarif,
        bruto,
        persenPph,
        potonganPph,
        netto,
        noRekening: eskul.noRekeningPelatih || '-',
        bank: eskul.bankPelatih || 'Bank BJB',
        kategori: 'eskul'
      });
    });

    return list;
  }, [data, eskulList, teachers, tukangList, pphSetting]);

  const visibleRows = useMemo(() => {
    if (categoryFilter === 'all') return honorRows;
    return honorRows.filter((row) => row.kategori === categoryFilter);
  }, [honorRows, categoryFilter]);

  const untaggedCount = useMemo(
    () => visibleRows.filter((r) => r.isUntaggedFallback).length,
    [visibleRows]
  );

  const countByCategory = useMemo(
    () => ({
      all: honorRows.length,
      guru: honorRows.filter((r) => r.kategori === 'guru').length,
      eskul: honorRows.filter((r) => r.kategori === 'eskul').length,
      tukang: honorRows.filter((r) => r.kategori === 'tukang').length
    }),
    [honorRows]
  );

  const totalBruto = visibleRows.reduce((acc, curr) => acc + curr.bruto, 0);
  const totalPph = visibleRows.reduce((acc, curr) => acc + curr.potonganPph, 0);
  const totalNetto = visibleRows.reduce((acc, curr) => acc + curr.netto, 0);

  const handleExportCsv = () => {
    const headers =
      'No,No BKU,Kategori,Nama Penerima,Jabatan/Tugas,Golongan,NPWP,Volume,Satuan,Tarif Satuan (Rp),Jumlah Bruto (Rp),PPh (Rp),Jumlah Netto (Rp),Bank / Rekening\n';
    const rows = visibleRows
      .map(
        (h, i) =>
          `"${i + 1}","${h.noBku}","${h.kategori}","${h.namaPenerima}","${h.jabatan}","${h.golongan}","${h.npwp}","${h.volume}","${h.satuan}","${h.tarif}","${h.bruto}","${h.potonganPph}","${h.netto}","${h.bank} ${h.noRekening}"`
      )
      .join('\n');

    const blob = new Blob([headers + rows], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `Tanda_Terima_Honor_BOSP_${metadata.namaSekolah.replace(/[^a-zA-Z0-9]/g, '_')}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-6">
      {/* Toolbar Margin & Cetak */}
      <PrintConfigToolbar
        title="Pengaturan Margin & Cetak Tanda Terima Honorarium"
        defaultSettings={{ marginTop: 15, marginBottom: 15, marginLeft: 15, marginRight: 15 }}
      />

      {/* Settings Bar */}
      <div className="bg-white border border-slate-200 rounded-2xl p-4 sm:p-5 shadow-2xs no-print space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-end lg:justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 flex-1">
            <div>
              <label className="text-[11px] font-bold text-slate-700 block mb-1">
                Judul Daftar Penerimaan Honor:
              </label>
              <input
                type="text"
                value={judulKegiatan}
                onChange={(e) => setJudulKegiatan(e.target.value)}
                className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-700 block mb-1">
                Tanggal Tanda Terima:
              </label>
              <input
                type="text"
                value={tanggalDokumen}
                onChange={(e) => setTanggalDokumen(e.target.value)}
                className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500"
              />
            </div>
            <div>
              <label className="text-[11px] font-bold text-slate-700 block mb-1">
                Tarif Pajak PPh 21:
              </label>
              <select
                value={pphSetting}
                onChange={(e) => setPphSetting(e.target.value as any)}
                className="w-full text-xs px-3 py-2 bg-slate-50 border border-slate-300 rounded-xl focus:ring-2 focus:ring-emerald-500 cursor-pointer"
              >
                <option value="otomatis">Otomatis (Non-ASN / PTKP 0%)</option>
                <option value="nol">0% (Bebas Pajak)</option>
                <option value="lima_persen">5% (Potong PPh 21)</option>
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            <button
              onClick={handleExportCsv}
              className="inline-flex items-center gap-2 px-3.5 py-2.5 bg-slate-800 hover:bg-slate-700 text-white text-xs font-semibold rounded-xl shadow-xs transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Export CSV
            </button>
          </div>
        </div>

        {/* Category Filter Tabs & Untagged Hint */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => setCategoryFilter('all')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                categoryFilter === 'all'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              Semua ({countByCategory.all})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter('guru')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                categoryFilter === 'guru'
                  ? 'bg-white text-purple-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              Honor Guru ({countByCategory.guru})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter('eskul')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                categoryFilter === 'eskul'
                  ? 'bg-white text-indigo-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Trophy className="w-3.5 h-3.5" />
              Pelatih Eskul ({countByCategory.eskul})
            </button>
            <button
              type="button"
              onClick={() => setCategoryFilter('tukang')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                categoryFilter === 'tukang'
                  ? 'bg-white text-teal-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Hammer className="w-3.5 h-3.5" />
              Upah Perbaikan ({countByCategory.tukang})
            </button>
          </div>

          {untaggedCount > 0 && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-1.5">
              Ada <strong>{untaggedCount}</strong> baris yang belum memiliki nama penerima spesifik. Pilih nama di menu{' '}
              <strong>Pengolah Data BKU</strong> melalui tombol <strong>Tag Honor Guru</strong> / <strong>Tag Upah Perbaikan</strong>.
            </p>
          )}
        </div>
      </div>

      {/* Printable Sheet (Multi-page safe, margin dikelola PrintConfigToolbar) */}
      <div className="bg-white border border-slate-300 rounded-2xl p-6 sm:p-8 shadow-md print:shadow-none print:border-none print:rounded-none print:p-0 print:m-0 max-w-5xl mx-auto font-sans text-slate-900 text-xs sm:text-[12px] leading-relaxed print:max-w-none print:w-full print:overflow-visible">
        {/* Kop Resmi */}
        <KopSuratResmi metadata={metadata} showDoubleLine={true} className="mb-4" />

        {/* Title */}
        <div className="text-center space-y-1 mb-5">
          <h3 className="text-xs sm:text-sm font-bold uppercase tracking-wider underline text-slate-900">
            DAFTAR TANDA TERIMA HONORARIUM / JASA PELAKSANA
          </h3>
          <p className="text-[11.5px] font-bold text-slate-700 uppercase">
            SUMBER DANA: BANTUAN OPERASIONAL SATUAN PENDIDIKAN (BOSP) &bull; TAHUN{' '}
            {metadata.tahunAnggaran || fiscalYear}
          </p>
          <p className="text-[10px] text-slate-500 font-mono">
            {judulKegiatan} &bull; Periode {metadata.bulanTahun}
          </p>
        </div>

        {/* Table List */}
        <table className="w-full border-collapse border border-slate-300 text-[11px]">
          <thead className="bg-slate-100 font-bold text-slate-900 border-b-2 border-slate-300 [display:table-header-group]">
            <tr>
              <th className="border border-slate-300 p-1.5 text-center w-7">No</th>
              <th className="border border-slate-300 p-1.5 text-left">Nama Penerima &amp; Jabatan</th>
              <th className="border border-slate-300 p-1.5 text-center w-16">No. BKU</th>
              <th className="border border-slate-300 p-1.5 text-center w-20">Volume</th>
              <th className="border border-slate-300 p-1.5 text-right w-20">Tarif (Rp)</th>
              <th className="border border-slate-300 p-1.5 text-right w-24">Jumlah Bruto</th>
              <th className="border border-slate-300 p-1.5 text-right w-16">PPh 21</th>
              <th className="border border-slate-300 p-1.5 text-right w-24">Diterima (Netto)</th>
              <th className="border border-slate-300 p-1.5 text-center w-28">Tanda Tangan</th>
            </tr>
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={9} className="border border-slate-300 p-4 text-center text-slate-400 italic">
                  Tidak ditemukan data honorarium / upah yang tercatat pada kategori ini.
                </td>
              </tr>
            ) : (
              visibleRows.map((row, idx) => (
                <tr
                  key={row.id || idx}
                  className="hover:bg-slate-50 print:hover:bg-transparent break-inside-avoid"
                >
                  <td className="border border-slate-300 p-1.5 text-center font-mono tabular-nums">
                    {idx + 1}
                  </td>
                  <td className="border border-slate-300 p-1.5">
                    <p className="font-bold text-slate-900 break-words">
                      {row.namaPenerima}
                      {row.isUntaggedFallback && (
                        <span className="no-print ml-1.5 text-[10px] font-medium text-amber-700">
                          (Belum di-tag)
                        </span>
                      )}
                    </p>
                    <p className="text-[10px] text-slate-500 break-words">
                      {row.jabatan} &bull; Rek: {row.bank} ({row.noRekening})
                    </p>
                  </td>
                  <td className="border border-slate-300 p-1.5 text-center font-mono font-bold text-indigo-900">
                    {row.noBku}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-center font-mono tabular-nums">
                    {row.volume} {row.satuan}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-right font-mono tabular-nums whitespace-nowrap">
                    {formatRupiah(row.tarif)}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-right font-mono tabular-nums font-bold text-slate-900 whitespace-nowrap">
                    {formatRupiah(row.bruto)}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">
                    {row.potonganPph > 0 ? formatRupiah(row.potonganPph) : '-'}
                  </td>
                  <td className="border border-slate-300 p-1.5 text-right font-mono tabular-nums font-bold text-emerald-900 whitespace-nowrap">
                    {formatRupiah(row.netto)}
                  </td>
                  <td className="border border-slate-300 p-1.5 align-bottom">
                    <div className="h-10 flex flex-col justify-between">
                      <span className="text-[9px] font-mono text-slate-400">{idx + 1}. .........</span>
                      <span className="text-[9px] text-right text-slate-400 font-mono"></span>
                    </div>
                  </td>
                </tr>
              ))
            )}
          </tbody>
          <tfoot className="bg-slate-100 font-bold border-t-2 border-slate-300 break-inside-avoid">
            <tr>
              <td colSpan={5} className="border border-slate-300 p-2 text-right text-slate-900">
                JUMLAH TOTAL PENERIMAAN HONOR:
              </td>
              <td className="border border-slate-300 p-2 text-right font-mono tabular-nums text-slate-900 font-bold whitespace-nowrap">
                {formatRupiah(totalBruto)}
              </td>
              <td className="border border-slate-300 p-2 text-right font-mono tabular-nums text-slate-700 font-bold whitespace-nowrap">
                {totalPph > 0 ? formatRupiah(totalPph) : 'Rp 0'}
              </td>
              <td className="border border-slate-300 p-2 text-right font-mono tabular-nums text-emerald-900 font-bold whitespace-nowrap">
                {formatRupiah(totalNetto)}
              </td>
              <td className="border border-slate-300 p-2 bg-slate-200/50"></td>
            </tr>
          </tfoot>
        </table>

        {/* TTD Lembar */}
        <div className="pt-8 text-xs font-sans break-inside-avoid">
          <div className="flex justify-between items-end">
            <div className="space-y-16 text-center w-64">
              <div>
                <p className="text-slate-600 font-medium text-[11px]">Lunas Dibayar,</p>
                <p className="font-bold text-slate-900">Bendahara BOSP</p>
              </div>
              <div>
                <p className="font-bold text-slate-900 underline">{pejabat.bendahara}</p>
                <p className="text-[10px] text-slate-600 font-mono">NIP. {pejabat.nipBendahara}</p>
              </div>
            </div>

            <div className="space-y-16 text-center w-64">
              <div>
                <p className="text-slate-600 font-medium text-[11px]">
                  {metadata.desaKecamatan || 'Bogor'}, {tanggalDokumen}
                </p>
                <p className="font-bold text-slate-900">Kepala Satuan Pendidikan</p>
              </div>
              <div>
                <p className="font-bold text-slate-900 underline">{pejabat.kepalaSekolah}</p>
                <p className="text-[10px] text-slate-600 font-mono">
                  NIP. {pejabat.nipKepalaSekolah}
                </p>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
