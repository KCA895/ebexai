# EbexAI

Chatbot berbahasa Indonesia di [ebex.chat](https://ebex.chat). EBEX itu pemalas, tapi tetap membantu.

## Fitur

- Chat dengan jawaban yang muncul bertahap, lengkap dengan tombol berhenti, salin, ulangi, dan edit
- Banyak ruang chat: ganti nama, sematkan, cari, unduh, bagikan, hapus
- Kirim foto, atau lampirkan PDF, Word (.docx), dan file teks
- Cari di internet dengan sumber jawaban
- Bicara lewat mikrofon dan dengar balasannya
- "Tentang saya": catatan yang diingat di setiap chat, plus pilihan jawab serius
- Masuk dengan email, Google, atau sebagai tamu
- Tema terang dan gelap, bisa dipasang di HP seperti aplikasi
- Dashboard admin (`dashboard.html`)

## Jalankan di komputer sendiri

Butuh Node.js 20.19 atau lebih baru.

```bash
npm install
echo "GROQ_API_KEY=isi_dengan_kunci_groq" > .env   # jangan pernah di-commit
npm start
```

Buka http://localhost:3001. Satu server ini melayani halaman dan API sekaligus.

Perlu diingat: login dan riwayat chat tetap memakai proyek Firebase yang sama dengan situs asli.

```bash
npm test
```

## Susunan

| Bagian | Isi |
|---|---|
| `index.html`, `app.js`, `styles.css` | Halaman chat |
| `chat-manager.js` | Simpan dan baca chat di Firestore |
| `documents.js`, `voice.js`, `markdown.js`, `sse.js` | Dokumen, suara, tampilan jawaban, aliran jawaban |
| `server.js`, `lib/` | API: cek login, batas pemakaian, panggil Groq |
| `firestore.rules` | Aturan akses database |
| `deploy/` | Dockerfile dan skrip deploy API |

Tanpa framework di halaman. Server memakai Express, data dan login memakai Firebase, AI memakai Groq (paket gratis): `openai/gpt-oss-120b` dengan cadangan `openai/gpt-oss-20b`, `qwen/qwen3.8-27b` untuk foto, dan `whisper-large-v3-turbo` untuk suara.

## Batas pemakaian per hari

Bawaan di `server.js`, bisa diubah lewat variabel lingkungan.

| | Pengguna login | Tamu (per alamat IP / semua tamu) |
|---|---|---|
| Pesan | 80 | 15 / 50 |
| Cari di internet | 10 | 3 / 20 |
| Pesan suara | 150 | 30 / 150 |

## Privasi dan deploy

- Data yang disimpan dijelaskan di [privacy.html](privacy.html).
- Cara menayangkan ada di [PRODUCTION.md](PRODUCTION.md).
- Cara memasang aturan database ada di [FIRESTORE_SETUP.md](FIRESTORE_SETUP.md).

## Lisensi

MIT, untuk belajar. Dibuat oleh Kelvin Angelo.
