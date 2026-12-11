"use client";
import { useRef, useState } from "react";
import { pb, currentUser, fileUrl } from "@/lib/pocketbase";
import { dhash } from "@/lib/dhash";
import { stampPhoto, fmtStampTime, reverseGeocode } from "@/lib/stampPhoto";
import { ocrDbmFromPhoto } from "@/lib/ocrDbm";
import type { RecordModel } from "pocketbase";

export type StampedPhoto = RecordModel & {
  file: string;
  purpose?: string;
  seq?: number;
  value_dbm?: number;
  fat?: string;
  length_km?: number;
  distance_m?: number;
  far?: boolean;
  accuracy_m?: number;
  taken_at?: string;
  place?: string;
  source?: string;
  pos?: { lat: number; lon: number };
};

export type PhotoCheck = { ok: boolean; label: string };

/** Validasi foto berstempel: GPS ada, jarak ke titik ≤ toleransi, (nilai dBm terisi). */
export function validatePhoto(p: StampedPhoto, toleranceM: number, withDbm: boolean, minDbm?: number | null): PhotoCheck[] {
  const checks = validateBase(p, toleranceM, withDbm, minDbm);
  if (p.purpose === "fdt_otdr") {
    const has = p.length_km != null && p.length_km > 0;
    checks.push({ ok: has, label: has ? `OTDR: ${p.length_km} km` : "Panjang OTDR belum diisi" });
  }
  return checks;
}
function validateBase(p: StampedPhoto, toleranceM: number, withDbm: boolean, minDbm?: number | null): PhotoCheck[] {
  const hasPos = !!(p.pos && (p.pos.lat !== 0 || p.pos.lon !== 0));
  if (p.source === "gallery") {
    // diunggah admin dari file/tempel — GPS tidak diwajibkan, tanggung jawab admin
    const checks: PhotoCheck[] = [{ ok: true, label: "Dari galeri/file (tanpa cek GPS)" }];
    if (withDbm) {
      const has = p.value_dbm != null && p.value_dbm !== 0;
      checks.push({ ok: has, label: has ? `Nilai redaman ${p.value_dbm} dBm` : "Nilai dBm belum diisi (atau 0)" });
      if (has && minDbm != null) {
        const ok = (p.value_dbm as number) >= minDbm;
        checks.push({ ok, label: ok ? `Memenuhi batas proyek (≥ ${minDbm} dBm)` : `Di bawah batas proyek ${minDbm} dBm — perlu perbaikan` });
      }
    }
    return checks;
  }
  const checks: PhotoCheck[] = [
    { ok: hasPos, label: hasPos ? `Posisi GPS tersimpan (±${Math.round(p.accuracy_m || 0)} m)` : "Posisi GPS tidak tersimpan" },
    {
      ok: hasPos && p.distance_m != null && !p.far,
      label:
        p.distance_m == null
          ? "Jarak ke titik tidak bisa dihitung (titik belum punya koordinat)"
          : p.far
            ? `Terlalu jauh dari titik: ${fmtDist(p.distance_m)} (batas ${toleranceM} m) — foto harus diambil di lokasi`
            : `Jarak ke titik ${fmtDist(p.distance_m)} (batas ${toleranceM} m)`,
    },
  ];
  if (withDbm) {
    const has = p.value_dbm != null && p.value_dbm !== 0;
    checks.push({ ok: has, label: has ? `Nilai redaman ${p.value_dbm} dBm` : "Nilai dBm belum diisi (atau 0)" });
    if (has && minDbm != null) {
      const ok = (p.value_dbm as number) >= minDbm;
      checks.push({ ok, label: ok ? `Memenuhi batas proyek (≥ ${minDbm} dBm)` : `Di bawah batas proyek ${minDbm} dBm — perlu perbaikan` });
    }
  }
  return checks;
}
function fmtDist(m: number) {
  return m >= 1000 ? `${(m / 1000).toFixed(1)} km` : `${Math.round(m)} m`;
}

function getPosition(): Promise<GeolocationPosition> {
  return new Promise((resolve, reject) => {
    if (!("geolocation" in navigator)) return reject(new Error("GPS tidak tersedia di perangkat ini."));
    navigator.geolocation.getCurrentPosition(resolve, (e) => reject(new Error("GPS: " + e.message)), {
      enableHighAccuracy: true,
      timeout: 15000,
      maximumAge: 5000,
    });
  });
}

/**
 * Satu slot foto berstempel GPS (kamera; admin boleh dari galeri/PC):
 * dipakai untuk foto Finish FDT — core feeder (seq), foto akhir FDT, dan
 * cek redaman 1 port FDT (dengan nilai dBm). Posisi GPS wajib ikut supaya
 * server bisa hitung jarak ke titik FDT.
 */
export function StampedPhotoSlot({
  projectId,
  assetId,
  purpose,
  label,
  seq,
  fatId,
  withOtdr = false,
  compact = false,
  withDbm = false,
  photo,
  allowGallery = false,
  canDelete = false,
  onChange,
  stampTitle = "",
  toleranceM = 50,
  minDbm = null,
}: {
  projectId: string;
  assetId: string;
  purpose: "fdt_feeder" | "fdt_finish" | "fdt_opm" | "fdt_otdr";
  label: string;
  seq?: number;
  /** foto OTDR: FAT tujuan; isi panjang (km) & redaman (dB) sesuai layar */
  fatId?: string;
  withOtdr?: boolean;
  /** tampilan ringkas (daftar FAT banyak) */
  compact?: boolean;
  withDbm?: boolean;
  photo?: StampedPhoto | null;
  allowGallery?: boolean;
  canDelete?: boolean;
  onChange: () => void;
  /** untuk teks stempel di foto */
  stampTitle?: string;
  toleranceM?: number;
  /** batas redaman minimal proyek (null = tidak dibatasi) */
  minDbm?: number | null;
}) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [dbm, setDbm] = useState("");
  const [lenKm, setLenKm] = useState("");
  const [pending, setPending] = useState<{ file: File | Blob; source: "camera" | "gallery" } | null>(null);
  const [ocrNote, setOcrNote] = useState("");
  const [delAsk, setDelAsk] = useState(false);
  const camRef = useRef<HTMLInputElement>(null);
  const galRef = useRef<HTMLInputElement>(null);
  const id = `${purpose}-${seq ?? 0}-${assetId}`;

  async function doUpload(file: File | Blob, source: "camera" | "gallery", dbmValue?: number, otdr?: { length: number }) {
    setErr("");
    setBusy(source === "camera" ? "Mengambil posisi GPS..." : "Menyiapkan...");
    try {
      // kamera: GPS wajib; file/tempel (admin): GPS opsional, stempel tanpa koordinat kalau tidak ada
      let pos: GeolocationPosition | null = null;
      if (source === "camera") pos = await getPosition();
      else pos = await getPosition().catch(() => null);
      let place = "";
      if (pos) {
        setBusy("Mencari nama lokasi...");
        place = await reverseGeocode(pos.coords.latitude, pos.coords.longitude);
      }
      setBusy("Menempel stempel...");
      const now = new Date();
      const lines = [`${stampTitle ? stampTitle + " · " : ""}${label}`, fmtStampTime(now)];
      if (pos) lines.push(`${source === "gallery" ? "Posisi saat unggah: " : ""}${pos.coords.latitude.toFixed(6)}, ${pos.coords.longitude.toFixed(6)}  ±${Math.round(pos.coords.accuracy || 0)} m`);
      else lines.push(source === "gallery" ? "dari galeri/file (tanpa GPS)" : "diunggah admin dari file");
      if (source === "gallery") lines.push("Diunggah dari galeri");
      if (place) lines.push(place);
      if (dbmValue != null && !Number.isNaN(dbmValue)) lines.push(`OPM ${dbmValue} dBm`);
      if (otdr) lines.push(`OTDR ${otdr.length} km`);
      const stamped = await stampPhoto(file, lines);
      setBusy("Mengunggah...");
      const phash = await dhash(stamped);
      const u = currentUser();
      const form = new FormData();
      form.append("file", stamped, `${purpose}-${Date.now()}.jpg`);
      form.append("project", projectId);
      form.append("asset", assetId);
      form.append("label", label);
      form.append("source", source);
      form.append("purpose", purpose);
      if (seq != null) form.append("seq", String(seq));
      if (dbmValue != null && !Number.isNaN(dbmValue)) form.append("value_dbm", String(dbmValue));
      if (fatId) form.append("fat", fatId);
      if (otdr) {
        form.append("length_km", String(otdr.length));
      }
      form.append("taken_at", now.toISOString());
      if (pos) {
        form.append("pos", JSON.stringify({ lon: pos.coords.longitude, lat: pos.coords.latitude }));
        form.append("accuracy_m", String(Math.round(pos.coords.accuracy || 0)));
      }
      if (place) form.append("place", place);
      form.append("phash", phash);
      form.append("uploaded_by", u?.id || "");
      await pb().collection("photos").create(form);
      setPending(null);
      setDbm("");
      setLenKm("");
      setOcrNote("");
      onChange();
    } catch (e) {
      setErr(e instanceof Error ? e.message : "Gagal mengunggah foto.");
    } finally {
      setBusy("");
    }
  }

  function onPick(e: React.ChangeEvent<HTMLInputElement>, source: "camera" | "gallery") {
    const f = e.target.files?.[0];
    e.target.value = "";
    if (f) handleFile(f, source);
  }

  async function pasteFromClipboard() {
    setErr("");
    try {
      const items = await navigator.clipboard.read();
      for (const it of items) {
        const type = it.types.find((t) => t.startsWith("image/"));
        if (type) {
          const blob = await it.getType(type);
          handleFile(blob, "gallery");
          return;
        }
      }
      setErr("Clipboard tidak berisi gambar. Salin gambar dulu (Ctrl+C), lalu klik Tempel.");
    } catch {
      setErr("Tidak bisa membaca clipboard — izinkan akses clipboard di browser, atau pakai tombol File.");
    }
  }

  function handleFile(f: File | Blob, source: "camera" | "gallery") {
    if (withOtdr) {
      setPending({ file: f, source });
      setLenKm("");
      setOcrNote("Isi panjang (km) persis seperti layar OTDR.");
      return;
    }
    if (withDbm) {
      // baca angka layar OPM dari foto (OCR), isi otomatis, teknisi memastikan
      setPending({ file: f, source });
      setDbm("");
      setOcrNote("Membaca angka layar OPM dari foto...");
      ocrDbmFromPhoto(f).then((v) => {
        if (v != null) {
          setDbm(String(v));
          setOcrNote(`Terbaca dari foto: ${v} dBm — pastikan sama dengan layar alat, lalu Simpan.`);
        } else {
          setOcrNote("Angka layar tidak terbaca otomatis — ketik nilai dBm sesuai layar.");
        }
      });
      return;
    }
    doUpload(f, source);
  }

  async function remove() {
    if (!photo) return;
    setBusy("Menghapus...");
    try {
      await pb().collection("photos").delete(photo.id);
      setDelAsk(false);
      onChange();
    } catch {
      setErr("Gagal menghapus (perlu izin admin/QC).");
    } finally {
      setBusy("");
    }
  }

  const checks = photo ? validatePhoto(photo, toleranceM, withDbm, minDbm) : [];
  const valid = !!photo && checks.every((c) => c.ok);

  return (
    <div className={`bg-card border rounded-xl ${compact ? "p-2 gap-2" : "p-3 gap-3"} flex ${photo ? (valid ? "border-ok" : "border-warn") : "border-border"}`}>
      <div className={`${compact ? "w-14 h-14" : "w-24 h-24"} rounded-lg bg-[#EEF0F2] overflow-hidden shrink-0 relative`}>
        {photo ? (
          <a href={fileUrl(photo, photo.file)} target="_blank" rel="noreferrer">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={fileUrl(photo, photo.file, "400x0")} alt={label} className="w-full h-full object-cover" />
          </a>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-2xl text-faint">📷</span>
        )}
        {photo && !compact && (
          <span className={`absolute bottom-1 left-1 text-[10px] font-semibold px-1.5 py-0.5 rounded ${valid ? "bg-ok text-white" : "bg-warn text-white"}`}>
            {valid ? "✓ Valid" : "⚠ Tidak valid"}
          </span>
        )}
      </div>
      <div className="flex-1 min-w-0 flex flex-col gap-1.5">
        <p className={`${compact ? "text-xs" : "text-sm"} font-semibold flex items-center gap-1.5`}>
          {photo && <span className={valid ? "text-ok" : "text-warn"}>{valid ? "✓" : "⚠"}</span>}
          {label}
        </p>
        {photo ? (
          <ul className="text-xs flex flex-col gap-0.5">
            <li className="text-faint">
              {photo.taken_at ? new Date(photo.taken_at).toLocaleString("id-ID", { dateStyle: "medium", timeStyle: "short" }) : ""}
              {photo.place ? ` · ${photo.place}` : ""}
            </li>
            {checks.filter((c) => !compact || !c.ok || c.label.startsWith("OTDR")).map((c, i) => (
              <li key={i} className={c.ok ? "text-ok" : "text-warn"}>
                {c.ok ? "✓" : "✗"} {c.label}
              </li>
            ))}
            {!valid && <li className="text-warn font-semibold">Foto ulang di lokasi titik agar valid.</li>}
          </ul>
        ) : (
          <p className="text-xs text-faint">{compact ? "Belum difoto." : "Belum ada foto. Ambil dari kamera di lokasi — posisi GPS ikut tersimpan."}</p>
        )}

        {pending && ocrNote && <p className="text-xs text-subtle">{ocrNote}</p>}
        {pending && withOtdr && (
          <div className="flex flex-wrap items-center gap-2">
            <input autoFocus type="number" step="0.0001" inputMode="decimal" value={lenKm} onChange={(e) => setLenKm(e.target.value)} placeholder="panjang km" aria-label="Panjang km" className="border border-border rounded-lg px-2 py-1.5 text-sm bg-card w-28" />
            <button
              onClick={() => doUpload(pending.file, pending.source, undefined, { length: Number(lenKm) })}
              disabled={!(Number(lenKm) > 0) || busy !== ""}
              className="text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-ink text-white disabled:opacity-50"
            >
              Simpan
            </button>
            <button onClick={() => { setPending(null); setOcrNote(""); }} className="text-xs text-subtle">
              Batal
            </button>
          </div>
        )}
        {pending && !withOtdr && (
          <div className="flex items-center gap-2">
            <input
              autoFocus
              type="number"
              step="0.01"
              inputMode="decimal"
              value={dbm}
              onChange={(e) => setDbm(e.target.value)}
              placeholder="nilai dBm, mis. -18.5"
              className="border border-border rounded-lg px-2 py-1.5 text-sm bg-card w-40"
            />
            <button
              onClick={() => doUpload(pending.file, pending.source, Number(dbm))}
              disabled={!dbm || busy !== ""}
              className="text-xs font-semibold px-2.5 py-1.5 rounded-lg bg-ink text-white disabled:opacity-50"
            >
              Simpan
            </button>
            <button onClick={() => { setPending(null); setOcrNote(""); }} className="text-xs text-subtle">
              Batal
            </button>
          </div>
        )}

        <div className="flex flex-wrap gap-2 items-center">
          {withOtdr ? (
            <>
              {/* seperti lampiran WhatsApp: Kamera (langsung jepret) atau Galeri */}
              <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" id={`cam-${id}`} onChange={(e) => onPick(e, "camera")} />
              <label htmlFor={`cam-${id}`} className={`cursor-pointer text-xs font-semibold px-2.5 py-2 rounded-lg ${photo ? "border border-border" : "bg-ink text-white"} ${busy ? "opacity-50 pointer-events-none" : ""}`}>
                📷 {photo ? "Foto ulang" : "Kamera"}
              </label>
              <input ref={galRef} type="file" accept="image/*" className="hidden" id={`gal-${id}`} onChange={(e) => onPick(e, "gallery")} />
              <label htmlFor={`gal-${id}`} className={`cursor-pointer text-xs font-semibold px-2.5 py-2 rounded-lg border border-border ${busy ? "opacity-50 pointer-events-none" : ""}`}>
                🖼️ Galeri
              </label>
              {allowGallery && (
                <button type="button" onClick={pasteFromClipboard} disabled={busy !== ""} className="text-xs font-semibold px-2.5 py-2 rounded-lg border border-border disabled:opacity-50" title="Tempel gambar dari clipboard">
                  📋 Tempel
                </button>
              )}
            </>
          ) : (
            <>
          <input ref={camRef} type="file" accept="image/*" capture="environment" className="hidden" id={`cam-${id}`} onChange={(e) => onPick(e, "camera")} />
          <label htmlFor={`cam-${id}`} className={`cursor-pointer text-xs font-semibold px-2.5 py-1.5 rounded-lg ${photo ? "border border-border" : "bg-ink text-white"} ${busy ? "opacity-50 pointer-events-none" : ""}`}>
            📷 {photo ? "Foto ulang" : "Kamera"}
          </label>
            </>
          )}
          {!withOtdr && allowGallery && (
            <>
              <input ref={galRef} type="file" accept="image/*" className="hidden" id={`gal-${id}`} onChange={(e) => onPick(e, "gallery")} />
              <label htmlFor={`gal-${id}`} className={`cursor-pointer text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border ${busy ? "opacity-50 pointer-events-none" : ""}`}>
                🖼️ File
              </label>
              <button type="button" onClick={pasteFromClipboard} disabled={busy !== ""} className="text-xs font-semibold px-2.5 py-1.5 rounded-lg border border-border disabled:opacity-50" title="Tempel gambar dari clipboard">
                📋 Tempel
              </button>
            </>
          )}
          {photo && canDelete && (
            delAsk ? (
              <span className="inline-flex items-center gap-1.5 text-xs">
                Hapus?
                <button onClick={remove} className="font-semibold px-2 py-1 rounded-md bg-warn text-white">Ya</button>
                <button onClick={() => setDelAsk(false)} className="text-subtle">Tidak</button>
              </span>
            ) : (
              <button onClick={() => setDelAsk(true)} className="text-xs text-warn underline">Hapus</button>
            )
          )}
          {busy && <span className="text-xs text-subtle">{busy}</span>}
        </div>
        {err && <p className="text-xs text-warn">{err}</p>}
      </div>
    </div>
  );
}
