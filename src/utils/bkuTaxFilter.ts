import { TransaksiBKU } from '../types';

/**
 * Menormalkan spasi berlebih (termasuk spasi ganda seperti "Terima  Pembelian")
 * agar pencocokan pola BKU selalu konsisten.
 */
export function normalizeBkuText(text?: string | null): string {
  return String(text || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Mendeteksi apakah sebuah baris/uraian BKU merupakan transaksi kas masuk yang SAH
 * (Saldo Awal Bank/Tunai, Penerimaan/Transfer Dana BOSP, atau SiLPA).
 */
export function isLegitimateBkuPemasukan(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;

  if (isTaxOrNonSpendingBkuLine(norm)) {
    return false;
  }

  return (
    /\bsaldo\s*(?:awal|bank|tunai|kas)\b/i.test(norm) ||
    /\b(?:terima|penerimaan|pencairan|transfer|masuk|penyaluran)\s+(?:dana\s+)?(?:bos|bosp|bop|silpa|tahap\s*[123]|reguler|afirmasi|kinerja)\b/i.test(norm) ||
    /\b(?:dana\s+bos|dana\s+bosp|bosp\s+reguler|bosp\s+kinerja|bosp\s+afirmasi|silpa)\b/i.test(norm)
  );
}

/**
 * Mendeteksi baris BKU yang merupakan pungutan/penerimaan/setoran pajak pembelanjaan
 * atau mutasi non-belanja (terima/pungut/potong/setor PPN/PPh/Pajak,
 * "Terima  Pembelian ...", "Setor  Pembelian ...", bunga bank, pajak bunga, dll.).
 */
export function isTaxOrNonSpendingBkuLine(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;

  // 1. Awalan khas baris pajak/setoran di BKU ARKAS (termasuk spasi ganda yang sudah dinormalisasi)
  if (
    /^(?:terima|setor|pungut|pemungutan|potong|pemotongan|bayar|setoran)\s+(?:pembelian|belanja|pembayaran|pengadaan|pajak|ppn|pph|pb1|retribusi)\b/i.test(
      norm
    )
  ) {
    return true;
  }

  // 2. Frasa pungut/terima/setor/potong pajak di mana pun dalam uraian
  if (
    /\b(?:terima|setor|pungut|pemungutan|potong|pemotongan|bayar|setoran)\s+(?:pajak|ppn|pph(?:\s*(?:pasal\s*)?\d+)?|pb1|pajak\s+(?:daerah|restoran|barang|jasa|pembelian|belanja))\b/i.test(
      norm
    )
  ) {
    return true;
  }

  // 3. Variasi terbalik atau kode pajak eksplisit saat diawali kata terima/setor/pungut/potong
  if (
    /^(?:terima|setor|pungut|pemungutan|potong|pemotongan)\b/i.test(norm) &&
    /\b(?:ppn|pph|pajak|pb1|restoran|pasal\s*2[123]|pasal\s*4|ntpn)\b/i.test(norm)
  ) {
    return true;
  }

  // 4. Bunga bank / jasa giro / pajak bunga
  if (/^(?:bunga\s+bank|pajak\s+bunga|jasa\s+giro|biaya\s+admin(?:istrasi)?\s+bank)\b/i.test(norm) || /\bpajak\s+bunga\b/i.test(norm)) {
    return true;
  }

  return false;
}

/**
 * Mengecek apakah sebuah baris BKU Pemasukan yang diawali kata Terima/Setor/Pungut
 * bukan penerimaan dana resmi sekolah (sehingga seharusnya tidak masuk sebagai Pemasukan).
 */
export function isUnwantedPemasukanEntry(text?: string | null): boolean {
  const norm = normalizeBkuText(text);
  if (!norm) return false;
  if (isTaxOrNonSpendingBkuLine(norm)) return true;
  if (/^(?:terima|setor|pungut|pemungutan|potong|pemotongan)\b/i.test(norm) && !isLegitimateBkuPemasukan(norm)) {
    return true;
  }
  return false;
}

/**
 * Mengecek apakah sebuah objek TransaksiBKU (atau rinciannya) terdeteksi sebagai transaksi pajak/non-belanja.
 */
export function isTaxOrNonSpendingTransaction(tx: TransaksiBKU): boolean {
  if (!tx) return false;
  const headerTexts = [tx.keterangan, ...(tx.rincian_barang || []).map((r) => r.uraian_barang)];

  if (tx.tipe_transaksi === 'Pemasukan') {
    return headerTexts.some((txt) => isUnwantedPemasukanEntry(txt));
  }

  return (
    (tx.keterangan ? isTaxOrNonSpendingBkuLine(tx.keterangan) : false) ||
    ((tx.rincian_barang || []).length > 0 &&
      (tx.rincian_barang || []).every((r) => isTaxOrNonSpendingBkuLine(r.uraian_barang)))
  );
}

/**
 * Menghitung jumlah transaksi & sub-item pajak yang terdeteksi pada daftar transaksi BKU.
 */
export function countDetectedTaxEntries(transactions: TransaksiBKU[]): {
  transactionCount: number;
  subItemCount: number;
  totalCount: number;
} {
  let transactionCount = 0;
  let subItemCount = 0;

  for (const tx of transactions || []) {
    if (isTaxOrNonSpendingTransaction(tx)) {
      transactionCount++;
    } else if (Array.isArray(tx.rincian_barang)) {
      for (const child of tx.rincian_barang) {
        if (isTaxOrNonSpendingBkuLine(child.uraian_barang)) {
          subItemCount++;
        }
      }
    }
  }

  return {
    transactionCount,
    subItemCount,
    totalCount: transactionCount + subItemCount
  };
}

/**
 * Menghapus seluruh transaksi dan sub-item pajak dari daftar TransaksiBKU
 * serta menghitung ulang total nominal transaksi induk yang tersisa.
 */
export function stripTaxEntriesFromTransactions(transactions: TransaksiBKU[]): TransaksiBKU[] {
  const cleaned: TransaksiBKU[] = [];

  for (const tx of transactions || []) {
    if (isTaxOrNonSpendingTransaction(tx)) {
      continue;
    }

    const originalChildren = Array.isArray(tx.rincian_barang) ? tx.rincian_barang : [];
    const remainingChildren = originalChildren.filter((child) => !isTaxOrNonSpendingBkuLine(child.uraian_barang));

    if (originalChildren.length > 0 && remainingChildren.length === 0) {
      continue;
    }

    if (remainingChildren.length !== originalChildren.length) {
      const sumChild = remainingChildren.reduce((acc, curr) => acc + (curr.jumlah_transaksi || 0), 0);
      cleaned.push({
        ...tx,
        rincian_barang: remainingChildren,
        total_pengeluaran_bku: tx.tipe_transaksi === 'Pengeluaran' ? sumChild : tx.total_pengeluaran_bku,
        total_pemasukan_bku: tx.tipe_transaksi === 'Pemasukan' ? sumChild : tx.total_pemasukan_bku
      });
    } else {
      cleaned.push(tx);
    }
  }

  return cleaned;
}
