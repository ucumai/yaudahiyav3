import { PejabatPeriode, SchoolMetadata } from '../types';

export const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember'
] as const;

export const MONTH_OPTIONS = MONTH_NAMES_ID.map((label, idx) => ({
  value: idx + 1,
  label
}));

const MONTH_NAME_ALIASES: Array<[RegExp, number]> = [
  [/\bjanuari\b|\bjan\b/i, 1],
  [/\bfebruari\b|\bfeb\b|\bpebruari\b/i, 2],
  [/\bmaret\b|\bmar\b/i, 3],
  [/\bapril\b|\bapr\b/i, 4],
  [/\bmei\b|\bmay\b/i, 5],
  [/\bjuni\b|\bjun\b/i, 6],
  [/\bjuli\b|\bjul\b/i, 7],
  [/\bagustus\b|\bagust\b|\bagt\b|\baug\b/i, 8],
  [/\bseptember\b|\bsep\b|\bsept\b/i, 9],
  [/\boktober\b|\bokt\b|\boct\b/i, 10],
  [/\bnovember\b|\bnov\b|\bnop\b/i, 11],
  [/\bdesember\b|\bdes\b|\bdec\b/i, 12]
];

export function clampMonthNumber(m: number | undefined | null, fallback = 1): number {
  const num = Number(m);
  if (!Number.isFinite(num)) return fallback;
  const rounded = Math.round(num);
  if (rounded < 1) return 1;
  if (rounded > 12) return 12;
  return rounded;
}

/**
 * Ekstrak nomor bulan (1..12) dari berbagai format tanggal Indonesia maupun ISO/numeric:
 * - "2026-07-15" -> 7
 * - "15/07/2026" atau "15-07-2026" -> 7
 * - "15 Juli 2026" / "Juli 2026" / "28 Februari 2026" -> 7 / 2
 */
export function extractMonthFromDateString(raw?: string | null): number | null {
  if (!raw || typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Cek nama bulan Indonesia/Inggris
  for (const [regex, monthNum] of MONTH_NAME_ALIASES) {
    if (regex.test(trimmed)) {
      return monthNum;
    }
  }

  // 2. Cek ISO YYYY-MM-DD atau YYYY/MM/DD
  const isoMatch = trimmed.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const m = Number(isoMatch[2]);
    if (m >= 1 && m <= 12) return m;
  }

  // 3. Cek DD-MM-YYYY atau DD/MM/YYYY
  const dmyMatch = trimmed.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (dmyMatch) {
    const m = Number(dmyMatch[2]);
    if (m >= 1 && m <= 12) return m;
  }

  return null;
}

export function normalizePeriodEntry(entry: Partial<PejabatPeriode>, idx: number, prefix: string): PejabatPeriode {
  const start = clampMonthNumber(entry.bulanMulai, 1);
  const endRaw = clampMonthNumber(entry.bulanAkhir, 12);
  const end = endRaw < start ? start : endRaw;
  return {
    id: entry.id && String(entry.id).trim() ? String(entry.id).trim() : `${prefix}-${idx + 1}`,
    nama: typeof entry.nama === 'string' ? entry.nama : '',
    nip: typeof entry.nip === 'string' ? entry.nip : '',
    bulanMulai: start,
    bulanAkhir: end
  };
}

export function getKepalaSekolahPeriods(metadata: SchoolMetadata): PejabatPeriode[] {
  if (Array.isArray(metadata.kepalaSekolahList) && metadata.kepalaSekolahList.length > 0) {
    return metadata.kepalaSekolahList.map((item, idx) => normalizePeriodEntry(item, idx, 'ks'));
  }
  return [
    {
      id: 'ks-1',
      nama: metadata.kepalaSekolah || '',
      nip: metadata.nipKepalaSekolah || '',
      bulanMulai: 1,
      bulanAkhir: 12
    }
  ];
}

export function getBendaharaPeriods(metadata: SchoolMetadata): PejabatPeriode[] {
  if (Array.isArray(metadata.bendaharaList) && metadata.bendaharaList.length > 0) {
    return metadata.bendaharaList.map((item, idx) => normalizePeriodEntry(item, idx, 'bd'));
  }
  return [
    {
      id: 'bd-1',
      nama: metadata.bendahara || metadata.namaBendahara || '',
      nip: metadata.nipBendahara || '',
      bulanMulai: 1,
      bulanAkhir: 12
    }
  ];
}

function findMatchingPeriod(
  periods: PejabatPeriode[],
  monthNumber: number | null
): PejabatPeriode | undefined {
  if (periods.length === 0) return undefined;
  if (monthNumber !== null && monthNumber >= 1 && monthNumber <= 12) {
    // Jika ada lebih dari 1 entri yang mencakup bulan tersebut, ambil entri terbaru/paling akhir dalam daftar
    const matches = periods.filter((p) => monthNumber >= p.bulanMulai && monthNumber <= p.bulanAkhir);
    if (matches.length > 0) {
      return matches[matches.length - 1];
    }
  }
  return periods[0];
}

export interface ResolvedPejabat {
  kepalaSekolah: string;
  nipKepalaSekolah: string;
  bendahara: string;
  nipBendahara: string;
  monthNumber: number | null;
}

/**
 * Menentukan Kepala Sekolah & Bendahara yang bertugas pada bulan/tanggal dokumen tertentu.
 * @param metadata SchoolMetadata dari Master Data Sekolah
 * @param monthOrDate Nomor bulan (1..12) atau string tanggal transaksi/dokumen
 * @param fallbackMonth Nomor bulan cadangan (misal activeMonthIndex) jika monthOrDate gagal di-parse
 */
export function resolvePejabatForMonth(
  metadata: SchoolMetadata,
  monthOrDate?: number | string | null,
  fallbackMonth?: number | null
): ResolvedPejabat {
  let monthNum: number | null = null;

  if (typeof monthOrDate === 'number' && Number.isFinite(monthOrDate)) {
    monthNum = clampMonthNumber(monthOrDate);
  } else if (typeof monthOrDate === 'string') {
    monthNum = extractMonthFromDateString(monthOrDate);
  }

  if (monthNum === null && typeof fallbackMonth === 'number' && Number.isFinite(fallbackMonth)) {
    monthNum = clampMonthNumber(fallbackMonth);
  }

  if (monthNum === null && metadata.bulanTahun) {
    monthNum = extractMonthFromDateString(metadata.bulanTahun);
  }

  const ksPeriods = getKepalaSekolahPeriods(metadata);
  const bdPeriods = getBendaharaPeriods(metadata);

  const matchedKs = findMatchingPeriod(ksPeriods, monthNum);
  const matchedBd = findMatchingPeriod(bdPeriods, monthNum);

  return {
    kepalaSekolah: (matchedKs?.nama || metadata.kepalaSekolah || '').trim(),
    nipKepalaSekolah: (matchedKs?.nip || metadata.nipKepalaSekolah || '').trim(),
    bendahara: (matchedBd?.nama || metadata.bendahara || metadata.namaBendahara || '').trim(),
    nipBendahara: (matchedBd?.nip || metadata.nipBendahara || '').trim(),
    monthNumber: monthNum
  };
}

/**
 * Menjaga field legacy (kepalaSekolah, nipKepalaSekolah, bendahara, namaBendahara, nipBendahara)
 * tetap sinkron dengan daftar periode sehingga kompatibel dengan komponen lama & export Excel.
 */
export function syncPrimaryPejabatFields(
  meta: SchoolMetadata,
  preferredMonth?: number | null
): SchoolMetadata {
  const ksList = getKepalaSekolahPeriods(meta);
  const bdList = getBendaharaPeriods(meta);

  const refMonth =
    typeof preferredMonth === 'number' && preferredMonth >= 1 && preferredMonth <= 12
      ? preferredMonth
      : extractMonthFromDateString(meta.bulanTahun) ?? 1;

  const activeKs = findMatchingPeriod(ksList, refMonth) || ksList[0];
  const activeBd = findMatchingPeriod(bdList, refMonth) || bdList[0];

  const primaryKsNama = (activeKs?.nama || meta.kepalaSekolah || '').trim();
  const primaryKsNip = (activeKs?.nip || meta.nipKepalaSekolah || '').trim();
  const primaryBdNama = (activeBd?.nama || meta.bendahara || meta.namaBendahara || '').trim();
  const primaryBdNip = (activeBd?.nip || meta.nipBendahara || '').trim();

  return {
    ...meta,
    kepalaSekolah: primaryKsNama,
    nipKepalaSekolah: primaryKsNip,
    bendahara: primaryBdNama,
    namaBendahara: primaryBdNama,
    nipBendahara: primaryBdNip,
    kepalaSekolahList: ksList,
    bendaharaList: bdList
  };
}

export function validatePejabatPeriods(periods: PejabatPeriode[]): {
  overlappingMonths: number[];
  uncoveredMonths: number[];
} {
  const monthCounts = new Array<number>(13).fill(0);
  periods.forEach((p) => {
    const start = clampMonthNumber(p.bulanMulai, 1);
    const end = Math.max(start, clampMonthNumber(p.bulanAkhir, 12));
    for (let m = start; m <= end; m++) {
      monthCounts[m] += 1;
    }
  });

  const overlappingMonths: number[] = [];
  const uncoveredMonths: number[] = [];
  for (let m = 1; m <= 12; m++) {
    if (monthCounts[m] > 1) overlappingMonths.push(m);
    if (monthCounts[m] === 0) uncoveredMonths.push(m);
  }
  return { overlappingMonths, uncoveredMonths };
}

export function formatMonthRangeLabel(bulanMulai: number, bulanAkhir: number): string {
  const s = MONTH_NAMES_ID[clampMonthNumber(bulanMulai, 1) - 1];
  const e = MONTH_NAMES_ID[clampMonthNumber(bulanAkhir, 12) - 1];
  return s === e ? s : `${s} – ${e}`;
}
