import {
  MonthPerbaikanData,
  TransaksiBKU,
  TransaksiPenerimaItem,
  TukangPerbaikanItem
} from '../types';

/**
 * Mengambil daftar pekerja / tukang unik dari perbaikanStore (prioritas bulan aktif terlebih dahulu, lalu bulan lainnya).
 */
export function extractTukangFromPerbaikanStore(
  perbaikanStore?: Record<number, MonthPerbaikanData> | null,
  activeMonthIndex?: number
): TukangPerbaikanItem[] {
  if (!perbaikanStore || typeof perbaikanStore !== 'object') return [];

  const collected: TukangPerbaikanItem[] = [];
  const seenNames = new Set<string>();

  const pushTukang = (t?: Partial<TukangPerbaikanItem> | null, fallbackIdx?: number) => {
    const nama = (t?.nama || '').trim();
    if (!nama) return;
    const key = nama.toLowerCase();
    if (seenNames.has(key)) return;
    seenNames.add(key);
    collected.push({
      id: t?.id || `tukang-${fallbackIdx ?? collected.length + 1}`,
      nama,
      nik: t?.nik || '',
      alamat: t?.alamat || '',
      peran: t?.peran || 'Tukang / Pekerja Perbaikan',
      noHp: t?.noHp || '',
      upahPerHari: t?.upahPerHari,
      jumlahHari: t?.jumlahHari,
      totalUpah: t?.totalUpah
    });
  };

  const monthOrder: number[] = [];
  if (activeMonthIndex && perbaikanStore[activeMonthIndex]) {
    monthOrder.push(activeMonthIndex);
  }
  for (let m = 1; m <= 12; m++) {
    if (m !== activeMonthIndex && perbaikanStore[m]) {
      monthOrder.push(m);
    }
  }

  for (const m of monthOrder) {
    const mData = perbaikanStore[m];
    if (!mData) continue;

    // 1. Kegiatan list (multi-kegiatan perbaikan)
    if (Array.isArray(mData.kegiatanList)) {
      for (const keg of mData.kegiatanList) {
        const cfg = keg?.config;
        if (!cfg) continue;
        if (Array.isArray(cfg.daftarTukang)) {
          cfg.daftarTukang.forEach((t, idx) => pushTukang(t, idx));
        }
        if (cfg.namaTukang) {
          pushTukang({
            id: `tukang-keg-${keg.id}`,
            nama: cfg.namaTukang,
            alamat: cfg.alamatTukang,
            noHp: cfg.noHpTukang,
            peran: 'Kepala Tukang / Pelaksana'
          });
        }
      }
    }

    // 2. Root month config
    const rootCfg = mData.config;
    if (rootCfg) {
      if (Array.isArray(rootCfg.daftarTukang)) {
        rootCfg.daftarTukang.forEach((t, idx) => pushTukang(t, idx));
      }
      if (rootCfg.namaTukang) {
        pushTukang({
          id: `tukang-root-${m}`,
          nama: rootCfg.namaTukang,
          alamat: rootCfg.alamatTukang,
          noHp: rootCfg.noHpTukang,
          peran: 'Kepala Tukang / Pelaksana'
        });
      }
    }
  }

  return collected;
}

/**
 * Mendistribusikan volume, satuan, tarif, dan nominal bruto secara cerdas untuk daftar penerima pada 1 BNU.
 */
export function distributeRecipientNominals(
  recipients: TransaksiPenerimaItem[],
  tx: TransaksiBKU
): TransaksiPenerimaItem[] {
  const count = recipients.length;
  if (count === 0) return [];

  const totalBruto = Math.max(0, Number(tx.total_pengeluaran_bku) || 0);
  const firstItem = tx.rincian_barang?.[0];
  const itemVol = Number(firstItem?.volume) || 0;
  const itemSatuan = firstItem?.satuan || 'orang / bln';
  const itemTarif = Number(firstItem?.harga_satuan) || 0;

  // Kasus khusus presisi: misal "4 orang / jam @ Rp 50.000 = Rp 200.000" dan dipilih tepat 4 orang
  if (
    count > 1 &&
    itemVol === count &&
    itemTarif > 0 &&
    Math.abs(itemVol * itemTarif - totalBruto) <= 100
  ) {
    return recipients.map((r) => ({
      ...r,
      volume: 1,
      satuan: itemSatuan,
      tarif: itemTarif,
      nominal: itemTarif
    }));
  }

  // Kasus 1 penerima
  if (count === 1) {
    const vol = itemVol > 0 ? itemVol : 1;
    const tarif =
      itemTarif > 0 && Math.abs(vol * itemTarif - totalBruto) <= 100
        ? itemTarif
        : Math.round(totalBruto / vol);
    return [
      {
        ...recipients[0],
        volume: vol,
        satuan: itemSatuan,
        tarif,
        nominal: totalBruto
      }
    ];
  }

  // Kasus multi-penerima umum: bagi rata totalBruto
  const baseShare = Math.floor(totalBruto / count);
  const remainder = totalBruto - baseShare * count;

  return recipients.map((r, idx) => {
    const nominal = baseShare + (idx === 0 ? remainder : 0);
    return {
      ...r,
      volume: 1,
      satuan: itemSatuan,
      tarif: nominal,
      nominal
    };
  });
}

/**
 * Mengecek apakah transaksi klasifikasi Perbaikan merupakan transaksi upah tukang/pekerja.
 */
export function isLaborPerbaikanTransaction(tx: TransaksiBKU): boolean {
  if (Array.isArray(tx.penerimaList) && tx.penerimaList.length > 0) return true;
  if (tx.penerimaTagTipe === 'tukang') return true;
  const combined = [
    tx.keterangan || '',
    ...(tx.rincian_barang || []).map((r) => `${r.uraian_barang || ''} ${r.satuan || ''}`)
  ]
    .join(' ')
    .toLowerCase();

  return /\b(upah|tukang|pekerja|tenaga kerja|ongkos kerja|harian|borongan|jasa perbaikan|jasa tenaga)\b/i.test(
    combined
  );
}
