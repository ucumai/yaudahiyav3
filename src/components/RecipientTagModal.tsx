import React, { useState, useEffect, useMemo } from 'react';
import {
  MasterGuru,
  TransaksiBKU,
  TransaksiPenerimaItem,
  TukangPerbaikanItem
} from '../types';
import { distributeRecipientNominals } from '../utils/honorHelper';
import { formatRupiah } from './SummaryCards';
import {
  X,
  Search,
  UserCheck,
  Hammer,
  UserPlus,
  Check,
  Trash2,
  Users,
  Calculator
} from 'lucide-react';

interface RecipientTagModalProps {
  isOpen: boolean;
  tx: TransaksiBKU | null;
  defaultMode: 'guru' | 'tukang' | 'manual';
  teachers: MasterGuru[];
  tukangList: TukangPerbaikanItem[];
  readOnly?: boolean;
  onClose: () => void;
  onSave: (tagTipe: 'guru' | 'tukang' | 'manual', penerimaList: TransaksiPenerimaItem[]) => void;
  onClear: () => void;
}

export const RecipientTagModal: React.FC<RecipientTagModalProps> = ({
  isOpen,
  tx,
  defaultMode,
  teachers,
  tukangList,
  readOnly = false,
  onClose,
  onSave,
  onClear
}) => {
  const [sourceTab, setSourceTab] = useState<'guru' | 'tukang' | 'manual'>(defaultMode);
  const [searchQuery, setSearchQuery] = useState('');
  const [draftList, setDraftList] = useState<TransaksiPenerimaItem[]>([]);

  // Form untuk input penerima manual
  const [manualNama, setManualNama] = useState('');
  const [manualJabatan, setManualJabatan] = useState('');
  const [manualGolongan, setManualGolongan] = useState('Non-ASN');
  const [manualBank, setManualBank] = useState('Bank BJB');
  const [manualNoRek, setManualNoRek] = useState('-');

  useEffect(() => {
    if (!isOpen || !tx) return;
    const initialMode = tx.penerimaTagTipe || defaultMode;
    setSourceTab(initialMode);
    setDraftList(Array.isArray(tx.penerimaList) ? tx.penerimaList.map((p) => ({ ...p })) : []);
    setSearchQuery('');
    setManualNama('');
    setManualJabatan(initialMode === 'tukang' ? 'Tukang / Pekerja Perbaikan' : 'Tenaga Honor / Pelaksana');
    setManualGolongan('Non-ASN');
    setManualBank(initialMode === 'tukang' ? 'Tunai' : 'Bank BJB');
    setManualNoRek('-');
  }, [isOpen, tx, defaultMode]);

  const filteredTeachers = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return teachers;
    return teachers.filter(
      (t) =>
        (t.nama || '').toLowerCase().includes(q) ||
        (t.jabatan || '').toLowerCase().includes(q) ||
        (t.nip || '').toLowerCase().includes(q) ||
        (t.statusKepegawaian || '').toLowerCase().includes(q)
    );
  }, [teachers, searchQuery]);

  const filteredTukang = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    if (!q) return tukangList;
    return tukangList.filter(
      (t) =>
        (t.nama || '').toLowerCase().includes(q) ||
        (t.peran || '').toLowerCase().includes(q) ||
        (t.alamat || '').toLowerCase().includes(q)
    );
  }, [tukangList, searchQuery]);

  if (!isOpen || !tx) return null;

  const firstItem = tx.rincian_barang?.[0];
  const totalBku = Number(tx.total_pengeluaran_bku) || 0;
  const sumDraft = draftList.reduce((acc, item) => acc + (Number(item.nominal) || 0), 0);
  const diffBku = totalBku - sumDraft;

  const isTeacherSelected = (teacher: MasterGuru) =>
    draftList.some(
      (p) =>
        p.id === teacher.id ||
        (p.sumber === 'guru' && p.nama.trim().toLowerCase() === (teacher.nama || '').trim().toLowerCase())
    );

  const isTukangSelected = (tukang: TukangPerbaikanItem) =>
    draftList.some(
      (p) =>
        p.id === tukang.id ||
        (p.sumber === 'tukang' && p.nama.trim().toLowerCase() === (tukang.nama || '').trim().toLowerCase())
    );

  const handleToggleTeacher = (teacher: MasterGuru) => {
    if (readOnly) return;
    const exists = isTeacherSelected(teacher);
    let next: TransaksiPenerimaItem[];
    if (exists) {
      next = draftList.filter(
        (p) =>
          p.id !== teacher.id &&
          !(p.sumber === 'guru' && p.nama.trim().toLowerCase() === (teacher.nama || '').trim().toLowerCase())
      );
    } else {
      const added: TransaksiPenerimaItem = {
        id: teacher.id || `guru-${Date.now()}`,
        nama: teacher.nama,
        jabatan: teacher.jabatan || 'Guru',
        nip: teacher.nip || '-',
        golongan: teacher.statusKepegawaian || 'Non-ASN',
        bank: 'Bank BJB',
        noRekening: '-',
        sumber: 'guru'
      };
      next = [...draftList, added];
    }
    setDraftList(distributeRecipientNominals(next, tx));
  };

  const handleToggleTukang = (tukang: TukangPerbaikanItem) => {
    if (readOnly) return;
    const exists = isTukangSelected(tukang);
    let next: TransaksiPenerimaItem[];
    if (exists) {
      next = draftList.filter(
        (p) =>
          p.id !== tukang.id &&
          !(p.sumber === 'tukang' && p.nama.trim().toLowerCase() === (tukang.nama || '').trim().toLowerCase())
      );
    } else {
      const added: TransaksiPenerimaItem = {
        id: tukang.id || `tukang-${Date.now()}`,
        nama: tukang.nama,
        jabatan: tukang.peran || 'Tukang Perbaikan',
        nip: tukang.nik || '-',
        golongan: 'Non-ASN',
        bank: 'Tunai',
        noRekening: '-',
        sumber: 'tukang'
      };
      next = [...draftList, added];
    }
    setDraftList(distributeRecipientNominals(next, tx));
  };

  const handleAddManual = (e: React.FormEvent) => {
    e.preventDefault();
    if (readOnly) return;
    const trimmed = manualNama.trim();
    if (!trimmed) return;
    const added: TransaksiPenerimaItem = {
      id: `manual-${Date.now()}`,
      nama: trimmed,
      jabatan: manualJabatan.trim() || (sourceTab === 'tukang' ? 'Tukang Perbaikan' : 'Tenaga Honor'),
      golongan: manualGolongan.trim() || 'Non-ASN',
      bank: manualBank.trim() || 'Bank BJB',
      noRekening: manualNoRek.trim() || '-',
      sumber: defaultMode === 'tukang' ? 'tukang' : 'manual'
    };
    const next = distributeRecipientNominals([...draftList, added], tx);
    setDraftList(next);
    setManualNama('');
  };

  const handleUpdateDraftItem = (
    idx: number,
    field: keyof TransaksiPenerimaItem,
    value: string | number
  ) => {
    if (readOnly) return;
    setDraftList((prev) =>
      prev.map((item, i) => {
        if (i !== idx) return item;
        const updated = { ...item, [field]: value };
        if (field === 'volume' || field === 'tarif') {
          const vol = Number(field === 'volume' ? value : updated.volume) || 0;
          const trf = Number(field === 'tarif' ? value : updated.tarif) || 0;
          updated.nominal = vol * trf;
        }
        return updated;
      })
    );
  };

  const handleRemoveDraftItem = (idx: number) => {
    if (readOnly) return;
    const next = draftList.filter((_, i) => i !== idx);
    setDraftList(next.length > 0 ? distributeRecipientNominals(next, tx) : []);
  };

  const handleDistributeEqual = () => {
    if (readOnly || draftList.length === 0) return;
    setDraftList(distributeRecipientNominals(draftList, tx));
  };

  const handleConfirmSave = () => {
    if (readOnly || draftList.length === 0) return;
    const hasTukang = draftList.some((p) => p.sumber === 'tukang');
    const hasGuru = draftList.some((p) => p.sumber === 'guru');
    const resolvedTipe: 'guru' | 'tukang' | 'manual' =
      sourceTab === 'tukang' || (hasTukang && !hasGuru)
        ? 'tukang'
        : hasGuru || sourceTab === 'guru'
        ? 'guru'
        : defaultMode;

    onSave(resolvedTipe, draftList);
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/60 backdrop-blur-2xs"
      role="dialog"
      aria-modal="true"
      aria-labelledby="recipient-modal-title"
    >
      <div className="bg-white rounded-2xl max-w-3xl w-full max-h-[90vh] flex flex-col shadow-2xl border border-slate-200 overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4 bg-slate-50">
          <div className="min-w-0">
            <h3 id="recipient-modal-title" className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Users className="w-4 h-4 text-indigo-600 shrink-0" />
              <span>Pilih Penerima Honor Guru / Upah Perbaikan</span>
            </h3>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
              <span className="font-mono font-bold text-slate-800">{tx.no_bku}</span>
              <span aria-hidden="true">&middot;</span>
              <span className="truncate max-w-sm">
                {firstItem?.uraian_barang || tx.keterangan || 'Transaksi BKU'}
              </span>
              <span aria-hidden="true">&middot;</span>
              <span className="font-mono font-bold text-emerald-700 tabular-nums">
                {formatRupiah(totalBku)}
              </span>
              {firstItem?.volume ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span className="font-mono text-slate-500">
                    {firstItem.volume} {firstItem.satuan || 'satuan'}
                    {firstItem.harga_satuan ? ` @ ${formatRupiah(firstItem.harga_satuan)}` : ''}
                  </span>
                </>
              ) : null}
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200 transition-colors cursor-pointer"
            aria-label="Tutup modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Source Selector Tabs */}
        <div className="px-5 pt-3 pb-2 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setSourceTab('guru');
                setSearchQuery('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                sourceTab === 'guru'
                  ? 'bg-white text-purple-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserCheck className="w-3.5 h-3.5" />
              Honor Guru ({teachers.length})
            </button>
            <button
              type="button"
              onClick={() => {
                setSourceTab('tukang');
                setSearchQuery('');
              }}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                sourceTab === 'tukang'
                  ? 'bg-white text-teal-800 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Hammer className="w-3.5 h-3.5" />
              Upah Perbaikan ({tukangList.length})
            </button>
            <button
              type="button"
              onClick={() => setSourceTab('manual')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-md transition-colors cursor-pointer whitespace-nowrap shrink-0 ${
                sourceTab === 'manual'
                  ? 'bg-white text-slate-900 shadow-2xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <UserPlus className="w-3.5 h-3.5" />
              Input Manual
            </button>
          </div>

          {sourceTab !== 'manual' && (
            <div className="relative flex-1 min-w-[200px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={
                  sourceTab === 'guru' ? 'Cari nama guru / jabatan...' : 'Cari nama tukang / peran...'
                }
                className="w-full pl-8 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}
        </div>

        {/* Body Content (Scrollable) */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Picker List */}
          {sourceTab === 'guru' && (
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              {filteredTeachers.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500">
                  {teachers.length === 0 ? (
                    <p>Belum ada data di Master Guru. Anda dapat menambahkan lewat menu Data Master atau gunakan tab Input Manual.</p>
                  ) : (
                    <p>Tidak ditemukan guru dengan kata kunci &ldquo;{searchQuery}&rdquo;.</p>
                  )}
                </div>
              ) : (
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                  {filteredTeachers.map((t) => {
                    const checked = isTeacherSelected(t);
                    return (
                      <button
                        key={t.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() => handleToggleTeacher(t)}
                        className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer disabled:cursor-not-allowed ${
                          checked ? 'bg-purple-50/70 hover:bg-purple-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                              checked
                                ? 'bg-purple-600 border-purple-600 text-white'
                                : 'bg-white border-slate-300'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">{t.nama}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {t.jabatan || 'Guru'} &middot; {t.statusKepegawaian || 'Non-ASN'}
                              {t.nip && t.nip !== '-' ? ` · NIP. ${t.nip}` : ''}
                            </p>
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap shrink-0">
                          {checked ? 'Dipilih' : 'Pilih'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {sourceTab === 'tukang' && (
            <div className="border border-slate-200 rounded-xl overflow-hidden">
              {filteredTukang.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 space-y-2">
                  <p>
                    {tukangList.length === 0
                      ? 'Belum ada daftar pekerja/tukang tersimpan di modul Perbaikan Sapras.'
                      : `Tidak ditemukan pekerja dengan kata kunci "${searchQuery}".`}
                  </p>
                  <button
                    type="button"
                    onClick={() => setSourceTab('manual')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-700 bg-teal-50 hover:bg-teal-100 rounded-lg border border-teal-200 transition-colors cursor-pointer"
                  >
                    <UserPlus className="w-3.5 h-3.5" />
                    Tambah Nama Tukang Secara Manual
                  </button>
                </div>
              ) : (
                <div className="max-h-48 overflow-y-auto divide-y divide-slate-100">
                  {filteredTukang.map((tk) => {
                    const checked = isTukangSelected(tk);
                    return (
                      <button
                        key={tk.id}
                        type="button"
                        disabled={readOnly}
                        onClick={() => handleToggleTukang(tk)}
                        className={`w-full px-3.5 py-2.5 text-left flex items-center justify-between gap-3 transition-colors cursor-pointer disabled:cursor-not-allowed ${
                          checked ? 'bg-teal-50/70 hover:bg-teal-50' : 'hover:bg-slate-50'
                        }`}
                      >
                        <div className="flex items-center gap-3 min-w-0">
                          <span
                            className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${
                              checked
                                ? 'bg-teal-600 border-teal-600 text-white'
                                : 'bg-white border-slate-300'
                            }`}
                          >
                            {checked && <Check className="w-3 h-3" />}
                          </span>
                          <div className="min-w-0">
                            <p className="text-xs font-semibold text-slate-900 truncate">{tk.nama}</p>
                            <p className="text-[11px] text-slate-500 truncate">
                              {tk.peran || 'Tukang / Pekerja Perbaikan'}
                              {tk.alamat ? ` · ${tk.alamat}` : ''}
                            </p>
                          </div>
                        </div>
                        <span className="text-[11px] font-medium text-slate-500 whitespace-nowrap shrink-0">
                          {checked ? 'Dipilih' : 'Pilih'}
                        </span>
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}

          {sourceTab === 'manual' && (
            <form
              onSubmit={handleAddManual}
              className="border border-slate-200 rounded-xl p-4 bg-slate-50/70 space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Nama Penerima <span className="text-rose-600">*</span>
                  </label>
                  <input
                    type="text"
                    required
                    disabled={readOnly}
                    value={manualNama}
                    onChange={(e) => setManualNama(e.target.value)}
                    placeholder="Contoh: Sulaeman / Siti Aminah, S.Pd"
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Jabatan / Peran Tugas
                  </label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={manualJabatan}
                    onChange={(e) => setManualJabatan(e.target.value)}
                    placeholder="Contoh: Guru Honorer / Tukang Kayu"
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Bank / Pembayaran
                  </label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={manualBank}
                    onChange={(e) => setManualBank(e.target.value)}
                    placeholder="Bank BJB / Tunai"
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    No. Rekening (Opsional)
                  </label>
                  <input
                    type="text"
                    disabled={readOnly}
                    value={manualNoRek}
                    onChange={(e) => setManualNoRek(e.target.value)}
                    placeholder="-"
                    className="w-full px-3 py-1.5 text-xs bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500"
                  />
                </div>
              </div>
              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={readOnly || !manualNama.trim()}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-slate-900 hover:bg-slate-800 text-white rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                >
                  <UserPlus className="w-3.5 h-3.5" />
                  Tambahkan ke Daftar
                </button>
              </div>
            </form>
          )}

          {/* Selected Recipients Breakdown */}
          <div className="space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-xs">
                <span className="font-bold text-slate-900">
                  Penerima Terpilih ({draftList.length})
                </span>
                <span className="text-slate-300">|</span>
                <span className="font-mono tabular-nums text-slate-600">
                  Terbagi: <strong className="text-slate-900">{formatRupiah(sumDraft)}</strong>
                </span>
                {draftList.length > 0 && (
                  <span
                    className={`text-[11px] font-semibold ${
                      diffBku === 0 ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {diffBku === 0 ? '· Sesuai Total BKU' : `· Selisih ${formatRupiah(diffBku)}`}
                  </span>
                )}
              </div>

              {draftList.length > 0 && !readOnly && (
                <button
                  type="button"
                  onClick={handleDistributeEqual}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 bg-indigo-50 hover:bg-indigo-100 border border-indigo-200 rounded-lg transition-colors cursor-pointer whitespace-nowrap shrink-0"
                  title="Hitung ulang pembagian nominal rata sesuai Total Pengeluaran BKU"
                >
                  <Calculator className="w-3 h-3" />
                  Bagi Rata Nominal BKU
                </button>
              )}
            </div>

            {draftList.length === 0 ? (
              <div className="p-4 border border-dashed border-slate-300 rounded-xl text-center text-xs text-slate-500">
                Centang satu atau beberapa nama guru/pekerja di atas (misal 4 orang untuk BNU dengan volume 4 orang).
              </div>
            ) : (
              <div className="border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-left text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-[11px] font-semibold text-slate-600">
                      <th className="py-2 px-2.5 w-8 text-center">No</th>
                      <th className="py-2 px-2.5 min-w-[150px]">Nama & Jabatan</th>
                      <th className="py-2 px-2.5 w-16 text-center">Vol</th>
                      <th className="py-2 px-2.5 w-24">Satuan</th>
                      <th className="py-2 px-2.5 w-28 text-right">Tarif (Rp)</th>
                      <th className="py-2 px-2.5 w-28 text-right">Bruto (Rp)</th>
                      <th className="py-2 px-2.5 w-28">Bank / Rek</th>
                      <th className="py-2 px-2 w-9 text-center"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {draftList.map((rec, idx) => (
                      <tr key={`${rec.id}-${idx}`} className="hover:bg-slate-50/70">
                        <td className="py-2 px-2.5 text-center font-mono text-slate-400">{idx + 1}</td>
                        <td className="py-2 px-2.5">
                          <input
                            type="text"
                            disabled={readOnly}
                            value={rec.nama}
                            onChange={(e) => handleUpdateDraftItem(idx, 'nama', e.target.value)}
                            className="w-full text-xs font-semibold text-slate-900 bg-transparent border-b border-transparent focus:border-indigo-400 focus:outline-none"
                          />
                          <input
                            type="text"
                            disabled={readOnly}
                            value={rec.jabatan || ''}
                            onChange={(e) => handleUpdateDraftItem(idx, 'jabatan', e.target.value)}
                            placeholder="Jabatan..."
                            className="w-full text-[11px] text-slate-500 bg-transparent border-b border-transparent focus:border-indigo-400 focus:outline-none mt-0.5"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min="0"
                            step="any"
                            disabled={readOnly}
                            value={rec.volume ?? 1}
                            onChange={(e) =>
                              handleUpdateDraftItem(idx, 'volume', Number(e.target.value) || 0)
                            }
                            className="w-full px-1.5 py-1 text-xs text-center font-mono tabular-nums bg-white border border-slate-200 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="text"
                            disabled={readOnly}
                            value={rec.satuan || ''}
                            onChange={(e) => handleUpdateDraftItem(idx, 'satuan', e.target.value)}
                            className="w-full px-1.5 py-1 text-xs bg-white border border-slate-200 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min="0"
                            disabled={readOnly}
                            value={rec.tarif ?? 0}
                            onChange={(e) =>
                              handleUpdateDraftItem(idx, 'tarif', Number(e.target.value) || 0)
                            }
                            className="w-full px-1.5 py-1 text-xs text-right font-mono tabular-nums bg-white border border-slate-200 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="number"
                            min="0"
                            disabled={readOnly}
                            value={rec.nominal ?? 0}
                            onChange={(e) =>
                              handleUpdateDraftItem(idx, 'nominal', Number(e.target.value) || 0)
                            }
                            className="w-full px-1.5 py-1 text-xs text-right font-mono font-bold tabular-nums bg-white border border-slate-300 rounded"
                          />
                        </td>
                        <td className="py-2 px-2">
                          <input
                            type="text"
                            disabled={readOnly}
                            value={rec.bank || ''}
                            onChange={(e) => handleUpdateDraftItem(idx, 'bank', e.target.value)}
                            placeholder="Bank"
                            className="w-full px-1.5 py-0.5 text-[11px] bg-white border border-slate-200 rounded"
                          />
                          <input
                            type="text"
                            disabled={readOnly}
                            value={rec.noRekening || ''}
                            onChange={(e) => handleUpdateDraftItem(idx, 'noRekening', e.target.value)}
                            placeholder="No. Rek"
                            className="w-full px-1.5 py-0.5 text-[10px] font-mono bg-white border border-slate-200 rounded mt-0.5"
                          />
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            type="button"
                            disabled={readOnly}
                            onClick={() => handleRemoveDraftItem(idx)}
                            className="p-1 text-slate-400 hover:text-rose-600 rounded transition-colors cursor-pointer"
                            title="Hapus penerima ini"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>

        {/* Footer Actions */}
        <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-between gap-3">
          <div>
            {Array.isArray(tx.penerimaList) && tx.penerimaList.length > 0 && !readOnly && (
              <button
                type="button"
                onClick={onClear}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 border border-rose-200 rounded-lg transition-colors cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Lepas Tag Penerima
              </button>
            )}
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-200/70 rounded-lg transition-colors cursor-pointer"
            >
              Batal
            </button>
            <button
              type="button"
              disabled={readOnly || draftList.length === 0}
              onClick={handleConfirmSave}
              className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-bold text-white bg-emerald-600 hover:bg-emerald-700 rounded-lg shadow-xs transition-colors cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed"
            >
              <Check className="w-3.5 h-3.5" />
              Simpan Penerima ({draftList.length})
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
